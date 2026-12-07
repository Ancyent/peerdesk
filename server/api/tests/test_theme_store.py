"""The theme store: the only code that writes theme files to disk.

What is asserted here is what reaches the filesystem, not what a function
returns. A gate that reports the right error but leaves a staging directory
behind has still failed.
"""
import os
from pathlib import Path

import pytest

import theme_store
from themes.builtin import pack_builtin
from themes.errors import ThemeRejected
from themes.manifest import parse_manifest
from themes.validate import ValidatedTheme, validate_archive

ACCOUNT = "3f2b8c1e-0000-4000-8000-000000000001"

MANIFEST = (
    b'{"schema": 1, "surface": 2, "id": "demo", "name": "Demo", "version": "1.0.0",'
    b' "author": {"name": "T"}, "created_at": "2026-12-08", "targets": ["web"],'
    b' "themes": ["dark"], "brand": {"name": "Demo", "accent": "#112233"}}'
)
PNG = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x06\x00\x00\x00\x1f\x15\xc4\x89"
)


@pytest.fixture
def root(tmp_path, monkeypatch):
    path = tmp_path / "themes"
    monkeypatch.setenv("THEMES_DIR", str(path))
    return path


@pytest.fixture
def archive(tmp_path):
    path = tmp_path / "upload.zip"
    path.write_bytes(b"PK\x05\x06" + b"\x00" * 18)
    return path


def _theme(files: dict[str, bytes]) -> ValidatedTheme:
    """A ValidatedTheme built by hand, so the store can be handed names the
    validator would never produce. The store must not rely on the validator
    having been right."""
    return ValidatedTheme(
        manifest=parse_manifest(MANIFEST),
        files={"theme.json": MANIFEST, **files},
        ignored=[],
        checksum="0" * 64,
    )


def _everything_under(path: Path) -> list[str]:
    if not path.exists():
        return []
    return sorted(str(p.relative_to(path)) for p in path.rglob("*"))


# --- the write gate ---------------------------------------------------------

GOOD_NAMES = [
    "theme.json",
    "css/tokens.css",
    "images/logo@2x.png",
    "images/my logo.png",
    "fonts/Inter (Bold).woff2",
    "fonts/inter-v12.latin+ext.woff2",
    "a/b/c/d/e/f/g/h.png",
]

BAD_NAMES = [
    "",
    "../evil.png",
    "images/../../evil.png",
    "/etc/passwd",
    "images\\evil.png",
    "images/evil\x00.png",
    "images/café.png",
    "images/‮gnp.exe",
    " lead.png",
    "images/trail.png ",
    "images/trail.",
    "images/.hidden",
    ".staging-x/a.png",
    "images//a.png",
    "images/./a.png",
    "images/a..b.png",
    "images/CON",
    "images/con.png",
    "NUL",
    "aux.css",
    "COM1.txt",
    "lpt9",
    "images/a\tb.png",
    "images/a\nb.png",
    "images/a:b.png",
    "images/a*b.png",
    "a/b/c/d/e/f/g/h/i.png",
    "images/" + "x" * 101 + ".png",
]


@pytest.mark.parametrize("name", GOOD_NAMES)
def test_ordinary_asset_names_are_writable(name):
    assert theme_store.writable_path_problem(name) is None


@pytest.mark.parametrize("name", BAD_NAMES)
def test_hostile_or_odd_names_are_not_writable(name):
    assert theme_store.writable_path_problem(name) is not None


@pytest.mark.parametrize("name", BAD_NAMES[1:])
def test_an_unwritable_name_rejects_the_theme_and_writes_nothing(root, archive, name):
    with pytest.raises(ThemeRejected) as e:
        theme_store.install(ACCOUNT, _theme({name: PNG, "images/ok.png": PNG}), archive)
    assert any(i.code == "unwritable_name" for i in e.value.issues)
    assert _everything_under(root) == []


