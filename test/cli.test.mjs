/** The CLI surface - the part users and MCP configs actually type. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, runNode } from './_helpers.mjs';

const CLI = path.join(ROOT, 'bin', 'lan-direct.mjs');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

test('--version matches package.json', async () => {
  const { code, stdout } = await runNode([CLI, '--version']);
  assert.equal(code, 0);
  assert.equal(stdout.trim(), pkg.version);
});

test('bare invocation prints help and succeeds', async () => {
  const { code, stdout } = await runNode([CLI]);
  assert.equal(code, 0);
  assert.match(stdout, /lan-direct route/);
});

test('an unknown command fails loudly', async () => {
  const { code, stderr } = await runNode([CLI, 'frobnicate']);
  assert.equal(code, 2);
  assert.match(stderr, /unknown command/);
});

test('route reports every host it was given', async () => {
  // Regression: a missing --lan-hosts made the filter index i+1 === 0 and ate the first host.
  const { code, stdout } = await runNode([CLI, 'route', 'hoosha.com', 'youtube.com']);
  assert.equal(code, 0);
  assert.match(stdout, /hoosha\.com\s+lan/);
  assert.match(stdout, /youtube\.com\s+vpn/);
});

test('route still works when --lan-hosts is present', async () => {
  const { code, stdout } = await runNode([
    CLI, 'route', 'example.com', 'youtube.com', '--lan-hosts', 'example.com',
  ]);
  assert.equal(code, 0);
  assert.match(stdout, /example\.com\s+lan/);
  assert.match(stdout, /youtube\.com\s+vpn/);
  assert.ok(!/^\s*example\.com\s+lan.*\n.*example\.com/m.test(stdout), 'host listed once');
});

test('route with no hosts explains itself', async () => {
  const { code, stderr } = await runNode([CLI, 'route']);
  assert.equal(code, 2);
  assert.match(stderr, /usage: lan-direct route/);
});

test('the proxy refuses to start without a bind address', async () => {
  const { code, stderr } = await runNode([path.join(ROOT, 'scripts', 'lan-proxy.mjs')]);
  assert.equal(code, 2);
  assert.match(stderr, /--bind/);
});

test('the proxy rejects a non-IPv4 bind address', async () => {
  const { code } = await runNode([
    path.join(ROOT, 'scripts', 'lan-proxy.mjs'), '--bind', 'not-an-ip',
  ]);
  assert.equal(code, 2);
});
