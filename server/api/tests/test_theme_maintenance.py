"""Startup maintenance: re-validation on a surface change, and the orphan sweep.

Re-validation must never leave a theme served broken: a theme that no longer
passes is deactivated and flagged, theme.css stops serving it, activation is
refused, and a fixed upload clears the flag. The orphan sweep deletes user
content, so most of its tests are about what it must leave alone.
"""
import json
import os
import time
from types import SimpleNamespace

import pytest
from sqlalchemy import delete as sa_delete, select

import theme_maintenance
import theme_store
from models import Theme
from tests.test_themes_api import make_zip, upload
from themes import surface
from themes.validate import ValidatedTheme, validate_archive


@pytest.fixture(autouse=True)
def themes_dir(tmp_path, monkeypatch):
    path = tmp_path / "themes-volume"
    monkeypatch.setenv("THEMES_DIR", str(path))
    return path


async def _installed(auth_client, db, activate=True) -> SimpleNamespace:
    """A plain snapshot of the row: maintenance rolls the session back, which
    expires ORM instances, and an expired one cannot lazy-load under asyncio."""
    r = await upload(auth_client)
    assert r.status_code == 201, r.text
    theme_id = r.json()["theme"]["id"]
    if activate:
        assert (await auth_client.post(f"/themes/{theme_id}/activate")).status_code == 200
    row = (await db.execute(select(Theme).where(Theme.id == theme_id))).scalar_one()
    return SimpleNamespace(
        id=row.id, account_id=row.account_id, storage_key=row.storage_key,
        updated_at=row.updated_at, manifest_json=row.manifest_json,
        surface_version=row.surface_version,
    )


async def _reload(db, theme_id: str) -> Theme:
    db.expire_all()
    return (await db.execute(select(Theme).where(Theme.id == theme_id))).scalar_one()


# --- re-validation ----------------------------------------------------------

async def test_a_theme_validated_against_the_current_surface_is_left_alone(auth_client, db):
    theme = await _installed(auth_client, db)
    before = (theme.storage_key, theme.updated_at)

    report = await theme_maintenance.revalidate_installed_themes(db)

    assert report.current == report.reinstalled == report.flagged == []
    theme = await _reload(db, theme.id)
    assert (theme.storage_key, theme.updated_at) == before


async def test_a_surface_bump_revalidates_and_keeps_a_still_valid_theme(auth_client, db, monkeypatch):
    theme = await _installed(auth_client, db)
    key = theme.storage_key
    monkeypatch.setattr(surface, "SURFACE_VERSION", surface.SURFACE_VERSION + 1)

    report = await theme_maintenance.revalidate_installed_themes(db)

    assert report.current == [theme.id]
    theme = await _reload(db, theme.id)
    assert theme.validated_surface == surface.SURFACE_VERSION
    assert theme.is_active is True
    assert theme.invalid_at is None
    # Same files as before: nothing was rewritten.
    assert theme.storage_key == key


async def test_a_theme_that_no_longer_validates_is_deactivated_and_flagged(
    auth_client, client, db, monkeypatch,
):
    theme = await _installed(auth_client, db)
    css = await client.get("/theme.css")
    assert "--accent" in css.text

    # The server now provides an older surface than the theme declares: the
    # validator refuses it, exactly as it would refuse it on upload.
    monkeypatch.setattr(surface, "SURFACE_VERSION", surface.SURFACE_VERSION - 1)
    report = await theme_maintenance.revalidate_installed_themes(db)

    assert report.flagged == [theme.id]
    theme = await _reload(db, theme.id)
    assert theme.is_active is False
    assert theme.invalid_at is not None
    issues = json.loads(theme.invalid_issues_json)
    assert issues and all({"file", "code", "message", "line"} <= set(i) for i in issues)

    # Never served broken: theme.css falls back to the built-in look.
    css = await client.get("/theme.css")
    assert css.status_code == 200
    assert "--accent" not in css.text
    assert "X-Theme-Surface" not in css.headers

    # The gallery says why, and the theme cannot be switched back on.
    listed = (await auth_client.get("/themes")).json()
    out = next(t for t in listed["themes"] if t["id"] == theme.id)
    assert out["invalid_at"] is not None
    assert out["invalid_issues"] == issues
    assert listed["builtin"]["is_active"] is True
    r = await auth_client.post(f"/themes/{theme.id}/activate")
    assert r.status_code == 409
    assert r.json()["detail"]["code"] == "theme_invalid"


