#!/usr/bin/env node
/**
 * lan-direct proxy — an HTTP/CONNECT proxy whose *outbound* sockets are bound to the
 * physical adapter's IP, so traffic sent through it leaves via the ISP instead of the
 * VPN tunnel.
 *
 * Nothing global changes: the routing table, the system proxy settings and the VPN
 * client are all untouched, so only clients explicitly pointed at this proxy are
 * affected. Every other process — Claude Code included — keeps using the tunnel.
 *
 *   node lan-proxy.mjs --bind 192.168.1.20 [--port 8899] [--dns 192.168.1.1]
 *   node lan-proxy.mjs --bind 192.168.1.20 --self-test   (needs the tunnel up)
 *
 * One port speaks both HTTP proxy and SOCKS5; the first byte tells them apart.
 * If the LAN IP disappears (new Wi-Fi), the proxy finds the new one and rebinds by itself.
 *
 *   --split              route per host by the shared host lists, re-read when they change
 *   --exit-with-parent   stop when stdin closes, so a launcher cannot leave this behind
 *
 * The routing rules live in lan-route.mjs and are covered by `npm test`.
 */
import net from 'node:net';
import http from 'node:http';
import assert from 'node:assert';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import { USER_HOSTS, mergedRules, parseRules, routeOf as routeName, splitRouteOf } from './lan-route.mjs';
import { detectLan } from './lan-connect.mjs';
import { handleSocks, isSocks } from './lan-socks.mjs';
import { watchLan } from './lan-watch.mjs';
import { lanLookup } from './lan-dns.mjs';

const flag = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 || !process.argv[i + 1] ? fallback : process.argv[i + 1];
};

let BIND = flag('bind');
const PORT = Number(flag('port', '8899'));
let DNS_SERVER = flag('dns');
const SPLIT = process.argv.includes('--split');
const SELF_TEST = process.argv.includes('--self-test');

if (!BIND || !net.isIPv4(BIND)) {
  console.error('usage: node lan-proxy.mjs --bind <lan-ipv4> [--port 8899] [--dns <ip>] [--self-test]');
  console.error('       run lan-detect.ps1 (Windows) or lan-detect.sh (Linux/macOS) for the LAN IPv4.');
  process.exit(2);
}

// Pinned to IPv4: localAddress is an IPv4 address, so letting Node race an IPv6
// connection alongside it just yields EINVAL.
const bound = () => ({ localAddress: BIND, lookup: lanLookup(DNS_SERVER), family: 4, autoSelectFamily: false });
let v4 = bound();

// With --split, the shared host lists plus --lan-hosts. Without it, --lan-hosts alone, where
// empty means bind everything except loopback.
const loadRules = () => (SPLIT ? mergedRules(flag('lan-hosts')) : parseRules(flag('lan-hosts')));
let rules = loadRules();
const route = (host) => (SPLIT ? splitRouteOf : routeName)(host, rules);
const useBind = (host) => route(host) === 'lan';
// Padded so the log columns line up: 'local' is five characters.
const routeOf = (host) => route(host).padStart(4).padEnd(5);

const dial = (host, port) =>
  useBind(host) ? net.connect({ host, port, ...v4 }) : net.connect({ host, port });

let boundAgent = new http.Agent({ ...v4, keepAlive: true });
const localAgent = new http.Agent({ keepAlive: true });
const agentFor = (host) => (useBind(host) ? boundAgent : localAgent);

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

