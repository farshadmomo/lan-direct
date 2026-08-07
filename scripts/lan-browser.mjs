#!/usr/bin/env node
/**
 * lan-browser - a Playwright MCP server that manages its own proxy.
 *
 * Register THIS as the MCP command instead of @playwright/mcp directly, and the browser can
 * never start without lan-proxy.mjs behind it:
 *
 *   claude mcp add browser --scope user "--" \
 *     node <skill-dir>/scripts/lan-browser.mjs --lan-hosts .ir,hoosha.com
 *
 * The separator is quoted because PowerShell strips a bare `--` when `claude` resolves to
 * claude.ps1; quotes are a no-op in bash, so the one form works in both.
 *
 * It discovers the LAN IP itself, starts the proxy if nothing is listening yet, reuses an
 * existing one if there is, and shuts down what it started when the MCP exits.
 *
 * With --lan-hosts, one browser covers both worlds: matching hosts egress via the ISP,
 * everything else takes the tunnel. See lan-proxy.mjs for the matching rules.
 *
 * stdout belongs to JSON-RPC. Everything this wrapper or the proxy says goes to stderr.
 */
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { readRules, parseRules } from './lan-route.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const run = promisify(execFile);

// Named in every log line so a bug report says which version produced it.
const VERSION = JSON.parse(
  fs.readFileSync(path.join(path.dirname(HERE), 'package.json'), 'utf8'),
).version;
const say = (...a) => console.error('[lan-browser]', ...a);

const flag = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 || !process.argv[i + 1] ? fallback : process.argv[i + 1];
};

// 8900, not 8899: the skill tells you to run a bind-everything proxy on 8899 for backend
// testing, and ensureProxy() reuses whatever is already on its port. Sharing the number would
// silently hand the browser a proxy with the wrong routing rules.
const PORT = Number(flag('port', '8900'));

/**
 * Host rules come from three places, merged:
 *   1. lan-hosts.txt next to the repo  - the shipped defaults, replaced by `git pull`
 *   2. ~/.lan-direct-hosts             - yours, never touched by updates
 *   3. --lan-hosts a,b,c               - ad-hoc extras for one launch
 * One rule per line in the files; # comments and blank lines ignored.
 */
const USER_HOSTS = path.join(os.homedir(), '.lan-direct-hosts');

const shipped = readRules(path.join(path.dirname(HERE), 'lan-hosts.txt'));
const mine = readRules(USER_HOSTS);
const extra = parseRules(flag('lan-hosts', ''));
const LAN_HOSTS = [...new Set([...shipped, ...mine, ...extra])].join(',');

const listening = (port) =>
  new Promise((res) => {
    const s = net.connect({ port, host: '127.0.0.1' });
    s.on('connect', () => (s.destroy(), res(true)));
    s.on('error', () => res(false));
    setTimeout(() => (s.destroy(), res(false)), 1500);
  });

async function detectLanIp() {
  const { stdout } = process.platform === 'win32'
    ? await run('powershell', [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(HERE, 'lan-detect.ps1'),
      ])
    : await run('bash', [path.join(HERE, 'lan-detect.sh')]);
  return JSON.parse(stdout);
}

let proxy = null;

async function ensureProxy() {
  if (await listening(PORT)) {
    say(`reusing proxy already on 127.0.0.1:${PORT}`);
    return;
  }

  const info = await detectLanIp(); // throws (non-zero exit) if the bypass isn't working
  say(`bypass verified: ${info.directEgress} (tunnel) vs ${info.lanEgress} (isp)`);

  const args = [path.join(HERE, 'lan-proxy.mjs'), '--bind', info.lanIp, '--port', String(PORT)];
  if (info.fakeIpDns && info.lanDns) args.push('--dns', info.lanDns);
  if (LAN_HOSTS) args.push('--lan-hosts', LAN_HOSTS);

  // Proxy stdout is a log, not JSON-RPC - force it onto stderr so it can't corrupt the stream.
  proxy = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  proxy.stdout.on('data', (d) => process.stderr.write(d));
  proxy.stderr.on('data', (d) => process.stderr.write(d));
  proxy.on('exit', (code) => say(`proxy exited (${code})`));

  for (let i = 0; i < 40; i++) {
    if (await listening(PORT)) {
      say(`proxy up on 127.0.0.1:${PORT}`);
      say(
        `isp routing: ${shipped.length} shipped + ${mine.length} yours + ${extra.length} cli ` +
          `= ${LAN_HOSTS ? LAN_HOSTS.split(',').length : 0} rules`,
      );
      if (!mine.length) say(`add your own hosts (one per line) in ${USER_HOSTS}`);
      return;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`proxy did not come up on ${PORT} within 4s`);
}

say(`lan-direct ${VERSION} on ${process.platform}, node ${process.versions.node}`);

try {
  await ensureProxy();
} catch (e) {
  say(`FAILED: ${e.message.trim()}`);
  say('the browser would silently load nothing, so refusing to start');
  process.exit(1);
}

// shell:true on Windows - Node refuses to spawn npx.cmd directly (EINVAL) since the
// .cmd-execution hardening in 18.20/20.12.
const mcp = spawn(
  'npx',
  ['@playwright/mcp@latest', `--proxy-server=http://127.0.0.1:${PORT}`, '--isolated'],
  { stdio: 'inherit', shell: process.platform === 'win32' },
);
mcp.on('error', (e) => {
  say(`could not start @playwright/mcp: ${e.message}`);
  shutdown();
});

function shutdown() {
  if (proxy && !proxy.killed) proxy.kill();
  process.exit(0);
}
mcp.on('exit', shutdown);
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
