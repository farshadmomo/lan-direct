/** Host list editing, country lists, and the pure halves of `test` and `doctor`. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './_helpers.mjs';
import { mergedRules, presetNames, readRules, splitRouteOf, toRule, unknownRules } from '../scripts/lan-route.mjs';
import { editHosts } from '../scripts/lan-hosts.mjs';
import { toUrl, verdict } from '../scripts/lan-test.mjs';
import { mcpServers, vpnChecks } from '../scripts/lan-doctor.mjs';

const BASE = ['.ir', 'digikala.com'];
const edit = (text, action, ...rules) => editHosts(text, action, rules, BASE);
const merged = (text) => mergedRules('', { shipped: BASE, user: text.split('\n').map((l) => l.trim()).filter(Boolean) });

test('toRule accepts what people paste and rejects what cannot match', () => {
  assert.equal(toRule('https://API.Example.com/path?q=1'), 'api.example.com');
  assert.equal(toRule('*.example.com'), '.example.com');
  assert.equal(toRule('.ir'), '.ir');
  assert.equal(toRule('пример.рф'), 'xn--e1afmkfd.xn--p1ai');
  assert.equal(toRule('@ru'), '@ru');
  for (const bad of ['', '@zz', '@../lan-hosts', 'a b', '#x', '!x.com']) assert.throws(() => toRule(bad), undefined, bad);
});

test('add keeps comments and line endings, and does not duplicate', () => {
  const { text } = edit('# mine\r\na.com # why\r\n', 'add', 'b.com', 'a.com');
  assert.equal(text, '# mine\r\na.com # why\r\nb.com\r\n');
  assert.equal(edit('a.com', 'add', 'b.com').text, 'a.com\nb.com\n', 'no trailing newline in the file');
});

test('remove deletes own rules and switches off shipped ones, and add undoes it', () => {
  assert.equal(edit('a.com\nb.com\n', 'remove', 'a.com').text, 'b.com\n');
  const off = edit('', 'remove', 'digikala.com').text;
  assert.equal(off, '!digikala.com\n');
  assert.deepEqual(merged(off), ['.ir']);
  assert.equal(edit(off, 'add', 'digikala.com').text, '');
});

test('removing a host that a wider rule covers names that rule', () => {
  const { text, notes } = edit('', 'remove', 'api.digikala.com');
  assert.equal(text, '');
  assert.match(notes[0], /digikala\.com covers it/);
});

test('a country list can be added, trimmed, and the shipped one switched off', () => {
  assert.ok(merged('@ru').includes('vk.com'));
  assert.ok(!merged('@ru\n!vk.com').includes('vk.com'));
  assert.deepEqual(merged('!@ir'), []);
  assert.deepEqual(merged('!@ir\ndigikala.com'), ['digikala.com'], 'a rule written out by hand wins');
});

test('an empty split list leaves everything on the tunnel', () => {
  assert.equal(splitRouteOf('example.com', []), 'vpn');
  assert.equal(splitRouteOf('localhost', []), 'local');
});

test('every country list is well formed', () => {
  assert.deepEqual(presetNames().sort(), ['cn', 'ir', 'ru', 'tr']);
  for (const f of fs.readdirSync(path.join(ROOT, 'presets'))) {
    const rules = readRules(path.join(ROOT, 'presets', f));
    assert.ok(rules.length > 5, f);
    assert.deepEqual(unknownRules(rules), [], f);
    assert.equal(new Set(rules).size, rules.length, `${f} has duplicates`);
  }
});

test('unknownRules flags lines that can never match', () => {
  assert.deepEqual(unknownRules(['a.com', '!.ir', '@ru', 'https://x.com/', '@nope']), ['https://x.com/', '@nope']);
});

test('verdict treats a refusal as worse than an answer', () => {
  const v = (a, b) => verdict({ code: a }, { code: b });
  assert.equal(v(0, 200), 'lan');
  assert.equal(v(403, 200), 'lan');
  assert.equal(v(200, 0), 'vpn');
  assert.equal(v(200, 302), 'either');
  assert.equal(v(0, 0), 'neither');
  assert.equal(v(403, 403), 'neither');
});

test('test only accepts web addresses', () => {
  assert.equal(toUrl('example.com').href, 'https://example.com/');
  assert.throws(() => toUrl('file:///etc/passwd'), /only http/);
});

test('doctor finds our servers and never returns anything but names', () => {
  const claude = {
    mcpServers: {
      split: { command: 'npx', args: ['-y', 'lan-direct', 'browser'], env: { TOKEN: 'secret' } },
      other: { command: 'npx', args: ['something'] },
    },
    projects: { 'D:\\work': { mcpServers: { here: { command: 'node', args: ['x/lan-browser.mjs'] } } } },
  };
  const codex = '[mcp_servers.a]\ncommand = "x"\n[mcp_servers.b]\nargs = ["lan-direct"]\n';
  assert.deepEqual(mcpServers({ claude, codex, cwd: 'D:/work' }), ['split (Claude Code)', 'here (Claude Code)', 'b (Codex)']);
});

test('doctor separates no VPN from a broken bypass', () => {
  const level = (info) => vpnChecks({ lanIp: '1.2.3.4', ...info }).at(-1).level;
  assert.equal(level({ bypassWorks: true }), 'ok');
  assert.equal(level({ bypassWorks: false, tunnelActive: false }), 'warn');
  assert.equal(level({ bypassWorks: false, tunnelActive: true }), 'FAIL');
});
