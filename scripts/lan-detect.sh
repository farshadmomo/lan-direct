#!/usr/bin/env bash
# lan-direct - Linux/macOS counterpart of lan-detect.ps1.
#
# Discovers the physical interface to bind to in order to bypass an active VPN tunnel,
# then proves empirically that the bypass actually works on this machine.
#
# Emits one JSON object on stdout with the same keys as lan-detect.ps1, and exits 0 only
# when the bypass is verified working; otherwise exits 1 with the reason in the JSON and
# on stderr. Nothing here changes system state - it reads interfaces and routes, and makes
# a few probe requests.
#
#   ./lan-detect.sh [--probe URL] [--timeout SECONDS]

set -u

# Tried in order. More than one, because an ISP can filter any single echo service, and that
# must not read as a broken bypass.
PROBE='https://api.ipify.org https://ipv4.icanhazip.com https://checkip.amazonaws.com'
TIMEOUT=10

while [ $# -gt 0 ]; do
  case "$1" in
    --probe)   PROBE="${2:-}"; shift 2 ;;
    --timeout) TIMEOUT="${2:-}"; shift 2 ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) printf 'lan-detect: unknown argument %s\n' "$1" >&2; exit 2 ;;
  esac
done

OS="$(uname -s)"

# --- JSON helpers -------------------------------------------------------------------
jstr() {
  if [ -z "${1:-}" ]; then printf 'null'
  else printf '"%s"' "$(printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g')"; fi
}
jbool() { if [ "${1:-0}" = "1" ]; then printf 'true'; else printf 'false'; fi; }

# Prints the JSON object, then exits with the given code.
emit() {
  printf '{\n'
  printf '  "adapter": %s,\n'      "$(jstr "${ADAPTER:-}")"
  printf '  "description": %s,\n'  "$(jstr "${DESCRIPTION:-}")"
  printf '  "lanIp": %s,\n'        "$(jstr "${LAN_IP:-}")"
  printf '  "gateway": %s,\n'      "$(jstr "${GATEWAY:-}")"
  printf '  "lanDns": %s,\n'       "$(jstr "${LAN_DNS:-}")"
  printf '  "subnet": %s,\n'       "$(jstr "${SUBNET:-}")"
  printf '  "tunnelActive": %s,\n' "$(jbool "${TUNNEL_ACTIVE:-0}")"
  printf '  "vpnAdapter": %s,\n'   "$(jstr "${VPN_ADAPTER:-}")"
  printf '  "directEgress": %s,\n' "$(jstr "${DIRECT_EGRESS:-}")"
  printf '  "lanEgress": %s,\n'    "$(jstr "${LAN_EGRESS:-}")"
  printf '  "fakeIpDns": %s,\n'    "$(jbool "${FAKE_IP_DNS:-0}")"
  printf '  "bypassWorks": %s,\n'  "$(jbool "${BYPASS_WORKS:-0}")"
  printf '  "reason": %s\n'        "$(jstr "${REASON:-}")"
  printf '}\n'
  [ -n "${REASON:-}" ] && [ "${1:-0}" -ne 0 ] && printf 'lan-detect: %s\n' "$REASON" >&2
  exit "${1:-0}"
}

# --- 1. Which interfaces are physical? ------------------------------------------------
# Name-based exclusion on top of the per-OS test: some VPN clients register their tunnel
# as a real network service, which would otherwise sail through as "physical".
looks_virtual() {
  case "$1" in
    utun*|tun*|tap*|wg*|ppp*|ipsec*|gpd*|nekoray*|sing*|clash*|tailscale*|zt*|docker*|br-*|veth*|virbr*|lo)
      return 0 ;;
  esac
  return 1
}

