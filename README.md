# lan-direct

A coding-agent skill for people who run a full-tunnel VPN. Works with **Claude Code** and
**Codex** — both discover it natively, from the same `SKILL.md`.

You keep the VPN on because your agent needs it to reach its API. But the app you're testing
makes outbound calls to services that reject the VPN's foreign exit IP — a domestic API, a
payment or SMS gateway, a bank endpoint. Disconnecting isn't an option: it cuts the agent off.

This skill gives **the app under test** an ISP-direct egress path while **the agent's own
connection stays on the tunnel**.

## How it works

Per-socket source-address binding. A socket explicitly bound to the physical adapter's IP
takes that adapter's default route instead of the tunnel's:

```
$ curl -s https://api.ipify.org                            # 203.0.113.7    (VPN exit)
$ curl -s --interface 192.168.1.20 https://api.ipify.org   # 198.51.100.42  (real ISP)
```

No admin rights, no routing-table edits, no VPN reconfiguration, nothing global. Because it's
per-socket it is opt-in by construction — a process that doesn't ask for it *cannot* be
affected. That's the property that keeps the agent on the tunnel.

This is deliberately not `route add`. A static route is global: it would pull every process
off the tunnel for that destination, the agent included, and it needs admin.

A server process has no `--interface` flag, so there are two ways to give it one:

| Your backend | Mechanism |
|---|---|
| **Node / Next.js** | `lan-bind.mjs` — a `--import` preload that binds every socket in the process |
| Everything else | `lan-proxy.mjs` — a local proxy whose *outbound* sockets are bound, driven by `HTTP_PROXY` |

## The Node trap

If your backend is Node, **`HTTP_PROXY` will not work and will fail silently.**

Native `fetch` runs on Node's built-in undici, which ignores proxy environment variables on
Node ≤ 23 and accepts no `https.Agent`. Verified on Node 22.20: plain env vars,
`NODE_USE_ENV_PROXY=1`, and `--use-env-proxy` all do nothing — the proxy log stays empty while
traffic goes out over the VPN. This hits Next.js, the `openai` SDK, and anything else on
native `fetch`.

`lan-bind.mjs` patches `net`/`tls` in a preload, which reaches the bundled undici. That covers
native `fetch`, the `openai` SDK, axios, node-fetch, got and plain `http`/`https` at once — no
dependency, no proxy process, no `HTTP_PROXY`. `NODE_OPTIONS` propagates to forked workers, so
it covers Next.js and Vite dev servers.

It skips loopback destinations on purpose: a socket sourced from the LAN IP cannot reach
`127.0.0.1`, so without that guard any app with a local Redis/Postgres/Mongo would die on
`EADDRNOTAVAIL`.

## Contents

| File | Purpose |
|---|---|
| `SKILL.md` | The skill: workflow, per-stack recipes, troubleshooting |
| `scripts/lan-detect.ps1` | Finds the physical adapter and **proves** the bypass works. JSON out |
| `scripts/lan-bind.mjs` | Node preload — binds the whole process. The answer for Node/Next.js |
| `scripts/lan-proxy.mjs` | Dependency-free HTTP/CONNECT proxy, with optional per-host routing |
| `scripts/lan-browser.mjs` | Playwright MCP server that starts and owns its own proxy |

Requires Windows, Node, and `curl` (built into Windows 10+). No npm dependencies.

## Install

One command. Both agents discover skills by scanning a directory and reading `SKILL.md`
frontmatter — they just scan different directories, so the only difference is where you clone.

**Claude Code** — scans `~/.claude/skills/`:

```powershell
git clone https://github.com/farshadmomo/lan-direct.git "$HOME\.claude\skills\lan-direct"
```

**Codex** — scans `~/.agents/skills/`:

```powershell
New-Item -ItemType Directory -Force -Path "$HOME\.agents\skills" | Out-Null
git clone https://github.com/farshadmomo/lan-direct.git "$HOME\.agents\skills\lan-direct"
```

No admin, no symlink, no renaming either way. Restart the agent and it's discovered.

Then in Claude Code `/lan-direct`, or in either agent just describe the problem — the
`description` frontmatter is the trigger, and it fires on phrasings like "test this while my
VPN is on" or "the API rejects the VPN IP".

To update: `git -C <that directory> pull`.

<details>
<summary>Using both agents from a single clone</summary>

Clone once, then link the second location. On Windows a **junction** works without admin or
Developer Mode, unlike a symlink:

```powershell
git clone https://github.com/farshadmomo/lan-direct.git "$HOME\.claude\skills\lan-direct"
New-Item -ItemType Directory -Force -Path "$HOME\.agents\skills" | Out-Null
cmd /c mklink /J "$env:USERPROFILE\.agents\skills\lan-direct" "$env:USERPROFILE\.claude\skills\lan-direct"
```

macOS/Linux:

```bash
git clone https://github.com/farshadmomo/lan-direct.git ~/.claude/skills/lan-direct
mkdir -p ~/.agents/skills
ln -s ~/.claude/skills/lan-direct ~/.agents/skills/lan-direct
```

One `git pull` then updates both.

</details>

