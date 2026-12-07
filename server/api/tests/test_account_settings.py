"""GET/PATCH /account-settings: the account-wide inactivity threshold."""
import pytest


@pytest.mark.asyncio
async def test_default_threshold_is_30_for_a_member(member_client):
    member_client, _ = member_client
    r = await member_client.get("/account-settings")
    assert r.status_code == 200, r.text
    assert r.json() == {"inactive_after_days": 30}


@pytest.mark.asyncio
async def test_admin_changes_the_threshold(auth_client):
    r = await auth_client.patch("/account-settings", json={"inactive_after_days": 90})
    assert r.status_code == 200, r.text
    assert r.json()["inactive_after_days"] == 90
    assert (await auth_client.get("/account-settings")).json()["inactive_after_days"] == 90


@pytest.mark.asyncio
@pytest.mark.parametrize("bad", [0, 366, -1])
async def test_out_of_range_threshold_is_refused(auth_client, bad):
    r = await auth_client.patch("/account-settings", json={"inactive_after_days": bad})
    assert r.status_code == 422
    assert (await auth_client.get("/account-settings")).json()["inactive_after_days"] == 30


@pytest.mark.asyncio
async def test_a_member_cannot_change_it(member_client):
    member_client, _ = member_client
    r = await member_client.patch("/account-settings", json={"inactive_after_days": 90})
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_unauthenticated_is_refused(client):
    assert (await client.get("/account-settings")).status_code in (401, 403)
