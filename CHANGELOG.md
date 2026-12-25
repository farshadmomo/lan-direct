# Changelog

Notable changes to lan-direct. Versions follow [semver](https://semver.org/); the public
surface is the CLI flags, the `lan-detect` JSON contract, and the exported routing helpers.

## [1.1.0] - 2026-12-25

### Added

- **`lan-direct run <command>`** detects the LAN, starts a proxy on a free port, runs the command
  over the ISP and cleans up. Covers Node and anything that reads `HTTP_PROXY`. Returns the
  command's exit code. With no VPN up it runs the command unchanged; with a broken bypass it
  refuses.
- **`lan-direct test <host>`** requests a site over both paths and says which one works. `--add`
  puts the ones that need the ISP on your list. Also an MCP tool, `lan_test`.
- **`lan-direct hosts add|remove|list`** edits `~/.lan-direct-hosts`. Removing a shipped rule
  writes a `!rule` line that switches it off.
- **Host list edits apply live.** The browser's proxy re-reads your file when it changes.
- **Country lists** `@ru`, `@cn` and `@tr`, next to the shipped `@ir`. Add one with
  `lan-direct hosts add @ru`, or for one launch with `--preset ru`. The new three are starting
  points that have not been verified from those countries.
- **Wi-Fi changes are survived.** When its LAN IP disappears the proxy detects the new one,
  verifies it and rebinds. The Node preload follows its adapter's address.
- **`lan-direct doctor`** checks the VPN, DNS, ports, MCP registration, skill version and host list.
- **SOCKS5** on the same port as the HTTP proxy, for databases and other raw TCP clients.
- `--exit-with-parent` for the proxy, used internally so a killed MCP leaves no proxy behind.
- **`lan-direct connect`** tells an agent how to reach the network without the VPN, with no
  browser. It verifies the bypass live, then prints ready-to-run commands with the real LAN IP
  and paths filled in, for Node, `HTTP_PROXY` apps, curl, npm, git and ssh. Takes a stack name,
  `--shell bash|powershell` and `--json`.
- **`lan-direct mcp`**, the same answer as a small MCP server with two read-only tools,
  `lan_connect` and `lan_route`. It starts even when the bypass is broken, so it can say why.
- **Playwright flags are forwarded.** Anything after `lan-direct browser` that is not one of our
  own flags goes to `@playwright/mcp`, for example `--headless`, `--browser firefox` or
  `--caps vision`. They used to be dropped silently.
- `--playwright-version` pins the Playwright MCP release. The default is still `latest`.
- `--user-data-dir` keeps a login between sessions; it turns off the default `--isolated`.
- `LAN_DNS` for the `lan-bind.mjs` preload, so Node apps work under fake-IP DNS.
- A CI job that drives a real browser through the latest Playwright MCP, on every change and
  weekly.

### Changed

- `lan-direct browser` refuses `--proxy-server`, `--cdp-endpoint`, `--endpoint` and
  `--extension`, and their `PLAYWRIGHT_MCP_*` variables. Each would take the browser around the
  proxy and load pages over the wrong network with no error.
- `lan-direct browser` starts Playwright while it verifies the bypass instead of afterwards. The
  two in sequence could pass the 30s an MCP client waits, which showed up as a connection timeout.
- Windows detection no longer loads the NetTCPIP and DnsClient modules. 31s became about 12s on
  the test machine.

### Fixed

- **A filtered probe host was reported as a broken bypass.** `lan-detect` asked only
  `api.ipify.org`, and an ISP that resets it made the browser MCP refuse to start. It now falls
  back to two other services. `--self-test` does the same.
- `lan-direct browser` exits with Playwright's exit code instead of always 0.

## [1.0.2] - 2026-08-08

### Added

- **Listed in the MCP Registry.** `server.json` declares the server for
  `registry.modelcontextprotocol.io`, and `package.json` gains the `mcpName` field the
  registry uses to verify that the npm package and the registry entry have the same owner.
  Nothing about how lan-direct runs changes — this release exists so the package is
  discoverable from the registry and the directories that mirror it.

## [1.0.1] - 2026-08-07

### Fixed

- **The registration command we printed didn't work on Windows.** `lan-direct install-skill`,
  the README and `SKILL.md` all told you to run:

      claude mcp add playwright-split --scope user -- npx -y lan-direct browser

  On Windows `claude` resolves to `claude.ps1`, and PowerShell's parameter binder strips a
  bare `--` before the script ever sees it. The CLI then reads `-y` as one of its own options
  and fails with `error: unknown option '-y'`. Every printed form now quotes the separator —
  `"--"` — which survives PowerShell and is a no-op in bash, so one line works everywhere.

  `scripts/install.ps1` was never affected: it splats an argument array, which sidesteps the
  binder. The bug was only in the commands we told people to type by hand.

## [1.0.0] - 2026-08-07

First tagged release. The Windows path has been in real use for a while; this version adds
packaging, tests and Linux/macOS detection on top of it.

### Added

- **npm package.** `npx -y lan-direct browser` registers the MCP without an absolute path
  into a clone that breaks when the checkout moves. Also `lan-direct detect`, `proxy`,
  `route` and `install-skill`.
- **`lan-direct route <host>`** answers "why is this site not loading?" without starting
  anything. A wrong rule looks exactly like the site being down.
- **Linux and macOS support** via `scripts/lan-detect.sh` — same JSON, same exit-code
  contract as the PowerShell version. Linux uses the sysfs `device` symlink to identify a
  physical interface, macOS uses `networksetup`.
- **Test suite** (`npm test`, on `node:test`, no dependencies). Covers the routing predicate,
  rule parsing, the proxy over loopback, and the `--import` preload in a real child process.
- **CI** across Ubuntu and Windows on Node 20.6 and 22, plus shellcheck, a PowerShell 5.1
  parse gate, an ASCII gate on the `.ps1` files, and a packed-install smoke test.
- `scripts/lan-route.mjs` — the routing rules, split out so they can be imported and tested.
  Also the package's library export.

### Fixed

- `lan-detect` reported a failed probe as `"no tunnel is active - traffic already egresses
  via 'eth0' ()"`, naming an empty IP. Probe failure now takes precedence in both scripts.
- `isLoopback` in the proxy missed `0.0.0.0`, which the preload already handled.
- CI jobs now carry `timeout-minutes`. A hung job otherwise runs against a six-hour default,
  which is how the Node 20.6.0 issue below cost real Actions minutes before being noticed.

### Known issues

- **Node 20.6.0 cannot run the test suite.** Every assertion passes, then the test runner
  never exits. It is the first release that had `--import` at all, and the bug is in that
  runner, not in lan-direct — the tool itself runs fine there. Fixed somewhere later in the
  20.x line; verified working on 20.20.2. CI tests latest 20.x and 22, and `engines` still
  declares `>=20.6.0` because that is the real floor for *running* lan-direct.

### Notes

- macOS is written from documented `networksetup`/`ipconfig`/`netstat` behaviour and has not
  been run. Linux is verified for discovery and exit codes but not for the bypass-verified
  branch. Both refuse rather than guess, so the failure mode is an error rather than silent
  VPN traffic.
- On Linux a bound source address does not override the routing table the way it does on
  Windows; a tunnel using policy routing can keep the traffic. The two probes detect this and
  name the fix.

## Before 1.0.0

Untagged. See `git log` — the browser MCP, per-host routing, the user-editable host file, and
the `--import` preload that works around native `fetch` ignoring `HTTP_PROXY` all landed there.

[1.1.0]: https://github.com/farshadmomo/lan-direct/releases/tag/v1.1.0
[1.0.2]: https://github.com/farshadmomo/lan-direct/releases/tag/v1.0.2
[1.0.1]: https://github.com/farshadmomo/lan-direct/releases/tag/v1.0.1
[1.0.0]: https://github.com/farshadmomo/lan-direct/releases/tag/v1.0.0
