"""Uninstall report (POST /machines/{peer_id}/uninstalled) and the machine
category rule (active / inactive / uninstalled) the dashboard tabs and the
bulk cleanup share."""
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from sqlalchemy import select

from machine_lifecycle import DEFAULT_INACTIVE_AFTER_DAYS, machine_category
from models import Machine
from tests.test_machine_heartbeat import PEER, _key, _other_accounts_key, _register

NOW = datetime(2026, 12, 7, 12, 0, tzinfo=timezone.utc)


async def _machine(db, peer=PEER):
    m = (await db.execute(select(Machine).where(Machine.peer_id == peer))).scalar_one()
    await db.refresh(m)
    return m


async def _report(client, key, peer=PEER):
    headers = {"X-API-Key": key} if key else {}
    return await client.post(f"/machines/{peer}/uninstalled", headers=headers)


@pytest.mark.asyncio
async def test_uninstall_report_marks_the_machine(client, auth_client, db):
    key = await _key(auth_client)
    await _register(client, key)
    await client.patch(f"/machines/{PEER}/heartbeat", headers={"X-API-Key": key})

    r = await _report(client, key)

    assert r.status_code == 204, r.text
    m = await _machine(db)
    assert m.uninstalled_at is not None
    assert m.is_online is False
    listed = (await auth_client.get("/machines")).json()
    assert listed[0]["uninstalled_at"] is not None


@pytest.mark.asyncio
async def test_uninstalled_machine_is_not_listed_online_right_after_its_last_heartbeat(client, auth_client):
    # The service beat seconds before it stopped; the listing must not call it
    # online (and keep it in Active) until the 90 s freshness window runs out.
    key = await _key(auth_client)
    await _register(client, key)
    await client.patch(f"/machines/{PEER}/heartbeat", headers={"X-API-Key": key})
    await _report(client, key)

    listed = (await auth_client.get("/machines")).json()[0]

    assert listed["is_online"] is False
    assert listed["uninstalled_at"] is not None


@pytest.mark.asyncio
async def test_uninstall_report_needs_a_key(client, auth_client, db):
    key = await _key(auth_client)
    await _register(client, key)

    r = await _report(client, None)

    assert r.status_code in (401, 422)
    assert (await _machine(db)).uninstalled_at is None


@pytest.mark.asyncio
async def test_uninstall_report_from_another_account_is_refused(client, auth_client, db):
    key = await _key(auth_client)
    await _register(client, key)
    theirs = await _other_accounts_key(client)

    r = await _report(client, theirs)

    assert r.status_code == 403
    assert (await _machine(db)).uninstalled_at is None


@pytest.mark.asyncio
async def test_unknown_peer_is_404(client, auth_client):
    key = await _key(auth_client)
    r = await _report(client, key, peer="999999999")
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_online_heartbeat_clears_the_mark(client, auth_client, db):
    key = await _key(auth_client)
    await _register(client, key)
    await _report(client, key)

    await client.patch(f"/machines/{PEER}/heartbeat", headers={"X-API-Key": key})

    m = await _machine(db)
    assert m.uninstalled_at is None
    assert m.is_online is True


@pytest.mark.asyncio
async def test_offline_heartbeat_keeps_the_mark(client, auth_client, db):
    key = await _key(auth_client)
    await _register(client, key)
    await _report(client, key)

    await client.patch(f"/machines/{PEER}/heartbeat?online=false", headers={"X-API-Key": key})

    assert (await _machine(db)).uninstalled_at is not None


@pytest.mark.asyncio
async def test_reregister_clears_the_mark(client, auth_client, db):
    key = await _key(auth_client)
    await _register(client, key)
    await _report(client, key)

    r = await client.post(
        "/machines/register",
        json={"peer_id": PEER, "name": "host"},
        headers={"X-API-Key": key},
    )

    assert r.status_code == 200, r.text
    assert (await _machine(db)).uninstalled_at is None


# --- category rule ---------------------------------------------------------

def _m(**kw):
    base = dict(
        is_online=False,
        approval_status="approved",
        uninstalled_at=None,
        last_seen_at=NOW - timedelta(days=1),
        created_at=NOW - timedelta(days=400),
    )
    base.update(kw)
    return SimpleNamespace(**base)


def test_default_threshold_is_30_days():
    assert DEFAULT_INACTIVE_AFTER_DAYS == 30


def test_uninstalled_machine():
    assert machine_category(_m(uninstalled_at=NOW), 30, NOW) == "uninstalled"


def test_offline_31_days_is_inactive_at_30():
    assert machine_category(_m(last_seen_at=NOW - timedelta(days=31)), 30, NOW) == "inactive"


def test_offline_29_days_is_active_at_30():
    assert machine_category(_m(last_seen_at=NOW - timedelta(days=29)), 30, NOW) == "active"


def test_never_seen_machine_uses_its_creation_date():
    assert machine_category(_m(last_seen_at=None, created_at=NOW - timedelta(days=31)), 30, NOW) == "inactive"
    assert machine_category(_m(last_seen_at=None, created_at=NOW - timedelta(days=2)), 30, NOW) == "active"


def test_online_machine_is_always_active():
    assert machine_category(_m(is_online=True, uninstalled_at=NOW), 30, NOW) == "active"
    assert machine_category(_m(is_online=True, last_seen_at=NOW - timedelta(days=90)), 30, NOW) == "active"


def test_pending_machine_is_never_cleaned_up():
    assert machine_category(_m(approval_status="pending", uninstalled_at=NOW), 30, NOW) == "active"


def test_naive_timestamps_are_treated_as_utc():
    # SQLite (tests) hands back naive datetimes.
    naive = (NOW - timedelta(days=31)).replace(tzinfo=None)
    assert machine_category(_m(last_seen_at=naive), 30, NOW) == "inactive"
