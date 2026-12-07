#!/usr/bin/env bash
# PeerDesk Agent — Linux installer
# Usage:
#   curl -sSL https://raw.githubusercontent.com/Ancyent/peerdesk/main/scripts/deploy/install.sh \
#     | sudo bash -s -- --server=https://api.example.com --api-key=YOUR_TOKEN
#
# Optional flags:
#   --no-auto-update          do not let the agent update itself
#   --update-interval <N><u>  how often the agent checks for updates
#                             (units: m (minutes), h (hours), d (days), w (weeks); e.g. 30m, 24h, 7d, 2w; default 24h)
#                             Valid range: 5m to 90d.
#
# Uninstall:
#   sudo bash install.sh --uninstall           # remove the service and the agent binary
#   sudo bash install.sh --uninstall --purge   # also delete the peer ID, config and log

set -euo pipefail

# PEERDESK_INSTALL_DIR is for tests only (they install into a temp dir);
# it is not a supported install option - real installs use /usr/local/bin.
INSTALL_DIR="${PEERDESK_INSTALL_DIR:-/usr/local/bin}"
BINARY_NAME="peerdesk-agent"
# Likewise test-only: where the service keeps its identity/config (HOME=/root in
# the unit, see LINUX_SERVICE_HOME in the agent) and its log file.
SERVICE_HOME="${PEERDESK_SERVICE_HOME:-/root}"
LOG_FILE="${PEERDESK_LOG_FILE:-/var/log/peerdesk-agent.log}"
UNIT_FILE="/etc/systemd/system/peerdesk-agent.service"

API_KEY=""
SERVER=""
PASSWORD=""
HEADLESS=0
GUI=0
NO_AUTO_UPDATE=0
UPDATE_INTERVAL=""
UNINSTALL=0
PURGE=0

INTERVAL_HELP="units: m (minutes), h (hours), d (days), w (weeks); e.g. 30m, 24h, 7d, 2w; default 24h"

