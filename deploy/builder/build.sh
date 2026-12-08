#!/usr/bin/env bash
# Build every Linux and Windows client and place them in the release cache.
#
# The cache is what server/api/release_cache.py serves, so once this finishes
# the Downloads page, install.sh and the updater all offer these artifacts with
# no code change anywhere.
#
# Set BRAND_DIR to a directory holding a brand.json and its icon to build a
# white-label client; leave it unset for the PeerDesk build, which produces
# exactly what it always has.
#
# This writes into the checkout it is pointed at: `npm ci` replaces
# desktop/node_modules, both target/ trees are filled with release objects, and
# the Windows cross-build generates
# desktop/src-tauri/gen/schemas/windows-schema.json. An unbranded build
# modifies no tracked file: the release version is stamped through TAURI_CONFIG
# and `cargo tauri build --config`, so a build killed with `docker rm -f`
# leaves the checkout exactly as it found it.
#
# A BRAND_DIR build additionally overwrites desktop/src-tauri/icons/, which IS
# tracked, because `cargo tauri icon` has nowhere else to put the generated set
# that tauri.conf.json names by path. So a branded build leaves the checkout
# dirty where an unbranded one does not; restore it with
# `git checkout desktop/src-tauri/icons` (and `git clean -fd` on the same path,
# for the extra sizes the generator emits) before building another brand.
# Forgetting that is not left to memory: an unbranded build refuses to start on
# a dirty icons directory, because it would otherwise publish the previous
# brand's icons in a PeerDesk release with every downstream check still green.
set -euo pipefail

VERSION="${VERSION:?VERSION must be set, e.g. VERSION=v1.2.3}"
CACHE_DIR="${CACHE_DIR:-/var/lib/peerdesk/releases}"
KEY="${UPDATER_KEY_PATH:?UPDATER_KEY_PATH must be set}"
: "${UPDATER_KEY_PASSWORD:?UPDATER_KEY_PASSWORD must be set}"

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CONF="$ROOT/desktop/src-tauri/tauri.conf.json"

# ── Preflight ────────────────────────────────────────────────────────────────
# Everything that can be known before the first compile is checked here, so a
# bad argument costs a second rather than the half hour it takes to reach the
# step that would have tripped over it.

# One version string feeds four packages, and the strictest of them sets the
# rule: an RPM Version field cannot contain a hyphen, and an MSI ProductVersion
# is three numeric fields and nothing else. A pre-release tag is therefore not
# something to trim quietly - trimming would ship an installer whose version
# disagrees with the tag it was built from. Refuse it and say why.
# The leading `v` is not cosmetic. web/public/install.sh resolves the agent by
# grepping the manifest for `peerdesk-agent-linux-x86_64-v[^"]*` (and the
# `-headless-v` variant), so an artifact named ...-1.2.3 is invisible to it: the
# build goes green, the cache fills, the Downloads page works, and every
# `install.sh` run fails with "no Linux agent binary". Cheaper to refuse here.
case "$VERSION" in
  v*) ;;
  *) echo "VERSION '${VERSION}' must start with 'v', e.g. v1.2.3." >&2
     echo "install.sh looks the agent up by the literal name shape" >&2
     echo "'peerdesk-agent-linux-x86_64-v...', so artifacts built without the" >&2
     echo "'v' are published but can never be installed." >&2
     exit 1 ;;
esac

NUMERIC="${VERSION#v}"
case "$NUMERIC" in
  *-*|*+*)
    echo "VERSION '${VERSION}' is a pre-release tag." >&2
    echo "An RPM Version cannot contain '-' and an MSI ProductVersion is three" >&2
    echo "numeric fields, so two of the four packages this builds cannot express" >&2
    echo "it. Tag the release x.y.z (e.g. v1.2.3) and re-run." >&2
    exit 1 ;;
