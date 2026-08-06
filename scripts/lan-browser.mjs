#!/usr/bin/env node
/**
 * lan-browser - a Playwright MCP server that manages its own proxy.
 *
 * Register THIS as the MCP command instead of @playwright/mcp directly, and the browser can
 * never start without lan-proxy.mjs behind it:
 *
 *   claude mcp add browser --scope user -- \
 *     node <skill-dir>/scripts/lan-browser.mjs --lan-hosts .ir,hoosha.com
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
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const run = promisify(execFile);
const say = (...a) => console.error('[lan-browser]', ...a);

const flag = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 || !process.argv[i + 1] ? fallback : process.argv[i + 1];
};

const PORT = Number(flag('port', '8899'));
const LAN_HOSTS = flag('lan-hosts', '');

const listening = (port) =>
  new Promise((res) => {
    const s = net.connect({ port, host: '127.0.0.1' });
    s.on('connect', () => (s.destroy(), res(true)));
    s.on('error', () => res(false));
    setTimeout(() => (s.destroy(), res(false)), 1500);
  });

async function detectLanIp() {
  const script = path.join(HERE, 'lan-detect.ps1');
  const { stdout } = await run('powershell', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script,
  ]);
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
      say(`proxy up on 127.0.0.1:${PORT}${LAN_HOSTS ? ` (lan-hosts: ${LAN_HOSTS})` : ''}`);
      return;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`proxy did not come up on ${PORT} within 4s`);
}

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
