"""Local mirror of the project's GitHub releases.

Clients (the Downloads page, install.sh) must never call api.github.com
themselves: it is capped at 60 requests/hour per source IP, so every client
behind one NAT shares that budget, and a machine with no route to GitHub could
never install an agent at all. The API fetches each release once and serves the
files from this cache.
"""
import asyncio
import json
import logging
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

import httpx

log = logging.getLogger(__name__)

CACHE_DIR = Path(os.getenv("RELEASE_CACHE_DIR", "/var/lib/peerdesk/releases"))
RELEASE_REPO = os.getenv("RELEASE_REPO", "Ancyent/peerdesk")
REFRESH_SECONDS = int(os.getenv("RELEASE_REFRESH_SECONDS", "3600"))
GITHUB_TOKEN = os.getenv("GITHUB_TOKEN", "")

# Where the cache gets its contents. "github" mirrors the project's releases,
# which is what every deployment did before self-hosted builds existed, so it
# stays the default. "local" means a builder wrote this directory and nothing
# may overwrite it.
#
# There is deliberately no "both": artifacts from the two sources are signed
# with different keys, so a mixed cache could offer a client an update it
# cannot verify. That is the one configuration that fails silently, so an
# unrecognised value is refused here rather than guessed at.
#
# An empty value means "unset", the same way `${RELEASE_SOURCE:-github}` in
# docker-compose treats it. Without this, an operator who exports the variable
# empty (a blank line in .env, an unset shell variable expanded into the
# environment) gets a ValueError at import and an api that restart-loops.
RELEASE_SOURCE = os.getenv("RELEASE_SOURCE", "github").strip().lower() or "github"
if RELEASE_SOURCE not in ("github", "local"):
    raise ValueError(
        f"RELEASE_SOURCE must be 'github' or 'local', got {RELEASE_SOURCE!r}"
    )


def mirrors_github() -> bool:
    return RELEASE_SOURCE == "github"


MANIFEST_NAME = "manifest.json"


def manifest_path() -> Path:
    return CACHE_DIR / MANIFEST_NAME


def read_manifest() -> Optional[dict]:
    """The cached manifest, or None when nothing is cached or it is unreadable."""
    try:
        return json.loads(manifest_path().read_text())
    except (FileNotFoundError, NotADirectoryError, json.JSONDecodeError):
        return None


def asset_path(name: str) -> Optional[Path]:
    """Resolve a cached asset by name, or None if it is not available.

    The name is matched against the manifest and the resolved path is confirmed
    to sit directly in CACHE_DIR, so a crafted name cannot escape the cache.
    """
    m = read_manifest()
    if not m:
        return None
    if name not in {a["name"] for a in m.get("assets", [])}:
        return None
    p = (CACHE_DIR / name).resolve()
    if p.parent != CACHE_DIR.resolve():
        return None
    return p if p.is_file() else None


async def _download(client: httpx.AsyncClient, url: str, dest: Path) -> None:
    """Stream `url` to `dest` atomically: a partial transfer is never visible."""
    # Single-writer by assumption: this fixed "<name>.tmp" path is safe only
    # because exactly one process runs refresh_loop() against CACHE_DIR (the
    # Dockerfile starts a single uvicorn worker, no --workers/--scale). Two
    # writers sharing this volume would interleave into the same tmp file and
    # os.replace() a corrupt result. Don't scale the API without giving each
    # writer its own tmp name (e.g. include the pid) first.
    tmp = dest.with_name(dest.name + ".tmp")
    try:
        with tmp.open("wb") as fh:
            async with client.stream("GET", url, follow_redirects=True) as r:
                r.raise_for_status()
                async for chunk in r.aiter_bytes():
                    fh.write(chunk)
        os.replace(tmp, dest)
    finally:
        tmp.unlink(missing_ok=True)


def _prune(keep: set) -> None:
    for p in CACHE_DIR.iterdir():
        if p.name != MANIFEST_NAME and p.name not in keep:
            p.unlink(missing_ok=True)


def _prune_safely(keep: set) -> None:
    """Best-effort cleanup of stale assets. Never lets a refresh be reported
    as failed just because a straggler file could not be removed — by the
    time this runs, the new manifest is already durably committed."""
    try:
        _prune(keep)
    except Exception as e:
        log.warning("release cache prune failed (stale assets may remain): %s", e)


