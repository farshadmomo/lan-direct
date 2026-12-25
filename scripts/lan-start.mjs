/** Starts lan-proxy.mjs as a child that cannot outlive us. Shared by the browser MCP and `run`. */
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PROXY = path.join(path.dirname(fileURLToPath(import.meta.url)), 'lan-proxy.mjs');

export const listening = (port) =>
  new Promise((res) => {
    const s = net.connect({ port, host: '127.0.0.1' });
    s.on('connect', () => (s.destroy(), res(true)));
    s.on('error', () => res(false));
    setTimeout(() => (s.destroy(), res(false)), 1500).unref();
  });

export const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

/** Resolves with the child once it accepts connections. `onLog` gets its output. */
export async function startProxy(info, port, extra = [], onLog = () => {}) {
  const args = [PROXY, '--bind', info.lanIp, '--port', String(port), '--exit-with-parent', ...extra];
  if (info.fakeIpDns && info.lanDns) args.push('--dns', info.lanDns);
  // stdin is never written to: it closing is how the proxy learns we are gone, however we died.
  const child = spawn(process.execPath, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  child.stdin.on('error', () => {});
  child.stdout.on('data', onLog);
  child.stderr.on('data', onLog);
  for (let i = 0; i < 80 && child.exitCode === null; i++) {
    if (await listening(port)) return child;
    await new Promise((r) => setTimeout(r, 100));
  }
  child.kill();
  throw new Error(`proxy did not come up on ${port}`);
}
