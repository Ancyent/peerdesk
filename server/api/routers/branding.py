"""Branding: the account's identity (name, logo, accent colour).

Precedence, from strongest to weakest, field by field:

  1. the account's override (the Branding row; NULL = not overridden),
  2. the active uploaded theme's manifest (`brand.name`, `brand.accent`, `logo`),
  3. the built-in theme's manifest.

So a customer sets their colour without editing a theme, and clearing a field
(an empty string in POST /branding) hands it back to the theme.

How it composes with GET /theme.css on the web: the theme's stylesheet sets the
tokens, including --accent for each colour scheme. The web app writes --accent
inline on the root element only when the accent is overridden here
(`overrides.accent_color`), and an inline style beats any stylesheet, so the
override wins over the theme in both schemes. A non-overridden accent is left
to the stylesheet, which keeps the theme's separate dark and light values.
"""
import json
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

import theme_css
from access import active_theme_for_account, assert_admin, branding_for_account
from deps import get_current_membership, get_current_user, get_db
from models import Account, Branding, Membership, Theme, User
from schemas import BrandingOut, BrandingOverrides, BrandingTheme, BrandingUpdate
from themes.builtin import builtin_manifest

router = APIRouter(prefix="/branding", tags=["branding"])


async def _first_account_id(db: AsyncSession) -> str | None:
    result = await db.execute(select(Account.id).order_by(Account.created_at).limit(1))
    return result.scalar_one_or_none()


async def _get_or_create(db: AsyncSession, account_id: str | None = None) -> Branding:
    """Branding is per-account: each account gets its own row, looked up by
    account_id — not a single shared row every tenant reads and writes.

    update_branding is authenticated and always passes the caller's own
    membership.account_id, so writes only ever touch that account's row.

    get_branding is public (the login page calls it before anyone is
    authenticated), so it has no account to scope to. It falls back to the
    oldest account's row for display purposes — the same fallback 0013 uses
    for orphan rows — so a single-tenant deployment's login page still shows
    whatever branding was configured. If that account has no row yet, or no
    account exists at all (fresh install, nobody registered), in-memory
    defaults are returned without persisting anything.
    """
    resolved_account_id = account_id if account_id is not None else await _first_account_id(db)
    if resolved_account_id is None:
        # Fresh install: nobody has registered yet, so no account exists at all.
        return Branding()

    result = await db.execute(branding_for_account(resolved_account_id))
    branding = result.scalar_one_or_none()
    if branding:
        return branding

    if account_id is None:
        # Public read, and the fallback account has never configured branding.
        # Don't create a row on its behalf — just show defaults.
        return Branding(account_id=resolved_account_id)

    branding = Branding(account_id=account_id)
    db.add(branding)
    try:
        await db.commit()
    except IntegrityError:
        # Lost a race against another request creating this account's row
        # concurrently (branding.account_id is UNIQUE — see migration 0015).
        # The other request's commit already succeeded, so read its row back
        # instead of surfacing an error for a race this caller did not cause.
        await db.rollback()
        result = await db.execute(branding_for_account(account_id))
        return result.scalar_one()
    await db.refresh(branding)
    return branding


def _theme_identity(theme: Theme) -> BrandingTheme:
    manifest = json.loads(theme.manifest_json)
    brand = manifest.get("brand") or {}
    logo = manifest.get("logo")
    files = json.loads(theme.files_json)
    logo_url = None
    if logo and logo in files:
        logo_url = theme_css.prefixed(f"themes/{theme.id}/assets/{theme.checksum}/")(logo)
    return BrandingTheme(
        id=theme.id,
        name=theme.name,
        brand_name=brand.get("name") or theme.name,
        accent_color=brand.get("accent") or builtin_manifest()["brand"]["accent"],
        logo_url=logo_url,
    )


async def _effective(db: AsyncSession, branding: Branding) -> BrandingOut:
    theme = None
    if branding.account_id is not None:
        row = (await db.execute(active_theme_for_account(branding.account_id))).scalar_one_or_none()
        if row is not None:
            theme = _theme_identity(row)

    builtin = builtin_manifest()["brand"]
    base_name = theme.brand_name if theme else builtin["name"]
    base_accent = theme.accent_color if theme else builtin["accent"]
    base_logo = theme.logo_url if theme else None

    return BrandingOut(
        brand_name=branding.brand_name or base_name,
        logo_data_url=branding.logo_data_url,
        accent_color=branding.accent_color or base_accent,
        logo_url=branding.logo_data_url or base_logo,
        overrides=BrandingOverrides(
            brand_name=branding.brand_name,
            logo_data_url=branding.logo_data_url,
            accent_color=branding.accent_color,
        ),
        theme=theme,
    )


@router.get("", response_model=BrandingOut)
async def get_branding(
    account: str | None = Query(default=None, max_length=64),
    db: AsyncSession = Depends(get_db),
):
    """Public — the effective branding.

    `account` picks the account, as it does for GET /theme.css; without it the
    oldest account is used, which is what the login page of a single-tenant
    deployment needs. An unknown account gets the built-in defaults.
    """
    if account is not None:
        row = (await db.execute(branding_for_account(account))).scalar_one_or_none()
        if row is None:
            exists = (await db.execute(select(Account.id).where(Account.id == account))).scalar_one_or_none()
            row = Branding(account_id=exists)
        return await _effective(db, row)
    return await _effective(db, await _get_or_create(db))


def _valid_hex(color: str) -> bool:
    return (color.startswith("#") and len(color) in (4, 7)
            and all(c in "0123456789abcdefABCDEF" for c in color[1:]))


@router.post("", response_model=BrandingOut)
async def update_branding(
    body: BrandingUpdate,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_user),
    membership: Membership = Depends(get_current_membership),
):
    """Update the account's overrides. Requires authentication and the admin
    role. An empty string clears a field, so it follows the theme again."""
    assert_admin(membership)
    branding = await _get_or_create(db, account_id=membership.account_id)

    if body.brand_name is not None:
        branding.brand_name = body.brand_name.strip() or None

    if body.logo_data_url is not None:
        branding.logo_data_url = body.logo_data_url if body.logo_data_url else None

    if body.accent_color is not None:
        color = body.accent_color.strip()
        if color and not _valid_hex(color):
            raise HTTPException(400, "accent_color must be a valid hex color like #2563eb")
        branding.accent_color = color or None

    branding.updated_at = datetime.now(timezone.utc)
    await db.commit()
    await db.refresh(branding)
    return await _effective(db, branding)
