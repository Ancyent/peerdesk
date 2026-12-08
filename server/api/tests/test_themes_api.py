"""Theme upload, management and serving over HTTP.

The store's own guarantees are tested in test_theme_store.py; this file is about
who may do what, what reaches the disk through the endpoint, and what the
public serving paths hand out.
"""
import asyncio
import hashlib
import io
import json
import os
import threading
import zipfile

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

import theme_store
from main import app
from models import Membership, Theme, User
from routers import themes as themes_router
from themes import limits, surface

MANIFEST = {
    "schema": 1, "surface": surface.SURFACE_VERSION, "id": "ocean", "name": "Ocean",
    "version": "1.0.0", "author": {"name": "Tester"}, "description": "Blue.",
    "created_at": "2026-12-08", "targets": ["web"], "themes": ["dark"],
    "brand": {"name": "Ocean", "accent": "#1166cc"}, "preview": [],
}

PNG_1x1 = bytes.fromhex(
    "89504e470d0a1a0a0000000d4948445200000001000000010806000000"
    "1f15c4890000000a49444154789c6300010000050001"
    "0d0a2db40000000049454e44ae426082"
)

TOKENS_CSS = ":root { --accent: #1166cc; }"
WEB_CSS = "[data-pd-btn] { background-image: url(../images/bg.png); }"


def make_zip(files: dict[str, bytes | str] | None = None, manifest: dict | None = None,
             extra: dict[str, bytes | str] | None = None) -> bytes:
    if files is None:
        files = {"css/tokens.css": TOKENS_CSS, "css/web.css": WEB_CSS, "images/bg.png": PNG_1x1}
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("theme.json", json.dumps(MANIFEST if manifest is None else manifest))
        for name, body in {**files, **(extra or {})}.items():
            z.writestr(name, body)
    return buffer.getvalue()


def files_of(data: bytes, name: str = "theme.zip") -> dict:
    return {"file": (name, data, "application/zip")}


@pytest.fixture(autouse=True)
def themes_dir(tmp_path, monkeypatch):
    path = tmp_path / "themes-volume"
    monkeypatch.setenv("THEMES_DIR", str(path))
    return path


async def _account_id(db, email: str) -> str:
    user = (await db.execute(select(User).where(User.email == email))).scalar_one()
    return (await db.execute(
        select(Membership).where(Membership.user_id == user.id)
    )).scalars().first().account_id


@pytest.fixture
async def other_admin(client):
    """An admin of a second, unrelated account."""
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        await c.post("/auth/register", json={
            "email": "other@test.com", "name": "Other", "password": "Test1234!",
        })
        r = await c.post("/auth/login", json={"email": "other@test.com", "password": "Test1234!"})
        assert r.status_code == 200, r.text
        c.headers["Authorization"] = f"Bearer {r.json()['access_token']}"
        yield c


async def upload(c, data: bytes | None = None, **kw):
    return await c.post("/themes", files=files_of(make_zip() if data is None else data), **kw)


def on_disk(root) -> list[str]:
    if not root.exists():
        return []
    return sorted(
        str(p.relative_to(root)) for p in root.rglob("*")
        if p.is_file() and theme_store.INCOMING_DIR not in p.parts
    )


# --- upload -----------------------------------------------------------------

async def test_admin_uploads_a_theme(auth_client, db, themes_dir):
    r = await upload(auth_client, make_zip(extra={"__MACOSX/._x": "junk", "deploy.sh": "rm -rf /"}))
    assert r.status_code == 201, r.text
    body = r.json()
    theme = body["theme"]
    assert theme["theme_key"] == "ocean"
    assert theme["name"] == "Ocean"
    assert theme["is_active"] is False
    assert theme["surface_version"] == surface.SURFACE_VERSION
    assert theme["validated_surface"] == surface.SURFACE_VERSION
    assert set(body["ignored"]) == {"__MACOSX/._x", "deploy.sh"}
    assert body["replaced"] is False

    account_id = await _account_id(db, "user@test.com")
    row = (await db.execute(select(Theme))).scalar_one()
    prefix = f"{account_id}/{row.storage_key}/"
    assert on_disk(themes_dir) == sorted([
        prefix + "files/theme.json", prefix + "files/css/tokens.css",
        prefix + "files/css/web.css", prefix + "files/images/bg.png",
        prefix + theme_store.SOURCE_ARCHIVE,
    ])
    # The stowaways were reported, and never written.
    assert not any("deploy.sh" in p or "MACOSX" in p for p in on_disk(themes_dir))
    assert row.total_bytes == theme["total_bytes"] > 0
    assert row.created_by_id is not None