function start(port) {
  // Plain HTTP: a proxied request carries an absolute URI.
  const server = http.createServer((req, res) => {
    let url;
    try {
      url = new URL(req.url);
    } catch {
      res.writeHead(400).end('lan-direct: absolute URI required\n');
      return;
    }
    log('HTTP   ', routeOf(url.hostname), url.host);
    const upstream = http.request(
      {
        protocol: 'http:',
        host: url.hostname,
        port: url.port || 80,
        path: url.pathname + url.search,
        method: req.method,
        headers: req.headers,
        agent: agentFor(url.hostname),
      },
      (up) => {
        res.writeHead(up.statusCode, up.headers);
        up.pipe(res);
      },
    );
    upstream.on('error', (e) => {
      log('HTTP   x', url.host, e.code ?? e.message);
      if (!res.headersSent) res.writeHead(502);
      res.end(`lan-direct: ${e.message}\n`);
    });
    req.pipe(upstream);
  });

  // HTTPS tunnels through CONNECT — the path that actually carries the app's API calls.
  server.on('connect', (req, client, head) => {
    const cut = req.url.lastIndexOf(':');
    const hasPort = cut > 0 && /^\d+$/.test(req.url.slice(cut + 1));
    const host = (hasPort ? req.url.slice(0, cut) : req.url).replace(/^\[|\]$/g, '');
    const port = hasPort ? Number(req.url.slice(cut + 1)) : 443;
    log('CONNECT', routeOf(host), `${host}:${port}`);

    const upstream = dial(host, port);
    upstream.on('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head?.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on('error', (e) => {
      log('CONNECTx', `${host}:${port}`, e.code ?? e.message);
      client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    });
    client.on('error', () => upstream.destroy());
  });

  // SOCKS5 greets with 0x05, which no HTTP method starts with. Everything else is handed to the
  // HTTP server with the peeked bytes put back.
  const front = net.createServer((client) => {
    client.on('error', () => client.destroy());
    client.once('data', (chunk) => {
      if (isSocks(chunk)) {
        handleSocks(client, chunk, { dial, log: (tag, host, rest) => log(tag, routeOf(host), rest) });
        return;
      }
      client.pause();
      client.unshift(chunk);
      server.emit('connection', client);
      client.resume();
    });
  });

  // A bare EADDRINUSE stack trace is useless to whoever launched this in the background.
  front.on('error', (e) => {
    if (e.code === 'EADDRINUSE') {
      console.error(`lan-direct: 127.0.0.1:${port} is already in use - a proxy instance is probably`);
      console.error('            already running. Reuse it, or pass --port <other>.');
    } else {
      console.error(`lan-direct: ${e.code ?? ''} ${e.message}`.trim());
    }
    process.exit(1);
  });

  // 127.0.0.1 only. Listening wider would publish an open proxy onto the LAN.
  return front.listen(port, '127.0.0.1');
}

const run = promisify(execFile);
// More than one, because an ISP can filter any single echo service. Same list as lan-detect.
const PROBES = ['https://api.ipify.org', 'https://ipv4.icanhazip.com', 'https://checkip.amazonaws.com'];
const egress = async (extra) => {
  for (const url of PROBES) {
    try {
      const ip = (await run('curl', ['-s', '--max-time', '10', ...extra, url])).stdout.trim();
      if (net.isIPv4(ip)) return ip;
    } catch { /* filtered or down - try the next one */ }
  }
  return '';
};

if (SELF_TEST) {
  // The one check: traffic through the proxy must come out of a different public IP
  // than traffic that goes straight out. Run it with the tunnel UP.
  const server = start(0);
  server.on('listening', async () => {
    const port = server.address().port;
    let direct, viaProxy;
    try {
      // Sequential and async on purpose: a sync probe would block the event loop and
      // deadlock against our own server.
      direct = await egress([]);
      viaProxy = await egress(['-x', `http://127.0.0.1:${port}`]);
    } catch (e) {
      console.error(`self-test: probe failed — ${e.message}`);
      server.close();
      process.exit(1);
    }
    console.log(`direct egress : ${direct || '(none)'}`);
    console.log(`proxy  egress : ${viaProxy || '(none)'}`);
    try {
      assert.ok(direct && viaProxy, 'both probes must return an IP');
      assert.notStrictEqual(
        viaProxy,
        direct,
        'proxy egress equals direct egress — outbound binding is NOT escaping the tunnel (or no tunnel is up)',
      );
    } catch (e) {
      console.error(`FAIL: ${e.message}`);
      server.close();
      process.exit(1);
    }
    console.log('ok — proxy egress differs from direct egress');
    server.close();
  });
} else {
  if (SPLIT) {
    fs.watchFile(USER_HOSTS, { interval: 1000, persistent: false }, () => {
      rules = loadRules();
      log(`host rules reloaded, ${rules.length} in effect`);
    });
  }
  watchLan({
    ip: BIND,
    detect: detectLan,
    onLost: (ip) => log(`${ip} is gone from this machine, looking for the new LAN IP`),
    onChange: (info) => {
      BIND = info.lanIp;
      if (info.fakeIpDns) DNS_SERVER = info.lanDns ?? DNS_SERVER;
      v4 = bound();
      boundAgent.destroy();
      boundAgent = new http.Agent({ ...v4, keepAlive: true });
      log(`rebound to ${BIND} (${info.adapter})`);
    },
  });
  if (process.argv.includes('--exit-with-parent')) {
    process.stdin.on('end', () => process.exit(0)).on('error', () => process.exit(0)).resume();
  }
  start(PORT).on('listening', () =>
    log(`lan-direct proxy on http://127.0.0.1:${PORT} -> bound to ${BIND}${DNS_SERVER ? ` (dns ${DNS_SERVER})` : ''}`),
  );
}