async def test_a_flagged_theme_is_cleared_by_a_fixed_upload(auth_client, db, monkeypatch):
    theme = await _installed(auth_client, db)
    current = surface.SURFACE_VERSION
    monkeypatch.setattr(surface, "SURFACE_VERSION", current - 1)
    await theme_maintenance.revalidate_installed_themes(db)
    # Not monkeypatch.undo(): that would also drop THEMES_DIR, and the upload
    # below would write to the real default volume path.
    monkeypatch.setattr(surface, "SURFACE_VERSION", current)

    r = await upload(auth_client)
    assert r.status_code == 201, r.text
    assert r.json()["replaced"] is True
    assert r.json()["theme"]["invalid_at"] is None
    assert (await auth_client.post(f"/themes/{theme.id}/activate")).status_code == 200


async def test_a_missing_source_archive_flags_the_theme(auth_client, db, monkeypatch):
    theme = await _installed(auth_client, db)
    theme_store.source_path(theme.account_id, theme.storage_key).unlink()
    monkeypatch.setattr(surface, "SURFACE_VERSION", surface.SURFACE_VERSION + 1)

    report = await theme_maintenance.revalidate_installed_themes(db)

    assert report.flagged == [theme.id]
    theme = await _reload(db, theme.id)
    assert theme.is_active is False
    assert json.loads(theme.invalid_issues_json)[0]["code"] == "source_missing"


async def test_a_corrupted_source_archive_flags_the_theme(auth_client, db, monkeypatch):
    theme = await _installed(auth_client, db)
    theme_store.source_path(theme.account_id, theme.storage_key).write_bytes(b"not a zip")
    monkeypatch.setattr(surface, "SURFACE_VERSION", surface.SURFACE_VERSION + 1)

    report = await theme_maintenance.revalidate_installed_themes(db)

    assert report.flagged == [theme.id]
    assert (await _reload(db, theme.id)).is_active is False


async def test_a_changed_validator_output_is_reinstalled_atomically(
    auth_client, client, db, monkeypatch, themes_dir,
):
    theme = await _installed(auth_client, db)
    old_key = theme.storage_key

    def stricter(path):
        # Stands in for a future validator that keeps a different file set.
        real = validate_archive(path)
        files = dict(real.files)
        files["css/web.css"] = b"[data-pd-btn] { border-radius: 2px; }"
        return ValidatedTheme(manifest=real.manifest, files=files, ignored=real.ignored,
                              checksum=real.checksum)

    monkeypatch.setattr(theme_maintenance, "validate_archive", stricter)
    monkeypatch.setattr(surface, "SURFACE_VERSION", surface.SURFACE_VERSION + 1)

    report = await theme_maintenance.revalidate_installed_themes(db)

    assert report.reinstalled == [theme.id]
    theme = await _reload(db, theme.id)
    assert theme.storage_key != old_key
    assert theme.is_active is True
    assert theme.validated_surface == surface.SURFACE_VERSION
    # The old directory is gone; the new one holds what the validator kept.
    assert not (themes_dir / theme.account_id / old_key).exists()
    web = theme_store.file_path(theme.account_id, theme.storage_key, "css/web.css")
    assert web.read_bytes() == b"[data-pd-btn] { border-radius: 2px; }"
    assert "border-radius: 2px" in (await client.get("/theme.css")).text


async def test_one_failing_theme_does_not_stop_the_others(auth_client, db, monkeypatch):
    first = await _installed(auth_client, db, activate=False)
    r = await auth_client.post("/themes", files={"file": (
        "t.zip", make_zip(manifest={**json.loads(first.manifest_json), "schema": 1,
                                    "surface": first.surface_version, "id": "second"}),
        "application/zip",
    )})
    assert r.status_code == 201, r.text
    second_id = r.json()["theme"]["id"]

    calls = []

    def flaky(path):
        calls.append(path)
        if len(calls) == 1:
            raise RuntimeError("disk error")
        return validate_archive(path)

    monkeypatch.setattr(theme_maintenance, "validate_archive", flaky)
    monkeypatch.setattr(surface, "SURFACE_VERSION", surface.SURFACE_VERSION + 1)

    report = await theme_maintenance.revalidate_installed_themes(db)

    assert len(calls) == 2
    assert len(report.current) == 1
    validated = {t.id: t.validated_surface for t in (await db.execute(select(Theme))).scalars()}
    assert surface.SURFACE_VERSION in validated.values()
    assert {first.id, second_id} == set(validated)


async def test_startup_maintenance_survives_an_unreachable_database():
    def broken_factory():
        raise ConnectionRefusedError("no database")

    # Must log and return, never raise into the lifespan.
    await theme_maintenance.run_startup_maintenance(broken_factory)


# --- orphan sweep -----------------------------------------------------------

OLD = time.time() - theme_store.STALE_AFTER_SECONDS - 60
ACCOUNT = "0f1e2d3c-aaaa-bbbb-cccc-000000000001"


def _theme_dir(root, account=ACCOUNT, key="a" * 32, age=OLD):
    path = root / account / key
    (path / theme_store.FILES_DIR).mkdir(parents=True)
    (path / theme_store.FILES_DIR / "theme.json").write_text("{}")
    os.utime(path, (age, age))
    return path


