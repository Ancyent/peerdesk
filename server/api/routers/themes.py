"""Theme packages: upload, manage and serve.

Management is admin-only and account-scoped through access.py. Serving is
split the way the design fixes it: the active theme is public, because the
login page needs it before anyone signs in (exactly as GET /branding), and an
inactive theme is readable only by members of its own account.

Two rules from the stage 1 review shape this file:

* validate_archive is never called on the event loop. It is bounded, not
  instant, and it is pure Python; it runs on a small dedicated pool, together
  with every blocking disk operation of an upload.
* Only ValidatedTheme.files reach the disk, through theme_store.install, which
  applies its own write gate rather than trusting the validator's.
"""
import asyncio
import functools
import hashlib
import json
import logging
import shutil
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser

import theme_css
import theme_store
from access import (
    account_of_api_key, active_theme_for_account, assert_admin, can_read_theme, deactivate_account_themes,
    get_theme_in_account, lock_account_for_themes, oldest_account_id, theme_by_id,
    theme_usage, theme_with_key, visible_themes,
)
from deps import get_current_membership, get_current_membership_optional, get_current_user, get_db
from models import Membership, Theme, User
from schemas import (
    BuiltinThemeOut, ThemeLimits, ThemeListOut, ThemeOut, ThemeUploadOut, ThemeUsage,
)
from themes import limits, surface
from themes.builtin import BUILTIN_DIR, builtin_manifest
from themes.errors import ThemeRejected
from themes.template import TEMPLATE_FILENAME, build_template
from themes.validate import validate_archive

logger = logging.getLogger(__name__)

router = APIRouter(tags=["themes"])

# The multipart envelope around the archive: boundaries and part headers. Far
# more than any real client sends, far less than would matter.
MULTIPART_OVERHEAD = 64 * 1024
MAX_UPLOAD_BODY = limits.MAX_ARCHIVE_BYTES + MULTIPART_OVERHEAD

# Uploads are rare and validation is CPU-bound; two at a time is plenty, and a
# burst queues here instead of fanning out across the default thread pool the
# rest of the API relies on.
_WORKERS = ThreadPoolExecutor(max_workers=2, thread_name_prefix="theme-upload")

# Served on every theme asset. An SVG opened directly in a tab is a document;
# this keeps it from running or loading anything even if the sanitiser missed
# something.
ASSET_CSP = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox"
SERVABLE_ASSET_TYPES = ("image/", "font/")


class _BodyTooLarge(Exception):
    pass


async def _off_loop(fn, *args):
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(_WORKERS, functools.partial(fn, *args))


def _too_large() -> HTTPException:
    return HTTPException(status_code=413, detail={
        "code": "upload_too_large",
        "message": f"the archive may be at most {limits.MAX_ARCHIVE_BYTES} bytes",
    })


def _rejected(rejected: ThemeRejected) -> HTTPException:
    return HTTPException(status_code=422, detail={
        "code": "theme_rejected",
        "issues": [
            {"file": i.file, "code": i.code, "message": i.message, "line": i.line}
            for i in rejected.issues
        ],
    })


def _asset_base(theme: Theme) -> str:
    return f"themes/{theme.id}/assets/{theme.checksum}/"


@functools.lru_cache(maxsize=256)
def _stored_swatch(account_id: str, storage_key: str) -> dict:
    # Keyed on storage_key, new for every upload, like _rendered_css.
    path = theme_store.file_path(account_id, storage_key, theme_css.TOKENS)
    try:
        text = path.read_text(encoding="utf-8") if path is not None else ""
    except OSError:
        text = ""
    return theme_css.swatch(text)


@functools.lru_cache(maxsize=1)
def _builtin_swatch() -> dict:
    return theme_css.swatch((BUILTIN_DIR / "css" / "tokens.css").read_text(encoding="utf-8"))


