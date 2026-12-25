#!/usr/bin/env node
/**
 * lan-mcp - a small MCP server that answers "how do I reach this without the VPN?" with no
 * browser and no proxy. Unlike lan-browser.mjs it starts even when the bypass is broken,
 * because explaining why it is broken is part of its job.
 *
 *   claude mcp add lan-direct --scope user "--" npx -y lan-direct mcp
 *
 * MCP over stdio is one JSON-RPC message per line. stdout carries nothing else.
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { mergedRules, splitRouteOf } from './lan-route.mjs';
import { STACKS, SHELLS, detectLan, connectText } from './lan-connect.mjs';
import { testHosts, report } from './lan-test.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

const TOOLS = [
  {
    name: 'lan_connect',
    description:
      'How to reach the network without the VPN, with no browser. Checks live that the bypass works, then returns ' +
      'ready-to-run commands with the real LAN IP filled in. Use when an API, gateway or site rejects the VPN IP. ' +
      'Changes nothing itself. Can take up to a minute if the network is failing.',
    inputSchema: {
      type: 'object',
      properties: {
        stack: { type: 'string', enum: STACKS, description: 'Only this recipe. Omit for all.' },
        shell: { type: 'string', enum: SHELLS, description: 'Command syntax. Defaults to the platform shell.' },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'lan_route',
    description:
      'Which network the lan-direct browser would use for each host: lan (ISP), vpn (tunnel) or local. ' +
      'Reads the host rules only, sends no traffic.',
    inputSchema: {
      type: 'object',
      properties: { hosts: { type: 'array', items: { type: 'string' }, minItems: 1 } },
      required: ['hosts'],
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'lan_test',
    description:
      'Requests each host over the VPN and over the ISP and says which one works. Use when a site fails and it is ' +
      'unclear whether the network path is the reason. Sends one GET per path to each host.',
    inputSchema: {
      type: 'object',
      properties: { hosts: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 10 } },
      required: ['hosts'],
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
];

const text = (t, isError = false) => ({ content: [{ type: 'text', text: t }], isError });

async function callTool(name, args = {}) {
  if (name === 'lan_connect') {
    if (args.stack && !STACKS.includes(args.stack)) return text(`stack must be one of: ${STACKS.join(', ')}`, true);
    if (args.shell && !SHELLS.includes(args.shell)) return text(`shell must be one of: ${SHELLS.join(', ')}`, true);
    // "Not available, and here is why" is an answer, not a tool failure.
    return text(connectText(await detectLan(), args));
  }
  if (!Array.isArray(args.hosts) || !args.hosts.length || !args.hosts.every((h) => typeof h === 'string')) {
    return text('hosts must be a non-empty array of strings', true);
  }
  if (name === 'lan_test') return text((await testHosts(args.hosts.slice(0, 10))).map(report).join('\n\n'));
  const rules = mergedRules();
  return text(args.hosts.map((h) => `${h}: ${splitRouteOf(h, rules)}`).join('\n'));
}

const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);

async function handle({ id, method, params }) {
  if (id === undefined) return;   // a notification, never answered
  const fail = (code, message) => send({ id, error: { code, message } });
  switch (method) {
    case 'initialize': {
      const asked = params?.protocolVersion;
      return send({
        id,
        result: {
          protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
          capabilities: { tools: {} },
          serverInfo: { name: 'lan-direct', version: VERSION },
        },
      });
    }
    case 'ping': return send({ id, result: {} });
    case 'tools/list': return send({ id, result: { tools: TOOLS } });
    case 'tools/call': {
      if (!TOOLS.some((t) => t.name === params?.name)) return fail(-32602, `unknown tool: ${params?.name}`);
      try {
        return send({ id, result: await callTool(params.name, params.arguments) });
      } catch (e) {
        return send({ id, result: text(e.message, true) });
      }
    }
    default: return fail(-32601, `method not found: ${method}`);
  }
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return send({ id: null, error: { code: -32700, message: 'parse error' } });
  }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    return send({ id: null, error: { code: -32600, message: 'invalid request' } });
  }
  handle(msg);
});
