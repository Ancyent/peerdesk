"""Turn a stored theme's stylesheets into the CSS served as theme.css.

The stylesheets on disk are exactly what the validator accepted. Two things
change on the way out, and nothing else:

* url() references are rewritten from archive paths ("../images/bg.png",
  relative to the stylesheet inside the archive) to asset URLs relative to
  theme.css itself, carrying the archive checksum so a cached copy can never
  outlive the theme it came from. For the desktop target they become data:
  URLs instead (see "inlined assets" below).
* tokens.css and the target's stylesheet are joined, in that order, so the
  shared tokens come first and the target can build on them.

No author-controlled text is added: the manifest's name and version are free
text, and putting them even in a comment would let a "*/" in a version string
close the comment and smuggle a rule past the validator.
"""
import base64
import re
from collections.abc import Callable
from urllib.parse import quote

import tinycss2
from tinycss2.ast import StringToken, URLToken

from themes.cssfilter import STRING_ARG_FUNCTIONS, _resolve_url

TOKENS = "css/tokens.css"
TARGET_STYLESHEETS = {
    "web": "css/web.css",
    "appViewer": "css/appViewer.css",
    "desktop": "css/desktop.css",
}

# What a reference that unexpectedly fails to resolve is replaced with: a URL
# that fetches nothing, rather than one that might fetch something.
DEAD_URL = "about:invalid"

# Characters left as they are when an archive path becomes a URL path. Archive
# paths are already limited to a small ASCII set; everything else in it, such
# as an inner space, is percent-encoded.
_URL_SAFE = "/-_.+@()"

AssetUrl = Callable[[str], str]


def _url_token(original, url: str) -> URLToken:
    return URLToken(original.source_line, original.source_column, url, f'url("{url}")')


def _target_url(raw: str, stylesheet: str, asset_url: AssetUrl, available: frozenset[str]) -> str:
    resolved = _resolve_url(raw, stylesheet)
    if resolved is None or resolved not in available:
        return DEAD_URL
    return asset_url(resolved)


def _rewrite(nodes: list, stylesheet: str, asset_url: AssetUrl, available: frozenset[str]) -> None:
    for index, node in enumerate(nodes):
        kind = node.type
        if kind == "url":
            nodes[index] = _url_token(node, _target_url(node.value, stylesheet, asset_url, available))
        elif kind == "function":
            if node.lower_name == "url":
                args = [a for a in node.arguments if a.type not in ("whitespace", "comment")]
                raw = args[0].value if len(args) == 1 and args[0].type == "string" else None
                target = DEAD_URL if raw is None else _target_url(raw, stylesheet, asset_url, available)
                nodes[index] = _url_token(node, target)
            else:
                if node.lower_name not in STRING_ARG_FUNCTIONS:
                    # The validator refuses these; never serve one pointing
                    # outside the theme even if an older row holds it.
                    for i, arg in enumerate(node.arguments):
                        if arg.type == "string":
                            url = _target_url(arg.value, stylesheet, asset_url, available)
                            node.arguments[i] = StringToken(
                                arg.source_line, arg.source_column, url, f'"{url}"'
                            )
                _rewrite(node.arguments, stylesheet, asset_url, available)
        elif kind in ("() block", "[] block", "{} block"):
            _rewrite(node.content, stylesheet, asset_url, available)


def prefixed(prefix: str) -> AssetUrl:
    """Asset URLs relative to theme.css: the prefix plus the encoded path."""
    return lambda path: prefix + quote(path, safe=_URL_SAFE)


def rewrite_urls(
    css: str, stylesheet: str, prefix: str | AssetUrl, available: frozenset[str],
) -> str:
    """Point every url() at the served asset, or at nothing.

    `prefix` is a URL prefix, or a function from an archive path to the URL to
    use for it (the desktop target inlines assets as data: URLs).
    """
    asset_url = prefixed(prefix) if isinstance(prefix, str) else prefix
    rules = tinycss2.parse_stylesheet(css, skip_comments=True, skip_whitespace=True)
    for rule in rules:
        if rule.type in ("qualified-rule", "at-rule") and rule.content is not None:
            _rewrite(rule.content, stylesheet, asset_url, available)
    return tinycss2.serialize(rules)