esac
# Exactly major.minor.patch: the agent compares versions in that form, and a
# build stamped with anything else can never auto-update again.
if ! [[ "$NUMERIC" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "VERSION '${VERSION}' does not yield an x.y.z version" >&2
  exit 1
fi

# CACHE_DIR is emptied before it is repopulated, so a wrong value here is
# destructive. The checkout is mounted in this same container, which puts the
# dangerous value one typo away from the documented invocation.
case "$CACHE_DIR" in
  /*) ;;
  *) echo "CACHE_DIR must be an absolute path, got '${CACHE_DIR}'" >&2; exit 1 ;;
esac
# Compare resolved paths, not the strings as typed. A lexical comparison lets
# `/work/../work` and any symlinked spelling of the same directory slip past a
# guard that is the only thing standing between a typo and `rm -rf` over the
# source tree. `-m` because the cache directory legitimately may not exist yet;
# ROOT always does.
CACHE_DIR="$(realpath -m "$CACHE_DIR")"
ROOT="$(realpath "$ROOT")"
if [ "$CACHE_DIR" = "/" ]; then
  echo "CACHE_DIR must not be the filesystem root" >&2
  exit 1
fi
# Both directions, because both are destructive. The publish step empties
# CACHE_DIR, so a cache that CONTAINS the checkout deletes the sources being
# read - and a cache nested INSIDE the checkout (e.g. CACHE_DIR=/work/deploy)
# deletes them just as thoroughly one level down. Equality is caught by the
# first pattern, since `*` also matches the empty string.
case "$ROOT/" in
  "$CACHE_DIR"/*)
    echo "CACHE_DIR '${CACHE_DIR}' contains the checkout at '${ROOT}'." >&2
    echo "Publishing there would delete the source tree this build reads." >&2
    exit 1 ;;
esac
case "$CACHE_DIR/" in
  "$ROOT"/*)
    echo "CACHE_DIR '${CACHE_DIR}' is inside the checkout at '${ROOT}'." >&2
    echo "Publishing there would delete part of the source tree this build reads." >&2
    exit 1 ;;
esac

[ -r "$KEY" ] || { echo "UPDATER_KEY_PATH '${KEY}' is not readable" >&2; exit 1; }

# Agents install an update only when <asset>.sig verifies against a public key
# compiled into them. A self-hosted build must not trust the PeerDesk release
# key (the operator cannot sign with it) and must not ship unsigned agents (they
# could never update), so it uses the operator's own Ed25519 key, kept beside
# the updater key (agent-signing.pem in the same directory) and created on the
# first build. Every agent built here trusts only that key -
# PEERDESK_AGENT_PUBKEYS replaces the compiled-in default - so keep this file:
# losing it means agents built from it can only be updated by reinstalling them.
#
# AGENT_SIGNING_KEY_PATH overrides the location. docker-compose.yml sets it,
# because there the updater key is a single-file mount and the directory around
# it lives in the container, which `run --rm` throws away with the key in it.
command -v openssl >/dev/null || { echo "openssl is required to sign the agents" >&2; exit 1; }
AGENT_KEY="${AGENT_SIGNING_KEY_PATH:-$(dirname "$KEY")/agent-signing.pem}"
if [ ! -e "$AGENT_KEY" ]; then
  echo "    creating agent signing key ${AGENT_KEY} - back it up with the updater key"
  ( umask 077; mkdir -p "$(dirname "$AGENT_KEY")" \
      && openssl genpkey -algorithm ed25519 -out "$AGENT_KEY" ) || {
    echo "could not create the agent signing key at ${AGENT_KEY}" >&2
    exit 1
  }
fi
chmod 600 "$AGENT_KEY"
AGENT_PUBKEY="$(openssl pkey -in "$AGENT_KEY" -pubout -outform DER | tail -c 32 | base64 -w0)" || {
  echo "agent signing key ${AGENT_KEY} is not a readable Ed25519 key" >&2
  exit 1
}
[ "${#AGENT_PUBKEY}" = 44 ] || {
  echo "agent signing key ${AGENT_KEY} did not yield a 32-byte Ed25519 public key" >&2
  exit 1
}

# The brand profile decides the product name, the identifier, the update
# endpoint, the icon and every viewer artifact's name. Reading it here, before
# the first compile, is the whole reason Task 1's validation is strict: a
# non-square icon or an identifier that is not reverse-DNS raises ValueError,
# which under `set -e` aborts in a second rather than failing inside the
# Windows bundler twenty minutes in.
#
# BRAND_DIR unset yields the unbranded values below, which are the literals
# this script used before white-labelling existed.
BRAND_DIR="${BRAND_DIR:-}"
BRAND_JSON="$(python3 -c '
import json, sys
sys.path.insert(0, sys.argv[1])
import brand
p = brand.load_profile(sys.argv[2] or None)
print(json.dumps({
    "config": brand.tauri_config(p, sys.argv[3]),
    "prefix": brand.artifact_prefix(p),
    "product_name": p.product_name if p else "PeerDesk",
    "binary": (p.slug + ".exe") if p else "peerdesk-desktop.exe",
    "icon": str(p.icon) if p else "",
}))
' "$ROOT/deploy/builder" "$BRAND_DIR" "$NUMERIC")"

# Every field comes back out through the JSON parser. A product name may
# legitimately contain a quote or a brace, and reading the same string with
# grep or sed would corrupt it silently - producing an installer named after a
# fragment of the brand rather than failing.
brand_field() {
  python3 -c '
import json, sys
value = json.loads(sys.argv[1])[sys.argv[2]]
print(value if isinstance(value, str) else json.dumps(value))
' "$BRAND_JSON" "$1"
}
BRAND_CONFIG="$(brand_field config)"
PREFIX="$(brand_field prefix)"
BRAND_PRODUCT="$(brand_field product_name)"
BRAND_BINARY="$(brand_field binary)"
BRAND_ICON="$(brand_field icon)"

# `cargo tauri icon` overwrites the five tracked files under
# desktop/src-tauri/icons/ that tauri.conf.json names by path. An unbranded
# build has BRAND_ICON empty, so it never regenerates them - it compiles
# whatever is on disk. Left behind by a previous branded run, that is the
# previous brand's icons inside a PeerDesk release, and nothing downstream
# notices: [6/7] checks names and signatures, write_manifest records names and
# sizes, and the artifact signs and verifies cleanly. The only thing standing
# between that and a published release would be an operator remembering a
# manual restore, so the unbranded build refuses to start instead.
#
# A refusal rather than a trap-based restore, deliberately. A trap is defeated
# by exactly the `docker rm -f` that this script's version-stamping comment
# below cites as the reason Stage A's stamp-and-restore had to go, and it would
# silently discard an operator's own local icon edits. Refusing mutates nothing,
# so the SIGKILL-proof property is preserved.
#
# git's own error is left on stderr and the build refuses if the check cannot be
# made at all: an unbranded build must not inherit another brand's icons, and
# treating an unanswerable question as a pass is the failure this guard exists
# to prevent. But two ways of failing are not icon dirt and must not be reported
# as an unanswerable question:
#
#   * `safe.directory`. This image sets no USER, so it runs as root, while
#     compose mounts the operator's own checkout at /work. An operator who
#     cloned as themselves - the normal case - owns those files, and git then
#     refuses to operate on the tree at all. `-c safe.directory='*'` is scoped
#     to this one command and is not a trust decision of any weight here: the
#     container already compiles and links this checkout, so it trusts it far
#     more completely than reading .git could express.
#   * No .git at all, from a tarball or `git archive` export. That is a
#     legitimate way to have the sources and deserves its own message with a
#     remedy, not the generic "cannot determine" refusal.
git_here() { git -c safe.directory='*' -C "$ROOT" "$@"; }
if [ -z "$BRAND_ICON" ]; then
  if ! git_here rev-parse --git-dir >/dev/null 2>&1; then
    echo "'${ROOT}' is not a git repository, so whether desktop/src-tauri/icons" >&2
    echo "still holds the icons this release should ship cannot be checked." >&2
    echo "An unbranded build does not regenerate them, so a previous branded" >&2
    echo "build's icons would ship inside a PeerDesk release unnoticed." >&2
    echo "Either build from a git clone, or re-extract this export into a clean" >&2
    echo "directory first so desktop/src-tauri/icons is known-good, or set" >&2
    echo "BRAND_DIR to build a branded client, which regenerates them anyway." >&2
    exit 1
  fi
  if ! ICONS_DIRTY="$(git_here status --porcelain -- desktop/src-tauri/icons)"; then
    echo "cannot determine whether desktop/src-tauri/icons is clean (see git error above)." >&2
    echo "An unbranded build must not inherit a previous brand's icons and that" >&2
    echo "cannot be ruled out without git, so this is a refusal, not a warning." >&2
    exit 1
  fi
  if [ -n "$ICONS_DIRTY" ]; then
    echo "desktop/src-tauri/icons is dirty - a previous branded build left its icons there." >&2
    echo "An unbranded build does not regenerate them, so it would ship that brand's" >&2
    echo "icons in a PeerDesk release and every downstream check would still pass." >&2
    echo "Restore it first: git checkout desktop/src-tauri/icons && git clean -fd desktop/src-tauri/icons" >&2
    exit 1
  fi
fi

# Signing is not optional. A build that quietly produced unsigned artifacts
# would break auto-update for every client that installed them, and they would
# only find out at the next update.
#
# The Tauri CLI reads this variable as the key itself or, when the value names
# an existing file, as the path to it (see tauri-cli bundle.rs), so handing it
# a path keeps the key off the process list and out of the environment dump.
export TAURI_SIGNING_PRIVATE_KEY="$KEY"
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="$UPDATER_KEY_PASSWORD"

STAGE=""
PKG=""
# Set once the publish step starts staging into the cache. It has to be cleaned
# up on failure as well: the copy it holds is most likely to fail by filling the
# cache filesystem, and leaving the half-copy behind would keep that filesystem
# full after the build has gone.
INCOMING=""
cleanup() {
  [ -n "$STAGE" ] && rm -rf "$STAGE"
  [ -n "$PKG" ] && rm -rf "$PKG"
  [ -n "$INCOMING" ] && rm -rf "$INCOMING"
  return 0
}
trap cleanup EXIT
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM

STAGE="$(mktemp -d)"
PKG="$(mktemp -d)"

# The public key the shipped clients actually check updates against. Signatures
# are verified against this rather than against the private key we just signed
# with, because the failure being guarded is precisely the two disagreeing.
PUBKEY_FILE="$PKG/updater.pub"
python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["plugins"]["updater"]["pubkey"])' \
  "$CONF" | base64 -d > "$PUBKEY_FILE"

# Sign a scratch file and verify it. Proves the key is readable, the password is
# right, and - the part no existence check can reach - that this key matches the
# pubkey compiled into the clients. Getting that wrong yields a green build
# whose updates every installed client silently rejects.
sign_updater_artifact() {
  env -u TAURI_SIGNING_PRIVATE_KEY cargo tauri signer sign \
    --private-key-path "$KEY" \
    --password "$UPDATER_KEY_PASSWORD" \
    "$1" >/dev/null
}

verify_updater_signature() {
  local artifact="$1"
  local decoded="$PKG/$(basename "$artifact").minisig"
  [ -s "$artifact.sig" ] || { echo "no signature for $(basename "$artifact")" >&2; return 1; }
  base64 -d "$artifact.sig" > "$decoded" 2>/dev/null \
    || { echo "signature for $(basename "$artifact") is not base64" >&2; return 1; }
  # stdout only: minisign's stderr carries the real cause when the failure is
  # not a mismatch at all (missing binary, unreadable pubkey, malformed input).
  # Swallowing it turned every such breakage into a misleading "does not verify".
  minisign -V -p "$PUBKEY_FILE" -x "$decoded" -m "$artifact" >/dev/null \
    || { echo "signature for $(basename "$artifact") does not verify against the pubkey in tauri.conf.json" >&2; return 1; }
}

echo "==> ${BRAND_PRODUCT} ${VERSION} -> ${CACHE_DIR}"

echo "[0/7] signing key self-test"
printf 'peerdesk signing self-test\n' > "$PKG/keycheck"
sign_updater_artifact "$PKG/keycheck"
verify_updater_signature "$PKG/keycheck" || {
  echo "the updater key does not match the pubkey in tauri.conf.json - refusing to build" >&2
  exit 1
}

# Stamp the release version - and, when branded, the product name, identifier,
# binary name, window title and update endpoint - into the app itself. Without
# the version the bundles carry whatever the checkout happens to hold, and a
# client that installs the update still reports the old version afterwards, so
# the server offers it the same update forever.
#
# Tauri reads this in two places and needs both. tauri-build merges TAURI_CONFIG
# into the config it compiles in, which is what reaches the Windows viewer --
# that one is built by a plain `cargo build`, where the CLI never runs. The CLI
# merges --config into its own view, which is what stamps the deb/rpm/AppImage
# metadata; it sets TAURI_CONFIG for its children but never reads it, so the
# variable alone would leave those packages on the wrong version.
#
# Doing it this way means the build writes no tracked file at all, so a
# container killed with `docker rm -f` leaves nothing behind. Stage A stamped
# tauri.conf.json in place and restored it on exit, which a SIGKILL defeated.
TAURI_CONFIG="$BRAND_CONFIG"
export TAURI_CONFIG
echo "    app version stamped to ${NUMERIC}"

echo "[1/7] frontend"
cd "$ROOT/desktop"
npm ci
npm run build

# The one part of a brand that cannot travel through TAURI_CONFIG: bundle.icon
# and app.trayIcon.iconPath are paths, so the files at those paths have to be
# the operator's. Generating them here rather than earlier keeps the unbranded
# build's promise that it touches no tracked file - this runs only when a
# profile supplied an icon.
if [ -n "$BRAND_ICON" ]; then
  echo "    generating icons from $(basename "$BRAND_ICON")"
  cargo tauri icon "$BRAND_ICON" -o "$ROOT/desktop/src-tauri/icons"
fi

echo "[2/7] agent, Linux and Windows"
cd "$ROOT"
# Read at compile time by agent/src/update: the trusted update key and the
# version the agent reports. Exported for all three builds below; cargo tracks
# both, so a cached target/ is rebuilt when either changes.
export PEERDESK_AGENT_PUBKEYS="$AGENT_PUBKEY"
export PEERDESK_VERSION="$NUMERIC"
echo "    agents trust ${AGENT_PUBKEY} and report ${NUMERIC}"
# Full GUI host first, and copied out before the headless build overwrites it -
# both land on the same target/release/peerdesk-agent path.
cargo build -p peerdesk-agent --release
cp target/release/peerdesk-agent          "$STAGE/peerdesk-agent-linux-x86_64-${VERSION}"
# --no-default-features drops xcap/openh264/enigo/arboard/cpal, so this binary
# links no pipewire/X11/ALSA and starts on the minimal and headless servers its
# name points at. Copying the GUI binary twice, as an earlier revision did,
# produced a "headless" artifact that could not start on any of them.
cargo build -p peerdesk-agent --release --no-default-features
cp target/release/peerdesk-agent          "$STAGE/peerdesk-agent-linux-x86_64-headless-${VERSION}"
# Static C/C++ runtimes for every Windows build below (agent and viewer).
# shellcheck source=scripts/windows-gnu-static.sh
source "$ROOT/scripts/windows-gnu-static.sh"
pd_windows_gnu_static_env
cargo build -p peerdesk-agent --release --target x86_64-pc-windows-gnu
pd_check_no_mingw_runtime_dlls target/x86_64-pc-windows-gnu/release/peerdesk-agent.exe
cp target/x86_64-pc-windows-gnu/release/peerdesk-agent.exe \
                                          "$STAGE/peerdesk-agent-windows-x86_64-${VERSION}.exe"
unset PEERDESK_AGENT_PUBKEYS PEERDESK_VERSION

# The version stamp travels through an environment variable and nothing fails
# loudly if it does not arrive: the agent would report the crate version, and
# the server would offer it the same update forever. The headless build links
# no desktop libraries, so it can run here. It runs from a scratch copy, before
# the signing step below reads the agent key.
PROBE="$PKG/agent-version-probe"
cp "$STAGE/peerdesk-agent-linux-x86_64-headless-${VERSION}" "$PROBE"
chmod +x "$PROBE"
AGENT_REPORTS="$("$PROBE" --version)"
rm -f "$PROBE"
[ "$AGENT_REPORTS" = "peerdesk-agent ${NUMERIC}" ] || {
  echo "the built agent reports '${AGENT_REPORTS}', not 'peerdesk-agent ${NUMERIC}'" >&2
  exit 1
}
echo "    agent reports ${NUMERIC}"

# Signed here and verified against the public key the agents were just built
# with; any failure stops the build (set -e), so no agent reaches the cache
# without a .sig that agent will accept.
"$ROOT/scripts/sign-agent-assets.sh" "$AGENT_KEY" "$AGENT_PUBKEY" \
  "$STAGE/peerdesk-agent-linux-x86_64-${VERSION}" \
  "$STAGE/peerdesk-agent-linux-x86_64-headless-${VERSION}" \
  "$STAGE/peerdesk-agent-windows-x86_64-${VERSION}.exe"

echo "[3/7] viewer, Linux bundles"
# The supported path: host and target agree, so the Tauri CLI bundles normally.
cd "$ROOT/desktop"
BUNDLE=src-tauri/target/release/bundle
# A bundler that exits zero without emitting anything would otherwise leave the
# previous run's bundle here to be published under the new tag.
rm -rf "$BUNDLE"
cargo tauri build --config "$TAURI_CONFIG"
cp "$BUNDLE"/deb/*.deb               "$STAGE/${PREFIX}-viewer-linux-${VERSION}-amd64.deb"
cp "$BUNDLE"/rpm/*.rpm               "$STAGE/${PREFIX}-viewer-linux-${VERSION}-x86_64.rpm"
cp "$BUNDLE"/appimage/*.AppImage     "$STAGE/${PREFIX}-viewer-linux-${VERSION}.AppImage"
cp "$BUNDLE"/appimage/*.AppImage.sig "$STAGE/${PREFIX}-viewer-linux-${VERSION}.AppImage.sig"

# Read the Debian package name out of the package Tauri just built rather than
# deriving it: Tauri's sanitisation rule is its own (it turns "PeerDesk" into
# "peer-desk", splitting at the case boundary), and a reimplementation here
# would drift from it. The Downloads page prints this in its uninstall
# instructions, so a wrong value is a command that fails on the operator's
# machine.
LINUX_PACKAGE="$(dpkg-deb -f "$STAGE/${PREFIX}-viewer-linux-${VERSION}-amd64.deb" Package)"
echo "    linux package name: ${LINUX_PACKAGE}"

echo "[4/7] viewer, Windows binary"
# Compiles fine cross-platform; only the bundling has to be done by hand.
#
# `--features tauri/custom-protocol` is what `cargo tauri build` adds on its
# own (tauri-cli interface/rust.rs) and a plain `cargo build` does not. Without
# it Tauri builds in dev mode: the frontend is not embedded and the window
# loads build.devUrl, http://localhost:1420, instead. Every Windows viewer this
# script built before the first real-Windows test did exactly that, behind a
# green build; the check after the build is what keeps it from coming back.
cargo build --release --features tauri/custom-protocol \
  --target x86_64-pc-windows-gnu --manifest-path src-tauri/Cargo.toml
WIN_RELEASE=src-tauri/target/x86_64-pc-windows-gnu/release
pd_check_no_mingw_runtime_dlls "$WIN_RELEASE/peerdesk-desktop.exe"
# The embedded asset table is keyed by each file's path under dist/, and Vite
# content-hashes every asset name, so each of those names appearing in the
# binary is evidence that this build's frontend is inside it. A dev-mode
# binary contains none of them.
for asset in dist/assets/*; do
  grep -q -a -F "$(basename "$asset")" "$WIN_RELEASE/peerdesk-desktop.exe" || {
    echo "the Windows viewer does not embed $(basename "$asset")" >&2
    echo "it was built without tauri/custom-protocol and would load" >&2
    echo "http://localhost:1420 instead of its own frontend" >&2
    exit 1
  }
done
echo "    the Windows viewer embeds the frontend"
# The windows-gnu viewer imports WebView2Loader.dll; an MSVC build links the
# loader statically, which is why the official installers never ship it. The
# webview2-com-sys build script drops the x64 copy beside the binary, and both
# installers install it beside the exe: without it the viewer exits with
# 0xC0000135 (STATUS_DLL_NOT_FOUND) before showing anything.
# Captured first rather than piped into `grep -q`: grep exits at the first
# match, objdump dies of SIGPIPE, and under pipefail that reads as "not found".
WIN_IMPORTS="$(x86_64-w64-mingw32-objdump -p "$WIN_RELEASE/peerdesk-desktop.exe")"
grep -q "DLL Name: WebView2Loader.dll" <<<"$WIN_IMPORTS" || {
  echo "the Windows viewer no longer imports WebView2Loader.dll; drop it from" >&2
  echo "the installers rather than ship a DLL nothing loads" >&2
  exit 1
}
[ -s "$WIN_RELEASE/WebView2Loader.dll" ] || {
  echo "WebView2Loader.dll is missing from $WIN_RELEASE" >&2
  exit 1
}

echo "[5/7] Windows installers"
# mainBinaryName renames what Tauri's own bundler emits, which covers the Linux
# packages. It does not reach this file: the Windows viewer is a plain
# `cargo build`, whose output name comes from [[bin]] name in
# desktop/src-tauri/Cargo.toml and is therefore peerdesk-desktop.exe for every
# brand. So the rename happens on the copy into the packaging directory, and
# both installers are told the name they will find there.
cp "$WIN_RELEASE/peerdesk-desktop.exe" "$PKG/$BRAND_BINARY"
cp "$WIN_RELEASE/WebView2Loader.dll" "$PKG/"
# Icon for both installers and the Add/Remove Programs entry. A branded build
# has already regenerated this file from the brand's icon (see above).
cp "$ROOT/desktop/src-tauri/icons/icon.ico" "$PKG/app.ico"
cp "$ROOT"/deploy/builder/installers/peerdesk-viewer.wxs "$PKG/"
cp "$ROOT"/deploy/builder/installers/peerdesk-viewer.nsi "$PKG/"
(
  cd "$PKG"
  # `-a x64` is load-bearing and cannot live in the .wxs: wixl ignores
  # Package/@Platform (it warns "no property named 'Platform'" and carries
  # on). Without the flag the package is marked "Intel", Windows Installer
  # redirects ProgramFiles64Folder to "Program Files (x86)", and the 64-bit
  # viewer lands there, as the first install on real Windows showed.
  # webview2_check.py reads the summary information and fails the build if
  # the package is not x64.
  wixl -a x64 \
       -D Version="$NUMERIC" \
       -D ProductName="$BRAND_PRODUCT" \
       -D BinaryName="$BRAND_BINARY" \
       -o "$STAGE/${PREFIX}-viewer-windows-${VERSION}-x64.msi" peerdesk-viewer.wxs
  # wixl leaves File.Version empty, and an MSI whose binaries look
  # unversioned loses them on every major upgrade (exit 0, entry updated,
  # Program Files directory gone: seen on real Windows). This fills the
  # column from each packaged binary's own version resource, as WiX would.
  python3 "$ROOT/deploy/builder/stamp_file_versions.py" \
    "$STAGE/${PREFIX}-viewer-windows-${VERSION}-x64.msi" "$PKG"
  makensis -DVERSION="$NUMERIC" \
           -DICON=app.ico \
           -DPRODUCT_NAME="$BRAND_PRODUCT" \
           -DBINARY_NAME="$BRAND_BINARY" \
           -DOUTFILE="$STAGE/${PREFIX}-viewer-windows-${VERSION}-x64-setup.exe" \
           peerdesk-viewer.nsi
)

# The setup .exe is an updater artifact, so it needs a detached signature the
# same way the AppImage does. The MSI is not offered as an update, so it has none.
#
# TAURI_SIGNING_PRIVATE_KEY has to come off the environment for this one call.
# `signer sign` binds that variable to `--private-key`, which is declared
# `conflicts_with("private_key_path")`, so leaving it set makes the explicit
# path flag a hard error - and it cannot simply be dropped either, because
# `signer sign` reads `--private-key` as the key itself with none of the
# "is this a file?" handling that the bundler applies to the same variable.
sign_updater_artifact "$STAGE/${PREFIX}-viewer-windows-${VERSION}-x64-setup.exe"

echo "[6/7] verify the staged artifacts"
# Every step above can exit zero and leave nothing behind - a glob that matched
# a stale file, a bundler that skipped a target. Name what has to exist and
# fail here rather than publishing a half release into the cache.
#
# The agent entries stay literal on purpose. The agent is not white-labelled -
# install.sh resolves it by grepping the manifest for the literal name shape
# `peerdesk-agent-linux-x86_64-v...`, so a branded prefix there would publish
# an agent that can never be installed.
expected=(
  "peerdesk-agent-linux-x86_64-${VERSION}"
  "peerdesk-agent-linux-x86_64-${VERSION}.sig"
  "peerdesk-agent-linux-x86_64-headless-${VERSION}"
  "peerdesk-agent-linux-x86_64-headless-${VERSION}.sig"
  "peerdesk-agent-windows-x86_64-${VERSION}.exe"
  "peerdesk-agent-windows-x86_64-${VERSION}.exe.sig"
  "${PREFIX}-viewer-linux-${VERSION}-amd64.deb"
  "${PREFIX}-viewer-linux-${VERSION}-x86_64.rpm"
  "${PREFIX}-viewer-linux-${VERSION}.AppImage"
  "${PREFIX}-viewer-linux-${VERSION}.AppImage.sig"
  "${PREFIX}-viewer-windows-${VERSION}-x64.msi"
  "${PREFIX}-viewer-windows-${VERSION}-x64-setup.exe"
  "${PREFIX}-viewer-windows-${VERSION}-x64-setup.exe.sig"
)
for name in "${expected[@]}"; do
  [ -s "$STAGE/$name" ] || { echo "missing or empty artifact: $name" >&2; exit 1; }
done

# The version reaches the packages through TAURI_CONFIG and --config, neither of
# which fails loudly if it does not arrive: the bundle would simply carry
# whatever tauri.conf.json holds, be published under the new tag, and every
# client that installed it would report the old version and be offered the same
# update forever. The deb records what the bundler actually stamped, so one
# field read here turns that into a build failure. Cheap insurance - this stage
# had three plan-level assertions turn out to be blind.
DEB_VERSION="$(dpkg-deb -f "$STAGE/${PREFIX}-viewer-linux-${VERSION}-amd64.deb" Version)"
[ "$DEB_VERSION" = "$NUMERIC" ] || {
  echo "the built .deb carries version '${DEB_VERSION}', not '${NUMERIC}'" >&2
  echo "The version stamp did not reach the bundler, so this release would be" >&2
  echo "published under ${VERSION} while reporting itself as ${DEB_VERSION}." >&2
  exit 1
}
echo "    packaged version matches ${NUMERIC}"

# A .sig existing proves only that a file was written. These are what every
# installed client checks before applying an update, so check them the same way
# the client will.
verify_updater_signature "$STAGE/${PREFIX}-viewer-linux-${VERSION}.AppImage"
verify_updater_signature "$STAGE/${PREFIX}-viewer-windows-${VERSION}-x64-setup.exe"
echo "    both updater signatures verify against the shipped pubkey"

# wixl accepts a peerdesk-viewer.wxs missing the WebView2 detection/bootstrap
# block exactly as happily as one carrying it, so a staged, well-signed MSI
# can still be one that installs and then never starts on a machine without
# the runtime already present. webview2_check.py compares the built MSI's
# RegLocator, AppSearch, CustomAction and InstallExecuteSequence tables
# against what the official Tauri-built installer carries, and prints every
# difference to stderr itself. It checks the registry searches, that the
# AppSearch standard action is sequenced to run them, the download action's
# Target (URL, /silent, /install, the TLS 1.2 clause), its deferred and
# return-code Type bits, and that it is scheduled inside the install
# transaction. It compares no tables wholesale, and it does not read the
# Property table, so it cannot see the executable path a custom action
# resolves at install time; passing this is necessary, not sufficient,
# evidence the installer works.
#
# It also checks the upgrade path, which wixl lets drift just as quietly:
# RemoveExistingProducts must sit at 1501, inside the install transaction (the
# reason a failed WebView2 step on an upgrade restores the previous version,
# as docs/RUNBOOK.md promises), and the Upgrade and LaunchCondition tables must
# replace an older or same-version install and refuse to run over a newer one.
python3 "$ROOT/deploy/builder/webview2_check.py" \
  "$STAGE/${PREFIX}-viewer-windows-${VERSION}-x64.msi" || {
  echo "the MSI is missing WebView2 bootstrap or upgrade machinery (differences above)" >&2
  echo "shipping it would install a client that may never start on a machine" >&2
  echo "without the WebView2 runtime, or an upgrade that can lose the previous" >&2
  echo "version or install beside it" >&2
  exit 1
}
echo "    MSI carries the expected WebView2 bootstrap and upgrade machinery"

echo "[7/7] publish"
mkdir -p "$CACHE_DIR"
# Copy in beside the live release first, and only replace it once the whole set
# has landed. Deleting first would mean a copy that runs out of disk halfway -
# which this build has done - leaves the cache holding a partial release and no
# manifest, recoverable only by re-running the entire build.
INCOMING="$CACHE_DIR/.incoming"
rm -rf "$INCOMING"
mkdir -p "$INCOMING"
# From here the trap owns it, so a failed copy does not leave the cache
# filesystem full.
cp "$STAGE"/* "$INCOMING/"
python3 "$ROOT/deploy/builder/write_manifest.py" \
  "$INCOMING" "$VERSION" "Built locally." "$LINUX_PACKAGE"

# The swap itself moves within one filesystem, so it consumes no space and
# cannot fail the way the copy can. A directory holding two versions would leave
# the manifest describing files that are no longer the current release, so the
# old set goes in one step immediately before the new one lands.
find "$CACHE_DIR" -mindepth 1 -maxdepth 1 ! -name .incoming -exec rm -rf {} +
mv "$INCOMING"/* "$CACHE_DIR/"
rmdir "$INCOMING"

echo "==> done"
ls -la "$CACHE_DIR"
