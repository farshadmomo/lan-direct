# Changelog

Notable changes to lan-direct. Versions follow [semver](https://semver.org/); the public
surface is the CLI flags, the `lan-detect` JSON contract, and the exported routing helpers.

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

[1.0.2]: https://github.com/farshadmomo/lan-direct/releases/tag/v1.0.2
[1.0.1]: https://github.com/farshadmomo/lan-direct/releases/tag/v1.0.1
[1.0.0]: https://github.com/farshadmomo/lan-direct/releases/tag/v1.0.0