async def test_upload_leaves_no_incoming_file_behind(auth_client, themes_dir):
    assert (await upload(auth_client)).status_code == 201
    assert (await upload(auth_client, b"not a zip")).status_code == 422
    incoming = themes_dir / theme_store.INCOMING_DIR
    assert not incoming.exists() or os.listdir(incoming) == []


async def test_a_rejected_theme_lists_its_issues_and_writes_nothing(auth_client, themes_dir, db):
    bad = make_zip({"css/tokens.css": "@import url(https://evil.example/x.css);"})
    r = await upload(auth_client, bad)
    assert r.status_code == 422
    detail = r.json()["detail"]
    assert detail["code"] == "theme_rejected"
    assert any(i["code"] == "import_rejected" and i["file"] == "css/tokens.css" for i in detail["issues"])
    assert on_disk(themes_dir) == []
    assert (await db.execute(select(Theme))).scalars().all() == []


async def test_an_unwritable_name_is_rejected_not_written(auth_client, themes_dir):
    # " x.png" (leading space) passes the archive's entry rule but not the
    # store's write gate.
    data = make_zip({
        "css/tokens.css": TOKENS_CSS,
        "css/web.css": "[data-pd-btn] { background-image: url('../images/ x.png'); }",
        "images/ x.png": PNG_1x1,
    })
    r = await upload(auth_client, data)
    assert r.status_code == 422, r.text
    assert any(i["code"] == "unwritable_name" for i in r.json()["detail"]["issues"])
    assert on_disk(themes_dir) == []


@pytest.mark.parametrize("name", [
    # Every one of these is a legal archive entry name, so it is the store's
    # write gate, not the validator, that has to stop it.
    "images/CON.png", "images/trail..png", "images/nul.png", "images/x.png ",
    "images/lpt1", "images/x.", "fonts/Com9.woff2",
])
async def test_reserved_and_odd_names_never_reach_disk(auth_client, themes_dir, name):
    manifest = MANIFEST
    if name.startswith("fonts/"):
        # Fonts are part of the theme by living under fonts/.
        files = {"css/tokens.css": TOKENS_CSS, name: b"wOF2" + b"\0" * 64}
    elif name.endswith(" "):
        # CSS strips a url()'s surrounding spaces, so reach it as the logo.
        files = {"css/tokens.css": TOKENS_CSS, name: PNG_1x1}
        manifest = {**MANIFEST, "logo": name}
    else:
        files = {
            "css/tokens.css": TOKENS_CSS,
            "css/web.css": f"[data-pd-btn] {{ background-image: url('../{name}'); }}",
            name: PNG_1x1,
        }
    r = await upload(auth_client, make_zip(files, manifest=manifest))
    assert r.status_code == 422, r.text
    assert [i["code"] for i in r.json()["detail"]["issues"]] == ["unwritable_name"]
    assert on_disk(themes_dir) == []


async def test_path_traversal_in_the_archive_never_reaches_disk(auth_client, themes_dir, tmp_path):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as z:
        z.writestr("theme.json", json.dumps(MANIFEST))
        z.writestr("css/tokens.css", TOKENS_CSS)
        z.writestr("../../escaped.png", PNG_1x1)
    r = await upload(auth_client, buffer.getvalue())
    assert r.status_code == 422
    assert on_disk(themes_dir) == []
    assert not (themes_dir.parent / "escaped.png").exists()
    assert not (tmp_path / "escaped.png").exists()


