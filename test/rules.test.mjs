/** Rule parsing, including the shipped lan-hosts.txt itself. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseRules, readRules } from '../scripts/lan-route.mjs';
import { ROOT } from './_helpers.mjs';

test('parseRules trims, lowercases and drops empties', () => {
  assert.deepEqual(parseRules(' A , b,,  C.COM  ,'), ['a', 'b', 'c.com']);
  assert.deepEqual(parseRules(''), []);
  assert.deepEqual(parseRules(undefined), []);
  assert.deepEqual(parseRules(null), []);
});

test('readRules strips comments and blank lines', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lan-')), 'hosts.txt');
  fs.writeFileSync(f, [
    '# a comment',
    '',
    'Example.COM',
    '  spaced.com  ',
    'trailing.com # inline comment',
    '   ',
  ].join('\n'));
  assert.deepEqual(readRules(f), ['example.com', 'spaced.com', 'trailing.com']);
  fs.rmSync(path.dirname(f), { recursive: true, force: true });
});

test('readRules handles CRLF files', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lan-')), 'hosts.txt');
  fs.writeFileSync(f, 'a.com\r\nb.com\r\n');
  assert.deepEqual(readRules(f), ['a.com', 'b.com']);
  fs.rmSync(path.dirname(f), { recursive: true, force: true });
});

test('a missing rules file is not an error', () => {
  // The user file usually does not exist; that must not stop the browser starting.
  assert.deepEqual(readRules(path.join(os.tmpdir(), 'definitely-not-here-' + Date.now())), []);
});

test('the shipped lan-hosts.txt is well formed', () => {
  const rules = readRules(path.join(ROOT, 'lan-hosts.txt'));
  assert.ok(rules.length > 20, `expected a populated list, got ${rules.length}`);
  for (const r of rules) {
    assert.equal(r, r.toLowerCase(), `${r} must be lowercase`);
    assert.ok(!r.includes('#'), `${r} still contains a comment marker`);
    assert.ok(!/\s/.test(r), `${r} must not contain whitespace`);
    assert.ok(!/^https?:/.test(r), `${r} is a URL, not a host rule`);
    assert.ok(!r.includes('/'), `${r} must be a bare host, not a path`);
  }
});
