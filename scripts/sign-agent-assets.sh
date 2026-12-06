#!/usr/bin/env bash
# Sign agent release assets and prove each signature verifies.
#
#   sign-agent-assets.sh <private-key.pem> <pubkeys> <file>...
#
# <pubkeys> is the same comma-separated list of base64 raw 32-byte Ed25519
# public keys the agents are built to trust (PEERDESK_AGENT_PUBKEYS, or the
# constant in agent/src/update/pubkeys.rs). Every <file> gets <file>.sig: the
# base64 (standard, padded, one line) of the raw 64-byte Ed25519 signature over
# the file's exact bytes - the format agent/src/update/verify.rs reads.
#
# Each signature is then verified against the trusted public keys, not against
# the private key just used: the failure guarded here is the two disagreeing,
# which would publish a green release that every installed agent rejects.
# Any failure exits non-zero.
set -euo pipefail

if [ "$#" -lt 3 ]; then
  echo "usage: $0 <private-key.pem> <pubkeys> <file>..." >&2
  exit 2
fi
KEYFILE="$1"; PUBKEYS="$2"; shift 2

[ -s "$KEYFILE" ] || { echo "signing key '$KEYFILE' is missing or empty" >&2; exit 1; }
[ -n "${PUBKEYS//[[:space:],]/}" ] || { echo "no trusted public keys given" >&2; exit 1; }
command -v openssl >/dev/null || { echo "openssl not found" >&2; exit 1; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# Ed25519 SubjectPublicKeyInfo DER = this fixed 12-byte prefix + the raw 32-byte key.
pems=()
i=0
IFS=',' read -r -a keys <<< "$PUBKEYS"
for k in "${keys[@]}"; do
  k="$(printf '%s' "$k" | tr -d '[:space:]')"
  [ -n "$k" ] || continue
  raw="$WORK/pub$i.raw"
  printf '%s' "$k" | base64 -d > "$raw" 2>/dev/null \
    || { echo "trusted key '$k' is not base64" >&2; exit 1; }
  [ "$(stat -c %s "$raw")" = 32 ] || { echo "trusted key '$k' is not 32 bytes" >&2; exit 1; }
  { printf '\x30\x2a\x30\x05\x06\x03\x2b\x65\x70\x03\x21\x00'; cat "$raw"; } \
    | openssl pkey -pubin -inform DER -out "$WORK/pub$i.pem"
  pems+=("$WORK/pub$i.pem")
  i=$((i + 1))
done
[ "${#pems[@]}" -gt 0 ] || { echo "no usable trusted public keys" >&2; exit 1; }

for f in "$@"; do
  [ -s "$f" ] || { echo "agent asset '$f' is missing or empty" >&2; exit 1; }
  openssl pkeyutl -sign -rawin -inkey "$KEYFILE" -in "$f" | base64 -w0 > "$f.sig"

  base64 -d "$f.sig" > "$WORK/sig.bin" 2>/dev/null \
    || { echo "signature for $(basename "$f") is not base64" >&2; exit 1; }
  [ "$(stat -c %s "$WORK/sig.bin")" = 64 ] \
    || { echo "signature for $(basename "$f") is not 64 bytes" >&2; exit 1; }

  ok=0
  for pem in "${pems[@]}"; do
    if openssl pkeyutl -verify -rawin -pubin -inkey "$pem" \
         -in "$f" -sigfile "$WORK/sig.bin" >/dev/null 2>&1; then
      ok=1; break
    fi
  done
  [ "$ok" = 1 ] || {
    echo "signature for $(basename "$f") does not verify against the trusted agent public keys" >&2
    exit 1
  }
  echo "signed + verified: $(basename "$f")"
done
