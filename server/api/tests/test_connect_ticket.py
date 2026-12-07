"""Connect tickets (team access Stage 3): the API decides who may reach a
machine and signs the answer for signaling.

The isolation cases are the point. Happy paths alone would pass a ticket
endpoint that signed anything it was asked for.
"""
import base64
import hashlib
import hmac
import json
import time

import pytest
from sqlalchemy import select

import connect_ticket
from models import AccessGrant, Account, Company, Machine, Membership, User

SECRET = "test-connect-secret"

# Pinned in server/signaling/tests/test_ticket.py too. If either side's
# encoding drifts, one of the two suites fails instead of every ticket being
# silently refused in production.
VECTOR_CLAIMS = {
    "sub": "u-1", "acc": "a-1", "mid": "m-1", "pid": "123456789",
    "iat": 1700000000, "exp": 1700000060, "jti": "fixed-jti",
}
VECTOR_SECRET = "vector-secret"
VECTOR_TICKET = (
    "v1.eyJhY2MiOiJhLTEiLCJleHAiOjE3MDAwMDAwNjAsImlhdCI6MTcwMDAwMDAwMCwianRpIjoiZml4ZWQtanRpIiwibWlkIjoibS0xIiwicGlkIjoiMTIzNDU2Nzg5Iiwic3ViIjoidS0xIn0"
    ".pTC17tnfARuflH0wqZKFnliNab_DXB-VmhfKeaD5VLM"
)
VECTOR_LOOKUP_KEY = "c134a589310ed8f40e4996ca2e2b463c5bb42fd3461828591cab297038929264"


@pytest.fixture(autouse=True)
def _secret(monkeypatch):
    monkeypatch.setenv("CONNECT_TICKET_SECRET", SECRET)


