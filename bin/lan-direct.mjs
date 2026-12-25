#!/usr/bin/env node
/**
 * lan-direct CLI - one entry point for the pieces that used to be loose script paths.
 *
 * The point of this existing is the MCP registration: `npx -y lan-direct browser` beats an
 * absolute path into a clone that breaks the moment the checkout moves.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mergedRules, splitRouteOf } from '../scripts/lan-route.mjs';
import { STACKS, SHELLS, detectLan, connectText, defaultShell, recipes } from '../scripts/lan-connect.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SCRIPTS = path.join(ROOT, 'scripts');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

const [cmd, ...rest] = process.argv.slice(2);

/** Hand the terminal over to a child and exit with its code. */
const passthrough = (file, args) => {
  const child = spawn(file, args, { stdio: 'inherit', shell: false });
  child.on('error', (e) => {
    console.error(`lan-direct: could not run ${file} - ${e.message}`);
    process.exit(1);
  });
  child.on('exit', (code, signal) => process.exit(signal ? 1 : (code ?? 0)));
};

const node = (script, args) => passthrough(process.execPath, [path.join(SCRIPTS, script), ...args]);

const detect = (args) =>
  process.platform === 'win32'
    ? passthrough('powershell', [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(SCRIPTS, 'lan-detect.ps1'), ...args,
      ])
    : passthrough('bash', [path.join(SCRIPTS, 'lan-detect.sh'), ...args]);

/** Print how to reach the network without the VPN. No browser, no proxy, nothing changed. */
async function connect(args) {
  const usage = (msg) => {
    console.error(`lan-direct: ${msg}`);
    console.error(`usage: lan-direct connect [${STACKS.join('|')}] [--shell ${SHELLS.join('|')}] [--json]`);
    process.exit(2);
  };
  let stack;
  let shell = defaultShell();
  let json = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--json') json = true;
    else if (args[i] === '--shell') shell = args[++i];
    else if (STACKS.includes(args[i]) && !stack) stack = args[i];
    else usage(`unexpected argument '${args[i]}'`);
  }
  if (!SHELLS.includes(shell)) usage(`unknown shell '${shell ?? ''}'`);

  try {
    const info = await detectLan();
    console.log(json
      ? JSON.stringify({
          ...info,
          recipes: info.bypassWorks ? recipes(info, shell).filter((r) => !stack || r.id === stack) : [],
        }, null, 2)
      : connectText(info, { stack, shell }));
    process.exitCode = info.bypassWorks ? 0 : 1;
  } catch (e) {
    console.error(`lan-direct: ${e.message}`);
    process.exitCode = 1;
  }
}

/**
 * Answer "why is this site not loading?" without starting anything. A wrong rule looks
 * exactly like the site being down, so being able to ask is worth a subcommand.
 */
function route(args) {
  const i = args.indexOf('--lan-hosts');
  const extra = i === -1 ? '' : args[i + 1];
  // `i !== -1` guard matters: without it, a missing --lan-hosts makes i+1 === 0 and eats
  // the first host argument.
  const hosts = args.filter((a, n) => !a.startsWith('--') && !(i !== -1 && n === i + 1));
  const rules = mergedRules(extra);

  if (!hosts.length) {
    console.error('usage: lan-direct route <host> [host...] [--lan-hosts a,b]');
    process.exit(2);
  }
  console.log(`${rules.length} rules in effect\n`);
  for (const h of hosts) {
    const r = splitRouteOf(h, rules);
    const via = { lan: 'ISP (bound)', vpn: 'tunnel', local: 'loopback, never bound' }[r];
    console.log(`  ${h.padEnd(32)} ${r.padEnd(6)} ${via}`);
  }
}

/**
 * Copy the skill into an agent's skills directory. Agents discover skills by scanning for
 * SKILL.md, and the directory name has to match `name:` inside it.
 */
function installSkill(args) {
  const base = args.includes('--codex')
    ? path.join(os.homedir(), '.agents', 'skills')
    : path.join(os.homedir(), '.claude', 'skills');
  const dest = path.join(base, 'lan-direct');

  fs.mkdirSync(dest, { recursive: true });
  for (const item of ['SKILL.md', 'lan-hosts.txt', 'presets', 'package.json', 'scripts', 'bin']) {
    const from = path.join(ROOT, item);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(dest, item), { recursive: true });
  }

  // Never clobber a user's own host list - it is the one file that is theirs.
  console.log(`installed the skill to ${dest}`);
  console.log('restart the agent to pick it up.');
  // The separator is quoted on purpose. On Windows `claude` resolves to claude.ps1, and
  // PowerShell's parameter binder eats a bare `--` before the script ever sees it - the CLI
  // then reads `-y` as one of its own options and fails with "unknown option '-y'".
  // Quoting survives PowerShell and is a no-op in bash, so one line works everywhere.
  console.log('\nregister the browser MCP with:');
  console.log('  claude mcp add playwright-split --scope user "--" npx -y lan-direct browser');
  console.log('\noptional, answers "how do I skip the VPN?" without a browser:');
  console.log('  claude mcp add lan-direct --scope user "--" npx -y lan-direct mcp');
}

const help = `lan-direct ${VERSION}

  lan-direct run <command...>          run a command over the ISP, then clean up
  lan-direct test <host...> [--add]    try a site over both VPN and ISP, say which works
  lan-direct hosts [add|remove <h>]    manage your ISP host list; @ru @cn @tr are country lists
  lan-direct doctor                    check VPN, DNS, ports and agent setup
  lan-direct detect                    find the physical adapter and prove the bypass works
  lan-direct connect [stack] [--json]  print ready-to-run commands for skipping the VPN, no browser
  lan-direct mcp                       the same answer as an MCP server, no browser
  lan-direct proxy --bind <ip> [...]   run the LAN-bound HTTP/CONNECT proxy
  lan-direct browser [...]             run the Playwright MCP server (this is the MCP command)
  lan-direct route <host...>           show which network a host would leave by
  lan-direct install-skill [--codex]   copy the skill into an agent's skills directory
  lan-direct --version

Docs: https://github.com/farshadmomo/lan-direct`;

switch (cmd) {
  case 'detect': detect(rest); break;
  case 'run': process.exit(await (await import('../scripts/lan-run.mjs')).run(rest)); break;
  case 'test': process.exitCode = await (await import('../scripts/lan-test.mjs')).test(rest); break;
  case 'hosts': process.exitCode = (await import('../scripts/lan-hosts.mjs')).hosts(rest); break;
  case 'doctor': process.exitCode = await (await import('../scripts/lan-doctor.mjs')).doctor(VERSION); break;
  case 'connect': await connect(rest); break;
  case 'mcp': node('lan-mcp.mjs', rest); break;
  case 'proxy': node('lan-proxy.mjs', rest); break;
  case 'browser': node('lan-browser.mjs', rest); break;
  case 'route': route(rest); break;
  case 'install-skill': installSkill(rest); break;
  case '--version': case '-v': console.log(VERSION); break;
  case undefined: case 'help': case '--help': case '-h': console.log(help); break;
  default:
    console.error(`lan-direct: unknown command '${cmd}'\n`);
    console.error(help);
    process.exit(2);
}
