#!/usr/bin/env node
/**
 * Drives a real headless browser through lan-browser.mjs and a real @playwright/mcp release.
 * This is what notices when a new Playwright drops a flag or stops honouring the proxy.
 *
 *   node ci/playwright-smoke.mjs [playwright-mcp-version] [browser]
 *
 * No VPN needed: a proxy is already listening, so lan-browser reuses it and skips detection,
 * and the page is on loopback. Needs the browser (default chrome) and npm registry access.
 * Lives outside test/ because `node --test` runs everything in there.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { ROOT, freePort, waitForPort } from '../test/_helpers.mjs';

const [version = 'latest', browser = 'chrome'] = process.argv.slice(2);
const script = (name) => path.join(ROOT, 'scripts', name);

const origin = http.createServer((req, res) =>
  res.writeHead(200, { 'content-type': 'text/html' }).end('<title>smoke</title><h1>lan-direct smoke page</h1>'));
await new Promise((r) => origin.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${origin.address().port}/`;

const port = await freePort();
let proxyLog = '';
const proxy = spawn(process.execPath, [script('lan-proxy.mjs'), '--bind', '127.0.0.1', '--port', String(port)]);
proxy.stdout.on('data', (d) => (proxyLog += d));
await waitForPort(port);

// The space is deliberate: it proves forwarded arguments survive the Windows shell.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lan smoke '));
const mcp = spawn(process.execPath, [
  script('lan-browser.mjs'), '--port', String(port), '--playwright-version', version,
  '--headless', '--browser', browser, '--output-dir', tmp,
], { cwd: tmp, stdio: ['pipe', 'pipe', 'inherit'] });

const waiting = new Map();
readline.createInterface({ input: mcp.stdout }).on('line', (line) => {
  const msg = JSON.parse(line);   // anything that is not JSON-RPC on stdout is itself a failure
  waiting.get(msg.id)?.(msg);
});
let id = 0;
const write = (msg) => mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
const call = (method, params) => new Promise((resolve, reject) => {
  const n = ++id;
  waiting.set(n, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
  write({ id: n, method, params });
});

let code = 1;
const finish = () => {
  proxy.kill();
  origin.close();
  origin.closeAllConnections();
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); } catch { /* temp dir */ }
  process.exit(code);
};
const timer = setTimeout(() => { console.error('FAIL: timed out'); mcp.kill(); finish(); }, 120_000);
mcp.on('exit', (c) => { if (code) console.error(`FAIL: the MCP server exited early (${c})`); finish(); });

try {
  const init = await call('initialize', {
    protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '0' },
  });
  write({ method: 'notifications/initialized' });
  const { tools } = await call('tools/list', {});
  assert.ok(tools.some((t) => t.name === 'browser_navigate'), 'browser_navigate is offered');

  const nav = await call('tools/call', { name: 'browser_navigate', arguments: { url } });
  const said = JSON.stringify(nav);
  assert.ok(!nav.isError, said);
  assert.match(said, /smoke/, 'the page loaded');
  assert.ok(proxyLog.includes(new URL(url).host), 'the browser went through the lan-direct proxy');

  await call('tools/call', { name: 'browser_close', arguments: {} });
  console.log(`ok - ${init.serverInfo.name} ${init.serverInfo.version}, ${browser}, ${tools.length} tools`);
  code = 0;
} catch (e) {
  console.error(`FAIL: ${e.message}`);
}
clearTimeout(timer);
mcp.stdin.end();                      // a client hanging up is how the server is told to stop
setTimeout(() => { mcp.kill(); finish(); }, 10_000).unref();
