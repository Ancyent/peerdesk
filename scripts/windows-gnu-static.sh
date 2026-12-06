# Source before cross-compiling for x86_64-pc-windows-gnu (scripts/build-windows-agent.sh,
# deploy/builder/build.sh).
#
# A C++ dependency (openh264) pulls in the C++ runtime. Linked the default way,
# the exe imports libstdc++-6.dll, which no Windows ships, and exits with
# 0xC0000135 before main. Link it, and the C runtime, statically instead. The
# library directory comes from the installed mingw g++, so no gcc version is
# hard-coded. (MSVC builds are covered by .cargo/config.toml.)

pd_windows_gnu_static_env() {
  local lib
  lib="$(x86_64-w64-mingw32-g++ -print-file-name=libstdc++.a 2>/dev/null || true)"
  if [[ "$lib" != /* ]]; then
    echo "ERROR: libstdc++.a for x86_64-w64-mingw32 not found; install g++-mingw-w64-x86-64" >&2
    return 1
  fi
  export CARGO_TARGET_X86_64_PC_WINDOWS_GNU_RUSTFLAGS="-C target-feature=+crt-static -L native=$(dirname "$lib")"
  export CXXSTDLIB_x86_64_pc_windows_gnu="static=stdc++"
}

# Fail when a built exe still imports a mingw runtime DLL.
pd_check_no_mingw_runtime_dlls() {
  local exe="$1" dlls
  dlls="$(x86_64-w64-mingw32-objdump -p "$exe" | awk '/DLL Name:/ {print $3}' \
    | grep -iE '^(libstdc\+\+|libgcc_s|libwinpthread)' || true)"
  if [[ -n "$dlls" ]]; then
    echo "ERROR: $exe needs DLLs that Windows does not have: $(echo $dlls)" >&2
    return 1
  fi
}
