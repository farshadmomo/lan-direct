/**
 * lan-direct preload - binds every outbound socket in this Node process to the physical
 * adapter's IP, so the process egresses via the ISP instead of the VPN tunnel.
 *
 *   LAN_BIND=192.168.1.20 node --import ./lan-bind.mjs app.js
 *   LAN_BIND=192.168.1.20 NODE_OPTIONS="--import file:///abs/path/lan-bind.mjs" npm run dev
 *
 * Under fake-IP DNS (lan-detect says fakeIpDns: true) also set LAN_DNS=<lanDns>, or bound
 * sockets dial placeholder addresses that only exist inside the tunnel.
 *
 * Why this exists: Node's native fetch runs on the built-in undici, which ignores
 * HTTP_PROXY on Node <= 23 (NODE_USE_ENV_PROXY is Node >= 24) and accepts no https.Agent.
 * Patching the public net/tls modules reaches it, because the bundled undici opens its
 * sockets through them. That covers native fetch, the openai SDK, axios, node-fetch, got
 * and plain http/https - the whole process, with no dependency and no proxy running.
 *
 * NODE_OPTIONS propagates to child processes, so this also covers dev servers that fork
 * workers (Next.js, Vite).
 *
 * Scope: this process and its children only. Nothing global changes, so Claude's own
 * connection is untouched.
 */
import net from 'node:net';
import tls from 'node:tls';
import { lanLookup } from './lan-dns.mjs';
import { followAdapter } from './lan-watch.mjs';

const LOCAL = process.env.LAN_BIND;
if (!LOCAL) {
  throw new Error(
    'lan-bind: LAN_BIND is not set. Run scripts/lan-detect.ps1 (Windows) or ' +
      'scripts/lan-detect.sh (Linux/macOS) to get the LAN IPv4.',
  );
}
if (!net.isIPv4(LOCAL)) {
  throw new Error(`lan-bind: LAN_BIND="${LOCAL}" is not an IPv4 address.`);
}

// localAddress is IPv4, so don't let Node race an IPv6 connection alongside it.
const BIND = { family: 4, autoSelectFamily: false };
// A long-running dev server outlives a Wi-Fi change, so ask for the address at each connect.
const source = followAdapter(LOCAL);

const DNS_SERVER = process.env.LAN_DNS;
if (DNS_SERVER) {
  if (!net.isIPv4(DNS_SERVER)) throw new Error(`lan-bind: LAN_DNS="${DNS_SERVER}" is not an IPv4 address.`);
  BIND.lookup = lanLookup(DNS_SERVER);
}

/**
 * Never bind when dialling loopback: a socket sourced from the LAN IP cannot reach
 * 127.0.0.1, so a local Redis/Postgres/Mongo/dev-server connection would break outright.
 * LAN destinations are fine - same subnet, same source address.
 */
const isLoopback = (host) =>
  !host || host === 'localhost' || host === '::1' || /^127\./.test(host) || /^0\.0\.0\.0$/.test(host);

for (const mod of [net, tls]) {
  const original = mod.connect;
  mod.connect = function (...args) {
    // net.connect(port[, host][, cb]) -> normalise to the options form.
    if (typeof args[0] === 'number' || (typeof args[0] === 'string' && /^\d+$/.test(args[0]))) {
      const port = Number(args[0]);
      const host = typeof args[1] === 'string' ? args[1] : undefined;
      const cb = typeof args[1] === 'function' ? args[1] : args[2];
      args = cb ? [{ port, host }, cb] : [{ port, host }];
    }
    const opts = args[0];
    // Skip IPC sockets (opts.path) and anything aimed at loopback.
    if (opts && typeof opts === 'object' && !opts.path && !isLoopback(opts.host)) {
      args[0] = { ...opts, ...BIND, localAddress: source() };
    }
    return original.apply(this, args);
  };
}
