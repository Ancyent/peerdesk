"""Per-machine agent update policy: register, heartbeat answer, admin PATCH."""
import pytest
from httpx import ASGITransport, AsyncClient

from main import app
from update_interval import INTERVAL_HELP, parse_interval

PEER = "666666666"
UNITS = "units: m (minutes), h (hours), d (days), w (weeks); e.g. 30m, 24h, 7d, 2w; default 24h"


async def _key(auth_client):
    r = await auth_client.post("/api-keys", json={"name": "Agents"})
    assert r.status_code == 201, r.text
    return r.json()["key"]


async def _register(client, key, peer=PEER, **extra):
    r = await client.post(
        "/machines/register",
        json={"peer_id": peer, "name": "host", **extra},
        headers={"X-API-Key": key},
    )
    assert r.status_code in (200, 201), r.text
    return r.json()


async def _beat(client, key, peer=PEER, **params):
    return await client.patch(f"/machines/{peer}/heartbeat", params=params, headers={"X-API-Key": key})


@pytest.mark.parametrize("text,secs", [
    ("5m", 300), ("30m", 1800), ("24h", 86400), ("7d", 604800), ("2w", 1209600),
    ("90d", 7776000), (" 24H ", 86400), ("5M", 300),
])
def test_parse_interval_accepts(text, secs):
    assert parse_interval(text) == secs


@pytest.mark.parametrize("text", ["0m", "4m", "91d", "13w", "24", "h", "1.5h", "", "-5m", "5x"])
def test_parse_interval_rejects(text):
    with pytest.raises(ValueError) as e:
        parse_interval(text)
    assert INTERVAL_HELP in str(e.value)


def test_help_text_is_exact():
    assert INTERVAL_HELP == UNITS


@pytest.mark.asyncio
async def test_register_policy_flows_to_heartbeat(client, auth_client):
    key = await _key(auth_client)
    await _register(client, key, auto_update=False, update_check_interval="7d")
    r = await _beat(client, key)
    assert r.status_code == 200
    assert r.json() == {"auto_update": False, "update_check_interval": "7d"}


@pytest.mark.asyncio
async def test_defaults_resolve(client, auth_client):
    key = await _key(auth_client)
    out = await _register(client, key)
    assert out["auto_update"] is True and out["update_check_interval"] == "24h"
    r = await _beat(client, key)
    assert r.json() == {"auto_update": True, "update_check_interval": "24h"}


@pytest.mark.asyncio
async def test_reregister_respects_existing_unless_explicit(client, auth_client):
    key = await _key(auth_client)
    await _register(client, key, auto_update=False, update_check_interval="7d")
    await _register(client, key, auto_update=True, update_check_interval="1h")
    assert (await _beat(client, key)).json() == {"auto_update": False, "update_check_interval": "7d"}
    await _register(client, key, auto_update=True, update_check_interval="1h", update_policy_explicit=True)
    assert (await _beat(client, key)).json() == {"auto_update": True, "update_check_interval": "1h"}


@pytest.mark.asyncio
async def test_register_fills_null_policy_on_reregister(client, auth_client):
    key = await _key(auth_client)
    await _register(client, key)
    await _register(client, key, auto_update=False)
    assert (await _beat(client, key)).json()["auto_update"] is False


@pytest.mark.asyncio
async def test_register_invalid_interval_422(client, auth_client):
    key = await _key(auth_client)
    r = await client.post(
        "/machines/register",
        json={"peer_id": PEER, "update_check_interval": "4m"},
        headers={"X-API-Key": key},
    )
    assert r.status_code == 422


@pytest.mark.asyncio
async def test_register_stores_agent_version(client, auth_client):
    key = await _key(auth_client)
    await _register(client, key, agent_version="0.6.7")
    r = await auth_client.get("/machines")
    assert r.json()[0]["agent_version"] == "0.6.7"


@pytest.mark.asyncio
async def test_heartbeat_version_stored(client, auth_client):
    key = await _key(auth_client)
    await _register(client, key)
    r = await _beat(client, key, version="0.6.8")
    assert r.status_code == 200
    r = await auth_client.get("/machines")
    assert r.json()[0]["agent_version"] == "0.6.8"