def render(
    read: Callable[[str], str], available: frozenset[str],
    prefix: str | AssetUrl, target: str,
) -> str:
    """The theme.css body for one target.

    `read` returns a stored stylesheet's text; `available` is the set of paths
    the theme stored, so a stylesheet absent from the theme is simply skipped.
    """
    parts = []
    for name in (TOKENS, TARGET_STYLESHEETS[target]):
        if name in available:
            parts.append(rewrite_urls(read(name), name, prefix, available))
    return "\n".join(parts) + "\n"


# --- inlined assets (desktop) -------------------------------------------------
#
# The desktop app injects theme.css as text into a page whose origin is not the
# server, and caches it so it can start offline, so a relative asset URL would
# resolve to nothing there. For that target every referenced asset is inlined
# as a data: URL instead. Bounded per file and in total: past the caps a
# reference becomes DEAD_URL, so a theme with large fonts loses them on the
# desktop rather than shipping a stylesheet of many megabytes.

MAX_INLINE_ASSET_BYTES = 512 * 1024
MAX_INLINE_TOTAL_BYTES = 2 * 1024 * 1024


def inliner(
    read_bytes: Callable[[str], bytes | None], content_types: dict[str, str],
) -> AssetUrl:
    """An asset-URL function producing data: URLs, within the caps above.

    `content_types` maps archive path to the content type recorded when the
    file was stored; only image and font types are inlined.
    """
    budget = [MAX_INLINE_TOTAL_BYTES]
    cache: dict[str, str] = {}

    def to_url(path: str) -> str:
        if path in cache:
            return cache[path]
        content_type = content_types.get(path, "")
        url = DEAD_URL
        if content_type.startswith(("image/", "font/")):
            data = read_bytes(path)
            if data is not None and len(data) <= min(MAX_INLINE_ASSET_BYTES, budget[0]):
                budget[0] -= len(data)
                mime = content_type.split(";", 1)[0].strip()
                url = f"data:{mime};base64,{base64.b64encode(data).decode('ascii')}"
        cache[path] = url
        return url

    return to_url


# --- swatch -----------------------------------------------------------------
#
# The settings gallery draws a theme with no preview images from the token
# values the theme actually applies. Only these tokens are read, and only a
# value that is plainly a colour is handed out: the admin's browser puts it in
# an inline style, so nothing that could carry a url() or a gradient goes.

SWATCH_TOKENS = ("--bg-base", "--bg-surface", "--accent", "--accent-2", "--text-1", "--border")
_SWATCH_SCHEMES = {":root": "dark", ":root[data-theme='light']": "light"}

_COLOR_RE = re.compile(
    r"#[0-9a-fA-F]{3,8}"
    r"|(?:rgb|rgba|hsl|hsla)\(\s*[0-9.%\s,/+-]{1,60}\)"
    r"|[a-zA-Z]{3,20}"
)


def _selector_key(prelude) -> str:
    text = tinycss2.serialize(prelude).strip().replace('"', "'")
    return re.sub(r"\s+", "", text)


def swatch(tokens_css: str) -> dict[str, dict[str, str]]:
    """{"dark": {token: colour}, "light": {...}} from a theme's tokens.css.

    A token missing from the light block is inherited from :root, as it is in
    the browser. Anything that is not a plain colour is left out.
    """
    found: dict[str, dict[str, str]] = {"dark": {}, "light": {}}
    for rule in tinycss2.parse_stylesheet(tokens_css, skip_comments=True, skip_whitespace=True):
        if rule.type != "qualified-rule":
            continue
        scheme = _SWATCH_SCHEMES.get(_selector_key(rule.prelude))
        if scheme is None:
            continue
        for declaration in tinycss2.parse_blocks_contents(rule.content):
            if declaration.type != "declaration" or declaration.name not in SWATCH_TOKENS:
                continue
            value = tinycss2.serialize(declaration.value).strip()
            if _COLOR_RE.fullmatch(value):
                found[scheme][declaration.name] = value
    found["light"] = {**found["dark"], **found["light"]}
    return found
