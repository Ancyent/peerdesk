import pytest


@pytest.mark.asyncio
async def test_toolbar_position_defaults_to_null(auth_client):
    # NULL means "never chosen": the web viewer then keeps its own default
    # (the left edge, where the controls always were).
    r = await auth_client.get("/users/me")
    assert r.status_code == 200
    assert r.json()["toolbar_position"] is None


@pytest.mark.asyncio
@pytest.mark.parametrize("position", ["top", "left", "bottom", "right"])
async def test_patch_toolbar_position_persists(auth_client, position):
    r = await auth_client.patch("/users/me", json={"toolbar_position": position})
    assert r.status_code == 200
    assert r.json()["toolbar_position"] == position
    r2 = await auth_client.get("/users/me")
    assert r2.json()["toolbar_position"] == position


@pytest.mark.asyncio
async def test_patch_invalid_toolbar_position_rejected(auth_client):
    await auth_client.patch("/users/me", json={"toolbar_position": "top"})
    r = await auth_client.patch("/users/me", json={"toolbar_position": "middle"})
    assert r.status_code == 400
    assert r.json()["detail"] == "Unsupported toolbar position"
    r2 = await auth_client.get("/users/me")
    assert r2.json()["toolbar_position"] == "top"


@pytest.mark.asyncio
async def test_patch_other_fields_leaves_toolbar_position(auth_client):
    await auth_client.patch("/users/me", json={"toolbar_position": "right"})
    await auth_client.patch("/users/me", json={"name": "New Name", "language": "ro"})
    r = await auth_client.get("/users/me")
    assert r.json()["toolbar_position"] == "right"


@pytest.mark.asyncio
async def test_toolbar_position_is_per_user(auth_client, client):
    # The value lives on the user row: one user's choice must not show up for
    # anyone else.
    await auth_client.patch("/users/me", json={"toolbar_position": "bottom"})
    await client.post("/auth/register", json={
        "email": "other@test.com", "name": "Other", "password": "Test1234!",
    })
    login = await client.post("/auth/login", json={
        "email": "other@test.com", "password": "Test1234!",
    })
    assert login.status_code == 200, login.text
    token = login.json()["access_token"]
    r = await client.get("/users/me", headers={"Authorization": f"Bearer {token}"})
    assert r.json()["toolbar_position"] is None
