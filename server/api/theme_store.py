"""The only code that writes theme files to disk.

The validator (themes/) decides what a theme *is*; this module decides what may
reach the filesystem, and it does not trust the validator to have been right.
Every relative path is checked against an affirmative rule at the moment it is
about to be opened, not earlier and not by reference to a check someone else
made.

Layout under THEMES_DIR (a mounted volume in production):

    .incoming/<uuid>.zip                   an upload being validated
    <account_id>/.staging-<uuid>/          a theme being written
    <account_id>/<storage_key>/files/...   the validated files, served
    <account_id>/<storage_key>/source.zip  the original archive, never served

A theme directory is written under a staging name and renamed into place, so a
reader sees either nothing or the whole theme. Each upload gets a fresh
storage_key, so replacing a theme is a database update pointing at a new
directory, never an overwrite of files a reader may be fetching.

Everything here is synchronous and does blocking I/O: callers on the event loop
run it in a worker thread.
"""
import hashlib
import os
import re
import shutil
import stat
import time
import uuid
from dataclasses import dataclass
from pathlib import Path

from themes.errors import ThemeIssue, ThemeRejected
from themes.imageprobe import probe
from themes.manifest import MANIFEST_NAME
from themes.validate import CSS_FILES, ValidatedTheme

DEFAULT_THEMES_DIR = "/var/lib/peerdesk/themes"
SOURCE_ARCHIVE = "source.zip"
FILES_DIR = "files"
INCOMING_DIR = ".incoming"
STAGING_PREFIX = ".staging-"
TRASH_PREFIX = ".trash-"
# Where sweep_orphans moves theme directories no row points at, and how long
# they stay there before being deleted.
ORPHANED_DIR = ".orphaned"
ORPHAN_RETENTION_SECONDS = 7 * 24 * 3600

# Leftovers older than this are a crashed upload, not one in progress.
STALE_AFTER_SECONDS = 3600

# --- the write gate -------------------------------------------------------
#
# A relative path may reach open() if and only if:
#   - it is at most MAX_PATH_CHARS characters and splits on "/" into 1 to
#     MAX_DEPTH components;
#   - every component matches COMPONENT_RE: it starts with an ASCII letter,
#     digit, "_" or "-"; it ends with one of those or "+", "@", "(", ")"; and in
#     between uses only those, ".", and the plain space. So: ASCII only, no NUL,
#     no control characters, no backslash, no colon, no leading dot (hidden
#     files, "." and ".."), no leading or trailing space, no trailing dot;
#   - no component contains ".." anywhere;
#   - no component's stem (the part before its first ".") is a Windows device
#     name, in any case.
# Stated as what is accepted. Anything else is refused, including things nobody
# has thought of yet.
MAX_PATH_CHARS = 512
MAX_DEPTH = 8
COMPONENT_RE = re.compile(r"[A-Za-z0-9_-](?:[A-Za-z0-9_.+@() -]{0,98}[A-Za-z0-9_+@()-])?")
WINDOWS_DEVICE_NAMES = frozenset(
    {"con", "prn", "aux", "nul"}
    | {f"com{i}" for i in range(10)}
    | {f"lpt{i}" for i in range(10)}
)

# Server-generated path segments get their own, stricter, rules.
ACCOUNT_ID_RE = re.compile(r"[A-Za-z0-9-]{1,64}")
STORAGE_KEY_RE = re.compile(r"[0-9a-f]{32}")

# Content types come from what a file is, established when it is written, and
# are stored. Serving never consults the request path's extension.
KIND_CONTENT_TYPES = {
    "png": "image/png",
    "jpeg": "image/jpeg",
    "webp": "image/webp",
    "svg": "image/svg+xml",
    "woff2": "font/woff2",
}
CSS_CONTENT_TYPE = "text/css; charset=utf-8"
JSON_CONTENT_TYPE = "application/json"


def writable_path_problem(name: str) -> str | None:
    """None if `name` may be written under a theme directory, else why not."""
    if not isinstance(name, str) or not name:
        return "path is empty"
    if len(name) > MAX_PATH_CHARS:
        return f"path is longer than {MAX_PATH_CHARS} characters"
    components = name.split("/")
    if len(components) > MAX_DEPTH:
        return f"path is nested deeper than {MAX_DEPTH} levels"
    for component in components:
        if not COMPONENT_RE.fullmatch(component):
            return (
                f"path component {component[:40]!r} is not allowed; use ASCII letters, "
                f"digits and - _ . + @ ( ) or inner spaces, not starting with a dot "
                f"or ending with a dot or space"
            )
        if ".." in component:
            return f"path component {component[:40]!r} contains '..'"
        if component.split(".", 1)[0].lower() in WINDOWS_DEVICE_NAMES:
            return f"path component {component[:40]!r} is a reserved device name"
    return None