def _quarantined(themes_dir) -> list:
    q = themes_dir / theme_store.ORPHANED_DIR
    return sorted(q.iterdir()) if q.exists() else []


def test_sweep_quarantines_a_stale_directory_no_row_points_at(themes_dir):
    orphan = _theme_dir(themes_dir)
    moved = theme_store.sweep_orphans(known=set())
    assert moved == [f"{ACCOUNT}/{'a' * 32}"]
    assert not orphan.exists()
    # The account directory it emptied goes too.
    assert not (themes_dir / ACCOUNT).exists()
    # Not deleted: kept aside, intact, and recoverable by moving it back.
    [kept] = _quarantined(themes_dir)
    assert kept.name.startswith(f"{ACCOUNT}--{'a' * 32}--")
    assert (kept / theme_store.FILES_DIR / "theme.json").read_text() == "{}"


def test_quarantine_is_purged_only_after_the_retention_period(themes_dir):
    _theme_dir(themes_dir)
    theme_store.sweep_orphans(known=set())
    assert len(_quarantined(themes_dir)) == 1

    # A sweep within the retention period keeps it, whatever its old mtime was.
    theme_store.sweep_orphans(known=set(), now=time.time() + 3600)
    assert len(_quarantined(themes_dir)) == 1

    later = time.time() + theme_store.ORPHAN_RETENTION_SECONDS + 60
    theme_store.sweep_orphans(known=set(), now=later)
    assert _quarantined(themes_dir) == []


def test_a_wrong_database_does_not_destroy_a_restored_volume(themes_dir):
    # The restore-gone-wrong case: every theme looks orphaned to an empty
    # database. The sweep must leave all of them recoverable.
    for key in ("1" * 32, "2" * 32):
        _theme_dir(themes_dir, key=key)
    theme_store.sweep_orphans(known=set())
    assert len(_quarantined(themes_dir)) == 2


def test_sweep_keeps_a_directory_a_row_points_at(themes_dir):
    kept = _theme_dir(themes_dir)
    assert theme_store.sweep_orphans(known={(ACCOUNT, "a" * 32)}) == []
    assert kept.is_dir()


def test_sweep_keeps_a_fresh_directory(themes_dir):
    # An upload renames its directory into place before committing its row.
    fresh = _theme_dir(themes_dir, age=time.time())
    assert theme_store.sweep_orphans(known=set()) == []
    assert fresh.is_dir()


def test_sweep_leaves_names_it_did_not_create_alone(themes_dir):
    for name in ("notes", "A" * 32, "a" * 31, ".staging-x"):
        _theme_dir(themes_dir, key=name)
    _theme_dir(themes_dir, account="not an account!", key="b" * 32)
    (themes_dir / "README").write_text("operator notes")

    assert theme_store.sweep_orphans(known=set()) == []
    assert (themes_dir / ACCOUNT / "notes").is_dir()
    assert (themes_dir / "not an account!" / ("b" * 32)).is_dir()
    assert (themes_dir / "README").is_file()


def test_sweep_does_not_follow_a_symlink(themes_dir, tmp_path):
    target = tmp_path / "elsewhere"
    target.mkdir()
    (target / "precious").write_text("keep")
    (themes_dir / ACCOUNT).mkdir(parents=True)
    os.symlink(target, themes_dir / ACCOUNT / ("c" * 32))

    assert theme_store.sweep_orphans(known=set()) == []
    assert (target / "precious").read_text() == "keep"


def test_sweep_on_a_missing_volume_is_a_no_op(themes_dir):
    assert not themes_dir.exists()
    assert theme_store.sweep_orphans(known=set()) == []


async def test_sweep_against_the_database(auth_client, db, themes_dir):
    theme = await _installed(auth_client, db)
    live = themes_dir / theme.account_id / theme.storage_key
    os.utime(live, (OLD, OLD))
    crashed = _theme_dir(themes_dir, account=theme.account_id, key="d" * 32)

    removed = await theme_maintenance.sweep_orphan_theme_dirs(db)

    assert removed == [f"{theme.account_id}/{'d' * 32}"]
    assert not crashed.exists()
    assert live.is_dir()


async def test_a_deleted_accounts_files_are_swept(auth_client, db, themes_dir):
    theme = await _installed(auth_client, db, activate=False)
    account_dir = themes_dir / theme.account_id
    os.utime(account_dir / theme.storage_key, (OLD, OLD))
    # Rows cascade with the account; the volume does not. (SQLite here does
    # not enforce the cascade, so the row goes the way the cascade would.)
    await db.execute(sa_delete(Theme).where(Theme.id == theme.id))
    await db.commit()

    await theme_maintenance.sweep_orphan_theme_dirs(db)

    assert not account_dir.exists()
