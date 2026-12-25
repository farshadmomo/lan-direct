/** The @playwright/mcp command line. A mistake here sends the browser out the wrong network. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitArgs, playwrightArgs, cmdQuote } from '../scripts/lan-playwright.mjs';

const build = (argv, env = {}) => {
  const { own, rest } = splitArgs(argv);
  return playwrightArgs({ rest, version: own['playwright-version'], proxyPort: 8900, env });
};

test('defaults to the latest Playwright MCP, proxied and isolated', () => {
  assert.deepEqual(build([]), [
    '-y', '@playwright/mcp@latest', '--proxy-server=http://127.0.0.1:8900', '--isolated',
  ]);
});

test('own flags are consumed, in both forms, and the rest is forwarded in order', () => {
  const { own, rest } = splitArgs([
    '--port', '9000', '--headless', '--lan-hosts=.ir,a.com', '--browser', 'firefox', '--some-future-flag=1',
  ]);
  assert.deepEqual(own, { port: '9000', 'lan-hosts': '.ir,a.com' });
  assert.deepEqual(rest, ['--headless', '--browser', 'firefox', '--some-future-flag=1']);
});

test('the Playwright version can be pinned, but only to a version or tag', () => {
  assert.ok(build(['--playwright-version', '0.0.88']).includes('@playwright/mcp@0.0.88'));
  assert.throws(() => build(['--playwright-version', 'latest & calc']), /not a version/);
});

test('a persistent profile turns --isolated off, and it is never doubled', () => {
  assert.ok(!build(['--user-data-dir', 'C:/p']).includes('--isolated'));
  assert.equal(build(['--isolated']).filter((a) => a === '--isolated').length, 1);
});

test('anything that would bypass the proxy is refused', () => {
  for (const f of ['--proxy-server=http://x', '--cdp-endpoint', '--endpoint=x', '--extension']) {
    assert.throws(() => build([f]), /around the lan-direct proxy/, f);
  }
  assert.throws(() => build([], { PLAYWRIGHT_MCP_CDP_ENDPOINT: 'http://x' }), /CDP_ENDPOINT is set/);
  assert.doesNotThrow(() => build([], { PLAYWRIGHT_MCP_EXTENSION: 'false' }));
});

test('cmdQuote quotes only what cmd.exe would split or interpret', () => {
  assert.equal(cmdQuote('--proxy-server=http://127.0.0.1:8900'), '--proxy-server=http://127.0.0.1:8900');
  assert.equal(cmdQuote('C:\\my dir'), '"C:\\my dir"');
  assert.equal(cmdQuote('a&b'), '"a&b"');
});
