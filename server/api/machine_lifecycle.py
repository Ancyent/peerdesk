"""Which tab a machine belongs to: active, inactive or uninstalled.

The web dashboard applies the same rule to split its tabs
(web/src/machines/lifecycle.ts); the server applies it again at cleanup time
so a machine that came back online since the page loaded is never deleted.
"""
from datetime import datetime, timedelta, timezone
from typing import Literal

DEFAULT_INACTIVE_AFTER_DAYS = 30
MIN_INACTIVE_AFTER_DAYS = 1
MAX_INACTIVE_AFTER_DAYS = 365

Category = Literal["active", "inactive", "uninstalled"]


def _utc(t: datetime) -> datetime:
    # SQLite hands back naive datetimes; every stored time is UTC.
    return t if t.tzinfo is not None else t.replace(tzinfo=timezone.utc)


def machine_category(m, inactive_after_days: int, now: datetime) -> Category:
    if m.is_online or m.approval_status == "pending":
        return "active"
    if m.uninstalled_at is not None:
        return "uninstalled"
    seen = m.last_seen_at or m.created_at
    if seen is not None and now - _utc(seen) > timedelta(days=inactive_after_days):
        return "inactive"
    return "active"


def effective_inactive_after_days(stored: int | None) -> int:
    return DEFAULT_INACTIVE_AFTER_DAYS if stored is None else stored
