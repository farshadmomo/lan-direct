/**
 * The --import preload. Its whole job is invisible - it patches net/tls so sockets carry a
 * source address - so the only honest test is to run a real child process under it.
 *
 * LAN_BIND is set to 192.0.2.1 (TEST-NET-1, never assigned to a real interface). Binding to
 * an address this machine does not own fails immediately, which is what proves the patch ran.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, freePort, runNode } from './_helpers.mjs';

const PRELOAD = pathToFileURL(path.join(ROOT, 'scripts', 'lan-bind.mjs')).href;
const UNOWNED = '192.0.2.1';

let tmp;
let server;
let serverPort;

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-bind-'));
  // The probe children destroy their socket the moment they have an answer, so the server
  // side sees ECONNRESET. Swallow it, or it surfaces as an unhandled error after the test.
  server = net.createServer((s) => {
    s.on('error', () => {});
    s.end('ok');
  });
  serverPort = await freePort();
  await new Promise((r) => server.listen(serverPort, '127.0.0.1', r));
  // unref so a listening server can never be what keeps this file's process alive; after()
  // still closes it.
  server.unref();
});

after(() => {
  server?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Write a probe script that connects somewhere and prints OK / ERR:<code> / TIMEOUT. */
function probe(name, host, port) {
  const file = path.join(tmp, `${name}.mjs`);
  fs.writeFileSync(file, `
import net from 'node:net';
const s = net.connect({ host: ${JSON.stringify(host)}, port: ${port} });
const done = (msg) => { console.log(msg); s.destroy(); process.exit(0); };
s.setTimeout(3000, () => done('TIMEOUT'));
s.on('connect', () => done('OK'));
s.on('error', (e) => done('ERR:' + e.code));
`);
  return file;
}

test('loopback destinations are left unbound', async () => {
  // Without the guard this binds 192.0.2.1 and dies with EADDRNOTAVAIL, taking every local
  // Postgres/Redis/dev-server connection with it.
  const { stdout } = await runNode(
    ['--import', PRELOAD, probe('loop', '127.0.0.1', serverPort)],
    { LAN_BIND: UNOWNED },
  );
  assert.equal(stdout.trim(), 'OK');
});

test('non-loopback destinations really are bound', async () => {
  // Proof the patch is active: an unowned source address cannot be bound, so this fails at
  // once rather than timing out the way an unbound connection to TEST-NET would.
  const { stdout } = await runNode(
    ['--import', PRELOAD, probe('remote', '192.0.2.2', 80)],
    { LAN_BIND: UNOWNED },
  );
  assert.match(stdout.trim(), /^ERR:(EADDRNOTAVAIL|EINVAL|EACCES|ENETUNREACH)$/);
});

test('the same connection is untouched without the preload', async () => {
  // Control: proves the previous result came from the preload and not from the address itself.
  const { stdout } = await runNode([probe('control', '127.0.0.1', serverPort)]);
  assert.equal(stdout.trim(), 'OK');
});

test('a missing LAN_BIND refuses rather than silently doing nothing', async () => {
  const { code, stderr } = await runNode(['--import', PRELOAD, probe('nobind', '127.0.0.1', serverPort)], {
    LAN_BIND: '',
  });
  assert.notEqual(code, 0);
  assert.match(stderr, /LAN_BIND is not set/);
});

test('a malformed LAN_BIND is rejected', async () => {
  const { code, stderr } = await runNode(['--import', PRELOAD, probe('badbind', '127.0.0.1', serverPort)], {
    LAN_BIND: 'not-an-ip',
  });
  assert.notEqual(code, 0);
  assert.match(stderr, /not an IPv4 address/);
});

test('a malformed LAN_DNS is rejected', async () => {
  const { code, stderr } = await runNode(['--import', PRELOAD, probe('baddns', '127.0.0.1', serverPort)], {
    LAN_BIND: UNOWNED, LAN_DNS: 'nope',
  });
  assert.notEqual(code, 0);
  assert.match(stderr, /LAN_DNS="nope" is not an IPv4/);
});
