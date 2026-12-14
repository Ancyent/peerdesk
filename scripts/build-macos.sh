#!/usr/bin/env bash
set -euo pipefail

# build-macos.sh              for every Mac, Intel and Apple Silicon
# build-macos.sh --this-mac   for this Mac's processor only: half the time
#
# Needs macOS 13 or newer, Xcode's command line tools, Rust and Node.js. What it signs with is
# read from the environment, under the names Tauri knows:
#   APPLE_SIGNING_IDENTITY   "Developer ID Application: ..." from your keychain
#   APPLE_ID, APPLE_PASSWORD, APPLE_TEAM_ID   to have Apple notarize the result
#                            (an app-specific password, not the account's)
#   TAURI_SIGNING_PRIVATE_KEY   to make the update files as well
# Without an identity the app is signed for nobody: it runs on the Mac that
# built it, others warn, and every build has to be allowed again in System
# Settings before it may record the screen.

GREEN='\033[0;32m'; BOLD='\033[1m'; NC='\033[0m'
info() { echo -e "${GREEN}[INFO]${NC} $*"; }

cd "$(dirname "$0")/.."

[ "$(uname -s)" = Darwin ] || { echo "This has to run on a Mac." >&2; exit 1; }

missing() { echo "Missing: $1. Install: $2" >&2; exit 1; }
xcode-select -p &>/dev/null || missing "Xcode's command line tools" "xcode-select --install"
command -v rustup &>/dev/null || missing "Rust (rustup)" "curl https://sh.rustup.rs -sSf | sh   (then open a new terminal)"
command -v npm &>/dev/null || missing "Node.js 20, 22 or newer" "the installer from https://nodejs.org"

case "${1:-}" in
  "")
    target=universal-apple-darwin
    rustup target add aarch64-apple-darwin x86_64-apple-darwin
    ;;
  --this-mac) target=$(rustc -vV | sed -n 's/^host: //p') ;;
  *) echo "Unknown option: $1" >&2; exit 1 ;;
esac
info "Building PeerDesk for macOS ($target)..."

if [ -z "${APPLE_SIGNING_IDENTITY:-}" ]; then
  info "No APPLE_SIGNING_IDENTITY: the app will run on this Mac only."
  export APPLE_SIGNING_IDENTITY=-
elif [ -z "${APPLE_ID:-}" ]; then
  info "No APPLE_ID: signed but not notarized, so other Macs will warn."
fi

args=()
if [ -z "${TAURI_SIGNING_PRIVATE_KEY:-}" ]; then
  info "No TAURI_SIGNING_PRIVATE_KEY: without update files."
  args+=(--config '{"bundle":{"createUpdaterArtifacts":false}}')
fi

# Install Tauri CLI if needed
if ! cargo tauri --version &>/dev/null 2>&1; then
  cargo install tauri-cli --version "^2" --locked
fi

cd desktop
npm ci --silent
npm run build

# The long form: an empty list is an error in the bash that macOS has.
cargo tauri build --target "$target" ${args[@]+"${args[@]}"}

echo ""
echo -e "${BOLD}Build complete!${NC}"
find "src-tauri/target/$target/release/bundle" -name "*.dmg" 2>/dev/null | while read f; do
  size=$(du -sh "$f" | cut -f1)
  echo "  $size  $f"
done
