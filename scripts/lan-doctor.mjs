/** `lan-direct doctor`: one read-only report on everything that has to be right. */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { detectLan } from './lan-connect.mjs';
import { lanLookup } from './lan-dns.mjs';
import { listening } from './lan-start.mjs';
import { USER_HOSTS, mergedRules, readRules, unknownRules } from './lan-route.mjs';

const ok = (name, detail) => ({ level: 'ok', name, detail });
const warn = (name, detail, fix) => ({ level: 'warn', name, detail, fix });
const fail = (name, detail, fix) => ({ level: 'FAIL', name, detail, fix });

export function vpnChecks(info) {
  if (!info.lanIp) return [fail('adapter', info.reason)];
  const out = [ok('adapter', `${info.adapter}, ${info.lanIp}`)];
  if (info.bypassWorks) out.push(ok('bypass', `VPN exits from ${info.directEgress}, ISP from ${info.lanEgress}`));
  else if (info.tunnelActive === false) out.push(warn('bypass', info.reason, 'Turn the VPN on, then run this again.'));
  else out.push(fail('bypass', info.reason));
  return out;
}

async function dnsCheck(info) {
  if (!info.lanDns) return info.fakeIpDns ? fail('dns', 'fake-IP DNS is on and no LAN DNS server was found') : ok('dns', 'system DNS');
  const answers = await Promise.race([
    new Promise((r) => lanLookup(info.lanDns)('example.com', {}, (e) => r(!e))),
    new Promise((r) => setTimeout(r, 4000, false).unref()),
  ]);
  if (answers) return ok('dns', `${info.fakeIpDns ? 'fake-IP DNS is on; ' : ''}LAN DNS ${info.lanDns} answers`);
  return info.fakeIpDns
    ? fail('dns', `fake-IP DNS is on and the LAN DNS ${info.lanDns} does not answer`, 'Pass another server: --dns <ip> or LAN_DNS=<ip>.')
    : ok('dns', `system DNS (LAN DNS ${info.lanDns} does not answer, but it is not needed)`);
}

/** Our proxy answers a non-proxied request with a line that names it. */
const isOurs = (port) =>
  new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/', agent: false, timeout: 2000 }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve(body.startsWith('lan-direct')));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
  });

async function portCheck(port, use) {
  if (!(await listening(port))) return ok(`port ${port}`, `free (${use})`);
  return (await isOurs(port))
    ? ok(`port ${port}`, `a lan-direct proxy is running (${use})`)
    : fail(`port ${port}`, `taken by another program (${use})`, 'Stop it, or pass --port <other>.');
}

const readJson = (file) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
};

/** Names only. These configs can hold other servers' tokens, so nothing else is ever printed. */
export function mcpServers({ claude = {}, project = {}, codex = '', cwd = process.cwd() }) {
  const ours = (s) => /lan-direct|lan-browser/i.test([s?.command, ...(s?.args ?? [])].join(' '));
  const slash = (p) => p.replace(/\\/g, '/').toLowerCase();
  const local = Object.entries(claude.projects ?? {}).filter(([p]) => slash(p) === slash(cwd)).map(([, v]) => v.mcpServers);
  const names = [claude.mcpServers, project.mcpServers, ...local]
    .flatMap((set) => Object.entries(set ?? {})).filter(([, s]) => ours(s)).map(([n]) => `${n} (Claude Code)`);
  for (const block of codex.split(/^(?=\[)/m)) {
    const name = /^\[mcp_servers\.([^\].]+)\]/.exec(block)?.[1];
    if (name && /lan-direct|lan-browser/i.test(block.slice(block.indexOf(']')))) names.push(`${name} (Codex)`);
  }
  return [...new Set(names)];
}

function setupChecks(version) {
  const home = os.homedir();
  const out = [];
  let codex = '';
  try { codex = fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8'); } catch { /* no Codex */ }
  const servers = mcpServers({
    claude: readJson(path.join(home, '.claude.json')), project: readJson(path.resolve('.mcp.json')), codex,
  });
  out.push(servers.length
    ? ok('mcp', servers.join(', '))
    : warn('mcp', 'not registered', 'claude mcp add playwright-split --scope user "--" npx -y lan-direct browser'));

  const skills = ['.claude', '.agents'].map((d) => path.join(home, d, 'skills', 'lan-direct'))
    .filter((d) => fs.existsSync(path.join(d, 'SKILL.md')));
  if (!skills.length) out.push(warn('skill', 'not installed', 'lan-direct install-skill'));
  for (const dir of skills) {
    const v = readJson(path.join(dir, 'package.json')).version;
    out.push(v === version ? ok('skill', `${dir} (${v})`)
      : warn('skill', `${dir} is ${v ?? 'an unknown version'}, this is ${version}`, 'Update it: lan-direct install-skill, or git pull.'));
  }

  const bad = unknownRules(readRules(USER_HOSTS));
  out.push(bad.length
    ? warn('hosts', `lines that are not valid rules in ${USER_HOSTS}: ${bad.join(', ')}`, 'Fix or delete them.')
    : ok('hosts', `${mergedRules().length} rules in effect`));
  return out;
}

export async function doctor(version) {
  const [net, p1, p2] = await Promise.all([
    detectLan().then(async (info) => [...vpnChecks(info), await dnsCheck(info)], (e) => [fail('adapter', e.message)]),
    portCheck(8900, 'browser'),
    portCheck(8899, 'backend proxy'),
  ]);
  const checks = [ok('version', `lan-direct ${version}, node ${process.versions.node}, ${process.platform}`),
    ...net, p1, p2, ...setupChecks(version)];
  for (const c of checks) {
    console.log(`${c.level.padEnd(5)}${c.name.padEnd(11)}${c.detail}`);
    if (c.fix) console.log(`${' '.repeat(16)}-> ${c.fix}`);
  }
  const failed = checks.filter((c) => c.level === 'FAIL').length;
  console.log(failed ? `\n${failed} problem${failed > 1 ? 's' : ''} found` : '\nready');
  return failed ? 1 : 0;
}