async def test_upload_requires_multipart(auth_client):
    r = await auth_client.post("/themes", content=make_zip(), headers={"Content-Type": "application/zip"})
    assert r.status_code == 415


async def test_upload_without_a_file_field_is_refused(auth_client):
    r = await auth_client.post("/themes", files={"other": ("x.zip", make_zip(), "application/zip")})
    assert r.status_code == 400


async def test_an_oversized_declared_length_is_refused_before_reading(auth_client, monkeypatch, themes_dir):
    # The body is never consumed: a stream that would fail if read proves it.
    async def body():
        raise AssertionError("the body was read")
        yield b""  # pragma: no cover

    r = await auth_client.post(
        "/themes", content=body(),
        headers={
            "Content-Type": "multipart/form-data; boundary=x",
            "Content-Length": str(themes_router.MAX_UPLOAD_BODY + 1),
        },
    )
    assert r.status_code == 413
    assert on_disk(themes_dir) == []


async def test_an_oversized_streamed_body_is_cut_off(auth_client, monkeypatch, themes_dir):
    # A chunked body, or one whose Content-Length lies, is counted as it
    # arrives and refused at the cap.
    monkeypatch.setattr(themes_router, "MAX_UPLOAD_BODY", 4096)
    sent = {"bytes": 0}

    async def body():
        yield b"--x\r\nContent-Disposition: form-data; name=\"file\"; filename=\"t.zip\"\r\n\r\n"
        for _ in range(100):
            sent["bytes"] += 1024
            yield b"\0" * 1024

    r = await auth_client.post(
        "/themes", content=body(),
        headers={"Content-Type": "multipart/form-data; boundary=x"},
    )
    assert r.status_code == 413
    assert on_disk(themes_dir) == []


async def test_validation_runs_off_the_event_loop(auth_client, monkeypatch):
    loop_thread = threading.get_ident()
    seen = {}
    real = themes_router.validate_archive

    def spy(path):
        seen["thread"] = threading.get_ident()
        try:
            asyncio.get_running_loop()
            seen["loop"] = True
        except RuntimeError:
            seen["loop"] = False
        return real(path)

    monkeypatch.setattr(themes_router, "validate_archive", spy)
    r = await upload(auth_client)
    assert r.status_code == 201, r.text
    assert seen["thread"] != loop_thread
    assert seen["loop"] is False


async def test_slow_validation_does_not_block_other_requests(auth_client, monkeypatch):
    # If validation ran on the loop, /health could not answer until it ended.
    import time
    release = threading.Event()
    real = themes_router.validate_archive

    def slow(path):
        release.wait(5)
        return real(path)

    monkeypatch.setattr(themes_router, "validate_archive", slow)
    pending = asyncio.create_task(upload(auth_client))
    await asyncio.sleep(0.05)
    started = time.monotonic()
    r = await auth_client.get("/health")
    assert r.status_code == 200
    assert time.monotonic() - started < 1
    assert not pending.done()
    release.set()
    assert (await pending).status_code == 201


async def _no_maintenance(_session_factory):
    """Startup maintenance needs the production database; tested on its own
    in test_theme_maintenance.py."""


async def test_startup_sweeps_the_theme_volume(monkeypatch):
    import main
    import release_cache

    swept = []
    monkeypatch.setattr(theme_store, "sweep", lambda: swept.append(True))
    monkeypatch.setattr(release_cache, "mirrors_github", lambda: False)
    monkeypatch.setattr(main.theme_maintenance, "run_startup_maintenance", _no_maintenance)
    async with main.lifespan(main.app):
        pass
    assert swept == [True]


async def test_a_broken_volume_does_not_stop_startup(monkeypatch):
    import main
    import release_cache

    def broken():
        raise PermissionError("volume not writable")

    monkeypatch.setattr(theme_store, "sweep", broken)
    monkeypatch.setattr(release_cache, "mirrors_github", lambda: False)
    monkeypatch.setattr(main.theme_maintenance, "run_startup_maintenance", _no_maintenance)
    async with main.lifespan(main.app):
        pass


