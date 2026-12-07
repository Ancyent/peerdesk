"""The example template: generated, valid, and documenting the real contract."""
import io
import json
import zipfile

import pytest

from themes import limits, surface
from themes.template import README_NAME, TEMPLATE_FILENAME, build_template, readme
from themes.validate import validate_archive


@pytest.fixture(autouse=True)
def themes_dir(tmp_path, monkeypatch):
    path = tmp_path / "themes-volume"
    monkeypatch.setenv("THEMES_DIR", str(path))
    return path


def test_the_template_passes_the_validator(tmp_path):
    archive = tmp_path / "template.zip"
    archive.write_bytes(build_template())
    validated = validate_archive(archive)
    assert validated.manifest.surface_version == surface.SURFACE_VERSION
    assert validated.manifest.schema_version == surface.SCHEMA_VERSION
    assert set(validated.files) == {
        "theme.json", "css/tokens.css", "css/web.css", "css/appViewer.css", "css/desktop.css",
    }
    # The README rides along for the author and is reported, not stored.
    assert validated.ignored == [README_NAME]


def test_the_template_is_not_the_builtin_id():
    with zipfile.ZipFile(io.BytesIO(build_template())) as zf:
        manifest = json.loads(zf.read("theme.json"))
    # Installing it unmodified must not look like the built-in theme.
    assert manifest["id"] != "aurora-glass"


def test_the_readme_is_generated_from_the_validator_constants(monkeypatch):
    text = readme()
    assert f"theme surface {surface.SURFACE_VERSION}" in text
    for selector in surface.PUBLISHED_SELECTORS:
        assert f"`{selector}`" in text
    for prop in surface.ALLOWED_PROPERTIES | surface.REFUSED_PROPERTIES:
        assert f"`{prop}`" in text
    for state in surface.STATE_PSEUDO_CLASSES:
        assert f"`:{state}`" in text
    for token in surface.SETTABLE_TOKENS:
        assert f"`{token}`" in text
    assert surface.RESERVED_TOKEN_PREFIX in text
    assert str(limits.MAX_THEMES_PER_ACCOUNT) in text
    assert "?theme=off" in text

    # It follows the constants rather than repeating them.
    monkeypatch.setattr(surface, "SURFACE_VERSION", 99)
    monkeypatch.setattr(surface, "PUBLISHED_SELECTORS", frozenset({"[data-pd-new]"}))
    changed = readme()
    assert "theme surface 99" in changed
    assert "`[data-pd-new]`" in changed


async def test_admin_downloads_the_template(auth_client, tmp_path):
    r = await auth_client.get("/themes/template")
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/zip"
    assert TEMPLATE_FILENAME in r.headers["content-disposition"]
    assert r.headers["x-theme-surface"] == str(surface.SURFACE_VERSION)
    archive = tmp_path / "downloaded.zip"
    archive.write_bytes(r.content)
    validate_archive(archive)


async def test_the_downloaded_template_uploads_as_it_is(auth_client):
    data = (await auth_client.get("/themes/template")).content
    r = await auth_client.post("/themes", files={"file": ("t.zip", data, "application/zip")})
    assert r.status_code == 201, r.text
    assert r.json()["ignored"] == [README_NAME]


async def test_members_and_strangers_cannot_download_the_template(client, member_client):
    member, _ = member_client
    assert (await member.get("/themes/template")).status_code == 403
    assert (await client.get("/themes/template")).status_code in (401, 403)