physical_list() {
  if [ "$OS" = "Darwin" ]; then
    # -listnetworkserviceorder returns devices in the system's own priority order, which is
    # macOS's equivalent of an interface metric.
    networksetup -listnetworkserviceorder 2>/dev/null |
      awk -F'Device: ' '/Device: /{split($2, a, ")"); print a[1]}'
  else
    # A NIC backed by real hardware has a device symlink in sysfs; tun/tap/wg/bridges do not.
    for path in /sys/class/net/*; do
      [ -e "$path/device" ] || continue
      basename "$path"
    done
  fi
}

is_physical() {
  looks_virtual "$1" && return 1
  physical_list | grep -qx "$1"
}

iface_ip() {
  if [ "$OS" = "Darwin" ]; then
    ipconfig getifaddr "$1" 2>/dev/null
  else
    ip -4 -o addr show dev "$1" scope global 2>/dev/null |
      awk '{print $4}' | cut -d/ -f1 | head -1
  fi
}

iface_gateway() {
  if [ "$OS" = "Darwin" ]; then
    # The DHCP-advertised router, which survives a VPN taking over the default route.
    ipconfig getoption "$1" router 2>/dev/null | grep -v '^0\.0\.0\.0$'
  else
    ip -4 route show default dev "$1" 2>/dev/null | awk '{print $3; exit}'
  fi
}

iface_metric() {
  if [ "$OS" = "Darwin" ]; then
    printf '0'   # already returned in priority order
  else
    ip -4 route show default dev "$1" 2>/dev/null |
      awk '{for (i = 1; i < NF; i++) if ($i == "metric") {print $(i + 1); exit}}' | head -1
  fi
}

iface_desc() {
  if [ "$OS" = "Darwin" ]; then
    networksetup -listallhardwareports 2>/dev/null |
      awk -v d="$1" '/^Hardware Port: /{p = substr($0, 16)} /^Device: /{if ($2 == d) {print p; exit}}'
  else
    [ -L "/sys/class/net/$1/device/driver" ] &&
      basename "$(readlink -f "/sys/class/net/$1/device/driver")"
  fi
}

iface_dns() {
  if [ "$OS" = "Darwin" ]; then
    ipconfig getoption "$1" domain_name_server 2>/dev/null | grep -v '^0\.0\.0\.0$' | head -1
    return
  fi
  # systemd-resolved puts 127.0.0.53 in resolv.conf, which is useless as a --dns target, so
  # ask it for the link's real servers first. Match full dotted quads only: resolvectl prints
  # "Link 2 (eth0): 172.21.16.1" and a bare link index would otherwise pass for an address.
  local dns
  dns="$(resolvectl dns "$1" 2>/dev/null | tr ' ' '\n' |
    grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' | grep -v '^127\.' | head -1)"
  [ -n "$dns" ] || dns="$(awk '/^nameserver/ && $2 !~ /^127\./ {print $2; exit}' /etc/resolv.conf 2>/dev/null)"
  printf '%s' "$dns"
}

if [ "$OS" != "Darwin" ] && ! command -v ip >/dev/null 2>&1; then
  REASON="iproute2 is not installed ('ip' not on PATH). Install it, then re-run."
  emit 1
fi
if ! command -v curl >/dev/null 2>&1; then
  REASON="curl is not installed. Install it, then re-run - the bypass check needs it."
  emit 1
fi

# Best candidate: physical, has a usable IPv4, prefers one that owns a default route,
# then the lowest metric. Encoded as a sortable "hasGateway metric iface" line.
BEST="$(
  physical_list | while read -r ifc; do
    [ -n "$ifc" ] || continue
    looks_virtual "$ifc" && continue
    ip4="$(iface_ip "$ifc")"
    case "$ip4" in ''|169.254.*) continue ;; esac      # APIPA is not a usable source
    gw="$(iface_gateway "$ifc")"
    if [ -n "$gw" ]; then rank=0; else rank=1; fi
    metric="$(iface_metric "$ifc")"
    [ -n "$metric" ] || metric=9999
    printf '%s %06d %s\n' "$rank" "$metric" "$ifc"
  done | sort | head -1
)"

ADAPTER="${BEST##* }"

if [ -z "$ADAPTER" ]; then
  REASON="No up physical interface with a usable IPv4 address. Connect to Wi-Fi/Ethernet first."
  emit 1
fi

LAN_IP="$(iface_ip "$ADAPTER")"
GATEWAY="$(iface_gateway "$ADAPTER")"
LAN_DNS="$(iface_dns "$ADAPTER")"
DESCRIPTION="$(iface_desc "$ADAPTER")"
SUBNET="${LAN_IP%.*}.0/24"

# --- 2. Is a tunnel actually holding the default route? -------------------------------
# sing-box and friends often install 0.0.0.0/1 + 128.0.0.0/1 rather than replacing default,
# so all three prefixes count as owning the traffic.
if [ "$OS" = "Darwin" ]; then
  default_ifaces="$(
    netstat -rn -f inet 2>/dev/null | awk '
      /^Destination/ { for (i = 1; i <= NF; i++) if ($i == "Netif") col = i; next }
      col && ($1 == "default" || $1 == "0/1" || $1 == "128.0/1") { print $col }
    ' | sort -u
  )"
else
  default_ifaces="$(
    ip -4 route show 2>/dev/null | awk '
      $1 == "default" || $1 == "0.0.0.0/1" || $1 == "128.0.0.0/1" {
        for (i = 1; i < NF; i++) if ($i == "dev") print $(i + 1)
      }' | sort -u
  )"
fi

VPN_ADAPTER=''
# shellcheck disable=SC2086  # deliberate word split: one interface name per line
for ifc in $default_ifaces; do
  is_physical "$ifc" && continue
  if [ -z "$VPN_ADAPTER" ]; then VPN_ADAPTER="$ifc"; else VPN_ADAPTER="$VPN_ADAPTER, $ifc"; fi
done
if [ -n "$VPN_ADAPTER" ]; then TUNNEL_ACTIVE=1; else TUNNEL_ACTIVE=0; fi

# --- 3. Fake-IP DNS? ------------------------------------------------------------------
# sing-box/clash fake-ip hands the OS resolver 198.18.x.x / 240.x placeholders that only
# mean something inside the tunnel. A bound socket would dial a fake address.
FAKE_IP_DNS=0
if [ "$OS" = "Darwin" ]; then
  resolved="$(dscacheutil -q host -a name example.com 2>/dev/null | awk '/^ip_address: /{print $2; exit}')"
else
  resolved="$(getent ahostsv4 example.com 2>/dev/null | awk 'NR == 1 {print $1}')"
fi
case "$resolved" in 198.18.*|198.19.*|240.*) FAKE_IP_DNS=1 ;; esac

# --- 4. Prove it, don't infer it ------------------------------------------------------
egress() {
  local out url
  # shellcheck disable=SC2086  # deliberate word split: one URL per word
  for url in $PROBE; do
    out="$(curl -s --max-time "$TIMEOUT" "$@" "$url" 2>/dev/null | tr -d '\r\n ')"
    if printf '%s' "$out" | grep -Eq '^[0-9]+(\.[0-9]+){3}$'; then
      printf '%s' "$out"
      return
    fi
  done
}

DIRECT_EGRESS="$(egress)"
# --interface with an IP binds the source address - exactly what Node's localAddress does,
# which is the only thing worth testing here.
LAN_EGRESS="$(egress --interface "$LAN_IP")"

BYPASS_WORKS=0
if [ -n "$DIRECT_EGRESS" ] && [ -n "$LAN_EGRESS" ] && [ "$DIRECT_EGRESS" != "$LAN_EGRESS" ]; then
  BYPASS_WORKS=1
fi

REASON=''
if [ "$BYPASS_WORKS" != "1" ]; then
  # Probe failure first: with no egress IP to compare, nothing else we could say is known.
  if [ -z "$DIRECT_EGRESS" ] || [ -z "$LAN_EGRESS" ]; then
    REASON="Egress probe failed (could not reach $PROBE). Check connectivity, then re-run."
  elif [ "$TUNNEL_ACTIVE" != "1" ]; then
    REASON="No VPN tunnel is active - traffic already egresses via '$ADAPTER' ($DIRECT_EGRESS). Nothing to bypass."
  elif [ "$OS" = "Darwin" ]; then
    REASON="Tunnel '$VPN_ADAPTER' is up, but binding to $LAN_IP still egresses from $DIRECT_EGRESS. The VPN is enforcing a kill-switch or a scoped route. Fix it in the VPN client - disable strict route, or add a direct/bypass rule."
  else
    REASON="Tunnel '$VPN_ADAPTER' is up, but binding to $LAN_IP still egresses from $DIRECT_EGRESS. On Linux a source address alone does not override the routing table, so a policy rule (ip rule) or a kill-switch is still sending it through the tunnel. Add a rule that routes traffic from $LAN_IP via $GATEWAY, or disable strict route in the VPN client."
  fi
fi

emit "$((1 - BYPASS_WORKS))"