# --- replacement ------------------------------------------------------------

async def test_reuploading_the_same_id_replaces_the_theme(auth_client, db, themes_dir):
    first = (await upload(auth_client)).json()["theme"]
    assert (await auth_client.post(f"/themes/{first['id']}/activate")).status_code == 200
    old_key = (await db.execute(select(Theme))).scalar_one().storage_key

    v2 = make_zip(manifest={**MANIFEST, "version": "2.0.0"})
    r = await upload(auth_client, v2)
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["replaced"] is True
    assert body["theme"]["id"] == first["id"]
    assert body["theme"]["version"] == "2.0.0"
    assert body["theme"]["is_active"] is True

    await db.rollback()
    rows = (await db.execute(select(Theme))).scalars().all()
    assert len(rows) == 1
    assert rows[0].storage_key != old_key
    # The old directory is gone; only the new one remains.
    account_id = await _account_id(db, "user@test.com")
    assert os.listdir(themes_dir / account_id) == [rows[0].storage_key]


# --- quotas -----------------------------------------------------------------

async def test_theme_count_quota(auth_client, monkeypatch, db, themes_dir):
    monkeypatch.setattr(limits, "MAX_THEMES_PER_ACCOUNT", 2)
    for key in ("one", "two"):
        r = await upload(auth_client, make_zip(manifest={**MANIFEST, "id": key}))
        assert r.status_code == 201, r.text
    before = on_disk(themes_dir)

    r = await upload(auth_client, make_zip(manifest={**MANIFEST, "id": "three"}))
    assert r.status_code == 409
    assert r.json()["detail"]["code"] == "quota_themes"
    assert on_disk(themes_dir) == before

    # Replacing an existing theme does not count as a new one.
    r = await upload(auth_client, make_zip(manifest={**MANIFEST, "id": "two", "version": "2"}))
    assert r.status_code == 201, r.text


async def test_account_byte_quota_counts_files_and_archive(auth_client, monkeypatch, themes_dir, db):
    data = make_zip()
    r = await upload(auth_client, data)
    assert r.status_code == 201
    used = r.json()["theme"]["total_bytes"]
    assert used > len(data)  # the retained archive plus the written files

    before = on_disk(themes_dir)
    monkeypatch.setattr(limits, "MAX_ACCOUNT_BYTES", used + 10)
    r = await upload(auth_client, make_zip(manifest={**MANIFEST, "id": "second"}))
    assert r.status_code == 409
    assert r.json()["detail"]["code"] == "quota_bytes"
    assert on_disk(themes_dir) == before
    # The previous theme is intact and listed.
    listed = (await auth_client.get("/themes")).json()
    assert [t["theme_key"] for t in listed["themes"]] == ["ocean"]
    assert listed["usage"]["bytes"] == used


async def test_quota_is_per_account(auth_client, other_admin, monkeypatch):
    monkeypatch.setattr(limits, "MAX_THEMES_PER_ACCOUNT", 1)
    assert (await upload(auth_client)).status_code == 201
    assert (await upload(other_admin)).status_code == 201


# --- roles ------------------------------------------------------------------

async def test_a_member_cannot_manage_themes(auth_client, member_client, themes_dir):
    member, _ = member_client
    theme = (await upload(auth_client)).json()["theme"]

    r = await upload(member)
    assert r.status_code == 403
    assert (await member.get("/themes")).status_code == 403
    assert (await member.post(f"/themes/{theme['id']}/activate")).status_code == 403
    assert (await member.post(f"/themes/{theme['id']}/deactivate")).status_code == 403
    assert (await member.delete(f"/themes/{theme['id']}")).status_code == 403


async def test_a_member_upload_is_refused_before_the_body_is_read(member_client):
    member, _ = member_client

    async def body():
        raise AssertionError("the body was read")
        yield b""  # pragma: no cover

    r = await member.post(
        "/themes", content=body(),
        headers={"Content-Type": "multipart/form-data; boundary=x", "Content-Length": "100"},
    )
    assert r.status_code == 403