@pytest.mark.asyncio
async def test_keyless_heartbeat_is_204(client, auth_client):
    await _register(client, await _key(auth_client))
    r = await client.patch(f"/machines/{PEER}/heartbeat")
    assert r.status_code == 204


@pytest.mark.asyncio
async def test_unknown_peer_keyed_is_204(client, auth_client):
    key = await _key(auth_client)
    r = await _beat(client, key, peer="000000000")
    assert r.status_code == 204


@pytest.mark.asyncio
async def test_patch_policy_admin(client, auth_client):
    key = await _key(auth_client)
    m = await _register(client, key)
    r = await auth_client.patch(
        f"/machines/{m['id']}/update-policy",
        json={"auto_update": False, "update_check_interval": " 2W "},
    )
    assert r.status_code == 200, r.text
    assert r.json()["auto_update"] is False and r.json()["update_check_interval"] == "2w"
    assert (await _beat(client, key)).json() == {"auto_update": False, "update_check_interval": "2w"}


@pytest.mark.asyncio
async def test_patch_policy_partial(client, auth_client):
    key = await _key(auth_client)
    m = await _register(client, key, update_check_interval="3d")
    r = await auth_client.patch(f"/machines/{m['id']}/update-policy", json={"auto_update": False})
    assert r.status_code == 200
    assert r.json()["update_check_interval"] == "3d"


@pytest.mark.asyncio
async def test_patch_policy_member_forbidden(client, auth_client, member_client):
    mc, _ = member_client
    key = await _key(auth_client)
    m = await _register(client, key)
    r = await mc.patch(f"/machines/{m['id']}/update-policy", json={"auto_update": False})
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_patch_policy_other_account_404(client, auth_client):
    key = await _key(auth_client)
    m = await _register(client, key)
    await client.post("/auth/register", json={
        "email": "other@test.com", "name": "Other", "password": "Other1234!"
    })
    r = await client.post("/auth/login", json={"email": "other@test.com", "password": "Other1234!"})
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as other:
        other.headers["Authorization"] = f"Bearer {r.json()['access_token']}"
        r = await other.patch(f"/machines/{m['id']}/update-policy", json={"auto_update": False})
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_patch_policy_invalid_interval_422(client, auth_client):
    key = await _key(auth_client)
    m = await _register(client, key)
    r = await auth_client.patch(f"/machines/{m['id']}/update-policy", json={"update_check_interval": "4m"})
    assert r.status_code == 422
    assert "units: m (minutes)" in r.text


def test_normalize_strips_leading_zeros():
    from update_interval import normalize_interval
    assert normalize_interval("0000005m") == "5m"
    assert normalize_interval(" 007D ") == "7d"


@pytest.mark.asyncio
async def test_leading_zero_interval_saved_canonical(client, auth_client):
    key = await _key(auth_client)
    out = await _register(client, key, update_check_interval="00000005m")
    assert out["update_check_interval"] == "5m"
    r = await auth_client.patch(
        f"/machines/{out['id']}/update-policy", json={"update_check_interval": "0000007d"})
    assert r.status_code == 200 and r.json()["update_check_interval"] == "7d"


@pytest.mark.asyncio
async def test_keyless_heartbeat_does_not_set_version(client, auth_client):
    key = await _key(auth_client)
    await _register(client, key, agent_version="1.0.0")
    r = await client.patch(f"/machines/{PEER}/heartbeat", params={"version": "9.9.9"})
    assert r.status_code == 204
    assert (await auth_client.get("/machines")).json()[0]["agent_version"] == "1.0.0"


@pytest.mark.asyncio
async def test_overlong_version_is_truncated_not_rejected(client, auth_client):
    """A version string longer than the column must not cost the machine its
    register or heartbeat (a 422 would leave it offline)."""
    key = await _key(auth_client)
    long_version = "1.2.3-" + "x" * 60
    await _register(client, key, agent_version=long_version)
    assert (await auth_client.get("/machines")).json()[0]["agent_version"] == long_version[:32]

    r = await _beat(client, key, version="9.9.9+" + "y" * 60)
    assert r.status_code == 200, r.text
    assert (await auth_client.get("/machines")).json()[0]["agent_version"] == ("9.9.9+" + "y" * 60)[:32]