def _out(theme: Theme) -> ThemeOut:
    swatch = _stored_swatch(theme.account_id, theme.storage_key)
    return ThemeOut(
        swatch=swatch,
        invalid_at=theme.invalid_at,
        invalid_issues=json.loads(theme.invalid_issues_json) if theme.invalid_issues_json else None,
        id=theme.id, theme_key=theme.theme_key, name=theme.name, version=theme.version,
        author_name=theme.author_name, schema_version=theme.schema_version,
        surface_version=theme.surface_version, validated_surface=theme.validated_surface,
        checksum=theme.checksum, total_bytes=theme.total_bytes,
        archive_bytes=theme.archive_bytes, is_active=theme.is_active,
        created_by_id=theme.created_by_id, created_at=theme.created_at,
        updated_at=theme.updated_at, manifest=json.loads(theme.manifest_json),
        asset_base=_asset_base(theme),
    )


def _etag_matches(request: Request, etag: str) -> bool:
    header = request.headers.get("if-none-match")
    if not header:
        return False
    candidates = [c.strip() for c in header.split(",")]
    return "*" in candidates or any(c.removeprefix("W/") == etag for c in candidates)


# --- upload -----------------------------------------------------------------

async def _capped(stream, cap_holder):
    """Pass the request body through, refusing it the moment it passes the cap.

    The cap is read per chunk from the module, so a lying or absent
    Content-Length cannot get more past than the cap itself.
    """
    received = 0
    async for chunk in stream:
        received += len(chunk)
        if received > cap_holder():
            raise _BodyTooLarge()
        yield chunk


def _save_upload(upload: UploadFile, destination: Path) -> int:
    upload.file.seek(0)
    with destination.open("xb") as out:
        shutil.copyfileobj(upload.file, out, 1024 * 1024)
    return destination.stat().st_size


async def _receive_archive(request: Request, destination: Path) -> None:
    parser = MultiPartParser(
        request.headers, _capped(request.stream(), lambda: MAX_UPLOAD_BODY),
        max_files=1, max_fields=8,
    )
    try:
        form = await parser.parse()
    except _BodyTooLarge:
        raise _too_large() from None
    except MultiPartException as exc:
        raise HTTPException(status_code=400, detail={
            "code": "bad_upload", "message": str(exc),
        }) from None
    try:
        upload = form.get("file")
        if not isinstance(upload, UploadFile):
            raise HTTPException(status_code=400, detail={
                "code": "bad_upload", "message": "the theme archive must be sent as the field 'file'",
            })
        size = await _off_loop(_save_upload, upload, destination)
        if size > limits.MAX_ARCHIVE_BYTES:
            raise _too_large()
    finally:
        await form.close()


def _discard(path: Path) -> None:
    path.unlink(missing_ok=True)


