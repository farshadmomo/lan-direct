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

test('every printed `claude mcp add` quotes the -- separator', async () => {
  // On Windows `claude` is claude.ps1 and PowerShell's binder strips a bare `--`, so the CLI
  // reads the next flag as its own and dies with "unknown option '-y'". Quoting survives
  // PowerShell and is a no-op in bash. We shipped the unquoted form in 1.0.0; this pins it.
  const files = [
    'bin/lan-direct.mjs',
    'README.md',
    'SKILL.md',
    'scripts/lan-browser.mjs',
    'scripts/install.ps1',
  ];
  const offenders = [];
  for (const rel of files) {
    const lines = fs.readFileSync(path.join(ROOT, rel), 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      if (!line.includes('mcp add')) return;
      // A separator that is not wrapped in quotes, in either quoting style.
      if (/\s--(\s|$)/.test(line) && !/["'`]--["'`]/.test(line)) {
        offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
      }
    });
  }
  assert.deepEqual(offenders, [], `unquoted -- separator:\n${offenders.join('\n')}`);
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
