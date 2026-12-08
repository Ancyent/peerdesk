"""How Branding and the active theme compose, and the theme surfaces the
clients read: the swatch, the built-in entry, the desktop stylesheet.

Precedence, field by field: the account's override, then the active theme's
manifest, then the built-in theme.
"""
import base64
import json

import pytest

import theme_css
from tests.test_themes_api import MANIFEST, PNG_1x1, TOKENS_CSS, make_zip, upload


@pytest.fixture(autouse=True)
def themes_dir(tmp_path, monkeypatch):
    path = tmp_path / "themes-volume"
    monkeypatch.setenv("THEMES_DIR", str(path))
    return path


LOGO_MANIFEST = {**MANIFEST, "logo": "images/logo.png"}


async def _activate(auth_client, data: bytes | None = None) -> dict:
    r = await upload(auth_client, data)
    assert r.status_code == 201, r.text
    theme = r.json()["theme"]
    assert (await auth_client.post(f"/themes/{theme['id']}/activate")).status_code == 200
    return theme


# --- branding precedence ----------------------------------------------------

async def test_without_a_theme_branding_is_the_builtin_default(client, auth_client):
    b = (await client.get("/branding")).json()
    assert b["brand_name"] == "PeerDesk"
    assert b["accent_color"] == "#22c5b0"
    assert b["logo_url"] is None
    assert b["theme"] is None


async def test_the_active_theme_supplies_unset_identity_fields(client, auth_client):
    theme = await _activate(auth_client, make_zip(
        {"css/tokens.css": TOKENS_CSS, "images/logo.png": PNG_1x1}, manifest=LOGO_MANIFEST,
    ))
    b = (await client.get("/branding")).json()
    assert b["brand_name"] == "Ocean"
    assert b["accent_color"] == "#1166cc"
    assert b["overrides"] == {"brand_name": None, "logo_data_url": None, "accent_color": None}
    assert b["theme"]["id"] == theme["id"]
    # The theme's logo, served publicly because the theme is active.
    assert b["logo_url"] == f"{theme['asset_base']}images/logo.png"
    assert (await client.get("/" + b["logo_url"])).status_code == 200


async def test_overrides_beat_the_theme(client, auth_client):
    await _activate(auth_client)
    r = await auth_client.post("/branding", json={
        "brand_name": "Acme", "accent_color": "#e63946",
        "logo_data_url": "data:image/png;base64,AAAA",
    })
    assert r.status_code == 200
    b = (await client.get("/branding")).json()
    assert b["brand_name"] == "Acme"
    assert b["accent_color"] == "#e63946"
    assert b["logo_url"] == "data:image/png;base64,AAAA"
    assert b["overrides"]["accent_color"] == "#e63946"
    # The theme is still reported, so the UI can show what an override hides.
    assert b["theme"]["brand_name"] == "Ocean"


async def test_clearing_an_override_hands_the_field_back_to_the_theme(client, auth_client):
    await _activate(auth_client)
    await auth_client.post("/branding", json={"brand_name": "Acme", "accent_color": "#e63946"})
    r = await auth_client.post("/branding", json={"brand_name": "", "accent_color": ""})
    assert r.status_code == 200
    b = r.json()
    assert b["brand_name"] == "Ocean"
    assert b["accent_color"] == "#1166cc"
    assert b["overrides"]["brand_name"] is None
    assert b["overrides"]["accent_color"] is None


async def test_deactivating_the_theme_falls_back_to_the_builtin(client, auth_client):
    theme = await _activate(auth_client)
    await auth_client.post(f"/themes/{theme['id']}/deactivate")
    b = (await client.get("/branding")).json()
    assert b["brand_name"] == "PeerDesk"
    assert b["theme"] is None


async def test_a_bad_accent_is_still_refused(auth_client):
    r = await auth_client.post("/branding", json={"accent_color": "red"})
    assert r.status_code == 400