def test_names_differing_only_in_case_are_refused(root, archive):
    # Harmless on the Linux volume, but a backup restored onto a
    # case-insensitive filesystem would silently merge them.
    with pytest.raises(ThemeRejected) as e:
        theme_store.install(ACCOUNT, _theme({"images/a.png": PNG, "images/A.png": PNG}), archive)
    assert any(i.code == "unwritable_name" for i in e.value.issues)
    assert _everything_under(root) == []


def test_a_file_that_is_also_a_directory_is_refused(root, archive):
    with pytest.raises(ThemeRejected) as e:
        theme_store.install(ACCOUNT, _theme({"images": PNG, "images/a.png": PNG}), archive)
    assert any(i.code == "unwritable_name" for i in e.value.issues)
    assert _everything_under(root) == []


@pytest.mark.parametrize("account", ["../other", "", "a/b", "x" * 65, "acct\x00"])
def test_the_account_segment_is_checked_too(root, archive, account):
    with pytest.raises(ValueError):
        theme_store.install(account, _theme({}), archive)
    assert _everything_under(root) == []


@pytest.mark.parametrize("key", ["../x", "", "A" * 32, "0" * 31])
def test_the_storage_key_segment_is_checked_on_read(root, key):
    assert theme_store.file_path(ACCOUNT, key, "images/a.png") is None


def test_file_path_refuses_an_unwritable_name(root):
    assert theme_store.file_path(ACCOUNT, "a" * 32, "../theme.json") is None


# --- what is written --------------------------------------------------------

def test_install_writes_exactly_the_validated_files(root, tmp_path):
    archive_path = pack_builtin(tmp_path / "pack")
    validated = validate_archive(archive_path)

    installed = theme_store.install(ACCOUNT, validated, archive_path)

    theme_dir = root / ACCOUNT / installed.storage_key
    written = sorted(
        str(p.relative_to(theme_dir / "files"))
        for p in (theme_dir / "files").rglob("*") if p.is_file()
    )
    assert written == sorted(validated.files)
    for name, data in validated.files.items():
        assert (theme_dir / "files" / name).read_bytes() == data
    # The archive is kept as an opaque blob outside the served tree.
    assert (theme_dir / theme_store.SOURCE_ARCHIVE).read_bytes() == archive_path.read_bytes()
    assert sorted(os.listdir(theme_dir)) == sorted(["files", theme_store.SOURCE_ARCHIVE])
    # Nothing but the theme directory itself is left in the account directory.
    assert os.listdir(root / ACCOUNT) == [installed.storage_key]


def test_install_reports_the_recomputed_total(root, tmp_path):
    archive_path = pack_builtin(tmp_path / "pack")
    validated = validate_archive(archive_path)
    installed = theme_store.install(ACCOUNT, validated, archive_path)
    files_total = sum(len(b) for b in validated.files.values())
    assert installed.archive_bytes == archive_path.stat().st_size
    assert installed.total_bytes == files_total + installed.archive_bytes
    assert installed.total_bytes == theme_store.total_bytes(validated, archive_path)


def test_the_index_types_files_by_content_not_by_name(root, archive):
    installed = theme_store.install(
        ACCOUNT, _theme({"css/tokens.css": b":root{}", "images/logo.svg": PNG}), archive,
    )
    assert installed.index["images/logo.svg"].content_type == "image/png"
    assert installed.index["css/tokens.css"].content_type == "text/css; charset=utf-8"
    assert installed.index["theme.json"].content_type == "application/json"
    assert len(installed.index["images/logo.svg"].sha256) == 64


def test_a_file_of_unknown_type_is_refused(root, archive):
    with pytest.raises(ThemeRejected) as e:
        theme_store.install(ACCOUNT, _theme({"images/x.png": b"#!/bin/sh\n"}), archive)
    assert any(i.code == "unwritable_type" for i in e.value.issues)
    assert _everything_under(root) == []


def test_each_upload_gets_its_own_directory(root, archive):
    first = theme_store.install(ACCOUNT, _theme({}), archive)
    second = theme_store.install(ACCOUNT, _theme({}), archive)
    assert first.storage_key != second.storage_key
    assert sorted(os.listdir(root / ACCOUNT)) == sorted([first.storage_key, second.storage_key])