def writable_problems(names) -> list[ThemeIssue]:
    """Check a whole write set: each name, and how the names sit together."""
    issues: list[ThemeIssue] = []
    folded: dict[str, str] = {}
    for name in sorted(names):
        problem = writable_path_problem(name)
        if problem is not None:
            issues.append(ThemeIssue(
                file=name if name.isprintable() else repr(name),
                code="unwritable_name", message=problem,
            ))
            continue
        key = name.lower()
        if key in folded:
            issues.append(ThemeIssue(
                file=name, code="unwritable_name",
                message=f"differs from {folded[key]!r} only in letter case",
            ))
            continue
        folded[key] = name

    # A name that is both a file and a directory cannot be written.
    for key, name in folded.items():
        parts = key.split("/")
        for depth in range(1, len(parts)):
            prefix = "/".join(parts[:depth])
            if prefix in folded:
                issues.append(ThemeIssue(
                    file=name, code="unwritable_name",
                    message=f"{folded[prefix]!r} is a file, so it cannot also be a directory",
                ))
                break
    return issues


# --- locations --------------------------------------------------------------

def themes_root() -> Path:
    # Read per call so a test, or an operator restarting with a new value, is
    # never served a path captured at import time.
    return Path(os.getenv("THEMES_DIR", DEFAULT_THEMES_DIR))


def _account_dir(account_id: str) -> Path:
    if not isinstance(account_id, str) or not ACCOUNT_ID_RE.fullmatch(account_id):
        raise ValueError("account id is not a safe path segment")
    return themes_root() / account_id


def new_incoming_path() -> Path:
    """A fresh path for an upload being received, on the theme volume."""
    incoming = themes_root() / INCOMING_DIR
    incoming.mkdir(parents=True, exist_ok=True)
    return incoming / f"{uuid.uuid4().hex}.zip"


def file_path(account_id: str, storage_key: str, name: str) -> Path | None:
    """Where a stored file lives, or None if any segment fails its rule.

    The caller must already have found `name` in the theme's stored index; this
    re-checks it anyway, because it is about to become an open().
    """
    try:
        account_dir = _account_dir(account_id)
    except ValueError:
        return None
    if not isinstance(storage_key, str) or not STORAGE_KEY_RE.fullmatch(storage_key):
        return None
    if writable_path_problem(name) is not None:
        return None
    return account_dir.joinpath(storage_key, FILES_DIR, *name.split("/"))


def source_path(account_id: str, storage_key: str) -> Path | None:
    """Where a theme's retained source archive lives, or None if a segment is
    not a safe path segment. Never served; read only to validate it again."""
    try:
        account_dir = _account_dir(account_id)
    except ValueError:
        return None
    if not isinstance(storage_key, str) or not STORAGE_KEY_RE.fullmatch(storage_key):
        return None
    return account_dir / storage_key / SOURCE_ARCHIVE


# --- writing ----------------------------------------------------------------

@dataclass(frozen=True)
class StoredFile:
    size: int
    content_type: str
    sha256: str


@dataclass(frozen=True)
class Installed:
    storage_key: str
    index: dict[str, StoredFile]
    total_bytes: int
    archive_bytes: int


def total_bytes(theme: ValidatedTheme, archive_path: Path) -> int:
    """What a theme costs against the account quota.

    ValidatedTheme does not carry a total, so it is recomputed here from the
    files that will actually be written plus the retained source archive.
    """
    return sum(len(data) for data in theme.files.values()) + archive_path.stat().st_size


def _content_type(name: str, data: bytes) -> str | None:
    if name == MANIFEST_NAME:
        return JSON_CONTENT_TYPE
    if name in CSS_FILES:
        return CSS_CONTENT_TYPE
    info = probe(data)
    if info is None:
        return None
    return KIND_CONTENT_TYPES.get(info.kind)


