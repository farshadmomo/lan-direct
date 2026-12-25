/**
 * lan-connect - tells an agent how to reach the network without the VPN, no browser involved.
 *
 * detectLan() runs the platform's detect script; connectText() turns its JSON into commands
 * with the real IP and paths filled in. Shared by `lan-direct connect` and `lan-direct mcp`.
 * Nothing here changes any state: the output is instructions, the caller decides to run them.
 */
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = 8899;
const PROXY = `http://127.0.0.1:${PORT}`;

export const STACKS = ['run', 'node', 'proxy', 'socks', 'curl', 'npm', 'git', 'ssh', 'browser'];
export const SHELLS = ['bash', 'powershell'];
export const defaultShell = () => (process.platform === 'win32' ? 'powershell' : 'bash');

/** The detect JSON, including when the bypass is broken - `bypassWorks` and `reason` say so. */
export const detectLan = () =>
  new Promise((resolve, reject) => {
    const [cmd, args] = process.platform === 'win32'
      ? ['powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(HERE, 'lan-detect.ps1')]]
      : ['bash', [path.join(HERE, 'lan-detect.sh')]];
    execFile(cmd, args, { windowsHide: true }, (err, stdout, stderr) => {
      // A non-zero exit is the normal "bypass not working" answer and still carries JSON.
      try {
        resolve(JSON.parse(stdout));
      } catch {
        reject(new Error(`lan-detect gave no usable output: ${(stderr || err?.message || '').trim()}`));
      }
    });
  });

/** Launch `cmd` with env vars set, in the given shell's syntax. */
const withEnv = (shell, env, cmd) =>
  shell === 'powershell'
    ? [...Object.entries(env).map(([k, v]) => `$env:${k} = "${v}"`), cmd].join('\n')
    : [...Object.entries(env).map(([k, v]) => `${k}="${v}" \\`), cmd].join('\n');

/** [{ id, title, run, note? }] - ready-to-run commands for each stack. */
export function recipes(info, shell = defaultShell()) {
  const { lanIp, lanDns, subnet } = info;
  // Tools that bind their own socket still resolve through the OS, so under fake-IP DNS they
  // would dial a placeholder. The proxy gets the hostname instead and resolves it itself.
  const fake = Boolean(info.fakeIpDns && lanDns);
  const curl = shell === 'powershell' ? 'curl.exe' : 'curl';   // PS 5.1 aliases bare `curl`
  const viaProxy = 'Needs the proxy from the "proxy" recipe running first.';
  const proxyScript = path.join(HERE, 'lan-proxy.mjs').replace(/\\/g, '/');

  const nodeEnv = { LAN_BIND: lanIp };
  if (fake) nodeEnv.LAN_DNS = lanDns;
  nodeEnv.NODE_OPTIONS = `--import ${pathToFileURL(path.join(HERE, 'lan-bind.mjs')).href}`;

  const cli = path.join(path.dirname(HERE), 'bin', 'lan-direct.mjs').replace(/\\/g, '/');

  return [
    {
      id: 'run',
      title: 'Any command, set up and cleaned up for you (start here)',
      run: `node "${cli}" run npm run dev`,
      note: 'Covers Node and anything that reads HTTP_PROXY. --verbose before the command logs each host the proxy dials.',
    },
    {
      id: 'node',
      title: 'Node app (Next.js, Vite, native fetch, any SDK)',
      run: withEnv(shell, nodeEnv, 'npm run dev'),
      note: 'Binds every non-loopback socket in that process. HTTP_PROXY is ignored by native fetch on Node <= 23, so use this rather than the proxy.',
    },
    {
      id: 'proxy',
      title: 'Python, Go, .NET, PHP CLI and anything else that reads HTTP_PROXY',
      run: [
        '# 1. run in the background',
        `node "${proxyScript}" --bind ${lanIp} --port ${PORT}${fake ? ` --dns ${lanDns}` : ''}`,
        '# 2. start the app (replace the last line)',
        withEnv(shell, {
          HTTP_PROXY: PROXY,
          HTTPS_PROXY: PROXY,
          NO_PROXY: `localhost,127.0.0.1,${subnet}`,
        }, 'python app.py'),
      ].join('\n'),
      note: 'The proxy logs every host it dials. No log line means the request never used it. Stop the proxy when done.',
    },
    {
      id: 'socks',
      title: 'Databases and other non-HTTP clients that support SOCKS5',
      run: [
        `socks5h://127.0.0.1:${PORT}`,
        `# MongoDB: add to the connection string  proxyHost=127.0.0.1&proxyPort=${PORT}`,
        `# Java/JDBC: java -DsocksProxyHost=127.0.0.1 -DsocksProxyPort=${PORT} ...`,
      ].join('\n'),
      note: `${viaProxy} Same port for both. Node database clients need no proxy, use "run" or "node".`,
    },
    {
      id: 'curl',
      title: 'One-off HTTP request',
      run: `${curl} ${fake ? `-x ${PROXY}` : `--interface ${lanIp}`} https://example.com`,
      note: fake ? viaProxy : undefined,
    },
    {
      id: 'npm',
      title: 'npm',
      run: fake
        ? `npm install --proxy=${PROXY} --https-proxy=${PROXY}`
        : `npm install --local-address=${lanIp}`,
      note: fake ? viaProxy : undefined,
    },
    {
      id: 'git',
      title: 'git over HTTPS',
      run: `git -c http.proxy=${PROXY} clone <url>`,
      note: viaProxy,
    },
    {
      id: 'ssh',
      title: 'ssh',
      run: fake
        ? `nslookup <host> ${lanDns}\nssh -b ${lanIp} user@<ip from nslookup>`
        : `ssh -b ${lanIp} user@<host>`,
    },
    {
      id: 'browser',
      title: 'Real browser pages',
      run: 'lan-direct browser',
      note: 'An MCP server, so register it with the agent rather than running it by hand. Only needed when a page has to render; the recipes above need no browser.',
    },
  ];
}

/** The whole answer as text. `stack` limits it to one recipe. */
export function connectText(info, { stack, shell } = {}) {
  if (!info.bypassWorks) {
    const next = info.tunnelActive === false && info.directEgress
      ? 'No VPN is up, so run the app normally. It already uses the ISP.'
      : 'Do not continue: traffic could stay on the VPN and look like a pass. Fix the cause above, then ask again.';
    return `NOT AVAILABLE: ${info.reason}\n\n${next}`;
  }
  const out = [
    `VERIFIED: the VPN exits from ${info.directEgress}, the ISP path from ${info.lanEgress}.`,
    `Bind to ${info.lanIp} (${info.adapter}) to skip the VPN. This is per process: your own connection stays on the VPN.`,
    'Do not disconnect the VPN, edit routes, or set these variables globally.',
  ];
  if (info.fakeIpDns) {
    out.push(info.lanDns
      ? `Fake-IP DNS is active, so the commands below resolve through ${info.lanDns}.`
      : 'WARNING: fake-IP DNS is active and no LAN DNS server was found, so hostnames may resolve to unusable addresses.');
  }
  for (const r of recipes(info, shell).filter((x) => !stack || x.id === stack)) {
    out.push('', `## ${r.id} - ${r.title}`, r.run);
    if (r.note) out.push(`(${r.note})`);
  }
  return out.join('\n');
}
