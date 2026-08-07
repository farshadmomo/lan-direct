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

/**
 * One rule per line, # comments and blank lines ignored - the lan-hosts.txt form.
 * A missing file is normal (the user file usually doesn't exist) and yields no rules.
 */
export const readRules = (file) => {
  try {
    return fs.readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.replace(/#.*$/, '').trim().toLowerCase())
      .filter(Boolean);
  } catch {
    return [];
  }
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