# Validates and normalizes $1 (trimmed, lowercase) into UPDATE_INTERVAL.
# Accepts an integer plus a unit, 5m to 90d inclusive.
validate_update_interval() {
  local raw="$1" v num unit mins
  v="$(printf '%s' "$raw" | tr -d '[:space:]' | tr 'MHDW' 'mhdw')"
  if [[ ! "$v" =~ ^[0-9]+[mhdw]$ ]] || [[ ${#v} -gt 8 ]]; then
    echo "ERROR: invalid --update-interval '${raw}' (${INTERVAL_HELP}; range 5m to 90d)" >&2
    exit 1
  fi
  num="${v%?}"
  unit="${v: -1}"
  num=$((10#$num))
  case $unit in
    m) mins=$num ;;
    h) mins=$((num * 60)) ;;
    d) mins=$((num * 1440)) ;;
    w) mins=$((num * 10080)) ;;
  esac
  if [[ $mins -lt 5 || $mins -gt 129600 ]]; then
    echo "ERROR: --update-interval '${raw}' is out of range, use 5m to 90d (${INTERVAL_HELP})" >&2
    exit 1
  fi
  UPDATE_INTERVAL="$v"
}

while [[ $# -gt 0 ]]; do
  arg="$1"
  case $arg in
    --api-key=*)  API_KEY="${arg#*=}" ;;
    --server=*)   SERVER="${arg#*=}" ;;
    --password=*) PASSWORD="${arg#*=}" ;;
    --headless)   HEADLESS=1 ;;
    --gui)        GUI=1 ;;
    --no-auto-update) NO_AUTO_UPDATE=1 ;;
    --uninstall)  UNINSTALL=1 ;;
    --purge)      PURGE=1 ;;
    --update-interval=*) validate_update_interval "${arg#*=}" ;;
    --update-interval)
      if [[ $# -lt 2 ]]; then
        echo "ERROR: --update-interval needs a value (${INTERVAL_HELP})" >&2
        exit 1
      fi
      shift
      validate_update_interval "$1"
      ;;
    *) echo "Unknown argument: $arg"; exit 1 ;;
  esac
  shift
done

if [[ "$PURGE" -eq 1 && "$UNINSTALL" -eq 0 ]]; then
  echo "ERROR: --purge only applies together with --uninstall." >&2
  exit 1
fi

# -- Uninstall -----------------------------------------------------------------
if [[ "$UNINSTALL" -eq 1 ]]; then
  if [[ $EUID -ne 0 ]]; then
    echo "Run as root: sudo bash $0 $*"
    exit 1
  fi
  AGENT="${INSTALL_DIR}/${BINARY_NAME}"
  if [[ -x "$AGENT" ]]; then
    echo "==> Removing the systemd service..."
    if ! "$AGENT" --uninstall-service; then
      echo "ERROR: '${AGENT} --uninstall-service' failed; nothing else was removed." >&2
      exit 1
    fi
  elif [[ -f "$UNIT_FILE" ]]; then
    # Binary already gone: remove the registration directly.
    echo "==> ${AGENT} is missing; removing the service unit directly..."
    systemctl stop peerdesk-agent 2>/dev/null || true
    systemctl disable peerdesk-agent 2>/dev/null || true
    rm -f "$UNIT_FILE"
    systemctl daemon-reload 2>/dev/null || true
  fi
  # The binary plus everything the self-updater keeps beside it.
  echo "==> Removing ${AGENT}..."
  rm -f "$AGENT" "${AGENT}.old" "${AGENT}.new" "${AGENT}.bad" "${INSTALL_DIR}/${BINARY_NAME}.update-state.json"
  if [[ "$PURGE" -eq 1 ]]; then
    echo "==> Removing ${SERVICE_HOME}/.config/peerdesk (peer ID, config) and ${LOG_FILE}..."
    rm -rf "${SERVICE_HOME}/.config/peerdesk"
    rm -f "$LOG_FILE"
  else
    echo "    Kept ${SERVICE_HOME}/.config/peerdesk (peer ID, config): a reinstall keeps the same machine."
    echo "    Add --purge to delete it too."
  fi
  echo "PeerDesk Agent uninstalled."
  exit 0
fi

# Auto-detect GUI vs headless when neither flag is given.
# The full agent links libxdo/pipewire/X11 and won't even load on a headless box.
if [[ "$HEADLESS" -eq 0 && "$GUI" -eq 0 ]]; then
  if [[ -n "${DISPLAY:-}" || -n "${WAYLAND_DISPLAY:-}" ]] || compgen -G "/tmp/.X11-unix/X*" >/dev/null 2>&1; then
    : # graphical session present -> keep the full GUI-capture agent
  else
    HEADLESS=1
    echo "==> No graphical session detected -> installing the headless agent (terminal mode)."
    echo "    Pass --gui to force the full GUI-capture agent instead."
  fi
fi

if [[ $EUID -ne 0 ]]; then
  echo "Run as root: sudo bash $0 $*"
  exit 1
fi

# Resolve the agent binary from the PeerDesk server, never from the GitHub API:
# GitHub allows 60 requests/hour per source IP (shared by every machine behind
# your NAT) and is unreachable from isolated networks. The server mirrors each
# release and serves it itself.
resolve_download_url() {
  local manifest asset
  if [[ -z "$SERVER" ]]; then
    echo "ERROR: --server=<url> is required to resolve the agent binary (e.g. --server=https://api.example.com)" >&2
    exit 1
  fi
  echo "==> Resolving agent binary from ${SERVER}..." >&2
  if ! manifest=$(curl -sSL -f "${SERVER}/api/releases/latest"); then
    echo "ERROR: ${SERVER}/api/releases/latest is unreachable or returned an HTTP error." >&2
    echo "       If the server is up, it may not have cached a release yet (cold start) -- wait and retry." >&2
    echo "       Otherwise, check that --server=${SERVER} is correct." >&2
    exit 1
  fi
  # Anchor to the agent's exact name shape in both branches. A bare
  # substring match on "headless" would also select a non-agent asset
  # (e.g. a viewer/CLI package) whose name merely contains that word.
  # The detached <asset>.sig shares the binary's prefix, so drop it too.
  if [[ "$HEADLESS" -eq 1 ]]; then
    asset=$(echo "$manifest" | grep -o '"name": *"peerdesk-agent-linux-x86_64-headless-v[^"]*"' | grep -v '\.sig"$' | head -1 | cut -d '"' -f 4)
  else
    asset=$(echo "$manifest" | grep -o '"name": *"peerdesk-agent-linux-x86_64-v[^"]*"' | grep -v '\.sig"$' | head -1 | cut -d '"' -f 4)
  fi
  if [[ -z "$asset" ]]; then
    echo "ERROR: no Linux agent binary in ${SERVER}/api/releases/latest" >&2
    echo "       The manifest was fetched but contains no matching Linux asset." >&2
    exit 1
  fi
  DOWNLOAD_URL="${SERVER}/api/releases/download/${asset}"
}

resolve_download_url

echo "==> Downloading ${DOWNLOAD_URL}..."
curl -sSL "$DOWNLOAD_URL" -o "${INSTALL_DIR}/${BINARY_NAME}"
chmod +x "${INSTALL_DIR}/${BINARY_NAME}"
echo "==> Installed to ${INSTALL_DIR}/${BINARY_NAME}"

# The agent auto-approves connections for headless installs, so the access
# password is the only gate. Generate one if the caller didn't pass --password,
# and print it below so the machine is actually reachable.
GENERATED_PW=0
if [[ -z "$PASSWORD" ]]; then
  PASSWORD="$( { LC_ALL=C tr -dc 'a-zA-Z0-9' < /dev/urandom | head -c 14; } 2>/dev/null || true )"
  GENERATED_PW=1
fi

ARGS=""
[[ -n "$SERVER"   ]] && ARGS="$ARGS --server=$SERVER"
[[ -n "$API_KEY"  ]] && ARGS="$ARGS --api-key=$API_KEY"
[[ -n "$PASSWORD" ]] && ARGS="$ARGS --password=$PASSWORD"
[[ "$NO_AUTO_UPDATE" -eq 1 ]] && ARGS="$ARGS --no-auto-update"
[[ -n "$UPDATE_INTERVAL" ]] && ARGS="$ARGS --update-interval $UPDATE_INTERVAL"

echo "==> Installing systemd service..."
# shellcheck disable=SC2086
"${INSTALL_DIR}/${BINARY_NAME}" --install-service $ARGS

PEER_ID=$("${INSTALL_DIR}/${BINARY_NAME}" --get-id 2>/dev/null || echo "unknown")

echo ""
echo "==============================================="
echo " PeerDesk Agent installed successfully!"
echo " Peer ID : ${PEER_ID}"
echo " Password: ${PASSWORD}"
echo " Service : systemctl status peerdesk-agent"
echo " Logs    : journalctl -u peerdesk-agent -f"
echo "==============================================="
if [[ "$GENERATED_PW" -eq 1 ]]; then
  echo " NOTE: password auto-generated — save it. Connect with Peer ID + Password."
  echo "       Pass --password=YOUR_PW to choose your own, or run:"
  echo "       sudo ${BINARY_NAME} --reset-password  (to rotate it later)"
  echo "       sudo ${BINARY_NAME} --set-password    (to choose your own later)"
fi
