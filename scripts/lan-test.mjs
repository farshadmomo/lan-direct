/** `lan-direct test <host>`: tries a site over the VPN and the ISP and says which one works. */
import { execFile } from 'node:child_process';
import { detectLan } from './lan-connect.mjs';
import { lanLookup } from './lan-dns.mjs';
import { mergedRules, splitRouteOf } from './lan-route.mjs';
import { changeHosts } from './lan-hosts.mjs';

/** Only http(s) URLs, or a bare host. The URL parser also keeps curl from seeing an option. */
export function toUrl(input) {
  const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(input) ? input : `https://${input}`);
  if (!/^https?:$/.test(url.protocol)) throw new Error(`${input}: only http and https can be tested`);
  return url;
}

const probe = (url, extra) =>
  new Promise((resolve) => {
    execFile('curl', [
      '-s', '-o', process.platform === 'win32' ? 'NUL' : '/dev/null', '--noproxy', '*', '--max-time', '12',
      '-w', '%{http_code}|%{time_total}|%{errormsg}', ...extra, url.href,
    ], { windowsHide: true }, (err, stdout) => {
      const [code, time, msg] = String(stdout).split('|');
      resolve({ code: Number(code) || 0, time: Number(time) || 0, error: msg || err?.message || '' });
    });
  });

// A block page often answers with 403 or 451, so an answer alone is not success.
const grade = ({ code }) => (code === 0 ? 0 : code === 403 || code === 451 || code >= 500 ? 1 : 2);

/** 'lan' | 'vpn' | 'either' | 'neither' */
export function verdict(vpn, lan) {
  const [v, l] = [grade(vpn), grade(lan)];
  if (v === l) return v === 2 ? 'either' : 'neither';
  return l > v ? 'lan' : 'vpn';
}

/** Probes each input over both paths. Throws if the bypass is not working. */
export async function testHosts(inputs) {
  const urls = inputs.map(toUrl);
  const info = await detectLan();
  if (!info.bypassWorks) throw new Error(info.reason);
  const rules = mergedRules();
  const lookup = info.fakeIpDns ? lanLookup(info.lanDns) : undefined;

  return Promise.all(urls.map(async (url) => {
    const extra = ['--interface', info.lanIp];
    if (lookup) {
      // The OS resolver would hand curl a placeholder that only exists inside the tunnel.
      const ip = await new Promise((r) => lookup(url.hostname, {}, (e, a) => r(e ? null : a)));
      const port = url.port || (url.protocol === 'https:' ? 443 : 80);
      if (ip) extra.push('--resolve', `${url.hostname}:${port}:${ip}`);
    }
    const [vpn, lan] = await Promise.all([probe(url, []), probe(url, extra)]);
    return { host: url.hostname, vpn, lan, best: verdict(vpn, lan), route: splitRouteOf(url.hostname, rules) };
  }));
}

const show = (r) => (r.code ? `HTTP ${r.code} in ${r.time.toFixed(1)}s` : `no answer (${r.error || 'unknown error'})`);

export function report({ host, vpn, lan, best, route }) {
  const out = [host, `  VPN  ${show(vpn)}`, `  ISP  ${show(lan)}`];
  const now = `the browser uses the ${route === 'lan' ? 'ISP' : 'VPN'} for it`;
  if (best === 'either') out.push(`  works both ways; ${now}`);
  else if (best === 'neither') out.push(`  no clear winner, the site itself may be down or refusing; ${now}`);
  else if (best === route) out.push(`  use the ${best === 'lan' ? 'ISP' : 'VPN'}; already set up that way`);
  else if (best === 'lan') out.push(`  use the ISP. To add it: lan-direct hosts add ${host}`);
  else out.push(`  use the VPN, but a host rule sends it to the ISP. See: lan-direct hosts list`);
  return out.join('\n');
}

export async function test(argv) {
  const add = argv.includes('--add');
  const inputs = argv.filter((a) => a !== '--add');
  if (!inputs.length || inputs.some((a) => a.startsWith('-'))) {
    console.error('usage: lan-direct test <host|url> [...] [--add]');
    return 2;
  }
  try {
    const results = await testHosts(inputs);
    console.log(results.map(report).join('\n\n'));
    const missing = [...new Set(results.filter((r) => r.best === 'lan' && r.route === 'vpn').map((r) => r.host))];
    if (add && missing.length) console.log(`\n${changeHosts('add', missing).join('\n')}`);
    return 0;
  } catch (e) {
    console.error(`lan-direct: ${e.message}`);
    return 1;
  }
}
