/** `lan-direct connect` and the browser-free MCP server. Detection itself needs a live network. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ROOT, runNode } from './_helpers.mjs';
import { STACKS, recipes, connectText } from '../scripts/lan-connect.mjs';

const INFO = {
  adapter: 'Wi-Fi', lanIp: '192.168.1.20', lanDns: '192.168.1.1', subnet: '192.168.1.0/24',
  tunnelActive: true, directEgress: '203.0.113.7', lanEgress: '198.51.100.42',
  fakeIpDns: false, bypassWorks: true, reason: null,
};
const run = (info, id, shell = 'bash') => recipes(info, shell).find((r) => r.id === id).run;

test('there is one recipe per advertised stack', () => {
  assert.deepEqual(recipes(INFO, 'bash').map((r) => r.id), STACKS);
});

test('commands carry the detected IP and the right shell syntax', () => {
  assert.match(run(INFO, 'node'), /^LAN_BIND="192\.168\.1\.20" \\\nNODE_OPTIONS="--import file:\/\/\//);
  assert.match(run(INFO, 'node', 'powershell'), /^\$env:LAN_BIND = "192\.168\.1\.20"\n/);
  assert.match(run(INFO, 'curl', 'powershell'), /^curl\.exe --interface 192\.168\.1\.20/);
  assert.ok(!run(INFO, 'proxy').includes('--dns'));
});

test('under fake-IP DNS no recipe resolves through the tunnel', () => {
  const fake = { ...INFO, fakeIpDns: true };
  assert.match(run(fake, 'node'), /LAN_DNS="192\.168\.1\.1"/);
  assert.match(run(fake, 'proxy'), /--dns 192\.168\.1\.1/);
  assert.match(run(fake, 'curl'), /-x http:\/\/127\.0\.0\.1:8899/);
  assert.match(run(fake, 'npm'), /--https-proxy=/);
});

test('a broken bypass yields the reason and no commands', () => {
  const t = connectText({ ...INFO, bypassWorks: false, reason: 'kill-switch' });
  assert.match(t, /NOT AVAILABLE: kill-switch/);
  assert.match(t, /Do not continue/);
  assert.ok(!t.includes('LAN_BIND'));
});

test('no VPN at all says to just run the app', () => {
  const t = connectText({ ...INFO, bypassWorks: false, tunnelActive: false, reason: 'No VPN' });
  assert.match(t, /run the app normally/);
});

test('a stack filter returns only that recipe', () => {
  const t = connectText(INFO, { stack: 'ssh', shell: 'bash' });
  assert.match(t, /## ssh/);
  assert.ok(!t.includes('## node'));
});

test('connect rejects bad arguments before probing anything', async () => {
  const cli = path.join(ROOT, 'bin', 'lan-direct.mjs');
  for (const args of [['cobol'], ['--shell', 'fish'], ['--shell']]) {
    const { code, stderr } = await runNode([cli, 'connect', ...args]);
    assert.equal(code, 2, args.join(' '));
    assert.match(stderr, /usage: lan-direct connect/);
  }
});

test('the MCP server speaks JSON-RPC and exits when the client hangs up', async () => {
  const child = spawn(process.execPath, [path.join(ROOT, 'bin', 'lan-direct.mjs'), 'mcp']);
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  const lines = [
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list' },
    { id: 3, method: 'tools/call', params: { name: 'lan_route', arguments: { hosts: ['x.ir', 'youtube.com'] } } },
    { id: 4, method: 'tools/call', params: { name: 'nope' } },
    { id: 5, method: 'tools/call', params: { name: 'lan_connect', arguments: { stack: 'cobol' } } },
    { id: 6, method: 'initialize', params: { protocolVersion: '1999-01-01' } },
  ].map((m) => JSON.stringify({ jsonrpc: '2.0', ...m }));
  child.stdin.end(`${lines.join('\n')}\nnot json\n`);
  const code = await new Promise((r) => child.on('close', r));

  assert.equal(code, 0);
  const replies = out.trim().split('\n').map((l) => JSON.parse(l));
  const by = (id) => replies.find((r) => r.id === id);
  assert.equal(replies.length, 7, 'the notification gets no reply');
  assert.equal(by(1).result.protocolVersion, '2025-06-18');
  assert.deepEqual(by(2).result.tools.map((t) => t.name), ['lan_connect', 'lan_route', 'lan_test']);
  assert.match(by(3).result.content[0].text, /x\.ir: lan\nyoutube\.com: vpn/);
  assert.equal(by(4).error.code, -32602);
  assert.equal(by(5).result.isError, true);
  assert.notEqual(by(6).result.protocolVersion, '1999-01-01');
  assert.equal(by(null).error.code, -32700);
});