<details>
<summary>Installing somewhere else (for editing the skill)</summary>

Clone wherever you like and link it in. A junction needs no admin; a symlink needs an elevated
shell or Developer Mode:

```powershell
git clone https://github.com/farshadmomo/lan-direct.git "D:\projects\lan-direct"
cmd /c mklink /J "$env:USERPROFILE\.claude\skills\lan-direct" "D:\projects\lan-direct"
```

However you install it, the directory inside the skills folder **must** be named `lan-direct`
— both agents discover by directory name, and it has to match `name:` in `SKILL.md`.

</details>

## Manual use

All paths below use `$skill` for wherever you installed it:

```powershell
$skill = "$HOME\.claude\skills\lan-direct"    # Claude Code
$skill = "$HOME\.agents\skills\lan-direct"    # Codex
```

**1. Detect and verify.** Exits 0 only if the bypass actually works.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "$skill\scripts\lan-detect.ps1"
```

Emits `lanIp`, `gateway`, `lanDns`, `subnet`, `tunnelActive`, `vpnAdapter`, `directEgress`,
`lanEgress`, `fakeIpDns`, `bypassWorks`. It probes twice and compares, rather than assuming —
and refuses to proceed if the bypass doesn't hold, so you never get a false pass.

**2a. Node backend.** Copy-paste as-is; only `lanIp` needs filling in:

```powershell
$env:LAN_BIND     = "<lanIp>"
$env:NODE_OPTIONS = "--import file:///$($skill -replace '\\','/')/scripts/lan-bind.mjs"
npm run dev
```

Same thing from Git Bash, with the path written out:

```bash
LAN_BIND=<lanIp> \
NODE_OPTIONS="--import file:///C:/Users/YOU/.claude/skills/lan-direct/scripts/lan-bind.mjs" \
npm run dev
```

`--import` needs an absolute `file://` URL with forward slashes on Windows — a bare Windows
path fails.

**2b. Anything else.** Start the proxy:

```powershell
node "$skill\scripts\lan-proxy.mjs" --bind <lanIp> --self-test    # run with the tunnel UP
node "$skill\scripts\lan-proxy.mjs" --bind <lanIp> --port 8899
```

Then launch the backend with `HTTP_PROXY=http://127.0.0.1:8899`,
`HTTPS_PROXY=http://127.0.0.1:8899`, `NO_PROXY=localhost,127.0.0.1,<subnet>`.

See `SKILL.md` for stacks where `HTTP_PROXY` still isn't enough — notably PHP under Apache,
where the service doesn't inherit your shell and libcurl never sees the variables.

## Browsing both worlds at once

Neither path is a superset of the other. Measured on an Iranian ISP behind a foreign tunnel:

| | via VPN | via ISP |
|---|---|---|
| youtube, x, facebook, telegram, reddit | work | dead |
| hoosha, neshan, avalai | dead | work |
| github, google, npm | work | work |
| **api.anthropic.com** | **works** | **403** |

That last row is why the agent must never be moved off the tunnel — do it and the agent stops
working entirely.

`lan-browser.mjs` handles the mix in one browser. `--lan-hosts` routes matching hosts via the
ISP and leaves everything else on the tunnel, so a single session can open a domestic site and
a globally-filtered one back to back. Every proxy log line names the route it chose:

```
CONNECT  lan  hoosha.com:443
CONNECT  vpn  youtube.com:443
```

## Notes

- The proxy listens on `127.0.0.1` only. Binding wider would publish an open proxy to the LAN.
- `lan-detect.ps1` is deliberately pure ASCII: Windows PowerShell 5.1 reads BOM-less UTF-8 as
  ANSI, and a stray em dash breaks the parser.
- Under fake-IP DNS (sing-box, clash), pass `--dns <lanDns>`. `dns.setServers()` doesn't affect
  `dns.lookup()`, which goes through the OS resolver the tunnel owns.
- `pkill -f lan-proxy` from Git Bash does not kill a Windows `node.exe`. Use the PowerShell
  teardown in `SKILL.md`.

## Verified against

nekoray / sing-box TUN on Windows 11, Node 22.20, Intel Wi-Fi — tested end to end on a real
Next.js 16 app calling Neshan (Iranian maps) and AvalAI (LLM gateway), both of which reject
foreign IPs outright:

| | via VPN | via ISP |
|---|---|---|
| AvalAI `/models`, `/chat/completions` | `ECONNRESET` | 200, real completion + token usage |
| Neshan reverse geocode | no response | 200, correct address |
| Neshan routing / geocoding | no response | 200 |
| Next.js `/api/reverse`, `/api/chat` | — | 200, live data through the full stack |

The agent's own connection stayed on the tunnel throughout.

Adapter discovery is generic (`Get-NetAdapter -Physical`), so WireGuard, OpenVPN, WARP and
similar should work — but `lan-detect.ps1` verifies empirically rather than assuming.

Not covered: macOS/Linux, and `lan-detect`'s "no tunnel" / "kill-switch detected" branches
(both need the VPN in a different state than the test machine could produce).

## License

MIT — see [LICENSE](LICENSE).