async def test_branding_for_an_explicit_account(client, auth_client, db):
    from tests.test_themes_api import _account_id
    await _activate(auth_client)
    account_id = await _account_id(db, "user@test.com")
    b = (await client.get("/branding", params={"account": account_id})).json()
    assert b["brand_name"] == "Ocean"
    unknown = (await client.get("/branding", params={"account": "no-such-account"})).json()
    assert unknown["brand_name"] == "PeerDesk"
    assert unknown["theme"] is None


# --- gallery data -----------------------------------------------------------

async def test_the_list_carries_swatches_and_the_builtin(auth_client):
    await upload(auth_client)
    body = (await auth_client.get("/themes")).json()
    assert body["themes"][0]["swatch"]["dark"]["--accent"] == "#1166cc"
    # Light inherits from :root when the theme has no light block.
    assert body["themes"][0]["swatch"]["light"]["--accent"] == "#1166cc"
    builtin = body["builtin"]
    assert builtin["theme_key"] == "aurora-glass"
    assert builtin["is_active"] is True
    assert builtin["swatch"]["dark"]["--accent"] == "#22c5b0"
    assert builtin["swatch"]["light"]["--accent"] != builtin["swatch"]["dark"]["--accent"]


def test_the_swatch_hands_out_plain_colours_only():
    s = theme_css.swatch(
        ":root { --accent: #123456; --bg-base: rgb(1, 2, 3); --text-1: white;"
        " --bg-surface: linear-gradient(red, blue); --border: var(--accent);"
        " --unlisted: #000000; }"
        ":root[data-theme='light'] { --accent: hsl(10, 50%, 50%); }"
    )
    assert s["dark"] == {"--accent": "#123456", "--bg-base": "rgb(1, 2, 3)", "--text-1": "white"}
    assert s["light"]["--accent"] == "hsl(10, 50%, 50%)"
    assert s["light"]["--bg-base"] == "rgb(1, 2, 3)"


# --- the desktop stylesheet ---------------------------------------------------

async def test_the_desktop_target_inlines_its_assets(client, auth_client):
    desktop_css = "[data-pd-btn] { background-image: url(../images/bg.png); }"
    await _activate(auth_client, make_zip({
        "css/tokens.css": TOKENS_CSS, "css/desktop.css": desktop_css, "images/bg.png": PNG_1x1,
    }))
    r = await client.get("/theme.css", params={"target": "desktop"})
    assert r.status_code == 200
    expected = "data:image/png;base64," + base64.b64encode(PNG_1x1).decode()
    assert expected in r.text
    assert "themes/" not in r.text


def test_inlining_is_bounded():
    big = b"x" * (theme_css.MAX_INLINE_ASSET_BYTES + 1)
    to_url = theme_css.inliner(lambda name: big, {"images/big.png": "image/png"})
    assert to_url("images/big.png") == theme_css.DEAD_URL
    # Only image and font types are inlined.
    to_url = theme_css.inliner(lambda name: b"{}", {"theme.json": "application/json"})
    assert to_url("theme.json") == theme_css.DEAD_URL


async def test_an_api_key_selects_its_own_account(client, auth_client, other_admin, db):
    from sqlalchemy import select

    from models import ApiKey, Membership, User

    # The oldest account (user@test.com) has a theme; the other one does not.
    await _activate(auth_client)
    other = (await db.execute(select(User).where(User.email == "other@test.com"))).scalar_one()
    other_account = (await db.execute(
        select(Membership).where(Membership.user_id == other.id)
    )).scalar_one().account_id
    key = ApiKey(account_id=other_account, created_by=other.id, key="pd_" + "k" * 30)
    db.add(key)
    await db.commit()

    plain = await client.get("/theme.css", params={"target": "desktop"})
    assert "--accent" in plain.text
    keyed = await client.get("/theme.css", params={"target": "desktop"},
                             headers={"X-API-Key": key.key})
    assert "--accent" not in keyed.text

    # An unknown key is ignored, not an error: the fallback still applies.
    junk = await client.get("/theme.css", headers={"X-API-Key": "nope"})
    assert junk.status_code == 200
    assert "--accent" in junk.text


# The `other_admin` fixture lives in test_themes_api.py; pull it in by name.
from tests.test_themes_api import other_admin  # noqa: E402,F401