@router.post("/themes", response_model=ThemeUploadOut, status_code=201)
async def upload_theme(
    request: Request,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
    membership: Membership = Depends(get_current_membership),
):
    """Install a theme archive, or replace the account's theme with the same id.

    Authorization is settled by the dependencies above before a byte of the
    body is read; the size is checked from Content-Length before reading, and
    again as the body arrives.
    """
    assert_admin(membership)

    if not request.headers.get("content-type", "").lower().startswith("multipart/form-data"):
        raise HTTPException(status_code=415, detail={
            "code": "bad_upload", "message": "send the archive as multipart/form-data",
        })
    declared = request.headers.get("content-length")
    if declared is not None:
        try:
            declared_bytes = int(declared)
        except ValueError:
            raise HTTPException(status_code=400, detail={
                "code": "bad_upload", "message": "invalid Content-Length",
            }) from None
        if declared_bytes > MAX_UPLOAD_BODY:
            raise _too_large()

    # End the read transaction the auth dependencies opened, so a slow client
    # streaming 20 MB does not hold a pooled connection the whole time
    # (expire_on_commit=False keeps `membership` usable).
    await db.commit()

    incoming = await _off_loop(theme_store.new_incoming_path)
    try:
        await _receive_archive(request, incoming)
        try:
            validated = await _off_loop(validate_archive, incoming)
        except ThemeRejected as rejected:
            raise _rejected(rejected) from None

        new_total = await _off_loop(theme_store.total_bytes, validated, incoming)
        manifest = validated.manifest

        await lock_account_for_themes(db, membership)
        existing = (await db.execute(theme_with_key(membership, manifest.id))).scalar_one_or_none()
        count, used = (await db.execute(theme_usage(membership))).one()
        if existing is not None:
            used -= existing.total_bytes
        else:
            count += 1
        if count > limits.MAX_THEMES_PER_ACCOUNT:
            raise HTTPException(status_code=409, detail={
                "code": "quota_themes",
                "message": f"an account may hold at most {limits.MAX_THEMES_PER_ACCOUNT} themes",
            })
        if used + new_total > limits.MAX_ACCOUNT_BYTES:
            raise HTTPException(status_code=409, detail={
                "code": "quota_bytes",
                "message": (
                    f"this theme needs {new_total} bytes and the account has "
                    f"{max(limits.MAX_ACCOUNT_BYTES - used, 0)} of {limits.MAX_ACCOUNT_BYTES} left"
                ),
            })

        try:
            installed = await _off_loop(theme_store.install, membership.account_id, validated, incoming)
        except ThemeRejected as rejected:
            raise _rejected(rejected) from None

        fields = dict(
            name=manifest.name,
            version=manifest.version,
            author_name=manifest.author.name,
            schema_version=manifest.schema_version,
            surface_version=manifest.surface_version,
            validated_surface=surface.SURFACE_VERSION,
            checksum=validated.checksum,
            storage_key=installed.storage_key,
            files_json=json.dumps({
                name: {"size": f.size, "content_type": f.content_type, "sha256": f.sha256}
                for name, f in installed.index.items()
            }, sort_keys=True),
            manifest_json=json.dumps(manifest.model_dump(mode="json"), sort_keys=True),
            total_bytes=installed.total_bytes,
            archive_bytes=installed.archive_bytes,
            created_by_id=user.id,
            # A fresh upload was validated just now: whatever re-validation
            # found wrong with the previous version no longer applies.
            invalid_at=None,
            invalid_issues_json=None,
        )
        previous_key = None
        try:
            if existing is not None:
                previous_key = existing.storage_key
                for key, value in fields.items():
                    setattr(existing, key, value)
                existing.updated_at = datetime.now(timezone.utc)
                theme = existing
            else:
                theme = Theme(account_id=membership.account_id, theme_key=manifest.id, **fields)
                db.add(theme)
            await db.commit()
        except BaseException as exc:
            await db.rollback()
            await _off_loop(theme_store.remove, membership.account_id, installed.storage_key)
            if isinstance(exc, IntegrityError):
                raise HTTPException(status_code=409, detail={
                    "code": "conflict",
                    "message": "another upload of this theme finished first; try again",
                }) from None
            raise
        await db.refresh(theme)

        if previous_key is not None:
            try:
                await _off_loop(theme_store.remove, membership.account_id, previous_key)
            except OSError:
                # The row already points at the new directory; an orphaned old
                # one is wasted space, not a broken theme.
                logger.exception("could not remove replaced theme directory %s", previous_key)

        return ThemeUploadOut(
            theme=_out(theme), ignored=validated.ignored, replaced=existing is not None,
        )
    finally:
        await _off_loop(_discard, incoming)


# --- example template -------------------------------------------------------

@router.get("/themes/template")
async def download_template(membership: Membership = Depends(get_current_membership)):
    """A working example theme with a README, generated from the built-in
    theme and the validator's own constants (themes/template.py), so it always
    matches what this server accepts. Admin-only, like the rest of theme
    management."""
    assert_admin(membership)
    body = await _off_loop(build_template)
    return Response(
        content=body,
        media_type="application/zip",
        headers={
            "Content-Disposition": f'attachment; filename="{TEMPLATE_FILENAME}"',
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "X-Theme-Surface": str(surface.SURFACE_VERSION),
        },
    )


# --- management -------------------------------------------------------------

