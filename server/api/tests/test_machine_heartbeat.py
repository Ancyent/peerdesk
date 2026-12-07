"""PATCH /machines/{peer_id}/heartbeat and who may send it.

The agent now sends its X-API-Key with every heartbeat. A key that does not
belong to the machine's account is refused, so knowing a peer_id is no longer
enough to keep someone else's machine showing online. Agents released before
the key was sent still beat without one; that is accepted for now so they do
not all drop offline, and logged so it can be switched off later.
"""
import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

from main import app
from models import Machine

PEER = "555555555"


async def _key(auth_client, name="Agents"):
    r = await auth_client.post("/api-keys", json={"name": name})
    assert r.status_code == 201, r.text
    return r.json()["key"]


async def _register(client, key, peer=PEER):
    r = await client.post(
        "/machines/register",
        json={"peer_id": peer, "name": "host"},
        headers={"X-API-Key": key},
    )
    assert r.status_code == 201, r.text


async def _other_accounts_key(client):
    await client.post("/auth/register", json={
        "email": "other@test.com", "name": "Other", "password": "Other1234!"
    })
    r = await client.post("/auth/login", json={"email": "other@test.com", "password": "Other1234!"})
    assert r.status_code == 200, r.text
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as other:
        other.headers["Authorization"] = f"Bearer {r.json()['access_token']}"
        return await _key(other, "Theirs")


async def _last_seen(db, peer=PEER):
    machine = (await db.execute(select(Machine).where(Machine.peer_id == peer))).scalar_one()
    await db.refresh(machine)
    return machine.last_seen_at


@pytest.mark.asyncio
async def test_the_machines_own_key_is_accepted(client, auth_client, db):
    key = await _key(auth_client)
    await _register(client, key)

    r = await client.patch(f"/machines/{PEER}/heartbeat", headers={"X-API-Key": key})

    assert r.status_code == 200
    assert await _last_seen(db) is not None


@pytest.mark.asyncio
async def test_another_key_of_the_same_account_is_accepted(client, auth_client, db):
    # A reinstall can bring a newly issued key; the machine is still the account's.
    await _register(client, await _key(auth_client, "Old"))
    newer = await _key(auth_client, "New")

    r = await client.patch(f"/machines/{PEER}/heartbeat", headers={"X-API-Key": newer})

    assert r.status_code == 200


@pytest.mark.asyncio
async def test_a_key_from_another_account_is_refused(client, auth_client, db):
    await _register(client, await _key(auth_client))
    theirs = await _other_accounts_key(client)
    before = await _last_seen(db)

    r = await client.patch(f"/machines/{PEER}/heartbeat", headers={"X-API-Key": theirs})

    assert r.status_code == 403
    assert await _last_seen(db) == before


@pytest.mark.asyncio
async def test_an_unknown_key_is_refused(client, auth_client, db):
    await _register(client, await _key(auth_client))
    before = await _last_seen(db)

    r = await client.patch(f"/machines/{PEER}/heartbeat", headers={"X-API-Key": "not-a-key"})

    assert r.status_code == 401
    assert await _last_seen(db) == before


@pytest.mark.asyncio
async def test_an_older_agent_without_a_key_still_beats(client, auth_client, db):
    await _register(client, await _key(auth_client))
    before = await _last_seen(db)

    r = await client.patch(f"/machines/{PEER}/heartbeat")

    assert r.status_code == 204
    assert await _last_seen(db) > before


@pytest.mark.asyncio
async def test_a_keyless_heartbeat_is_refused_once_keys_are_required(client, auth_client, db, monkeypatch):
    import routers.machines as machines
    monkeypatch.setattr(machines, "HEARTBEAT_REQUIRE_API_KEY", True)
    await _register(client, await _key(auth_client))
    before = await _last_seen(db)

    r = await client.patch(f"/machines/{PEER}/heartbeat")

    assert r.status_code == 401
    assert await _last_seen(db) == before


@pytest.mark.asyncio
async def test_a_registering_agent_counts_as_seen(client, auth_client, db):
    # The agent registers while running (also when it re-registers after the
    # machine was removed), so the dashboard shows it online at once instead
    # of after its next heartbeat.
    key = await _key(auth_client)
    await _register(client, key)

    assert await _last_seen(db) is not None
    listed = (await auth_client.get("/machines")).json()
    assert [m["is_online"] for m in listed if m["peer_id"] == PEER] == [True]
