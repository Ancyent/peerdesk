#!/usr/bin/env bash
set -euo pipefail

# build-macos.sh              for every Mac, Intel and Apple Silicon
# build-macos.sh --this-mac   for this Mac's processor only: half the time
#
# Needs macOS 13 or newer, Xcode's command line tools, Rust, Node.js, CMake
# and, for Intel Macs, NASM. What it signs with is
# read from the environment, under the names Tauri knows:
#   APPLE_SIGNING_IDENTITY   "Developer ID Application: ..." from your keychain
#   APPLE_ID, APPLE_PASSWORD, APPLE_TEAM_ID   to have Apple notarize the result
#                            (an app-specific password, not the account's)
#   TAURI_SIGNING_PRIVATE_KEY   to make the update files as well
# Without an identity it is signed with a certificate made here once, in your
# login keychain ("PeerDesk on this Mac"), and other Macs warn about it.
# macOS ties what you allow in System Settings to the signature: signed for
# nobody, every build would have to be taken off those lists and allowed anew.
# So keep that certificate, and sign every build you hand out with it: export
# it from Keychain Access (with its key) and keep the file somewhere safe.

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
# The video encoders. Without nasm the one for H.264 still builds for Intel,
# silently and several times slower.
command -v cmake &>/dev/null || missing "CMake" "brew install cmake"
case "$target" in
  aarch64-*) ;;
  *) command -v nasm &>/dev/null || missing "NASM" "brew install nasm" ;;
esac
info "Building PeerDesk for macOS ($target)..."

LOCAL_IDENTITY="PeerDesk on this Mac"

# Whether codesign can use the local certificate.
local_identity_works() {
  local probe works=1
  probe=$(mktemp)
  cp /usr/bin/true "$probe"
  codesign --force --sign "$LOCAL_IDENTITY" "$probe" 2>/dev/null && works=0
  rm -f "$probe"
  return $works
}

make_local_identity() {
  local dir
  dir=$(mktemp -d)
  cat > "$dir/cert.conf" <<EOF
[req]
distinguished_name = name
x509_extensions = use
prompt = no
[name]
CN = $LOCAL_IDENTITY
[use]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
EOF
  # The password only covers the file on its way into the keychain.
  /usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -config "$dir/cert.conf" \
      -keyout "$dir/key.pem" -out "$dir/cert.pem" 2>/dev/null \
    && /usr/bin/openssl pkcs12 -export -name "$LOCAL_IDENTITY" -passout pass:peerdesk \
      -inkey "$dir/key.pem" -in "$dir/cert.pem" -out "$dir/cert.p12" \
    && security import "$dir/cert.p12" -k "$HOME/Library/Keychains/login.keychain-db" \
      -P peerdesk -T /usr/bin/codesign >/dev/null \
    || info "The local certificate could not be made."
  rm -f "$dir"/cert.conf "$dir"/key.pem "$dir"/cert.pem "$dir"/cert.p12
  rmdir "$dir"
}

args=()
if [ -z "${APPLE_SIGNING_IDENTITY:-}" ]; then
  export APPLE_SIGNING_IDENTITY=-
  info "Signing with \"$LOCAL_IDENTITY\". If macOS asks for your login password, choose Always Allow."
  security find-certificate -c "$LOCAL_IDENTITY" &>/dev/null || make_local_identity
  if local_identity_works; then
    APPLE_SIGNING_IDENTITY=$LOCAL_IDENTITY
    args+=(--config '{"bundle":{"macOS":{"hardenedRuntime":false}}}')
  fi
  if [ "$APPLE_SIGNING_IDENTITY" = - ]; then
    info "Signed for nobody: after installing, take PeerDesk off the lists in System Settings and allow it anew."
  fi
elif [ -z "${APPLE_ID:-}" ]; then
  info "No APPLE_ID: signed but not notarized, so other Macs will warn."
fi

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
