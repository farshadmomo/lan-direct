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
 * One browser covers both worlds: matching hosts egress via the ISP,
 * everything else takes the tunnel. See lan-proxy.mjs for the matching rules.
 *
 * Any flag that is not --port, --lan-hosts, --preset or --playwright-version goes to Playwright
 * as is, for example --headless or --browser firefox.
 *
 * stdout belongs to JSON-RPC. Everything this wrapper or the proxy says goes to stderr.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { USER_HOSTS, mergedRules, parseRules, toRule } from './lan-route.mjs';
import { detectLan } from './lan-connect.mjs';
import { listening, startProxy } from './lan-start.mjs';
import { splitArgs, playwrightArgs, cmdQuote } from './lan-playwright.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// Named in every log line so a bug report says which version produced it.
const VERSION = JSON.parse(
  fs.readFileSync(path.join(path.dirname(HERE), 'package.json'), 'utf8'),
).version;
const say = (...a) => console.error('[lan-browser]', ...a);

const { own, rest } = splitArgs(process.argv.slice(2));

// 8900, not 8899: the skill tells you to run a bind-everything proxy on 8899 for backend
// testing, and ensureProxy() reuses whatever is already on its port. Sharing the number would
// silently hand the browser a proxy with the wrong routing rules.
const PORT = Number(own.port ?? 8900);

/**
 * Host rules come from three places, merged:
 *   1. lan-hosts.txt next to the repo  - the shipped defaults, replaced by `git pull`
 *   2. ~/.lan-direct-hosts             - yours, never touched by updates
 *   3. --lan-hosts a,b,c, --preset ru  - ad-hoc extras for one launch
 * One rule per line in the files; # comments and blank lines ignored. The proxy re-reads your
 * file when it changes, so edits apply without a restart.
 */
const EXTRA = [
  ...parseRules(own['lan-hosts']),
  ...parseRules(own.preset).map((p) => `@${p.replace(/^@/, '')}`),
];

let proxy = null;

async function ensureProxy() {
  if (await listening(PORT)) {
    say(`reusing proxy already on 127.0.0.1:${PORT}`);
    return;
  }

  const info = await detectLan();
  if (!info.bypassWorks) throw new Error(info.reason);
  say(`bypass verified: ${info.directEgress} (tunnel) vs ${info.lanEgress} (isp)`);

  // Proxy output is a log, not JSON-RPC - force it onto stderr so it can't corrupt the stream.
  proxy = await startProxy(
    info, PORT, ['--split', ...(EXTRA.length ? ['--lan-hosts', EXTRA.join(',')] : [])],
    (d) => process.stderr.write(d),
  );
  proxy.on('exit', (code) => say(`proxy exited (${code})`));
  say(`proxy up on 127.0.0.1:${PORT}, ${mergedRules(EXTRA.join(',')).length} isp rules`);
  say(`add your own hosts with: lan-direct hosts add <host>  (${USER_HOSTS})`);
}

say(`lan-direct ${VERSION} on ${process.platform}, node ${process.versions.node}`);

let mcpArgs;
try {
  EXTRA.filter((r) => r.startsWith('@')).forEach(toRule);   // an unknown country fails here
  mcpArgs = playwrightArgs({ rest, version: own['playwright-version'], proxyPort: PORT });
} catch (e) {
  say(`FAILED: ${e.message}`);
  process.exit(2);
}

// Started before the proxy is ready, on purpose. Detection and npx each take many seconds, and
// one after the other they overran the 30s an MCP client waits for a server. Nothing can leak
// in between: Playwright opens the browser on the first tool call, and until the proxy listens
// its connections are refused rather than sent over the tunnel.
//
// A shell on Windows - Node refuses to spawn npx.cmd directly (EINVAL) since the
// .cmd-execution hardening in 18.20/20.12. One quoted string rather than an args array,
// because a shell joins an array unquoted and a path with a space would split.
say(`starting ${mcpArgs[1]}`);
const mcp = process.platform === 'win32'
  ? spawn(['npx', ...mcpArgs].map(cmdQuote).join(' '), { stdio: 'inherit', shell: true })
  : spawn('npx', mcpArgs, { stdio: 'inherit' });
mcp.on('error', (e) => {
  say(`could not start @playwright/mcp: ${e.message}`);
  shutdown(1);
});

function shutdown(code = 0) {
  if (proxy && !proxy.killed) proxy.kill();
  process.exit(code);
}
mcp.on('exit', (code) => shutdown(code ?? 0));
process.on('SIGINT', () => shutdown());
process.on('SIGTERM', () => shutdown());

try {
  await ensureProxy();
} catch (e) {
  say(`FAILED: ${e.message.trim()}`);
  say('the browser would silently load nothing, so refusing to start');
  mcp.removeAllListeners('exit');
  // On Windows the child is the shell, and killing it alone would orphan npx and Playwright.
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/T', '/F', '/PID', String(mcp.pid)], { stdio: 'ignore' });
  } else {
    mcp.kill();
  }
  shutdown(1);
}
