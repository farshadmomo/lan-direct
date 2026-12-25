/**
 * lan-direct routing rules - which physical network a connection leaves by.
 *
 * Split out from lan-proxy.mjs so it can be imported and tested directly. This is the only
 * logic in the project whose failure is silent: a wrong answer here produces no error and no
 * log line, just traffic leaving on the wrong network. It is also what users touch when they
 * add hosts of their own.
 *
 * Rules are suffix matches:
 *   hoosha.com   matches hoosha.com and api.hoosha.com, but not evilhoosha.com
 *   .ir          matches ir and anything.ir, but not notir
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const SHIPPED_HOSTS = path.join(ROOT, 'lan-hosts.txt');
export const USER_HOSTS = path.join(os.homedir(), '.lan-direct-hosts');
const PRESETS = path.join(ROOT, 'presets');

/**
 * Never bind when dialling loopback: a socket sourced from the LAN IP cannot reach
 * 127.0.0.1, so a local dev server, Redis, Postgres or Mongo would die with EADDRNOTAVAIL.
 * Browsers normally bypass a proxy for localhost, but that default can be overridden
 * (Chrome's `--proxy-bypass=<-loopback>`), and other clients may route it here regardless.
 */
export const isLoopback = (host) =>
  !host || host === 'localhost' || host === '::1' || host === '0.0.0.0' || /^127\./.test(host);

/** "a, B ,, c" -> ['a', 'b', 'c'] - the --lan-hosts form. */
export const parseRules = (csv) =>
  String(csv ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

/** The rule on one line of a hosts file, or '' for a comment or blank. */
export const lineRule = (line) => line.replace(/#.*$/, '').trim().toLowerCase();

/**
 * One rule per line, # comments and blank lines ignored - the lan-hosts.txt form.
 * A missing file is normal (the user file usually doesn't exist) and yields no rules.
 */
export const readRules = (file) => {
  try {
    return fs.readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .map(lineRule)
      .filter(Boolean);
  } catch {
    return [];
  }
};

/** Country lists: 'ir' is the shipped lan-hosts.txt, the rest live in presets/. */
export const presetNames = () => {
  try {
    return ['ir', ...fs.readdirSync(PRESETS).filter((f) => f.endsWith('.txt')).map((f) => f.slice(0, -4))];
  } catch {
    return ['ir'];
  }
};
const presetRules = (name) =>
  name === 'ir' ? readRules(SHIPPED_HOSTS)
  : presetNames().includes(name) ? readRules(path.join(PRESETS, `${name}.txt`)) : [];

const RULE = /^\.?[a-z0-9_-]+(\.[a-z0-9_-]+)*$/;

/** What a user typed (host, URL, *.host, @country) as a rule. Throws if it is none of those. */
export function toRule(input) {
  const s = String(input).trim().toLowerCase();
  if (s.startsWith('@')) {
    if (presetNames().includes(s.slice(1))) return s;
    throw new Error(`no country list '${s}'. Available: ${presetNames().map((n) => `@${n}`).join(' ')}`);
  }
  const dot = /^(\*?\.)/.exec(s) ? '.' : '';
  let host = s.replace(/^\*?\./, '');
  try {
    host = new URL(/^[a-z]+:\/\//.test(host) ? host : `http://${host}`).hostname;   // also punycodes
  } catch { /* reported below */ }
  const rule = dot + host;
  if (!RULE.test(rule)) throw new Error(`'${input}' is not a host name`);
  return rule;
}

/** Entries of a hosts file that can never match anything, for example a typo or a full URL. */
export const unknownRules = (rules) =>
  rules.filter((r) => {
    const s = r.replace(/^!/, '');
    return s.startsWith('@') ? !presetNames().includes(s.slice(1)) : !RULE.test(s);
  });

/**
 * Shipped rules, the user's ~/.lan-direct-hosts, and ad-hoc extras - what the browser uses.
 * '@ru' pulls in a country list. '!rule' and '!@ir' switch off a shipped or country rule; a
 * rule the user wrote out themselves always wins.
 */
export const mergedRules = (extra, { shipped = readRules(SHIPPED_HOSTS), user = readRules(USER_HOSTS) } = {}) => {
  const lines = [...user, ...parseRules(extra)];
  const expand = (r) => (r === '@ir' ? shipped : r.startsWith('@') ? presetRules(r.slice(1)) : [r]);
  const off = new Set(lines.filter((r) => r.startsWith('!')).flatMap((r) => expand(r.slice(1))));
  const on = lines.filter((r) => !r.startsWith('!'));
  return [...new Set([
    ...[...shipped, ...on.filter((r) => r.startsWith('@')).flatMap(expand)].filter((r) => !off.has(r)),
    ...on.filter((r) => !r.startsWith('@')),
  ])];
};

/** Suffix match on a label boundary, so a rule never matches a longer sibling label. */
export const matchesLan = (host, rules) => {
  const h = String(host).toLowerCase();
  return rules.some((rule) =>
    rule.startsWith('.') ? h === rule.slice(1) || h.endsWith(rule) : h === rule || h.endsWith('.' + rule),
  );
};

/**
 * An empty rule set means bind everything except loopback - the whole-backend mode, and the
 * right one when the point is to make a server look domestic. With rules, only matching hosts
 * are bound and everything else is left for the tunnel.
 *
 * There is deliberately no auto-detection: connecting to a blocked host through the tunnel
 * succeeds at the TCP level and only dies ~860ms later, so a fallback would have to buffer and
 * replay the TLS handshake, and would pay that penalty on every domestic request.
 */
export const useBind = (host, rules) =>
  !isLoopback(host) && (rules.length === 0 || matchesLan(host, rules));

/** 'local' | 'lan' | 'vpn' - what the proxy logs for each connection. */
export const routeOf = (host, rules) =>
  isLoopback(host) ? 'local' : useBind(host, rules) ? 'lan' : 'vpn';

/** The same for the browser, where an empty list means nothing is bound rather than everything. */
export const splitRouteOf = (host, rules) =>
  isLoopback(host) ? 'local' : matchesLan(host, rules) ? 'lan' : 'vpn';
