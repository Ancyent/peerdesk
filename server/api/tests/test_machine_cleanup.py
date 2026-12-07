"""POST /machines/cleanup: delete what the Inactive / Uninstalled tab shows,
but only machines that still belong there when the request arrives."""
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select

from models import Machine
from tests.test_machine_heartbeat import _other_accounts_key, _register


async def _key(auth_client):
    # Auto-approving: a pending machine is never in Inactive / Uninstalled.
    r = await auth_client.post("/api-keys", json={"name": "Agents", "auto_approve": True})
    assert r.status_code == 201, r.text
    return r.json()["key"]


async def _ids(auth_client):
    return {m["peer_id"]: m["id"] for m in (await auth_client.get("/machines")).json()}


async def _set(db, peer, **fields):
    m = (await db.execute(select(Machine).where(Machine.peer_id == peer))).scalar_one()
    for k, v in fields.items():
        setattr(m, k, v)
    await db.commit()


async def _exists(db, peer):
    db.expire_all()
    return (await db.execute(select(Machine).where(Machine.peer_id == peer))).scalar_one_or_none() is not None


@pytest.mark.asyncio
async def test_deletes_uninstalled_but_skips_one_that_came_back(client, auth_client, db):
    key = await _key(auth_client)
    for p in ("111111111", "222222222", "333333333"):
        await _register(client, key, peer=p)
        await client.post(f"/machines/{p}/uninstalled", headers={"X-API-Key": key})
    # 333 is reinstalled after the page loaded.
    await client.patch("/machines/333333333/heartbeat", headers={"X-API-Key": key})
    ids = await _ids(auth_client)

    r = await auth_client.post("/machines/cleanup", json={"category": "uninstalled", "ids": list(ids.values())})

    assert r.status_code == 200, r.text
    assert sorted(r.json()["deleted"]) == sorted([ids["111111111"], ids["222222222"]])
    assert not await _exists(db, "111111111")
    assert await _exists(db, "333333333")


@pytest.mark.asyncio
async def test_a_just_uninstalled_machine_can_be_deleted_at_once(client, auth_client, db):
    key = await _key(auth_client)
    await _register(client, key, peer="777777777")
    await client.patch("/machines/777777777/heartbeat", headers={"X-API-Key": key})
    await client.post("/machines/777777777/uninstalled", headers={"X-API-Key": key})
    mid = (await _ids(auth_client))["777777777"]

    r = await auth_client.post("/machines/cleanup", json={"category": "uninstalled", "ids": [mid]})

    assert r.json()["deleted"] == [mid]


@pytest.mark.asyncio
async def test_another_accounts_machine_is_untouched(client, auth_client, db):
    theirs = await _other_accounts_key(client)
    await _register(client, theirs, peer="444444444")
    await client.post("/machines/444444444/uninstalled", headers={"X-API-Key": theirs})
    other_id = (await db.execute(select(Machine.id).where(Machine.peer_id == "444444444"))).scalar_one()

    r = await auth_client.post("/machines/cleanup", json={"category": "uninstalled", "ids": [other_id]})

    assert r.status_code == 200
    assert r.json()["deleted"] == []
    assert await _exists(db, "444444444")


@pytest.mark.asyncio
async def test_inactive_follows_the_account_threshold(client, auth_client, db):
    key = await _key(auth_client)
    await _register(client, key, peer="555555551")
    await _set(db, "555555551", is_online=False, last_seen_at=datetime.now(timezone.utc) - timedelta(days=40))
    mid = (await _ids(auth_client))["555555551"]

    await auth_client.patch("/account-settings", json={"inactive_after_days": 60})
    r = await auth_client.post("/machines/cleanup", json={"category": "inactive", "ids": [mid]})
    assert r.json()["deleted"] == []
    assert await _exists(db, "555555551")

    await auth_client.patch("/account-settings", json={"inactive_after_days": 30})
    r = await auth_client.post("/machines/cleanup", json={"category": "inactive", "ids": [mid]})
    assert r.json()["deleted"] == [mid]
    assert not await _exists(db, "555555551")


@pytest.mark.asyncio
async def test_inactive_cleanup_never_deletes_an_uninstalled_or_recent_machine(client, auth_client, db):
    key = await _key(auth_client)
    await _register(client, key, peer="666666661")
    await client.post("/machines/666666661/uninstalled", headers={"X-API-Key": key})
    await _register(client, key, peer="666666662")   # registered just now
    ids = await _ids(auth_client)

    r = await auth_client.post("/machines/cleanup", json={"category": "inactive", "ids": list(ids.values())})

    assert r.json()["deleted"] == []


@pytest.mark.asyncio
async def test_a_member_cannot_clean_up(member_client):
    member_client, _ = member_client
    r = await member_client.post("/machines/cleanup", json={"category": "uninstalled", "ids": []})
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_unknown_category_is_refused(auth_client):
    r = await auth_client.post("/machines/cleanup", json={"category": "active", "ids": []})
    assert r.status_code == 422
