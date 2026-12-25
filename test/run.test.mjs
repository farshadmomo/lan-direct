/** `run`, surviving a network change, and the proxy features they lean on. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ROOT, freePort, waitForPort } from './_helpers.mjs';
import { parseRun, runEnv } from '../scripts/lan-run.mjs';
import { followAdapter, watchLan } from '../scripts/lan-watch.mjs';
import { parseRequest } from '../scripts/lan-socks.mjs';

const INFO = { lanIp: '192.168.1.20', lanDns: '192.168.1.1', subnet: '192.168.1.0/24', fakeIpDns: false };

test('run works with or without the separator PowerShell strips', () => {
  assert.deepEqual(parseRun(['--', 'npm', 'run', 'dev']).command, ['npm', 'run', 'dev']);
  assert.deepEqual(parseRun(['npm', 'test', '--', '--x']).command, ['npm', 'test', '--', '--x']);
  assert.deepEqual(parseRun(['--verbose', 'a']), { verbose: true, command: ['a'] });
  assert.throws(() => parseRun([]), /no command/);
  assert.throws(() => parseRun(['--nope', 'a']), /unknown option/);
});

test('runEnv keeps existing NODE_OPTIONS and replaces an existing proxy', () => {
  const env = runEnv(INFO, 5000, { NODE_OPTIONS: '--no-warnings', https_proxy: 'http://old', KEEP: '1' }, true);
  assert.match(env.NODE_OPTIONS, /^--no-warnings --import file:\/\/\/.*lan-bind\.mjs$/);
  assert.equal(env.HTTPS_PROXY, 'http://127.0.0.1:5000');
  assert.equal(env.https_proxy, undefined);
  assert.equal(env.KEEP, '1');
  assert.equal(env.LAN_DNS, undefined);
  const unix = runEnv({ ...INFO, fakeIpDns: true }, 5000, {}, false);
  assert.equal(unix.http_proxy, 'http://127.0.0.1:5000');
  assert.equal(unix.LAN_DNS, '192.168.1.1');
});

test('the watcher rebinds only to a verified address, once', async () => {
  let now = [{ name: 'Wi-Fi', ip: '10.0.0.5' }];
  let info = { lanIp: '10.9.9.9', lanEgress: '1.1.1.1', bypassWorks: false, tunnelActive: true };
  let detects = 0;
  const changes = [];
  const w = watchLan({
    ip: '10.0.0.5', interval: 1e6, ips: () => now,
    detect: async () => (detects++, info), onChange: (i) => changes.push(i.lanIp),
  });
  await w.tick();
  assert.equal(detects, 0, 'no detection while the address is present');
  now = [{ name: 'Wi-Fi', ip: '10.9.9.9' }];
  await w.tick();
  assert.deepEqual(changes, [], 'an unverified bypass is not adopted');
  info = { ...info, bypassWorks: true };
  await w.tick();
  await w.tick();
  assert.deepEqual(changes, ['10.9.9.9']);
  w.stop();
});

test('the preload follows its adapter and nothing else', () => {
  let now = [{ name: 'Wi-Fi', ip: '10.0.0.5' }, { name: 'tun', ip: '172.16.0.1' }];
  const source = followAdapter('10.0.0.5', { ips: () => now, ttl: -1 });
  assert.equal(source(), '10.0.0.5');
  now = [{ name: 'tun', ip: '172.16.0.1' }];
  assert.equal(source(), '10.0.0.5', 'never falls over to the tunnel');
  now = [{ name: 'Wi-Fi', ip: '10.0.0.9' }];
  assert.equal(source(), '10.0.0.9');
  assert.equal(followAdapter('192.0.2.1', { ips: () => now, ttl: -1 })(), '192.0.2.1');
});

test('SOCKS5 requests parse for each address type and wait for missing bytes', () => {
  const name = Buffer.from([5, 1, 0, 3, 4, ...Buffer.from('a.ir'), 0, 80]);
  assert.deepEqual(parseRequest(name), { host: 'a.ir', port: 80, size: 11 });
  assert.equal(parseRequest(name.subarray(0, 9)), null);
  assert.equal(parseRequest(Buffer.from([5, 1, 0, 1, 127, 0, 0, 1, 1, 187])).host, '127.0.0.1');
  assert.equal(parseRequest(Buffer.from([5, 1, 0, 4, ...Array(15).fill(0), 1, 0, 80])).host, '0:0:0:0:0:0:0:1');
  assert.equal(parseRequest(Buffer.from([5, 2, 0, 1, 1, 1, 1, 1, 0, 1])).bad, 7);
});

// --- a real proxy, with a throwaway home directory -----------------------------------------
let home, proxy, port, echo, log = '';

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-home-'));
  echo = net.createServer((s) => s.on('error', () => {}).pipe(s));
  await new Promise((r) => echo.listen(0, '127.0.0.1', r));
  port = await freePort();
  proxy = spawn(process.execPath, [
    path.join(ROOT, 'scripts', 'lan-proxy.mjs'), '--bind', '127.0.0.1', '--port', String(port), '--split', '--exit-with-parent',
  ], { env: { ...process.env, HOME: home, USERPROFILE: home } });
  proxy.stdout.on('data', (d) => (log += d));
  proxy.stderr.on('data', (d) => (log += d));
  await waitForPort(port);
});
after(() => {
  proxy.kill();
  echo.close();
  fs.rmSync(home, { recursive: true, force: true });
});

const until = async (check, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (check()) return true;
  return false;
};

test('SOCKS5 carries raw bytes, even one byte at a time', async () => {
  const s = net.connect(port, '127.0.0.1');
  let got = Buffer.alloc(0);
  s.on('data', (d) => (got = Buffer.concat([got, d])));
  s.setNoDelay(true);
  const p = echo.address().port;
  for (const byte of [5, 1, 0, 5, 1, 0, 1, 127, 0, 0, 1, p >> 8, p & 255]) {
    s.write(Buffer.from([byte]));
    await new Promise((r) => setTimeout(r, 3));
  }
  assert.ok(await until(() => got.length >= 12), 'greeting and reply arrived');
  assert.deepEqual([...got.subarray(0, 4)], [5, 0, 5, 0]);
  s.write('hello');
  assert.ok(await until(() => got.subarray(12).toString() === 'hello'));
  s.destroy();
});

test('SOCKS5 reports a refused connection instead of hanging', async () => {
  const dead = await freePort();
  const s = net.connect(port, '127.0.0.1');
  let got = Buffer.alloc(0);
  s.on('data', (d) => (got = Buffer.concat([got, d])));
  s.write(Buffer.from([5, 1, 0, 5, 1, 0, 1, 127, 0, 0, 1, dead >> 8, dead & 255]));
  await new Promise((r) => s.on('close', r));
  assert.equal(got[3], 5);
});

test('a running proxy picks up host list edits', async () => {
  fs.writeFileSync(path.join(home, '.lan-direct-hosts'), 'example.org\n@tr\n');
  assert.ok(await until(() => /host rules reloaded/.test(log)), log);
});

test('the proxy stops when its launcher goes away', async () => {
  const gone = new Promise((r) => proxy.on('exit', r));
  proxy.stdin.end();
  assert.equal(await gone, 0);
});
