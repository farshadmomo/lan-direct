/**
 * Builds the @playwright/mcp command line. Split out from lan-browser.mjs so it can be tested
 * without a tunnel.
 *
 * lan-direct's own flags are consumed and everything else is forwarded untouched, so options
 * Playwright adds later work without a change here.
 */
const OWN = ['port', 'lan-hosts', 'preset', 'playwright-version'];

// Each of these makes Playwright use a browser or proxy that is not ours. The page would load
// over the wrong network with no error, so refuse instead.
const CONFLICTS = ['proxy-server', 'cdp-endpoint', 'endpoint', 'extension'];
const CONFLICT_ENV = CONFLICTS.map((n) => `PLAYWRIGHT_MCP_${n.toUpperCase().replace(/-/g, '_')}`);

/** Splits argv into lan-direct's own options and the arguments meant for Playwright. */
export function splitArgs(argv) {
  const own = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const m = /^--([^=]+)(?:=(.*))?$/.exec(argv[i]);
    if (!m || !OWN.includes(m[1])) rest.push(argv[i]);
    else own[m[1]] = m[2] ?? argv[++i];
  }
  return { own, rest };
}

/** The full npx argument list, or a throw if the flags would route around the proxy. */
export function playwrightArgs({ rest, version = 'latest', proxyPort, env = process.env }) {
  const has = (name) => rest.some((a) => a === `--${name}` || a.startsWith(`--${name}=`));

  const bad = CONFLICTS.find(has);
  if (bad) throw new Error(`--${bad} would route the browser around the lan-direct proxy`);
  const badEnv = CONFLICT_ENV.find((n) => env[n] && env[n] !== 'false' && env[n] !== '0');
  if (badEnv) throw new Error(`${badEnv} is set and would route the browser around the lan-direct proxy`);
  if (!/^[\w.-]+$/.test(version)) throw new Error(`--playwright-version "${version}" is not a version or tag`);

  const args = ['-y', `@playwright/mcp@${version}`, `--proxy-server=http://127.0.0.1:${proxyPort}`];
  // In-memory profile by default. A named profile directory is a request for the opposite.
  if (!has('isolated') && !has('user-data-dir')) args.push('--isolated');
  return [...args, ...rest];
}

/** Quote one argument for cmd.exe, which is what runs npx.cmd on Windows. */
export const cmdQuote = (arg) => (/^[\w@.:/\\=,+-]+$/.test(arg) ? arg : `"${arg.replace(/"/g, '""')}"`);