def _make_dirs(base: Path, target: Path) -> None:
    """Create target and its parents below base, refusing anything that is not
    a plain directory already."""
    relative = target.relative_to(base)
    current = base
    for part in relative.parts:
        current = current / part
        try:
            os.mkdir(current, 0o750)
        except FileExistsError:
            if not stat.S_ISDIR(os.lstat(current).st_mode):
                raise OSError(f"{current} exists and is not a directory") from None


def _write_new(path: Path, data: bytes) -> None:
    """Create a file that must not already exist and must not be a link."""
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | getattr(os, "O_CLOEXEC", 0)
    fd = os.open(path, flags, 0o640)
    try:
        view = memoryview(data)
        while view:
            written = os.write(fd, view)
            view = view[written:]
    finally:
        os.close(fd)


def _contained(base: Path, name: str) -> Path:
    """The path for `name` under base, after re-applying the write gate."""
    problem = writable_path_problem(name)
    if problem is not None:
        raise ThemeRejected([ThemeIssue(file=repr(name), code="unwritable_name", message=problem)])
    target = base.joinpath(*name.split("/"))
    # Defence in depth: with the gate above this cannot fail, and if it ever
    # does the gate is wrong, which is worth an exception rather than a write.
    if os.path.commonpath([os.path.abspath(base), os.path.abspath(target)]) != os.path.abspath(base):
        raise ValueError(f"{name!r} escapes the theme directory")
    return target


def _copy_archive(source: Path, destination: Path) -> int:
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | getattr(os, "O_CLOEXEC", 0)
    fd = os.open(destination, flags, 0o640)
    copied = 0
    with source.open("rb") as src, os.fdopen(fd, "wb") as dst:
        for block in iter(lambda: src.read(1024 * 1024), b""):
            dst.write(block)
            copied += len(block)
    return copied


def install(account_id: str, theme: ValidatedTheme, archive_path: Path) -> Installed:
    """Write ValidatedTheme.files, and only those, into a new theme directory.

    Never opens the archive as a ZIP: its entries reach disk only through
    `theme.files`. It is copied whole, as an opaque blob, outside the served
    tree.

    Raises ThemeRejected if a name or a file type fails the write gate, before
    anything is created. On any other failure the staging directory is removed
    and the exception propagates; nothing is left on disk either way.
    """
    account_dir = _account_dir(account_id)

    issues = writable_problems(theme.files)
    if issues:
        raise ThemeRejected(issues)

    index: dict[str, StoredFile] = {}
    for name in sorted(theme.files):
        data = theme.files[name]
        content_type = _content_type(name, data)
        if content_type is None:
            issues.append(ThemeIssue(
                file=name, code="unwritable_type",
                message="the file's content is not a type a theme may store",
            ))
            continue
        index[name] = StoredFile(
            size=len(data), content_type=content_type,
            sha256=hashlib.sha256(data).hexdigest(),
        )
    if issues:
        raise ThemeRejected(issues)

    account_dir.mkdir(parents=True, exist_ok=True)
    storage_key = uuid.uuid4().hex
    staging = account_dir / f"{STAGING_PREFIX}{uuid.uuid4().hex}"
    os.mkdir(staging, 0o750)
    try:
        files_root = staging / FILES_DIR
        os.mkdir(files_root, 0o750)
        for name in sorted(theme.files):
            target = _contained(files_root, name)
            _make_dirs(files_root, target.parent)
            _write_new(target, theme.files[name])
        archive_bytes = _copy_archive(archive_path, staging / SOURCE_ARCHIVE)
        os.rename(staging, account_dir / storage_key)
    except BaseException:
        shutil.rmtree(staging, ignore_errors=True)
        raise

    return Installed(
        storage_key=storage_key,
        index=index,
        total_bytes=sum(f.size for f in index.values()) + archive_bytes,
        archive_bytes=archive_bytes,
    )


def remove(account_id: str, storage_key: str) -> None:
    """Delete a theme directory. Missing is fine.

    Renamed aside first, so a reader never sees a half-deleted theme.
    """
    if not STORAGE_KEY_RE.fullmatch(storage_key or ""):
        raise ValueError("storage key is not a safe path segment")
    account_dir = _account_dir(account_id)
    theme_dir = account_dir / storage_key
    trash = account_dir / f"{TRASH_PREFIX}{uuid.uuid4().hex}"
    try:
        os.rename(theme_dir, trash)
    except FileNotFoundError:
        return
    shutil.rmtree(trash, ignore_errors=True)