async def test_anonymous_callers_cannot_manage_themes(client):
    assert (await client.post("/themes", files=files_of(make_zip()))).status_code in (401, 403)
    assert (await client.get("/themes")).status_code in (401, 403)
    assert (await client.post("/themes/x/activate")).status_code in (401, 403)
    assert (await client.delete("/themes/x")).status_code in (401, 403)


# --- cross-account isolation ------------------------------------------------

async def test_another_account_cannot_see_or_touch_a_theme(auth_client, other_admin, db, themes_dir):
    theme = (await upload(auth_client)).json()["theme"]

    listed = (await other_admin.get("/themes")).json()
    assert listed["themes"] == []
    assert (await other_admin.post(f"/themes/{theme['id']}/activate")).status_code == 404
    assert (await other_admin.post(f"/themes/{theme['id']}/deactivate")).status_code == 404
    assert (await other_admin.delete(f"/themes/{theme['id']}")).status_code == 404

    # And A's theme is untouched by all of that.
    await db.rollback()
    row = (await db.execute(select(Theme))).scalar_one()
    assert row.is_active is False
    assert (themes_dir / row.account_id / row.storage_key).is_dir()


async def test_another_account_cannot_read_an_inactive_theme_asset(auth_client, other_admin, client):
    theme = (await upload(auth_client)).json()["theme"]
    url = f"/themes/{theme['id']}/assets/{theme['checksum']}/images/bg.png"

    assert (await auth_client.get(url)).status_code == 200
    assert (await other_admin.get(url)).status_code == 404
    assert (await client.get(url)).status_code == 404


async def test_the_same_theme_id_in_two_accounts_stays_separate(auth_client, other_admin, db, themes_dir):
    a = (await upload(auth_client)).json()["theme"]
    b = (await upload(other_admin, make_zip(manifest={**MANIFEST, "version": "9"}))).json()["theme"]
    assert a["id"] != b["id"]
    assert (await other_admin.delete(f"/themes/{b['id']}")).status_code == 204
    listed = (await auth_client.get("/themes")).json()["themes"]
    assert [t["id"] for t in listed] == [a["id"]]


async def test_activating_in_one_account_does_not_touch_another(auth_client, other_admin, client, db):
    a = (await upload(auth_client)).json()["theme"]
    b = (await upload(other_admin)).json()["theme"]
    assert (await auth_client.post(f"/themes/{a['id']}/activate")).status_code == 200
    assert (await other_admin.post(f"/themes/{b['id']}/activate")).status_code == 200
    await db.rollback()
    active = {t.id for t in (await db.execute(select(Theme).where(Theme.is_active))).scalars()}
    assert active == {a["id"], b["id"]}


# --- activation -------------------------------------------------------------

async def test_activate_switches_the_single_active_theme(auth_client, db):
    one = (await upload(auth_client, make_zip(manifest={**MANIFEST, "id": "one"}))).json()["theme"]
    two = (await upload(auth_client, make_zip(manifest={**MANIFEST, "id": "two"}))).json()["theme"]

    assert (await auth_client.post(f"/themes/{one['id']}/activate")).json()["is_active"] is True
    assert (await auth_client.post(f"/themes/{two['id']}/activate")).json()["is_active"] is True
    listed = {t["theme_key"]: t["is_active"] for t in (await auth_client.get("/themes")).json()["themes"]}
    assert listed == {"one": False, "two": True}

    assert (await auth_client.post(f"/themes/{two['id']}/deactivate")).json()["is_active"] is False
    listed = {t["theme_key"]: t["is_active"] for t in (await auth_client.get("/themes")).json()["themes"]}
    assert listed == {"one": False, "two": False}


async def test_list_reports_usage_and_limits(auth_client):
    await upload(auth_client)
    body = (await auth_client.get("/themes")).json()
    assert body["usage"]["count"] == 1
    assert body["limits"] == {
        "max_themes": limits.MAX_THEMES_PER_ACCOUNT,
        "max_bytes": limits.MAX_ACCOUNT_BYTES,
        "max_archive_bytes": limits.MAX_ARCHIVE_BYTES,
    }
    assert body["surface"] == surface.SURFACE_VERSION


