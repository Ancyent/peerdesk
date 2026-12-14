#!/usr/bin/env bash
# Puts the app's own activity over the one `tauri android init` generates.
# Run after every init, before the build.
set -euo pipefail
cd "$(dirname "$0")/../desktop/src-tauri"

# More than one when the identifier changed since the last init.
mapfile -t targets < <(find gen/android/app/src/main/java -name MainActivity.kt)
[ ${#targets[@]} -gt 0 ] || { echo "No MainActivity.kt under gen/android. Run 'tauri android init' first."; exit 1; }
# A branded build has its own identifier, and so its own package.
for target in "${targets[@]}"; do
  package=$(sed -n 's/^package //p' "$target")
  sed "s/^package .*/package $package/" android/MainActivity.kt > "$target"
  echo "PeerDesk activity installed as $package.MainActivity"
done