async def refresh() -> bool:
    """Pull the latest release into the cache. True when the cache changed.

    Never raises. A failure must leave the previous cache intact and serving —
    a stale agent binary is vastly better than a Downloads page that 503s
    because GitHub happened to be unreachable.
    """
    if not mirrors_github():
        log.info("RELEASE_SOURCE=%s, skipping GitHub refresh", RELEASE_SOURCE)
        return False
    headers = {"Accept": "application/vnd.github+json"}
    if GITHUB_TOKEN:
        headers["Authorization"] = f"Bearer {GITHUB_TOKEN}"
    try:
        async with httpx.AsyncClient(timeout=60.0, headers=headers) as client:
            r = await client.get(
                f"https://api.github.com/repos/{RELEASE_REPO}/releases/latest"
            )
            r.raise_for_status()
            rel = r.json()
            # An asset GitHub is still receiving is listed with state "open";
            # only finished uploads can be mirrored. Older payloads (and the
            # tests) carry no state at all, which means finished.
            published = [
                a for a in rel.get("assets", [])
                if a.get("state", "uploaded") == "uploaded"
            ]

            current = read_manifest()
            if current and current.get("tag_name") == rel["tag_name"]:
                # Same tag is only a no-op if every asset the manifest advertises
                # is still actually on disk, and GitHub lists nothing the
                # manifest lacks. The first guards against an asset deleted
                # out-of-band, which would otherwise 404 forever. The second
                # matters on every release: CI publishes the tag when the first
                # job uploads and the desktop builds attach theirs minutes later,
                # so a refresh in between must not freeze the release there.
                cached = {a["name"] for a in current.get("assets", [])}
                missing = [n for n in cached if not (CACHE_DIR / n).is_file()]
                added = [a["name"] for a in published if a["name"] not in cached]
                if not missing and not added:
                    return False
                log.info(
                    "release cache: tag %s unchanged, missing %s, new %s -- syncing",
                    rel["tag_name"], missing, added,
                )

            CACHE_DIR.mkdir(parents=True, exist_ok=True)
            assets = []
            for a in published:
                dest = CACHE_DIR / a["name"]
                # Skip re-downloading a file that is already on disk, so a retry of
                # the same tag after a partial failure resumes instead of redoing
                # completed work. This is only safe because every asset filename
                # embeds the release tag (CI names them e.g.
                # peerdesk-agent-linux-x86_64-${{ github.ref_name }}), so no two
                # releases can ever collide on a filename. An unversioned asset
                # name would let this skip serve stale bytes under a new tag.
                if not dest.is_file():
                    await _download(client, a["browser_download_url"], dest)
                assets.append({"name": a["name"], "size": a["size"]})

        # Manifest last: it must never advertise a file that is not on disk.
        manifest = {
            "tag_name": rel["tag_name"],
            "html_url": rel.get("html_url", ""),
            "body": rel.get("body") or "",
            "published_at": rel.get("published_at") or "",
            "fetched_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "assets": assets,
        }
        tmp = manifest_path().with_name(MANIFEST_NAME + ".tmp")
        try:
            tmp.write_text(json.dumps(manifest, indent=2))
            os.replace(tmp, manifest_path())
        finally:
            tmp.unlink(missing_ok=True)

        # The manifest is now durably committed -- the refresh has succeeded
        # regardless of what happens next. Pruning stale assets is cleanup,
        # not part of the commit, so its failure must not be reported as a
        # failed refresh (see _prune_safely).
        _prune_safely(keep={a["name"] for a in assets})
        log.info("release cache updated to %s (%d assets)", rel["tag_name"], len(assets))
        return True
    except Exception as e:
        log.warning("release refresh failed, serving cached copy: %s", e)
        return False


def updater_platforms(manifest: dict, sig_reader, base_url: str = "") -> dict:
    """Map cached release assets to Tauri updater platform keys.

    `sig_reader(name) -> str | None` supplies the `.sig` contents for an asset
    name (the caller owns any filesystem access — this stays pure). A bundle
    is only included once its `.sig` is found; anything else (including the
    non-updater `.deb`/`.rpm` packages) is ignored.

    `base_url`, if given, is prefixed onto each platform's download `url`
    (e.g. `"https://example.com"`) so the manifest can carry an ABSOLUTE url —
    tauri-plugin-updater deserializes `url` as a `url::Url`, which rejects a
    bare path (`ParseError::RelativeUrlWithoutBase`). Defaults to `""` so
    callers that don't pass it (or tests exercising this pure helper in
    isolation) keep getting the old relative path unchanged.

    Every real Windows release ships both an NSIS `-setup.exe` and a `.msi`
    for the same `windows-x86_64` platform key. Tauri's updater consumes the
    NSIS installer, so `-setup.exe` must always win over `.msi` regardless of
    which order the two happen to appear in `manifest["assets"]` (that order
    just reflects release-upload sequence, not preference). Each platform key
    below has an ordered list of acceptable suffixes, most-preferred first; a
    candidate only overwrites an existing entry if it is strictly more
    preferred, so a later, lower-preference asset can never clobber an
    earlier, higher-preference one -- and a higher-preference asset seen
    later always replaces a lower-preference one already recorded.
    """
    suffix_preference = {
        "windows-x86_64": ("-setup.exe", ".msi"),
        "linux-x86_64": (".AppImage",),
    }

    platforms: dict = {}
    ranks: dict = {}
    for asset in manifest.get("assets", []):
        name = asset["name"]
        if name.endswith(".sig"):
            continue
        key = None
        rank = None
        for candidate_key, suffixes in suffix_preference.items():
            for i, suffix in enumerate(suffixes):
                if name.endswith(suffix):
                    key, rank = candidate_key, i
                    break
            if key is not None:
                break
        if key is None:
            continue
        if key in ranks and rank >= ranks[key]:
            # Already have an equally- or more-preferred candidate for this
            # platform; do not let a less-preferred asset overwrite it.
            continue
        sig = sig_reader(name + ".sig")
        if sig is None:
            continue
        platforms[key] = {
            "signature": sig,
            "url": f"{base_url}/api/releases/download/{name}",
        }
        ranks[key] = rank
    return platforms


async def refresh_loop(interval: int = REFRESH_SECONDS) -> None:
    """Refresh now, then every `interval` seconds.

    `interval <= 0` disables fetching entirely (air-gap mode): the cache is
    served exactly as an operator populated it.
    """
    if interval <= 0:
        log.info("release refresh disabled — serving the cache as-is")
        return
    while True:
        await refresh()
        await asyncio.sleep(interval)
