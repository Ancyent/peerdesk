"""The theme that ships with the product.

It lives under server/api/ because the API image is built from ../server/api and
cannot see the rest of the repository. That means its tokens are a copy of
web/src/branding.css; test_themes_builtin.py is what keeps the copy honest.
"""
import functools
import json
import zipfile
from pathlib import Path

BUILTIN_DIR = Path(__file__).parent / "builtin" / "peerdesk"

# The look PeerDesk shipped with before the client redesign, kept as an ordinary
# package for anyone who wants it back: pack it and upload it like any theme.
AURORA_DIR = Path(__file__).parent / "builtin" / "aurora-glass"


@functools.lru_cache(maxsize=1)
def builtin_manifest() -> dict:
    """The built-in theme's manifest as written. Read once; it ships with the
    server and never changes while it runs."""
    return json.loads((BUILTIN_DIR / "theme.json").read_text())


def builtin_theme_id() -> str:
    return builtin_manifest()["id"]


def pack_builtin(destination: Path, source: Path = BUILTIN_DIR) -> Path:
    """Write the built-in theme, or another shipped one, as an archive and
    return its path.

    Stage 2 serves this as the downloadable example template, so it is built the
    same way a user's upload arrives — through the public format, not a private
    shortcut.
    """
    destination.mkdir(parents=True, exist_ok=True)
    archive = destination / f"{source.name}.zip"

    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as zf:
        for path in sorted(source.rglob("*")):
            if path.is_file():
                zf.write(path, path.relative_to(source).as_posix())

    return archive
