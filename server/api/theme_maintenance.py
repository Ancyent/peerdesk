"""Startup maintenance for installed themes.

Two jobs, both run once when the API starts (main.lifespan), before it
answers a request:

* Re-validation. A theme is validated against the surface the server provides
  at upload time, and that surface is stored with it (validated_surface).
  When the server's SURFACE_VERSION changes, every theme validated against a
  different one is validated again from its retained source archive. One that
  still passes is brought up to date; one that no longer passes is
  deactivated and flagged (invalid_at, invalid_issues_json) — never served
  broken, never silently deleted. The admin sees why in the gallery and can
  upload a fixed version, which clears the flag.

* The orphan sweep. A directory on the theme volume that no row points at is
  moved to quarantine (.orphaned/) and deleted a week later, through
  theme_store.sweep_orphans and its own safety rules.

These are maintenance queries over every account, not requests made on
someone's behalf, which is why they are here rather than in access.py.
"""
import asyncio
import hashlib
import json
import logging
from dataclasses import dataclass, field
from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

import theme_store
from models import Theme
from themes import surface
from themes.errors import ARCHIVE, ThemeIssue, ThemeRejected
from themes.validate import validate_archive

logger = logging.getLogger(__name__)


@dataclass
class RevalidationReport:
    # Theme ids, by outcome.
    current: list[str] = field(default_factory=list)
    reinstalled: list[str] = field(default_factory=list)
    flagged: list[str] = field(default_factory=list)


def _issues_json(issues: list[ThemeIssue]) -> str:
    return json.dumps([
        {"file": i.file, "code": i.code, "message": i.message, "line": i.line}
        for i in issues
    ])


def _stored_digests(theme: Theme) -> dict[str, str]:
    return {name: entry["sha256"] for name, entry in json.loads(theme.files_json).items()}


def _validated_digests(files: dict[str, bytes]) -> dict[str, str]:
    return {name: hashlib.sha256(data).hexdigest() for name, data in files.items()}


def _validate_source(theme: Theme):
    archive = theme_store.source_path(theme.account_id, theme.storage_key)
    if archive is None or not archive.is_file():
        raise ThemeRejected([ThemeIssue(
            file=ARCHIVE, code="source_missing",
            message="the theme's original archive is missing, so it cannot be checked again; upload it again",
        )])
    return archive, validate_archive(archive)


async def _revalidate_one(db: AsyncSession, theme_id: str, report: RevalidationReport) -> None:
    # Locked and re-checked, so two processes starting at once do not both
    # reinstall the same theme. SKIP LOCKED: the other one is already on it.
    theme = (await db.execute(
        select(Theme)
        .where(Theme.id == theme_id, Theme.validated_surface != surface.SURFACE_VERSION)
        .with_for_update(skip_locked=True)
    )).scalar_one_or_none()
    if theme is None:
        await db.rollback()
        return

    now = datetime.now(timezone.utc)
    old_key = None
    try:
        archive, validated = await asyncio.to_thread(_validate_source, theme)
        if (validated.checksum == theme.checksum
                and _validated_digests(validated.files) == _stored_digests(theme)):
            # The files on disk are exactly what the current validator accepts.
            report.current.append(theme.id)
        else:
            # Still valid, but the validator now keeps a different file set
            # (or the archive changed under us). Write what it accepts today,
            # into a fresh directory, exactly as an upload would.
            installed = await asyncio.to_thread(
                theme_store.install, theme.account_id, validated, archive,
            )
            old_key = theme.storage_key
            theme.storage_key = installed.storage_key
            theme.checksum = validated.checksum
            theme.files_json = json.dumps({
                name: {"size": f.size, "content_type": f.content_type, "sha256": f.sha256}
                for name, f in installed.index.items()
            }, sort_keys=True)
            theme.manifest_json = json.dumps(
                validated.manifest.model_dump(mode="json"), sort_keys=True,
            )
            theme.total_bytes = installed.total_bytes
            theme.archive_bytes = installed.archive_bytes
            report.reinstalled.append(theme.id)
        theme.validated_surface = surface.SURFACE_VERSION
        theme.invalid_at = None
        theme.invalid_issues_json = None
    except ThemeRejected as rejected:
        logger.warning(
            "theme %s (%s) no longer validates against surface %s; deactivated",
            theme.id, theme.theme_key, surface.SURFACE_VERSION,
        )
        theme.is_active = False
        if theme.invalid_at is None:
            theme.invalid_at = now
        theme.invalid_issues_json = _issues_json(rejected.issues)
        report.flagged.append(theme.id)
    theme.updated_at = now
    await db.commit()

    if old_key is not None:
        try:
            await asyncio.to_thread(theme_store.remove, theme.account_id, old_key)
        except OSError:
            logger.exception("could not remove the previous directory of theme %s", theme.id)


async def revalidate_installed_themes(db: AsyncSession) -> RevalidationReport:
    """Validate again every theme validated against another surface version."""
    report = RevalidationReport()
    ids = (await db.execute(
        select(Theme.id).where(Theme.validated_surface != surface.SURFACE_VERSION)
    )).scalars().all()
    await db.rollback()
    for theme_id in ids:
        try:
            await _revalidate_one(db, theme_id, report)
        except Exception:
            # One unreadable theme must not stop the others, nor startup.
            await db.rollback()
            logger.exception("re-validating theme %s failed", theme_id)
    return report


async def sweep_orphan_theme_dirs(db: AsyncSession) -> list[str]:
    """Quarantine theme directories no row of the themes table points at."""
    rows = (await db.execute(select(Theme.account_id, Theme.storage_key))).all()
    await db.rollback()
    known = {(account_id, storage_key) for account_id, storage_key in rows}
    removed = await asyncio.to_thread(theme_store.sweep_orphans, known)
    for path in removed:
        logger.warning("moved orphan theme directory %s to %s/", path, theme_store.ORPHANED_DIR)
    return removed


async def run_startup_maintenance(session_factory) -> None:
    """Both jobs, best effort: a database or volume problem is logged and the
    API starts anyway, as it does when the volume sweep fails."""
    try:
        async with session_factory() as db:
            report = await revalidate_installed_themes(db)
            if report.flagged or report.reinstalled:
                logger.info(
                    "theme re-validation: %d current, %d reinstalled, %d flagged",
                    len(report.current), len(report.reinstalled), len(report.flagged),
                )
            await sweep_orphan_theme_dirs(db)
    except Exception:
        logger.exception("theme startup maintenance failed")
