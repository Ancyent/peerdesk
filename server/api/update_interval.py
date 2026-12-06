"""Agent update-check interval: parsing and the one help text.

INTERVAL_HELP must stay byte-identical to the agent's text.
"""
import re

INTERVAL_HELP = "units: m (minutes), h (hours), d (days), w (weeks); e.g. 30m, 24h, 7d, 2w; default 24h"
DEFAULT_INTERVAL = "24h"
MIN_SECONDS = 5 * 60
MAX_SECONDS = 90 * 86400
_UNIT = {"m": 60, "h": 3600, "d": 86400, "w": 604800}
_RE = re.compile(r"^([0-9]+)([mhdw])$")


def normalize_interval(s: str) -> str:
    """Validate and return the trimmed, lowercase form; ValueError otherwise."""
    text = s.strip().lower()
    parse_interval(text)
    # Canonical form (no leading zeros) so it always fits String(8).
    return f"{int(text[:-1])}{text[-1]}"


def parse_interval(s: str) -> int:
    """Interval text to seconds (5m to 90d inclusive)."""
    m = _RE.match(s.strip().lower())
    if not m:
        raise ValueError(f"invalid interval {s!r}; {INTERVAL_HELP}")
    secs = int(m.group(1)) * _UNIT[m.group(2)]
    if secs < MIN_SECONDS or secs > MAX_SECONDS:
        raise ValueError(f"interval {s!r} out of range (min 5m, max 90d); {INTERVAL_HELP}")
    return secs