# --- delete -----------------------------------------------------------------

async def test_delete_removes_row_and_files(auth_client, db, themes_dir):
    theme = (await upload(auth_client)).json()["theme"]
    assert (await auth_client.delete(f"/themes/{theme['id']}")).status_code == 204
    await db.rollback()
    assert (await db.execute(select(Theme))).scalars().all() == []
    assert on_disk(themes_dir) == []
    assert (await auth_client.delete(f"/themes/{theme['id']}")).status_code == 404


# --- theme.css --------------------------------------------------------------

async def test_theme_css_is_empty_without_an_active_theme(client, auth_client):
    await upload(auth_client)
    r = await client.get("/theme.css")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/css")
    assert "{" not in r.text
    assert r.headers["x-content-type-options"] == "nosniff"
    assert "x-theme-surface" not in r.headers


async def test_theme_css_serves_the_active_theme_with_rewritten_urls(client, auth_client, db):
    theme = (await upload(auth_client)).json()["theme"]
    await auth_client.post(f"/themes/{theme['id']}/activate")

    r = await client.get("/theme.css")
    assert r.status_code == 200
    assert "--accent" in r.text
    asset = f"themes/{theme['id']}/assets/{theme['checksum']}/images/bg.png"
    assert f'url("{asset}")' in r.text
    assert "../images" not in r.text
    assert r.headers["x-theme-surface"] == str(surface.SURFACE_VERSION)
    assert r.headers["cache-control"] == "no-cache"
    assert r.headers["etag"] == '"' + hashlib.sha256(r.content).hexdigest() + '"'

    # The rewritten url resolves, relative to theme.css, to the asset.
    a = await client.get("/" + asset)
    assert a.status_code == 200
    assert a.content == PNG_1x1


async def test_theme_css_targets(client, auth_client):
    data = make_zip({
        "css/tokens.css": TOKENS_CSS,
        "css/web.css": "[data-pd-btn] { color: red; }",
        "css/desktop.css": "[data-pd-input] { color: blue; }",
    })
    theme = (await upload(auth_client, data)).json()["theme"]
    await auth_client.post(f"/themes/{theme['id']}/activate")

    web = (await client.get("/theme.css")).text
    desktop = (await client.get("/theme.css?target=desktop")).text
    viewer = (await client.get("/theme.css?target=appViewer")).text
    assert "--accent" in web and "data-pd-btn" in web and "data-pd-input" not in web
    assert "--accent" in desktop and "data-pd-input" in desktop and "data-pd-btn" not in desktop
    assert "--accent" in viewer and "data-pd" not in viewer
    assert (await client.get("/theme.css?target=evil")).status_code == 422


async def test_theme_css_answers_304_to_a_matching_etag(client, auth_client):
    theme = (await upload(auth_client)).json()["theme"]
    await auth_client.post(f"/themes/{theme['id']}/activate")
    first = await client.get("/theme.css")
    again = await client.get("/theme.css", headers={"If-None-Match": first.headers["etag"]})
    assert again.status_code == 304
    assert again.content == b""


async def test_theme_css_follows_the_account_parameter(client, auth_client, other_admin, db):
    a = (await upload(auth_client)).json()["theme"]
    await auth_client.post(f"/themes/{a['id']}/activate")
    other = make_zip({"css/tokens.css": ":root { --accent: #abcdef; }"})
    b = (await upload(other_admin, other)).json()["theme"]
    await other_admin.post(f"/themes/{b['id']}/activate")

    other_account = await _account_id(db, "other@test.com")
    # No parameter: the oldest account, as GET /branding does.
    assert "#1166cc" in (await client.get("/theme.css")).text
    assert "#abcdef" in (await client.get(f"/theme.css?account={other_account}")).text
    unknown = await client.get("/theme.css?account=00000000-0000-4000-8000-000000000000")
    assert unknown.status_code == 200 and "{" not in unknown.text