def sweep(now: float | None = None) -> None:
    """Remove what a crashed upload left behind.

    Only leftovers older than STALE_AFTER_SECONDS go: a fresh one may belong to
    an upload still running in another worker process.
    """
    root = themes_root()
    if not root.is_dir():
        return
    cutoff = (time.time() if now is None else now) - STALE_AFTER_SECONDS

    def stale(path: Path) -> bool:
        try:
            return os.lstat(path).st_mtime < cutoff
        except FileNotFoundError:
            return False

    incoming = root / INCOMING_DIR
    if incoming.is_dir():
        for entry in incoming.iterdir():
            if stale(entry):
                entry.unlink(missing_ok=True)

    for account_dir in root.iterdir():
        if account_dir.name.startswith(".") or not account_dir.is_dir():
            continue
        for entry in account_dir.iterdir():
            if entry.name.startswith((STAGING_PREFIX, TRASH_PREFIX)) and stale(entry):
                shutil.rmtree(entry, ignore_errors=True)


def sweep_orphans(known: set[tuple[str, str]], now: float | None = None) -> list[str]:
    """Move theme directories no database row points at into quarantine, and
    purge quarantined ones older than ORPHAN_RETENTION_SECONDS.

    `known` is every (account_id, storage_key) pair the themes table holds.
    A directory is an orphan when its name is a storage key and the pair is
    not known: a crash between the rename into place and the commit, an old
    directory whose removal failed after a replace, or the files of an account
    that was deleted (the rows cascade, the volume does not).

    Deliberately cautious, because this touches user content:
      - only names matching the server's own patterns are considered
        (ACCOUNT_ID_RE for the account level, STORAGE_KEY_RE below it);
        anything else on the volume is left alone, and symlinks are never
        followed;
      - only directories older than STALE_AFTER_SECONDS, so an upload that
        has renamed its directory into place but not yet committed its row is
        never touched;
      - an orphan is not deleted but moved to ORPHANED_DIR and deleted only
        after ORPHAN_RETENTION_SECONDS. The case this exists for is a restore
        gone wrong: the API started against a database that does not (yet)
        hold the restored volume's themes. Every theme then looks orphaned,
        and an immediate delete would destroy the backup being restored.
        Moving a directory back from quarantine undoes the sweep.
    An account directory this emptied is removed too.

    Returns the quarantined directories as "<account_id>/<storage_key>".
    """
    root = themes_root()
    if not root.is_dir():
        return []
    current = time.time() if now is None else now
    cutoff = current - STALE_AFTER_SECONDS
    quarantine = root / ORPHANED_DIR
    moved: list[str] = []

    for account_dir in sorted(root.iterdir()):
        account_id = account_dir.name
        if not ACCOUNT_ID_RE.fullmatch(account_id):
            continue
        try:
            if not stat.S_ISDIR(os.lstat(account_dir).st_mode):
                continue
        except FileNotFoundError:
            continue
        moved_here = False
        for entry in sorted(account_dir.iterdir()):
            key = entry.name
            if not STORAGE_KEY_RE.fullmatch(key) or (account_id, key) in known:
                continue
            try:
                info = os.lstat(entry)
            except FileNotFoundError:
                continue
            if not stat.S_ISDIR(info.st_mode) or info.st_mtime >= cutoff:
                continue
            quarantine.mkdir(mode=0o750, exist_ok=True)
            destination = quarantine / f"{account_id}--{key}--{uuid.uuid4().hex[:8]}"
            try:
                os.rename(entry, destination)
            except FileNotFoundError:
                continue
            # The retention clock starts now: a rename keeps the old mtime.
            os.utime(destination, (current, current), follow_symlinks=False)
            moved.append(f"{account_id}/{key}")
            moved_here = True
        if moved_here:
            try:
                # Succeeds only when nothing at all is left inside.
                account_dir.rmdir()
            except OSError:
                pass

    purge_before = current - ORPHAN_RETENTION_SECONDS
    if quarantine.is_dir() and not quarantine.is_symlink():
        for entry in quarantine.iterdir():
            try:
                info = os.lstat(entry)
            except FileNotFoundError:
                continue
            if info.st_mtime >= purge_before:
                continue
            if stat.S_ISDIR(info.st_mode):
                shutil.rmtree(entry, ignore_errors=True)
            else:
                entry.unlink(missing_ok=True)
    return moved
