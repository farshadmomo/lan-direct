/** `lan-direct run <command>`: detect, set everything up, run it over the ISP, clean up. */
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { detectLan } from './lan-connect.mjs';
import { freePort, startProxy } from './lan-start.mjs';
import { cmdQuote } from './lan-playwright.mjs';

const BIND = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), 'lan-bind.mjs')).href;
const WIN = process.platform === 'win32';

/**
 * Our flags come first and the command starts at the first other word, so the `--` separator is
 * optional. It has to be: PowerShell strips an unquoted one before we see it.
 */
export function parseRun(argv) {
  let i = 0;
  let verbose = false;
  for (; i < argv.length && argv[i].startsWith('-'); i++) {
    if (argv[i] === '--') { i++; break; }
    if (argv[i] !== '--verbose') throw new Error(`unknown option '${argv[i]}'`);
    verbose = true;
  }
  const command = argv.slice(i);
  if (!command.length) throw new Error('no command given');
  return { verbose, command };
}

/** Node is bound by the preload; everything else is pointed at the proxy. */
export function runEnv(info, port, base = process.env, win = WIN) {
  const proxy = `http://127.0.0.1:${port}`;
  const vars = { HTTP_PROXY: proxy, HTTPS_PROXY: proxy, NO_PROXY: `localhost,127.0.0.1,${info.subnet}` };
  const env = { ...base };
  // Windows names are case-insensitive. Elsewhere curl and PHP only read the lowercase http_proxy.
  for (const key of Object.keys(env)) if (Object.hasOwn(vars, key.toUpperCase())) delete env[key];
  for (const [k, v] of Object.entries(vars)) {
    env[k] = v;
    if (!win) env[k.toLowerCase()] = v;
  }
  env.LAN_BIND = info.lanIp;
  if (info.fakeIpDns && info.lanDns) env.LAN_DNS = info.lanDns;
  else delete env.LAN_DNS;
  env.NODE_OPTIONS = [base.NODE_OPTIONS, `--import ${BIND}`].filter(Boolean).join(' ');
  return env;
}

/** Runs the command and resolves with its exit code. */
function runCommand([file, ...args], env) {
  return new Promise((resolve) => {
    let child;
    const stop = () => {
      if (!child?.pid) return;
      if (WIN) spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' });
      else child.kill('SIGTERM');
    };
    // Ctrl+C reaches the command by itself. Stay alive so the proxy is cleaned up after it.
    process.on('SIGINT', () => {});
    process.on('SIGTERM', stop);
    process.on('SIGHUP', stop);

    const start = (shell) => {
      child = shell
        ? spawn([file, ...args].map(cmdQuote).join(' '), { stdio: 'inherit', env, shell: true })
        : spawn(file, args, { stdio: 'inherit', env });
      child.on('error', (e) => {
        // npm, npx and friends are .cmd files on Windows, which only a shell can start.
        if (WIN && !shell && e.code === 'ENOENT') return start(true);
        console.error(`lan-direct: could not run ${file} - ${e.message}`);
        resolve(127);
      });
      child.on('exit', (code) => resolve(code ?? 1));
    };
    start(WIN && /\.(cmd|bat)$/i.test(file));
  });
}

export async function run(argv) {
  let opts;
  try {
    opts = parseRun(argv);
  } catch (e) {
    console.error(`lan-direct: ${e.message}\nusage: lan-direct run [--verbose] <command> [args...]`);
    return 2;
  }
  const say = (m) => console.error(`[lan-direct] ${m}`);
  const info = await detectLan();
  if (!info.bypassWorks) {
    if (info.tunnelActive === false && info.directEgress) {
      say('no VPN is up, so running the command as it is');
      return runCommand(opts.command, process.env);
    }
    say(`not running: ${info.reason}`);
    return 1;
  }
  const port = await freePort();
  const proxy = await startProxy(info, port, [], (d) => opts.verbose && process.stderr.write(d));
  say(`running over the ISP (${info.lanEgress}), proxy on 127.0.0.1:${port}`);
  try {
    return await runCommand(opts.command, runEnv(info, port));
  } finally {
    proxy.kill();
  }
}
