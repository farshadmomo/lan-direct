/**
 * The server side of SOCKS5 (RFC 1928): CONNECT only, no authentication. That is enough for
 * databases and other raw TCP clients, and the listener is loopback-only.
 */
const reply = (code) => Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0]);
const errorCode = (e) =>
  ({ ECONNREFUSED: 5, ENOTFOUND: 4, EHOSTUNREACH: 4, ETIMEDOUT: 4, ENETUNREACH: 3 })[e.code] ?? 1;

/** { host, port, size } once the whole request has arrived, null if more bytes are needed. */
export function parseRequest(b) {
  if (b.length < 5) return null;
  const type = b[3];
  const len = { 1: 4, 3: b[4] + 1, 4: 16 }[type];
  if (!len) return { bad: 8 };
  const size = 4 + len + 2;
  if (b.length < size) return null;
  const addr = b.subarray(4, 4 + len);
  const host =
    type === 1 ? addr.join('.')
    : type === 3 ? addr.subarray(1).toString('latin1')
    : Array.from({ length: 8 }, (_, i) => addr.readUInt16BE(i * 2).toString(16)).join(':');
  if (b[1] !== 1) return { bad: 7 };
  return { host, port: b.readUInt16BE(4 + len), size };
}

/** Takes over a client whose first bytes are `first`. `dial(host, port)` returns a socket. */
export function handleSocks(client, first, { dial, log }) {
  let buf = first;
  let greeted = false;

  const step = () => {
    if (!greeted) {
      if (buf.length < 2 || buf.length < 2 + buf[1]) return;
      const methods = buf.subarray(2, 2 + buf[1]);
      buf = buf.subarray(2 + buf[1]);
      if (!methods.includes(0)) return client.end(Buffer.from([5, 0xff]));
      greeted = true;
      client.write(Buffer.from([5, 0]));
    }
    const req = parseRequest(buf);
    if (!req) return;
    client.off('data', onData);
    if (req.bad) return client.end(reply(req.bad));
    client.pause();

    log('SOCKS  ', req.host, `${req.host}:${req.port}`);
    let upstream;
    try {
      upstream = dial(req.host, req.port);
    } catch {   // an address net.connect rejects outright must not take the proxy down
      return client.end(reply(1));
    }
    let open = false;
    upstream.on('connect', () => {
      open = true;
      client.write(reply(0));
      if (buf.length > req.size) upstream.write(buf.subarray(req.size));
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on('error', (e) => {
      log('SOCKSx ', req.host, `${req.host}:${req.port} ${e.code ?? e.message}`);
      if (open) client.destroy();
      else client.end(reply(errorCode(e)));
    });
    client.on('close', () => upstream.destroy());
  };
  const onData = (d) => {
    buf = Buffer.concat([buf, d]);
    step();
  };
  client.on('error', () => {});
  client.on('data', onData);
  step();
}

export const isSocks = (chunk) => chunk[0] === 5;