@router.get("/themes", response_model=ThemeListOut)
async def list_themes(
    db: AsyncSession = Depends(get_db),
    membership: Membership = Depends(get_current_membership),
):
    assert_admin(membership)
    themes = (await db.execute(
        visible_themes(membership).order_by(Theme.created_at, Theme.theme_key)
    )).scalars().all()
    count, used = (await db.execute(theme_usage(membership))).one()
    manifest = builtin_manifest()
    return ThemeListOut(
        themes=[_out(t) for t in themes],
        builtin=BuiltinThemeOut(
            theme_key=manifest["id"],
            name=manifest["name"],
            version=manifest["version"],
            author_name=manifest["author"]["name"],
            description=manifest.get("description", ""),
            swatch=_builtin_swatch(),
            # What theme.css serves: the built-in look unless a valid
            # uploaded theme is active.
            is_active=not any(t.is_active and t.invalid_at is None for t in themes),
        ),
        usage=ThemeUsage(count=count, bytes=used),
        limits=ThemeLimits(
            max_themes=limits.MAX_THEMES_PER_ACCOUNT,
            max_bytes=limits.MAX_ACCOUNT_BYTES,
            max_archive_bytes=limits.MAX_ARCHIVE_BYTES,
        ),
        surface=surface.SURFACE_VERSION,
    )


@router.post("/themes/{theme_id}/activate", response_model=ThemeOut)
async def activate_theme(
    theme_id: str,
    db: AsyncSession = Depends(get_db),
    membership: Membership = Depends(get_current_membership),
):
    assert_admin(membership)
    await lock_account_for_themes(db, membership)
    theme = await get_theme_in_account(db, membership, theme_id)
    if theme.invalid_at is not None:
        raise HTTPException(status_code=409, detail={
            "code": "theme_invalid",
            "message": (
                "this theme no longer passes validation on this server; "
                "upload a fixed version to activate it"
            ),
        })
    await db.execute(deactivate_account_themes(membership))
    theme.is_active = True
    await db.commit()
    await db.refresh(theme)
    return _out(theme)


@router.post("/themes/{theme_id}/deactivate", response_model=ThemeOut)
async def deactivate_theme(
    theme_id: str,
    db: AsyncSession = Depends(get_db),
    membership: Membership = Depends(get_current_membership),
):
    """Back to the built-in look. Deactivating an inactive theme is a no-op."""
    assert_admin(membership)
    theme = await get_theme_in_account(db, membership, theme_id)
    theme.is_active = False
    await db.commit()
    await db.refresh(theme)
    return _out(theme)


@router.delete("/themes/{theme_id}", status_code=204)
async def delete_theme(
    theme_id: str,
    db: AsyncSession = Depends(get_db),
    membership: Membership = Depends(get_current_membership),
):
    assert_admin(membership)
    theme = await get_theme_in_account(db, membership, theme_id)
    account_id, storage_key = theme.account_id, theme.storage_key
    await db.delete(theme)
    await db.commit()
    try:
        await _off_loop(theme_store.remove, account_id, storage_key)
    except OSError:
        logger.exception("could not remove deleted theme directory %s", storage_key)
    return Response(status_code=204)


# --- serving ----------------------------------------------------------------

@functools.lru_cache(maxsize=64)
def _rendered_css(
    account_id: str, storage_key: str, prefix: str, available: frozenset[str], target: str,
    index: tuple[tuple[str, str], ...] = (),
) -> bytes:
    # Keyed on storage_key, which is new for every upload, so a replaced theme
    # can never be served from a stale entry.
    def read(name: str) -> str:
        path = theme_store.file_path(account_id, storage_key, name)
        if path is None:
            return ""
        try:
            return path.read_text(encoding="utf-8")
        except OSError:
            # A replace or delete committed after this request loaded the
            # row and removed the old folder: serve nothing, not a 500.
            return ""

    if target == "desktop":
        # The desktop app injects this as text and caches it to start
        # offline; relative asset URLs would resolve against its own origin,
        # so assets travel inside the stylesheet (bounded, see theme_css).
        content_types = dict(index)

        def read_bytes(name: str) -> bytes | None:
            path = theme_store.file_path(account_id, storage_key, name)
            if path is None:
                return None
            try:
                return path.read_bytes()
            except OSError:
                return None

        asset_url = theme_css.inliner(read_bytes, content_types)
        return theme_css.render(read, available, asset_url, target).encode("utf-8")

    return theme_css.render(read, available, prefix, target).encode("utf-8")


