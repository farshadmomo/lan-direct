#Requires -Version 5.1
<#
.SYNOPSIS
  Registers the lan-direct browser MCP with Claude Code, pointed at this checkout.

.DESCRIPTION
  Cloning the repo into a skills directory already installs the skill - agents discover it
  by scanning for SKILL.md. The browser MCP is the other half of the package and needs one
  registration, which is what this does.

  Safe to re-run: it removes any existing server of the same name first.

  NOTE: keep this file pure ASCII. Windows PowerShell 5.1 reads BOM-less UTF-8 as ANSI and a
  stray em dash breaks the parser.

.PARAMETER LanHosts
  EXTRA comma-separated hosts to route via the ISP, on top of the shipped lan-hosts.txt and
  your own ~/.lan-direct-hosts. Usually you want neither this nor a rebuild - just add lines
  to ~/.lan-direct-hosts, which takes effect on the next browser launch.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install.ps1
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install.ps1 -LanHosts "internal.corp"
#>
[CmdletBinding()]
param(
    [string]$LanHosts = '',
    [string]$Name     = 'playwright-split',
    [int]$Port        = 8900,
    [switch]$SkipVerify
)

$ErrorActionPreference = 'Stop'

$root    = Split-Path $PSScriptRoot -Parent
$browser = Join-Path $PSScriptRoot 'lan-browser.mjs'
$detect  = Join-Path $PSScriptRoot 'lan-detect.ps1'

if (-not (Test-Path $browser)) { throw "lan-browser.mjs not found next to this script ($PSScriptRoot)." }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'node is not on PATH. Install Node first.' }

# node wants forward slashes here; backslashes survive but read badly in the stored config.
$browserArg = ($browser -replace '\\', '/')

$shippedFile = Join-Path $root 'lan-hosts.txt'
$userFile    = Join-Path $HOME '.lan-direct-hosts'
$countRules  = {
    param($f)
    if (-not (Test-Path $f)) { return 0 }
    @(Get-Content $f | ForEach-Object { ($_ -replace '#.*$', '').Trim() } | Where-Object { $_ }).Count
}

Write-Host ""
Write-Host "lan-direct" -ForegroundColor Cyan
Write-Host "  repo       : $root"
Write-Host "  isp routing: $(& $countRules $shippedFile) shipped rules (lan-hosts.txt)"
Write-Host "               $(& $countRules $userFile) of your own ($userFile)"
if ($LanHosts) { Write-Host "               plus -LanHosts: $LanHosts" }
Write-Host ""

# --- Is the skill actually discoverable from here? ---------------------------------
$parent = Split-Path $root -Parent
$leaf   = Split-Path $root -Leaf
$known  = @("$HOME\.claude\skills", "$HOME\.agents\skills")
if ($known -notcontains $parent) {
    Write-Host "note: this checkout is not inside a skills directory, so only the MCP is being" -ForegroundColor Yellow
    Write-Host "      installed. For the skill too, clone or link it into one of:" -ForegroundColor Yellow
    $known | ForEach-Object { Write-Host "        $_\lan-direct" -ForegroundColor Yellow }
    Write-Host ""
} elseif ($leaf -ne 'lan-direct') {
    Write-Host "note: directory is named '$leaf'; agents match on 'lan-direct'. Rename it or the" -ForegroundColor Yellow
    Write-Host "      skill will not be discovered (the MCP is unaffected)." -ForegroundColor Yellow
    Write-Host ""
}

# --- Does the bypass actually work right now? --------------------------------------
if (-not $SkipVerify) {
    Write-Host "verifying bypass..."
    & powershell -NoProfile -ExecutionPolicy Bypass -File $detect | Out-Null
    if ($LASTEXITCODE -eq 0) {
        Write-Host "  ok - LAN egress differs from tunnel egress" -ForegroundColor Green
    } else {
        Write-Host "  not working right now (no tunnel up, or a kill-switch is blocking it)." -ForegroundColor Yellow
        Write-Host "  Installing anyway - the MCP re-checks at launch and refuses to start if it" -ForegroundColor Yellow
        Write-Host "  still fails. Run scripts\lan-detect.ps1 for the reason." -ForegroundColor Yellow
    }
    Write-Host ""
}

# --- Register with Claude Code ------------------------------------------------------
if (Get-Command claude -ErrorAction SilentlyContinue) {
    try { & claude mcp remove $Name -s user 2>&1 | Out-Null } catch { }
    # Splat as an array: writing `--` inline gets swallowed by PowerShell's parameter binder,
    # and claude then reads --lan-hosts as one of its own options.
    $mcpArgs = @('mcp', 'add', $Name, '--scope', 'user', '--', 'node', $browserArg, '--port', "$Port")
    if ($LanHosts) { $mcpArgs += @('--lan-hosts', $LanHosts) }
    & claude @mcpArgs
    if ($LASTEXITCODE -eq 0) {
        Write-Host "registered MCP '$Name' with Claude Code" -ForegroundColor Green
    } else {
        Write-Host "claude mcp add failed (exit $LASTEXITCODE)" -ForegroundColor Red
    }
} else {
    Write-Host "claude CLI not found - register manually:" -ForegroundColor Yellow
    # Quote the separator: PowerShell strips a bare -- before claude.ps1 ever sees it.
    Write-Host "  claude mcp add $Name --scope user `"--`" node `"$browserArg`" --lan-hosts `"$LanHosts`""
}

# --- Codex uses its own config; print it rather than editing their TOML -------------
Write-Host ""
Write-Host "For Codex, add this to ~/.codex/config.toml:" -ForegroundColor Cyan
Write-Host ""
Write-Host "  [mcp_servers.$Name]"
Write-Host "  command = `"node`""
if ($LanHosts) {
    Write-Host "  args = [`"$browserArg`", `"--port`", `"$Port`", `"--lan-hosts`", `"$LanHosts`"]"
} else {
    Write-Host "  args = [`"$browserArg`", `"--port`", `"$Port`"]"
}
Write-Host ""
Write-Host "To route more hosts via your ISP, add them one per line to:" -ForegroundColor Cyan
Write-Host "  $userFile"
Write-Host "No reinstall or restart needed - a running browser picks up changes."
Write-Host ""
Write-Host "Restart the agent to pick up the new server." -ForegroundColor Cyan
Write-Host ""
