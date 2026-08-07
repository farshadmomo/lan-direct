# Changelog

Notable changes to lan-direct. Versions follow [semver](https://semver.org/); the public
surface is the CLI flags, the `lan-detect` JSON contract, and the exported routing helpers.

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
- Tests hung forever on Node 20.x. Its test runner waits for the event loop to drain rather
  than force-exiting the way 22 does, so the servers the proxy and preload tests listen on
  kept the process alive after every assertion had passed. They are `unref`'d now, and CI
  carries a `timeout-minutes` so a hang fails in minutes instead of hours.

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

[1.0.0]: https://github.com/farshadmomo/lan-direct/releases/tag/v1.0.0