@router.get("/theme.css")
async def get_theme_css(
    request: Request,
    target: Literal["web", "appViewer", "desktop"] = "web",
    account: str | None = Query(default=None, max_length=64),
    x_api_key: str | None = Header(default=None, alias="X-API-Key", max_length=200),
    db: AsyncSession = Depends(get_db),
):
    """The active theme's CSS for one target. Public, like GET /branding.

    The account is `account` if given; else the account of a valid X-API-Key
    (the desktop app sends its machine's key, so it gets its own account's
    theme without a user signing in); else the oldest account, the same
    fallback the login page's branding uses. No active theme serves an empty
    stylesheet, so a page linking it always gets a 200 and keeps its built-in
    look. The desktop target carries its assets inline as data: URLs.
    """
    account_id = account
    if account_id is None and x_api_key:
        account_id = (await db.execute(account_of_api_key(x_api_key))).scalar_one_or_none()
    if account_id is None:
        account_id = (await db.execute(oldest_account_id())).scalar_one_or_none()
    theme = None
    if account_id is not None:
        theme = (await db.execute(active_theme_for_account(account_id))).scalar_one_or_none()

    headers = {"Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff"}
    if theme is None:
        body = b"/* no active theme */\n"
    else:
        files = json.loads(theme.files_json)
        available = frozenset(files)
        index = tuple(sorted((name, entry["content_type"]) for name, entry in files.items()))
        body = await run_in_threadpool(
            _rendered_css, theme.account_id, theme.storage_key, _asset_base(theme),
            available, target, index,
        )
        headers["X-Theme-Surface"] = str(theme.validated_surface)

    etag = '"' + hashlib.sha256(body).hexdigest() + '"'
    headers["ETag"] = etag
    if _etag_matches(request, etag):
        return Response(status_code=304, headers=headers)
    return Response(content=body, media_type="text/css; charset=utf-8", headers=headers)


@router.get("/themes/{theme_id}/assets/{checksum}/{path:path}")
async def get_theme_asset(
    theme_id: str,
    checksum: str,
    path: str,
    request: Request,
    db: AsyncSession = Depends(get_db),
    membership: Membership | None = Depends(get_current_membership_optional),
):
    """One image or font of a theme.

    The URL carries the archive checksum, so the content behind a URL never
    changes and the public copy can be cached for good. Only paths recorded in
    the theme's index are served, with the content type recorded when the file
    was written; the request path is never used to guess one.
    """
    not_found = HTTPException(status_code=404, detail="Theme asset not found")
    theme = (await db.execute(theme_by_id(theme_id))).scalar_one_or_none()
    if theme is None or theme.checksum != checksum or not can_read_theme(theme, membership):
        raise not_found

    entry = json.loads(theme.files_json).get(path)
    if entry is None or not entry["content_type"].startswith(SERVABLE_ASSET_TYPES):
        raise not_found
    file_path = theme_store.file_path(theme.account_id, theme.storage_key, path)
    if file_path is None or not await run_in_threadpool(file_path.is_file):
        raise not_found

    etag = f'"{entry["sha256"]}"'
    headers = {
        "ETag": etag,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": ASSET_CSP,
        "Cache-Control": (
            "public, max-age=31536000, immutable" if theme.is_active
            else "private, max-age=300"
        ),
    }
    if _etag_matches(request, etag):
        return Response(status_code=304, headers=headers)
    return FileResponse(file_path, media_type=entry["content_type"], headers=headers)
