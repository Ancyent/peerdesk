"""Turn a stored theme's stylesheets into the CSS served as theme.css.

The stylesheets on disk are exactly what the validator accepted. Two things
change on the way out, and nothing else:

* url() references are rewritten from archive paths ("../images/bg.png",
  relative to the stylesheet inside the archive) to asset URLs relative to
  theme.css itself, carrying the archive checksum so a cached copy can never
  outlive the theme it came from.
* tokens.css and the target's stylesheet are joined, in that order, so the
  shared tokens come first and the target can build on them.

No author-controlled text is added: the manifest's name and version are free
text, and putting them even in a comment would let a "*/" in a version string
close the comment and smuggle a rule past the validator.
"""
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


def _url_token(original, url: str) -> URLToken:
    return URLToken(original.source_line, original.source_column, url, f'url("{url}")')


def _target_url(raw: str, stylesheet: str, prefix: str, available: frozenset[str]) -> str:
    resolved = _resolve_url(raw, stylesheet)
    if resolved is None or resolved not in available:
        return DEAD_URL
    return prefix + quote(resolved, safe=_URL_SAFE)


def _rewrite(nodes: list, stylesheet: str, prefix: str, available: frozenset[str]) -> None:
    for index, node in enumerate(nodes):
        kind = node.type
        if kind == "url":
            nodes[index] = _url_token(node, _target_url(node.value, stylesheet, prefix, available))
        elif kind == "function":
            if node.lower_name == "url":
                args = [a for a in node.arguments if a.type not in ("whitespace", "comment")]
                raw = args[0].value if len(args) == 1 and args[0].type == "string" else None
                target = DEAD_URL if raw is None else _target_url(raw, stylesheet, prefix, available)
                nodes[index] = _url_token(node, target)
            else:
                if node.lower_name not in STRING_ARG_FUNCTIONS:
                    # The validator refuses these; never serve one pointing
                    # outside the theme even if an older row holds it.
                    for i, arg in enumerate(node.arguments):
                        if arg.type == "string":
                            url = _target_url(arg.value, stylesheet, prefix, available)
                            node.arguments[i] = StringToken(
                                arg.source_line, arg.source_column, url, f'"{url}"'
                            )
                _rewrite(node.arguments, stylesheet, prefix, available)
        elif kind in ("() block", "[] block", "{} block"):
            _rewrite(node.content, stylesheet, prefix, available)


def rewrite_urls(css: str, stylesheet: str, prefix: str, available: frozenset[str]) -> str:
    """Point every url() at the served asset, or at nothing."""
    rules = tinycss2.parse_stylesheet(css, skip_comments=True, skip_whitespace=True)
    for rule in rules:
        if rule.type in ("qualified-rule", "at-rule") and rule.content is not None:
            _rewrite(rule.content, stylesheet, prefix, available)
    return tinycss2.serialize(rules)


def render(
    read: Callable[[str], str], available: frozenset[str], prefix: str, target: str,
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
