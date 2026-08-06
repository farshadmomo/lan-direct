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
 *   node lan-proxy.mjs --bind 192.168.1.20 --self-test
 */
import net from 'node:net';
import http from 'node:http';
import dns from 'node:dns';
import assert from 'node:assert';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const flag = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 || !process.argv[i + 1] ? fallback : process.argv[i + 1];
};

const BIND = flag('bind');
const PORT = Number(flag('port', '8899'));
const DNS_SERVER = flag('dns');
const SELF_TEST = process.argv.includes('--self-test');

if (!BIND || !net.isIPv4(BIND)) {
  console.error('usage: node lan-proxy.mjs --bind <lan-ipv4> [--port 8899] [--dns <ip>] [--self-test]');
  console.error('       run scripts/lan-detect.ps1 to discover the LAN IPv4 to bind to.');
  process.exit(2);
}

/**
 * dns.setServers() does NOT affect dns.lookup() — lookup goes through the OS resolver,
 * which the tunnel owns. Under fake-IP DNS (sing-box, clash) that resolver hands back
 * 198.18.x.x placeholders that only mean something *inside* the tunnel, so a bound
 * socket would dial a fake address. An explicit Resolver is the only way out.
 * Only needed when lan-detect.ps1 reports fakeIpDns: true.
 */
function lanLookup(server) {
  if (!server) return undefined;
  const resolver = new dns.Resolver();
  resolver.setServers([server]);
  return (hostname, options, cb) => {
    // net.connect asks for `all` when autoSelectFamily is on; honour both shapes.
    const hand = (addr) => (options?.all ? cb(null, [{ address: addr, family: 4 }]) : cb(null, addr, 4));
    if (net.isIPv4(hostname)) return hand(hostname);
    resolver.resolve4(hostname, (err, addrs) => {
      if (err) return cb(err);
      if (!addrs || !addrs.length) return cb(new Error(`no A record for ${hostname} via ${server}`));
      hand(addrs[0]);
    });
  };
}

const lookup = lanLookup(DNS_SERVER);

// Pinned to IPv4: localAddress is an IPv4 address, so letting Node race an IPv6
// connection alongside it just yields EINVAL.
const v4 = { localAddress: BIND, lookup, family: 4, autoSelectFamily: false };

/**
 * Never bind when dialling loopback: a socket sourced from the LAN IP cannot reach
 * 127.0.0.1, so a local dev server or DB would die with EADDRNOTAVAIL. Browsers normally
 * bypass the proxy for localhost, but that default can be overridden (Chrome's
 * `--proxy-bypass=<-loopback>`), and other clients may route it here regardless.
 */
const isLoopback = (host) =>
  !host || host === 'localhost' || host === '::1' || /^127\./.test(host);

/**
 * Selective routing. With --lan-hosts, only matching hosts get bound to the LAN and
 * everything else is left unbound, which means it takes the tunnel. That lets one browser
 * reach domestic hosts and globally-filtered ones in the same session.
 *
 * Without the flag every non-loopback host is bound - the original behaviour, and the right
 * one when the whole point is to make a backend look domestic.
 *
 * Rules are suffix matches: "hoosha.com" also matches api.hoosha.com, ".ir" matches any .ir.
 * There is deliberately no auto-detection: connecting to a blocked host through the tunnel
 * succeeds at the TCP level and only dies ~860ms later, so a fallback would have to buffer
 * and replay the TLS handshake, and would pay that penalty on every domestic request.
 */
const LAN_HOSTS = (flag('lan-hosts') || '')
  .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const SELECTIVE = LAN_HOSTS.length > 0;

const matchesLan = (host) => {
  const h = String(host).toLowerCase();
  return LAN_HOSTS.some((rule) =>
    rule.startsWith('.') ? h === rule.slice(1) || h.endsWith(rule) : h === rule || h.endsWith('.' + rule),
  );
};

const useBind = (host) => !isLoopback(host) && (!SELECTIVE || matchesLan(host));
const routeOf = (host) => (isLoopback(host) ? 'local' : useBind(host) ? ' lan ' : ' vpn ');

const dial = (host, port) =>
  useBind(host) ? net.connect({ host, port, ...v4 }) : net.connect({ host, port });

const boundAgent = new http.Agent({ ...v4, keepAlive: true });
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

  // A bare EADDRINUSE stack trace is useless to whoever launched this in the background.
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') {
      console.error(`lan-direct: 127.0.0.1:${port} is already in use - a proxy instance is probably`);
      console.error('            already running. Reuse it, or pass --port <other>.');
    } else {
      console.error(`lan-direct: ${e.code ?? ''} ${e.message}`.trim());
    }
    process.exit(1);
  });

  // 127.0.0.1 only. Listening wider would publish an open proxy onto the LAN.
  return server.listen(port, '127.0.0.1');
}

const run = promisify(execFile);
const egress = async (extra) =>
  (await run('curl', ['-s', '--max-time', '20', ...extra, 'https://api.ipify.org'])).stdout.trim();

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
  start(PORT).on('listening', () =>
    log(`lan-direct proxy on http://127.0.0.1:${PORT} -> bound to ${BIND}${DNS_SERVER ? ` (dns ${DNS_SERVER})` : ''}`),
  );
}