async def test_theme_css_never_echoes_author_text_outside_the_validated_css(client, auth_client):
    # version is free author text; a "*/" in it must not end up in a comment
    # where it could close the comment and smuggle a rule past the validator.
    hostile = {**MANIFEST, "version": "*/ body { display: none } /*"}
    theme = (await upload(auth_client, make_zip(manifest=hostile))).json()["theme"]
    await auth_client.post(f"/themes/{theme['id']}/activate")
    css = (await client.get("/theme.css")).text
    assert "display: none" not in css
    assert "body" not in css


# --- assets -----------------------------------------------------------------

async def test_active_assets_are_public_with_safe_headers(client, auth_client):
    theme = (await upload(auth_client)).json()["theme"]
    await auth_client.post(f"/themes/{theme['id']}/activate")
    r = await client.get(f"/themes/{theme['id']}/assets/{theme['checksum']}/images/bg.png")
    assert r.status_code == 200
    assert r.headers["content-type"] == "image/png"
    assert r.headers["x-content-type-options"] == "nosniff"
    assert "sandbox" in r.headers["content-security-policy"]
    assert "immutable" in r.headers["cache-control"]
    assert r.headers["etag"] == '"' + hashlib.sha256(PNG_1x1).hexdigest() + '"'

    again = await client.get(
        f"/themes/{theme['id']}/assets/{theme['checksum']}/images/bg.png",
        headers={"If-None-Match": r.headers["etag"]},
    )
    assert again.status_code == 304


async def test_inactive_assets_are_private_to_the_account(auth_client):
    theme = (await upload(auth_client)).json()["theme"]
    r = await auth_client.get(f"/themes/{theme['id']}/assets/{theme['checksum']}/images/bg.png")
    assert r.status_code == 200
    assert r.headers["cache-control"].startswith("private")


async def test_a_member_may_read_an_inactive_asset_of_their_account(auth_client, member_client):
    member, _ = member_client
    theme = (await upload(auth_client)).json()["theme"]
    r = await member.get(f"/themes/{theme['id']}/assets/{theme['checksum']}/images/bg.png")
    assert r.status_code == 200


@pytest.mark.parametrize("path", [
    "theme.json", "css/tokens.css", "css/web.css", "images/missing.png",
    "../theme.json", "images/../theme.json", "%2e%2e/theme.json", "source.zip",
    "../source.zip", "images/BG.png",
])
async def test_only_indexed_image_and_font_files_are_served(client, auth_client, path):
    theme = (await upload(auth_client)).json()["theme"]
    await auth_client.post(f"/themes/{theme['id']}/activate")
    # httpx removes dot segments before sending, which can land on Starlette's
    # trailing-slash redirect; what matters is where it ends.
    r = await client.get(
        f"/themes/{theme['id']}/assets/{theme['checksum']}/{path}", follow_redirects=True,
    )
    assert r.status_code == 404


async def test_a_stale_checksum_is_not_served(client, auth_client):
    theme = (await upload(auth_client)).json()["theme"]
    await auth_client.post(f"/themes/{theme['id']}/activate")
    r = await client.get(f"/themes/{theme['id']}/assets/{'0' * 64}/images/bg.png")
    assert r.status_code == 404


async def test_svg_assets_are_served_as_svg_with_a_sandbox(client, auth_client):
    svg = b'<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1"/></svg>'
    data = make_zip({"css/tokens.css": TOKENS_CSS, "images/logo.svg": svg},
                    manifest={**MANIFEST, "logo": "images/logo.svg"})
    theme = (await upload(auth_client, data)).json()["theme"]
    await auth_client.post(f"/themes/{theme['id']}/activate")
    r = await client.get(f"/themes/{theme['id']}/assets/{theme['checksum']}/images/logo.svg")
    assert r.status_code == 200
    assert r.headers["content-type"] == "image/svg+xml"
    assert "sandbox" in r.headers["content-security-policy"]
    assert "default-src 'none'" in r.headers["content-security-policy"]
