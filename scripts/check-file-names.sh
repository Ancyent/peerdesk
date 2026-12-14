#!/usr/bin/env bash
# Fails if two tracked files differ only by letter case, with or without their
# extension. Windows and macOS take such names for the same file, so a build
# that passes on Linux breaks there: './placeTree' finds PlaceTree.tsx.
set -euo pipefail

hits="$( { git ls-files; git ls-files | sed -E 's/\.[^./]+$//'; } | sort -u |
  awk '{ l = tolower($0); if (l in seen) print seen[l] " <> " $0; seen[l] = $0 }')"

if [ -n "$hits" ]; then
  echo "ERROR: file names that differ only by letter case:" >&2
  echo "$hits" >&2
  exit 1
fi
echo "OK: no file names that differ only by letter case."
