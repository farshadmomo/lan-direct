#Requires -Version 5.1
<#
.SYNOPSIS
  Discovers the physical adapter to bind to in order to bypass an active VPN tunnel,
  then proves empirically that the bypass actually works on this machine.

.DESCRIPTION
  Emits one JSON object on stdout. Exits 0 only when the bypass is verified working;
  otherwise exits 1 with the reason both in the JSON and on stderr.

  Nothing here changes system state - it reads adapters/routes and makes two probe
  requests.

  NOTE: keep this file pure ASCII. Windows PowerShell 5.1 reads BOM-less UTF-8 as ANSI
  and a stray em dash will break the parser.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\lan-detect.ps1
#>
[CmdletBinding()]
param(
    [string]$Probe = 'https://api.ipify.org',
    [int]$TimeoutSec = 15
)

$ErrorActionPreference = 'Stop'

function Write-Result($obj, [int]$code) {
    $obj | ConvertTo-Json -Depth 4
    if ($code -ne 0 -and $obj.reason) { Write-Error $obj.reason -ErrorAction Continue }
    exit $code
}

# --- 1. Candidate physical adapters ------------------------------------------------
# -Physical is the clean discriminator: sing-tun, WireGuard, OpenVPN TAP, WARP and
# Hyper-V adapters are all virtual and drop out here regardless of vendor naming.
$candidates = @()
foreach ($a in (Get-NetAdapter -Physical -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'Up' })) {
    $cfg = Get-NetIPConfiguration -InterfaceIndex $a.ifIndex -ErrorAction SilentlyContinue
    if (-not $cfg) { continue }

    $gw = $cfg.IPv4DefaultGateway | Select-Object -First 1
    if (-not $gw -or $gw.NextHop -eq '0.0.0.0') { continue }   # no real way out, skip

    $ip = ($cfg.IPv4Address | Select-Object -First 1).IPAddress
    if (-not $ip -or $ip -like '169.254.*') { continue }        # APIPA, not usable

    $dnsEntry = $cfg.DNSServer | Where-Object { $_.AddressFamily -eq 2 } | Select-Object -First 1
    $iface = Get-NetIPInterface -InterfaceIndex $a.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue |
             Select-Object -First 1

    $candidates += [pscustomobject]@{
        adapter     = $a.Name
        description = $a.InterfaceDescription
        ifIndex     = $a.ifIndex
        lanIp       = $ip
        gateway     = $gw.NextHop
        lanDns      = if ($dnsEntry) { $dnsEntry.ServerAddresses | Select-Object -First 1 } else { $null }
        metric      = if ($iface) { $iface.InterfaceMetric } else { 9999 }
    }
}

if (-not $candidates) {
    Write-Result ([pscustomobject]@{
        bypassWorks = $false
        reason      = 'No up physical adapter with a real IPv4 default gateway. Connect to Wi-Fi/Ethernet first.'
    }) 1
}

$lan = $candidates | Sort-Object metric | Select-Object -First 1

# --- 2. Is a tunnel actually holding the default route? -----------------------------
$physIdx = @(Get-NetAdapter -Physical -ErrorAction SilentlyContinue | Select-Object -ExpandProperty ifIndex)
$tunnelIdx = Get-NetRoute -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.DestinationPrefix -in @('0.0.0.0/0', '0.0.0.0/1', '128.0.0.0/1') -and $_.InterfaceIndex -notin $physIdx } |
    Select-Object -ExpandProperty InterfaceIndex -Unique

$vpnAdapters = @()
foreach ($i in $tunnelIdx) {
    $n = (Get-NetAdapter -InterfaceIndex $i -ErrorAction SilentlyContinue).Name
    if ($n) { $vpnAdapters += $n }
}
$tunnelActive = [bool]$vpnAdapters

# --- 3. Fake-IP DNS? ----------------------------------------------------------------
# sing-box/clash fake-ip hands the OS resolver 198.18.x.x / 240.x placeholders that are
# only meaningful inside the tunnel. A bound socket would dial a fake address.
$fakeIpDns = $false
try {
    $a = Resolve-DnsName -Name 'example.com' -Type A -ErrorAction Stop |
         Where-Object { $_.Type -eq 'A' } | Select-Object -First 1
    if ($a -and $a.IPAddress -match '^(198\.1[89]\.|240\.)') { $fakeIpDns = $true }
} catch { }

# --- 4. Prove it, don't infer it ----------------------------------------------------
# curl.exe explicitly: in PowerShell 5.1 `curl` is an alias for Invoke-WebRequest.
function Get-Egress([string[]]$extra) {
    try {
        $out = (& curl.exe -s --max-time $TimeoutSec @extra $Probe) -join ''
        if ($out -match '^\d{1,3}(\.\d{1,3}){3}$') { return $out.Trim() }
        return $null
    } catch { return $null }
}

$directEgress = Get-Egress @()
$lanEgress    = Get-Egress @('--interface', $lan.lanIp)

$bypassWorks = [bool]($directEgress -and $lanEgress -and ($directEgress -ne $lanEgress))

$reason = $null
if (-not $bypassWorks) {
    # Probe failure first: with no egress IP to compare, nothing else we could say is known.
    if (-not $directEgress -or -not $lanEgress) {
        $reason = "Egress probe failed (could not reach $Probe). Check connectivity, then re-run."
    } elseif (-not $tunnelActive) {
        $reason = "No VPN tunnel is active - traffic already egresses via '$($lan.adapter)' ($directEgress). Nothing to bypass."
    } else {
        $reason = "Tunnel '$($vpnAdapters -join ', ')' is up, but binding to $($lan.lanIp) still egresses from $directEgress. " +
                  'The VPN is enforcing a kill-switch / strict-route (WFP filter). Fix it in the VPN client - ' +
                  'disable strict route, or add a direct/bypass routing rule.'
    }
}

$result = [pscustomobject]@{
    adapter      = $lan.adapter
    description  = $lan.description
    lanIp        = $lan.lanIp
    gateway      = $lan.gateway
    lanDns       = $lan.lanDns
    subnet       = ($lan.lanIp -replace '\.\d+$', '.0/24')
    tunnelActive = $tunnelActive
    vpnAdapter   = ($vpnAdapters -join ', ')
    directEgress = $directEgress
    lanEgress    = $lanEgress
    fakeIpDns    = $fakeIpDns
    bypassWorks  = $bypassWorks
    reason       = $reason
}

Write-Result $result ([int](-not $bypassWorks))
