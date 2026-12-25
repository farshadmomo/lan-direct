/**
 * dns.setServers() does NOT affect dns.lookup() - lookup goes through the OS resolver, which
 * the tunnel owns. Under fake-IP DNS (sing-box, clash) that resolver hands back 198.18.x.x
 * placeholders that only mean something *inside* the tunnel, so a bound socket would dial a
 * fake address. An explicit Resolver is the only way out.
 * Only needed when lan-detect reports fakeIpDns: true.
 */
import dns from 'node:dns';
import net from 'node:net';

/** A net.connect `lookup` that asks `server` directly, or undefined to use the OS resolver. */
export function lanLookup(server) {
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
