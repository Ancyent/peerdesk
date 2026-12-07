"""Write each PE file's version into a wixl-built MSI's File table.

wixl leaves File.Version empty for every file, so Windows Installer treats
the viewer's .exe and .dll as unversioned. On a major upgrade that loses
them: costing compares the new, "unversioned" keyfile against the one already
on disk, which *is* versioned (the binaries carry a version resource), rules
the installed one higher, and skips the component ("Disallowing installation
of component ... since the same component with higher versioned keyfile
exists" in the verbose log). RemoveExistingProducts then uninstalls the old
version, files included, and the upgrade finishes with exit code 0, a
Programs and Features entry for the new version, and no Program Files
directory at all. That is what the first upgrade on real Windows did.

WiX proper reads each file's version resource at build time and fills the
column; this does the same after wixl. The version comes from the binary
that was packaged (its VS_FIXEDFILEINFO), never from the version the build
was asked for, so a binary that is not what the build thinks it is shows up
as a mismatch rather than being papered over. A versioned file must not have
an MsiFileHash row (that table is for unversioned files only), so those rows
are deleted for every file stamped here.

usage: stamp_file_versions.py <msi> <dir-holding-the-packaged-files>

Requires msiinfo and msibuild (msitools). Prints each stamped file and its
version; exits non-zero if a File row's source is missing or carries no
version resource where one was expected (.exe and .dll).
"""

from __future__ import annotations

import struct
import subprocess
import sys
from pathlib import Path

_FIXEDFILEINFO_SIGNATURE = struct.pack("<I", 0xFEEF04BD)
_VERSION_INFO_KEY = "VS_VERSION_INFO\0".encode("utf-16-le")
_VERSIONED_SUFFIXES = (".exe", ".dll")


def pe_file_version(data: bytes) -> str | None:
    """The FileVersion from the first VS_FIXEDFILEINFO in a PE image, as
    "a.b.c.d", or None when there is none.

    The structure is dwSignature, dwStrucVersion, dwFileVersionMS,
    dwFileVersionLS, ...; the version is the four 16-bit halves of the two
    FileVersion words, most significant first.

    The signature alone is four bytes and does occur elsewhere in a large
    binary (the viewer has a stray match in its code long before its
    resources), so the search is anchored on the UTF-16 "VS_VERSION_INFO" key
    that heads the version resource and must be followed, within the
    resource header's padding, by the signature and a structure version of
    1.0.
    """
    start = 0
    while True:
        key = data.find(_VERSION_INFO_KEY, start)
        if key < 0:
            return None
        at = data.find(_FIXEDFILEINFO_SIGNATURE, key, key + len(_VERSION_INFO_KEY) + 8)
        if at >= 0 and at + 16 <= len(data):
            _sig, struc, ms, ls = struct.unpack_from("<IIII", data, at)
            if struc == 0x00010000:
                return f"{ms >> 16}.{ms & 0xFFFF}.{ls >> 16}.{ls & 0xFFFF}"
        start = key + 1


def _file_rows(msi: str) -> list[tuple[str, str]]:
    """(File key, long file name) for every row of the File table."""
    out = subprocess.run(
        ["msiinfo", "export", msi, "File"], capture_output=True, text=True, check=True
    ).stdout
    rows = []
    for line in out.splitlines()[3:]:
        if not line:
            continue
        cols = line.split("\t")
        rows.append((cols[0], cols[2].split("|")[-1]))
    return rows


def _sql_string(value: str) -> str:
    if "'" in value:
        raise ValueError(f"refusing to quote {value!r} into SQL")
    return f"'{value}'"


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        print("usage: stamp_file_versions.py <msi> <source-dir>", file=sys.stderr)
        return 2
    msi, source_dir = argv[1], Path(argv[2])
    queries = []
    failed = False
    for key, name in _file_rows(msi):
        if not name.lower().endswith(_VERSIONED_SUFFIXES):
            continue
        source = source_dir / name
        if not source.is_file():
            print(f"{name}: not found in {source_dir}", file=sys.stderr)
            failed = True
            continue
        version = pe_file_version(source.read_bytes())
        if version is None:
            print(f"{name}: no version resource", file=sys.stderr)
            failed = True
            continue
        queries.append(
            f"UPDATE `File` SET `Version` = {_sql_string(version)} "
            f"WHERE `File` = {_sql_string(key)}"
        )
        queries.append(f"DELETE FROM `MsiFileHash` WHERE `File_` = {_sql_string(key)}")
        print(f"    {name}: {version}")
    if failed:
        return 1
    for query in queries:
        subprocess.run(["msibuild", msi, "-q", query], check=True)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
