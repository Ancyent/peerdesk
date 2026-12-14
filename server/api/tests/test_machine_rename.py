"""Naming a machine from the dashboard.

An agent registers again at every start, with its hostname as the name. A name
somebody gave the machine has to outlive that."""
import pytest

pytestmark = pytest.mark.asyncio


async def _key(auth_client):
    r = await auth_client.post("/api-keys", json={"name": "K", "auto_approve": True})
    return {"X-API-Key": r.json()["key"]}


async def _register(client, key, name, peer_id="222333444"):
    r = await client.post("/machines/register", json={"peer_id": peer_id, "name": name}, headers=key)
    assert r.status_code in (200, 201), r.text
    return r.json()


async def test_a_given_name_outlives_the_agents_next_start(client, auth_client):
    key = await _key(auth_client)
    m = await _register(client, key, "WIN-7F3K (windows)")

    r = await auth_client.patch(f"/machines/{m['id']}", json={"name": "  Reception PC  "})
    assert r.status_code == 200, r.text
    assert r.json()["name"] == "Reception PC"

    assert (await _register(client, key, "WIN-7F3K (windows)"))["name"] == "Reception PC"
    assert (await auth_client.get("/machines")).json()[0]["name"] == "Reception PC"


async def test_without_a_given_name_the_hostname_is_followed(client, auth_client):
    key = await _key(auth_client)
    await _register(client, key, "OLD (windows)")
    assert (await _register(client, key, "NEW (windows)"))["name"] == "NEW (windows)"


async def test_a_name_from_the_install_token_outlives_the_next_start(client, auth_client):
    token = (await auth_client.post("/tokens", json={"name": "Till 2"})).json()["token"]
    r = await client.post("/tokens/redeem", json={"token": token, "peer_id": "555666777", "name": "POS-02"})
    assert r.status_code == 201, r.text
    assert r.json()["name"] == "Till 2"
    again = await _register(client, {"X-API-Key": r.json()["api_key"]}, "POS-02 (linux)", "555666777")
    assert again["name"] == "Till 2"


@pytest.mark.parametrize("name", ["", "   ", "x" * 101, "two\nlines"])
async def test_a_name_that_is_not_one_is_refused(auth_client, name):
    m = (await auth_client.post("/machines", json={"peer_id": "111111111", "name": "PC-01"})).json()
    r = await auth_client.patch(f"/machines/{m['id']}", json={"name": name})
    assert r.status_code == 422, r.text
    assert (await auth_client.get(f"/machines/{m['id']}")).json()["name"] == "PC-01"


async def test_another_accounts_machine_is_not_found(auth_client, db):
    from models import Account, Machine
    other = Account(name="Other Co")
    db.add(other)
    await db.flush()
    theirs = Machine(peer_id="999000111", name="theirs", account_id=other.id)
    db.add(theirs)
    await db.commit()
    assert (await auth_client.patch(f"/machines/{theirs.id}", json={"name": "mine"})).status_code == 404
    await db.refresh(theirs)
    assert theirs.name == "theirs"


async def test_the_group_is_named_where_the_machine_is_listed(auth_client):
    co = (await auth_client.post("/companies", json={"name": "Firma"})).json()
    loc = (await auth_client.post(f"/companies/{co['id']}/locations", json={"name": "HQ"})).json()
    grp = (await auth_client.post(f"/locations/{loc['id']}/groups", json={"name": "IT"})).json()
    m = (await auth_client.post("/machines", json={"peer_id": "111111111", "name": "PC-01"})).json()
    assert m["group_name"] is None

    place = {"company_id": co["id"], "location_id": loc["id"], "group_id": grp["id"]}
    moved = await auth_client.patch(f"/machines/{m['id']}/placement", json=place)
    assert moved.json()["group_name"] == "IT"
    assert (await auth_client.get("/machines")).json()[0]["group_name"] == "IT"