# --- atomicity --------------------------------------------------------------

def test_a_failure_mid_write_leaves_nothing_behind(root, archive, monkeypatch):
    real = theme_store._write_new
    calls = {"n": 0}

    def flaky(path, data):
        calls["n"] += 1
        if calls["n"] == 2:
            raise OSError("disk full")
        real(path, data)

    monkeypatch.setattr(theme_store, "_write_new", flaky)
    with pytest.raises(OSError):
        theme_store.install(ACCOUNT, _theme({"images/a.png": PNG, "images/b.png": PNG}), archive)
    assert os.listdir(root / ACCOUNT) == []


def test_a_failure_at_rename_leaves_nothing_behind(root, archive, monkeypatch):
    def broken_rename(src, dst):
        raise OSError("rename failed")

    monkeypatch.setattr(theme_store.os, "rename", broken_rename)
    with pytest.raises(OSError):
        theme_store.install(ACCOUNT, _theme({"images/a.png": PNG}), archive)
    assert os.listdir(root / ACCOUNT) == []


def test_the_final_directory_appears_only_complete(root, archive, monkeypatch):
    # Whatever a reader can see under the final name must already hold every
    # file: the directory is renamed into place, not filled in place.
    seen = {}
    real_rename = os.rename

    def watching_rename(src, dst):
        seen["staging_complete"] = sorted(
            str(p.relative_to(src)) for p in Path(src).rglob("*") if p.is_file()
        )
        seen["final_existed"] = Path(dst).exists()
        real_rename(src, dst)

    monkeypatch.setattr(theme_store.os, "rename", watching_rename)
    theme_store.install(ACCOUNT, _theme({"images/a.png": PNG}), archive)
    assert seen["final_existed"] is False
    assert seen["staging_complete"] == sorted(
        ["files/theme.json", "files/images/a.png", theme_store.SOURCE_ARCHIVE]
    )


def test_install_does_not_follow_a_planted_symlink(root, archive, tmp_path, monkeypatch):
    # Even if something raced a symlink into the staging tree, O_NOFOLLOW and
    # O_EXCL mean the write fails rather than landing outside it.
    outside = tmp_path / "outside.png"
    real_mkdirs = theme_store._make_dirs

    def planting_mkdirs(base, target):
        real_mkdirs(base, target)
        link = target / "a.png"
        if not link.exists():
            os.symlink(outside, link)

    monkeypatch.setattr(theme_store, "_make_dirs", planting_mkdirs)
    with pytest.raises(OSError):
        theme_store.install(ACCOUNT, _theme({"images/a.png": PNG}), archive)
    assert not outside.exists()
    assert os.listdir(root / ACCOUNT) == []


# --- removal and sweeping ---------------------------------------------------

def test_remove_deletes_the_theme_directory(root, archive):
    installed = theme_store.install(ACCOUNT, _theme({}), archive)
    theme_store.remove(ACCOUNT, installed.storage_key)
    assert os.listdir(root / ACCOUNT) == []


def test_remove_of_a_missing_directory_is_a_no_op(root):
    theme_store.remove(ACCOUNT, "a" * 32)


def test_sweep_removes_stale_leftovers_only(root, archive):
    installed = theme_store.install(ACCOUNT, _theme({}), archive)
    stale = root / ACCOUNT / ".staging-old"
    stale.mkdir()
    fresh = root / ACCOUNT / ".staging-new"
    fresh.mkdir()
    incoming = theme_store.new_incoming_path()
    incoming.write_bytes(b"x")
    old = 0
    os.utime(stale, (old, old))
    os.utime(incoming, (old, old))

    theme_store.sweep()

    assert not stale.exists()
    assert not incoming.exists()
    # A fresh one may belong to an upload in progress in another worker.
    assert fresh.exists()
    assert (root / ACCOUNT / installed.storage_key).exists()


def test_incoming_files_live_on_the_theme_volume(root):
    path = theme_store.new_incoming_path()
    assert root in path.parents
