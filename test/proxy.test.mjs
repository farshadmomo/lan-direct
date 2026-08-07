/**
 * The proxy end to end, over loopback. The source-binding half cannot be exercised on a
 * hosted runner (it needs a second real address and a tunnel to escape), so this covers the
 * plumbing around it: absolute-URI handling, CONNECT tunnelling, and the failure modes.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ROOT, freePort, waitForPort, runNode } from './_helpers.mjs';

const PROXY = path.join(ROOT, 'scripts', 'lan-proxy.mjs');

let proxy;
let proxyPort;
let origin;      // a plain HTTP server to fetch through the proxy
let originPort;
let echo;        // a TCP server to reach via CONNECT
let echoPort;
let proxyLog = '';

before(async () => {
  origin = http.createServer((req, res) => res.writeHead(200).end(`hello ${req.url}`));
  originPort = await freePort();
  await new Promise((r) => origin.listen(originPort, '127.0.0.1', r));
  // unref so a listening server can never be what keeps this file's process alive; after()
  // still closes it. Hygiene, not a workaround - the runner decides when to exit.
  origin.unref();

  echo = net.createServer((s) => {
    s.on('error', () => {});   // the CONNECT test destroys its end mid-stream
    s.pipe(s);
  });
  echoPort = await freePort();
  await new Promise((r) => echo.listen(echoPort, '127.0.0.1', r));
  echo.unref();

  proxyPort = await freePort();
  // Binding to 127.0.0.1 keeps this runnable anywhere: loopback destinations are skipped by
  // the routing rules anyway, so the bind address is never actually used here.
  proxy = spawn(process.execPath, [PROXY, '--bind', '127.0.0.1', '--port', String(proxyPort)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proxy.stdout.on('data', (d) => (proxyLog += d));
  proxy.stderr.on('data', (d) => (proxyLog += d));
  proxy.unref();
  await waitForPort(proxyPort);
});

after(() => {
  proxy?.kill();
  origin?.close();
  echo?.close();
  // Since Node 19 the global agent keeps connections alive by default, so drain the pool
  // rather than leave pooled sockets open behind this file.
  http.globalAgent.destroy();
});

/** A proxied plain-HTTP request carries an absolute URI in the request line. */
const viaProxy = (absoluteUrl) =>
  new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: proxyPort, method: 'GET', path: absoluteUrl, agent: false },
      (res) => {
        let body = '';
        res.on('data', (d) => (body += d));
        res.on('end', () => resolve({ status: res.statusCode, body }));
      },
    );
    req.on('error', reject);
    req.end();
  });

test('forwards a plain HTTP request and returns the response', async () => {
  const { status, body } = await viaProxy(`http://127.0.0.1:${originPort}/hello`);
  assert.equal(status, 200);
  assert.equal(body, 'hello /hello');
});

test('rejects a request without an absolute URI', async () => {
  const { status, body } = await viaProxy('/not-absolute');
  assert.equal(status, 400);
  assert.match(body, /absolute URI required/);
});

test('CONNECT tunnels raw bytes both ways', async () => {
  const socket = await new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: proxyPort, method: 'CONNECT', path: `127.0.0.1:${echoPort}`, agent: false,
    });
    req.on('connect', (res, sock) => {
      assert.equal(res.statusCode, 200);
      resolve(sock);
    });
    req.on('error', reject);
    req.end();
  });

  const reply = await new Promise((resolve) => {
    socket.once('data', (d) => resolve(d.toString()));
    socket.write('ping through the tunnel');
  });
  socket.destroy();
  assert.equal(reply, 'ping through the tunnel');
});

test('CONNECT to a dead port reports a bad gateway rather than hanging', async () => {
  const dead = await freePort();
  const status = await new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: proxyPort, method: 'CONNECT', path: `127.0.0.1:${dead}`, agent: false,
    });
    // A refused upstream ends the client socket with a 502 status line, so no 'connect' fires.
    req.on('connect', (res) => resolve(res.statusCode));
    req.on('error', reject);
    req.on('response', (res) => resolve(res.statusCode));
    req.end();
  });
  assert.equal(status, 502);
});

test('logs the route it chose for every connection', () => {
  // Loopback must read as 'local' - if it ever said 'lan' the bind would break local dev.
  assert.match(proxyLog, /CONNECT\s+local\s+127\.0\.0\.1/);
  assert.match(proxyLog, /HTTP\s+local\s+127\.0\.0\.1/);
});

test('a taken port produces a readable message, not a stack trace', async () => {
  const { code, stderr } = await runNode([PROXY, '--bind', '127.0.0.1', '--port', String(proxyPort)]);
  assert.equal(code, 1);
  assert.match(stderr, /already in use/);
  assert.ok(!stderr.includes('at Server.'), 'should not dump a stack trace');
});
