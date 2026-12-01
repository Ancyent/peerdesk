#!/usr/bin/env bash
# Fails if a tracked PowerShell file contains non-ASCII bytes.
#
# Windows PowerShell 5.1 reads a BOM-less script as the ANSI code page
# (Windows-1252), not UTF-8. A UTF-8 em dash (E2 80 94) then decodes to
# characters that include a right double quote, which terminates any string it
# sits in -- the whole script fails to parse. Keep these files plain ASCII.
set -euo pipefail

set +e
hits="$(git grep -nIP '[^\x00-\x7F]' -- '*.ps1' '*.psm1' '*.psd1')"
rc=$?
set -e

if [ "$rc" -gt 1 ]; then
  echo "ERROR: git grep failed (exit $rc)" >&2
  exit "$rc"
fi

if [ -n "$hits" ]; then
  echo "ERROR: non-ASCII characters in PowerShell files:" >&2
  echo "$hits" >&2
  echo "" >&2
  echo "Windows PowerShell 5.1 misreads these and the script fails to parse. Use ASCII." >&2
  exit 1
fi
echo "OK: PowerShell files are ASCII."