def _b64d(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def _claims_if_genuine(ticket: str, secret: str = SECRET) -> dict:
    """Checks the signature independently of connect_ticket.sign, so a test
    cannot pass by comparing the module with itself."""
    version, payload, sig = ticket.split(".")
    assert version == "v1"
    expected = hmac.new(secret.encode(), f"{version}.{payload}".encode(), hashlib.sha256).digest()
    assert hmac.compare_digest(expected, _b64d(sig)), "signature does not verify"
    return json.loads(_b64d(payload))


async def _admin_membership(db) -> Membership:
    me = (await db.execute(select(User).where(User.email == "user@test.com"))).scalar_one()
    return (await db.execute(select(Membership).where(Membership.user_id == me.id))).scalar_one()


async def _machine(db, account_id: str, peer_id: str, **kw) -> Machine:
    m = Machine(peer_id=peer_id, name=f"m-{peer_id}", account_id=account_id, **kw)
    db.add(m)
    await db.commit()
    return m


# --- the format --------------------------------------------------------------

def test_signing_matches_the_vector_signaling_also_pins():
    assert connect_ticket.sign(VECTOR_CLAIMS, VECTOR_SECRET) == VECTOR_TICKET


def test_peer_lookup_key_matches_the_vector_and_is_not_the_secret():
    assert connect_ticket.peer_lookup_key(VECTOR_SECRET) == VECTOR_LOOKUP_KEY
    assert VECTOR_SECRET not in connect_ticket.peer_lookup_key(VECTOR_SECRET)


def test_mint_binds_user_account_machine_and_peer_for_sixty_seconds():
    ticket, exp = connect_ticket.mint(
        user_id="u", account_id="a", machine_id="m", peer_id="111222333",
        secret=SECRET, now=1_000,
    )
    claims = _claims_if_genuine(ticket)
    assert (claims["sub"], claims["acc"], claims["mid"], claims["pid"]) == ("u", "a", "m", "111222333")
    assert claims["iat"] == 1_000
    assert claims["exp"] == exp == 1_060
    assert claims["jti"]


def test_two_tickets_never_share_a_jti():
    a, _ = connect_ticket.mint(user_id="u", account_id="a", machine_id="m", peer_id="1", secret=SECRET)
    b, _ = connect_ticket.mint(user_id="u", account_id="a", machine_id="m", peer_id="1", secret=SECRET)
    assert _claims_if_genuine(a)["jti"] != _claims_if_genuine(b)["jti"]


# --- POST /connect-tickets ---------------------------------------------------

async def test_admin_gets_a_ticket_bound_to_their_machine(auth_client, db):
    mem = await _admin_membership(db)
    m = await _machine(db, mem.account_id, "100000001")

    before = int(time.time())
    r = await auth_client.post("/connect-tickets", json={"peer_id": "100000001"})

    assert r.status_code == 200, r.text
    body = r.json()
    assert body["peer_id"] == "100000001"
    assert body["expires_in"] == 60
    claims = _claims_if_genuine(body["ticket"])
    assert claims["sub"] == mem.user_id
    assert claims["acc"] == mem.account_id
    assert claims["mid"] == m.id
    assert claims["pid"] == "100000001"
    assert before + 60 <= claims["exp"] <= int(time.time()) + 60


async def test_surrounding_whitespace_in_the_peer_id_is_ignored(auth_client, db):
    mem = await _admin_membership(db)
    await _machine(db, mem.account_id, "100000002")
    r = await auth_client.post("/connect-tickets", json={"peer_id": " 100000002 "})
    assert r.status_code == 200
    assert _claims_if_genuine(r.json()["ticket"])["pid"] == "100000002"


async def test_no_ticket_for_a_machine_in_another_account(auth_client, db):
    """The design's headline isolation case: a caller acting in account A
    cannot obtain a ticket for account B's machine, even as A's admin."""
    other = Account(name="Other Co")
    db.add(other)
    await db.flush()
    await _machine(db, other.id, "200000001")

    r = await auth_client.post("/connect-tickets", json={"peer_id": "200000001"})
    assert r.status_code == 404, "404, not 403: existence itself is private"


async def test_a_member_of_two_accounts_gets_tickets_only_in_the_active_one(auth_client, client, db):
    """Account binding: the same person, admin of their own account and member
    (no grants) of another, cannot reach the other account's machine while
    acting in their own -- and gets nothing there either until granted."""
    mem = await _admin_membership(db)
    other = Account(name="Client Co")
    db.add(other)
    await db.flush()
    db.add(Membership(user_id=mem.user_id, account_id=other.id, role="member"))
    await db.commit()
    await _machine(db, other.id, "200000002")

    r = await auth_client.post("/connect-tickets", json={"peer_id": "200000002"})
    assert r.status_code == 404

    switched = await auth_client.post("/auth/switch-account", json={"account_id": other.id})
    assert switched.status_code == 200, switched.text
    r2 = await client.post(
        "/connect-tickets", json={"peer_id": "200000002"},
        headers={"Authorization": f"Bearer {switched.json()['access_token']}"},
    )
    assert r2.status_code == 404, "a member with no grant in the other account gets nothing there"


async def test_member_without_a_grant_is_refused(member_client, db):
    c, mem_id = member_client
    mem = (await db.execute(select(Membership).where(Membership.id == mem_id))).scalar_one()
    await _machine(db, mem.account_id, "300000001")

    r = await c.post("/connect-tickets", json={"peer_id": "300000001"})
    assert r.status_code == 404


async def test_member_granted_one_machine_cannot_reach_its_neighbour(member_client, db):
    c, mem_id = member_client
    mem = (await db.execute(select(Membership).where(Membership.id == mem_id))).scalar_one()
    granted = await _machine(db, mem.account_id, "300000002")
    await _machine(db, mem.account_id, "300000003")
    db.add(AccessGrant(membership_id=mem_id, machine_id=granted.id))
    await db.commit()

    assert (await c.post("/connect-tickets", json={"peer_id": "300000002"})).status_code == 200
    assert (await c.post("/connect-tickets", json={"peer_id": "300000003"})).status_code == 404


async def test_machine_added_after_a_company_grant_is_reachable(member_client, db):
    """A company grant covers what the company holds when you connect, not
    what it held when the grant was made."""
    c, mem_id = member_client
    mem = (await db.execute(select(Membership).where(Membership.id == mem_id))).scalar_one()
    co = Company(name="Acme", account_id=mem.account_id)
    db.add(co)
    await db.commit()
    db.add(AccessGrant(membership_id=mem_id, company_id=co.id))
    await db.commit()

    later = await _machine(db, mem.account_id, "300000004", company_id=co.id)

    r = await c.post("/connect-tickets", json={"peer_id": "300000004"})
    assert r.status_code == 200, r.text
    assert _claims_if_genuine(r.json()["ticket"])["mid"] == later.id


async def test_revoking_the_grant_stops_new_tickets(member_client, db):
    c, mem_id = member_client
    mem = (await db.execute(select(Membership).where(Membership.id == mem_id))).scalar_one()
    m = await _machine(db, mem.account_id, "300000005")
    grant = AccessGrant(membership_id=mem_id, machine_id=m.id)
    db.add(grant)
    await db.commit()
    assert (await c.post("/connect-tickets", json={"peer_id": "300000005"})).status_code == 200

    await db.delete(grant)
    await db.commit()
    assert (await c.post("/connect-tickets", json={"peer_id": "300000005"})).status_code == 404


async def test_unknown_peer_is_404(auth_client):
    r = await auth_client.post("/connect-tickets", json={"peer_id": "999999999"})
    assert r.status_code == 404


async def test_anonymous_caller_gets_no_ticket(client, auth_client, db):
    mem = await _admin_membership(db)
    await _machine(db, mem.account_id, "400000001")
    r = await client.post("/connect-tickets", json={"peer_id": "400000001"})
    assert r.status_code in (401, 403)


async def test_without_a_secret_the_endpoint_says_so(auth_client, db, monkeypatch):
    monkeypatch.setenv("CONNECT_TICKET_SECRET", "")
    mem = await _admin_membership(db)
    await _machine(db, mem.account_id, "400000002")
    r = await auth_client.post("/connect-tickets", json={"peer_id": "400000002"})
    assert r.status_code == 503


# --- GET /internal/peers/{peer_id} -------------------------------------------

async def test_signaling_learns_an_enrolled_peer_is_managed(client, db):
    acct = Account(name="Any")
    db.add(acct)
    await db.flush()
    await _machine(db, acct.id, "500000001")

    r = await client.get(
        "/internal/peers/500000001",
        headers={"X-Internal-Key": connect_ticket.peer_lookup_key(SECRET)},
    )
    assert r.status_code == 200
    assert r.json() == {"managed": True}


async def test_a_standalone_peer_is_not_managed(client):
    r = await client.get(
        "/internal/peers/500000002",
        headers={"X-Internal-Key": connect_ticket.peer_lookup_key(SECRET)},
    )
    assert r.status_code == 200
    assert r.json() == {"managed": False}


@pytest.mark.parametrize("key", [None, "", "wrong", SECRET, "cl\u00e9".encode("utf-8")])
async def test_peer_lookup_refuses_anything_but_the_derived_key(client, key):
    """The raw secret is refused too: what travels in this header must never
    be something that can sign a ticket."""
    headers = {} if key is None else {"X-Internal-Key": key}
    r = await client.get("/internal/peers/500000003", headers=headers)
    assert r.status_code == 404


async def test_peer_lookup_is_off_without_a_secret(client, monkeypatch):
    monkeypatch.setenv("CONNECT_TICKET_SECRET", "")
    r = await client.get(
        "/internal/peers/500000004",
        headers={"X-Internal-Key": connect_ticket.peer_lookup_key("")},
    )
    assert r.status_code == 404


# --- GET /connect-tickets/policy ---------------------------------------------

@pytest.mark.parametrize("flag,secret,enforced", [
    ("1", SECRET, True),
    ("true", SECRET, True),
    ("0", SECRET, False),
    ("", SECRET, False),
    ("1", "", False),   # nothing could be enforced without a secret
])
async def test_policy_tells_the_ui_whether_grants_gate_connections(
    auth_client, monkeypatch, flag, secret, enforced,
):
    monkeypatch.setenv("REQUIRE_CONNECT_TICKET", flag)
    monkeypatch.setenv("CONNECT_TICKET_SECRET", secret)
    r = await auth_client.get("/connect-tickets/policy")
    assert r.status_code == 200
    assert r.json() == {"enforced": enforced}


async def test_policy_needs_a_session(client):
    r = await client.get("/connect-tickets/policy")
    assert r.status_code in (401, 403)
