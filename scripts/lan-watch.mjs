/** Notices when the bound LAN IP disappears (new Wi-Fi, new DHCP lease) and finds the new one. */
import os from 'node:os';

export const localIps = () =>
  Object.entries(os.networkInterfaces()).flatMap(([name, addrs]) =>
    addrs.filter((a) => a.family === 'IPv4').map((a) => ({ name, ip: a.address })));

/**
 * Cheap check every few seconds; the slow detect script runs only once the IP is really gone.
 * Until a new one is verified the old IP stays in use, so connections fail rather than leak
 * into the tunnel.
 */
export function watchLan({ ip, detect, onLost = () => {}, onChange, ips = localIps, interval = 5000 }) {
  let current = ip;
  let busy = false;
  let lost = false;
  const tick = async () => {
    if (busy) return;
    if (ips().some((a) => a.ip === current)) {
      lost = false;
      return;
    }
    if (!lost) onLost(current);
    lost = busy = true;
    try {
      const info = await detect();
      // With the VPN down the bypass cannot be proven, but the adapter IP is still the right one.
      if (info.lanIp && info.lanEgress && (info.bypassWorks || info.tunnelActive === false)) {
        current = info.lanIp;
        lost = false;
        onChange(info);
      }
    } catch { /* still offline - the next tick tries again */ } finally {
      busy = false;
    }
  };
  const timer = setInterval(tick, interval);
  timer.unref();
  return { tick, stop: () => clearInterval(timer) };
}

/**
 * The same idea for the preload, which must answer synchronously: follow the adapter that owned
 * `ip` at startup. Returns `ip` unchanged if no adapter owns it.
 */
export function followAdapter(ip, { ips = localIps, ttl = 2000 } = {}) {
  const adapter = ips().find((a) => a.ip === ip)?.name;
  let current = ip;
  let checked = Date.now();
  return () => {
    if (!adapter || Date.now() - checked < ttl) return current;
    checked = Date.now();
    const mine = ips().filter((a) => a.name === adapter && !a.ip.startsWith('169.254.'));
    if (mine.length && !mine.some((a) => a.ip === current)) current = mine[0].ip;
    return current;
  };
}
