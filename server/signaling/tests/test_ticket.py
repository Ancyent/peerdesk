"""Connect tickets at signaling (team access Stage 3).

Signaling verifies only what the API signed: signature, expiry, the peer the
ticket names, and that it was not used before. Whether a ticketless join is
refused depends on REQUIRE_CONNECT_TICKET and on whether the target is an
enrolled machine (asked of the API) or a standalone host.
"""
import base64
import hashlib
import hmac
import json
import os
import sys
import time

import pytest
from unittest.mock import AsyncMock, MagicMock, patch

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import ticket

SECRET = "test-connect-secret"
PEER_A = "111111111"   # a machine in account A
PEER_B = "222222222"   # a machine in account B

# Pinned in server/api/tests/test_connect_ticket.py too: the API signs, this
# side verifies, and the two implementations must agree byte for byte.
VECTOR_TICKET = (
    "v1.eyJhY2MiOiJhLTEiLCJleHAiOjE3MDAwMDAwNjAsImlhdCI6MTcwMDAwMDAwMCwianRpIjoiZml4ZWQtanRpIiwibWlkIjoibS0xIiwicGlkIjoiMTIzNDU2Nzg5Iiwic3ViIjoidS0xIn0"
    ".pTC17tnfARuflH0wqZKFnliNab_DXB-VmhfKeaD5VLM"
)
VECTOR_SECRET = "vector-secret"
VECTOR_LOOKUP_KEY = "c134a589310ed8f40e4996ca2e2b463c5bb42fd3461828591cab297038929264"


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def make_ticket(peer_id=PEER_A, *, secret=SECRET, exp_in=60, jti=None, account="acct-A", **extra):
    now = int(time.time())
    claims = {
        "sub": "u-1", "acc": account, "mid": "m-1", "pid": peer_id,
        "iat": now, "exp": now + exp_in, "jti": jti or f"jti-{time.monotonic_ns()}",
        **extra,
    }
    payload = _b64(json.dumps(claims, sort_keys=True, separators=(",", ":")).encode())
    sig = hmac.new(secret.encode(), f"v1.{payload}".encode(), hashlib.sha256).digest()
    return f"v1.{payload}.{_b64(sig)}"


@pytest.fixture
def env(monkeypatch):
    def _set(required: bool, secret: str = SECRET):
        monkeypatch.setenv("REQUIRE_CONNECT_TICKET", "1" if required else "0")
        monkeypatch.setenv("CONNECT_TICKET_SECRET", secret)
    return _set


def _redis(first_use=True):
    r = AsyncMock()
    r.set = AsyncMock(return_value=first_use)
    return r


class _Log:
    def __init__(self):
        self.lines = []

    def __call__(self, **fields):
        self.lines.append(fields)


# --- verify ------------------------------------------------------------------

def test_the_shared_vector_verifies():
    result = ticket.verify(VECTOR_TICKET, "123456789", VECTOR_SECRET, now=1700000030)
    assert result.ok, result.reason
    assert result.claims["sub"] == "u-1" and result.claims["acc"] == "a-1"


def test_the_peer_lookup_key_matches_the_api_vector():
    assert ticket.peer_lookup_key(VECTOR_SECRET) == VECTOR_LOOKUP_KEY


def test_a_genuine_ticket_for_this_peer_verifies():
    assert ticket.verify(make_ticket(PEER_A), PEER_A, SECRET).ok


def test_a_ticket_from_account_a_is_rejected_for_a_machine_in_account_b():
    """The design's isolation case at the signaling end: a ticket minted for
    account A's machine names that machine's peer, so it cannot open B's."""
    result = ticket.verify(make_ticket(PEER_A, account="acct-A"), PEER_B, SECRET)
    assert not result.ok
    assert result.reason == "wrong_peer"


def test_a_non_ascii_peer_id_is_a_mismatch_not_an_error():
    result = ticket.verify(make_ticket(PEER_A), "12345678\u00e9", SECRET)
    assert not result.ok
    assert result.reason == "wrong_peer"


def test_an_expired_ticket_is_refused():
    result = ticket.verify(make_ticket(PEER_A, exp_in=-1), PEER_A, SECRET)
    assert not result.ok
    assert result.reason == "expired"


def test_the_vector_is_refused_once_it_has_expired():
    assert ticket.verify(VECTOR_TICKET, "123456789", VECTOR_SECRET, now=1700000061).reason == "expired"


def test_a_forged_signature_is_refused():
    forged = make_ticket(PEER_A, secret="not-the-real-secret")
    result = ticket.verify(forged, PEER_A, SECRET)
    assert not result.ok
    assert result.reason == "bad_signature"


def test_a_ticket_edited_to_name_another_peer_is_refused():
    """Re-pointing a genuine ticket by rewriting its payload breaks the
    signature; the peer binding is not something the holder can change."""
    genuine = make_ticket(PEER_A)
    version, payload, sig = genuine.split(".")
    claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    claims["pid"] = PEER_B
    edited = _b64(json.dumps(claims, sort_keys=True, separators=(",", ":")).encode())
    assert ticket.verify(f"{version}.{edited}.{sig}", PEER_B, SECRET).reason == "bad_signature"


@pytest.mark.parametrize("bad", ["", "garbage", "v1.only-two", "v2.a.b", "v1.!!!.???", "a.b.c.d"])
def test_malformed_tickets_are_refused_without_raising(bad):
    result = ticket.verify(bad, PEER_A, SECRET)
    assert not result.ok


def test_nothing_verifies_without_a_secret():
    assert ticket.verify(make_ticket(PEER_A, secret=""), PEER_A, "").reason == "not_configured"


# --- gate: enforcement on ------------------------------------------------------

@pytest.mark.asyncio
async def test_on_a_valid_ticket_is_admitted_without_asking_the_api(env):
    env(required=True)
    lookup = AsyncMock()
    d = await ticket.gate(_redis(), PEER_A, make_ticket(PEER_A), log=_Log(), lookup=lookup)
    assert d.admit
    lookup.assert_not_awaited()


@pytest.mark.asyncio
async def test_on_an_enrolled_machine_without_a_ticket_is_refused(env):
    env(required=True)
    d = await ticket.gate(_redis(), PEER_A, None, log=_Log(), lookup=AsyncMock(return_value=True))
    assert not d.admit
    assert d.code == "ticket_required"


@pytest.mark.asyncio
async def test_on_a_standalone_host_still_needs_only_its_password(env):
    """No account governs a standalone host, so there is no grant to enforce
    and nobody could mint a ticket for it."""
    env(required=True)
    d = await ticket.gate(_redis(), PEER_A, None, log=_Log(), lookup=AsyncMock(return_value=False))
    assert d.admit


@pytest.mark.asyncio
async def test_on_an_unclassifiable_target_fails_closed(env):
    env(required=True)
    d = await ticket.gate(_redis(), PEER_A, None, log=_Log(), lookup=AsyncMock(return_value=None))
    assert not d.admit
    assert d.code == "ticket_check_failed"


@pytest.mark.asyncio
@pytest.mark.parametrize("make", [
    lambda: make_ticket(PEER_A, exp_in=-5),
    lambda: make_ticket(PEER_A, secret="forged"),
    lambda: make_ticket(PEER_B),
    lambda: "garbage",
])
async def test_on_an_invalid_ticket_is_refused_even_for_a_standalone_host(env, make):
    env(required=True)
    d = await ticket.gate(_redis(), PEER_A, make(), log=_Log(), lookup=AsyncMock(return_value=False))
    assert not d.admit
    assert d.code == "ticket_invalid"


@pytest.mark.asyncio
async def test_on_a_ticket_cannot_be_used_twice(env):
    env(required=True)
    t = make_ticket(PEER_A, jti="once")
    r = _redis(first_use=False)   # SET NX finds the jti already there
    d = await ticket.gate(r, PEER_A, t, log=_Log(), lookup=AsyncMock())
    assert not d.admit
    assert d.ticket == "invalid:replayed"
    key, value = r.set.await_args.args
    assert key == "connect_ticket:once"
    assert r.set.await_args.kwargs["nx"] is True
    assert r.set.await_args.kwargs["ex"] > 0


# --- gate: enforcement off (the rollout window) ----------------------------------

@pytest.mark.asyncio
async def test_off_a_ticketless_join_to_an_enrolled_machine_is_admitted_and_logged(env):
    env(required=False)
    log = _Log()
    d = await ticket.gate(_redis(), PEER_A, None, "1.2.3.4", log=log, lookup=AsyncMock(return_value=True))
    assert d.admit
    [line] = log.lines
    assert line["enforced"] is False
    assert line["ticket"] == "missing"
    assert line["managed"] is True
    assert line["would_refuse"] is True, "this is the line that shows who the flip would lock out"
    assert line["viewer_ip"] == "1.2.3.4"


@pytest.mark.asyncio
async def test_off_an_invalid_ticket_is_admitted_but_logged(env):
    env(required=False)
    log = _Log()
    d = await ticket.gate(_redis(), PEER_A, make_ticket(PEER_A, exp_in=-1), log=log, lookup=AsyncMock())
    assert d.admit
    assert log.lines[0]["ticket"] == "invalid:expired"
    assert log.lines[0]["would_refuse"] is True


@pytest.mark.asyncio
async def test_off_a_standalone_host_would_not_be_refused(env):
    env(required=False)
    log = _Log()
    await ticket.gate(_redis(), PEER_A, None, log=log, lookup=AsyncMock(return_value=False))
    assert log.lines[0]["would_refuse"] is False


@pytest.mark.asyncio
async def test_a_valid_ticket_logs_who_was_admitted(env):
    env(required=False)
    log = _Log()
    await ticket.gate(_redis(), PEER_A, make_ticket(PEER_A, account="acct-A"), log=log, lookup=AsyncMock())
    line = log.lines[0]
    assert (line["ticket"], line["user"], line["account"], line["would_refuse"]) == ("valid", "u-1", "acct-A", False)


@pytest.mark.asyncio
async def test_without_a_secret_and_off_nothing_calls_the_api(env):
    """The default deployment until an operator sets the secret: behaviour
    identical to before, and no new network dependency on the join path."""
    env(required=False, secret="")
    with patch.object(ticket.httpx, "AsyncClient") as client_cls:
        d = await ticket.gate(_redis(), PEER_A, None, log=_Log())
    assert d.admit
    client_cls.assert_not_called()


# --- configuration ------------------------------------------------------------

def test_enforcement_without_a_secret_refuses_to_start(env):
    env(required=True, secret="")
    with pytest.raises(RuntimeError):
        ticket.check_configuration()


def test_enforcement_with_a_secret_starts(env):
    env(required=True)
    ticket.check_configuration()


@pytest.mark.parametrize("value,expected", [
    ("1", True), ("true", True), ("YES", True), ("on", True),
    ("0", False), ("", False), ("false", False), ("off", False),
])
def test_the_switch_reads_like_the_other_flags(monkeypatch, value, expected):
    monkeypatch.setenv("REQUIRE_CONNECT_TICKET", value)
    assert ticket.ticket_required() is expected


def test_the_switch_defaults_to_off(monkeypatch):
    monkeypatch.delenv("REQUIRE_CONNECT_TICKET", raising=False)
    assert ticket.ticket_required() is False


# --- the API lookup --------------------------------------------------------------

def _client_yielding(response=None, error=None):
    client = AsyncMock()
    client.get = AsyncMock(return_value=response, side_effect=error)
    ctx = MagicMock()
    ctx.__aenter__ = AsyncMock(return_value=client)
    ctx.__aexit__ = AsyncMock(return_value=False)
    return ctx, client


def _response(status_code, body=None):
    r = MagicMock()
    r.status_code = status_code
    r.json = MagicMock(return_value=body if body is not None else {})
    return r


@pytest.mark.asyncio
async def test_lookup_sends_the_derived_key_never_the_secret(monkeypatch):
    monkeypatch.setenv("API_URL", "http://api:8000")
    ctx, client = _client_yielding(_response(200, {"managed": True}))
    with patch.object(ticket.httpx, "AsyncClient", return_value=ctx):
        assert await ticket.peer_is_enrolled(PEER_A, SECRET) is True
    args, kwargs = client.get.await_args
    assert args[0] == f"http://api:8000/internal/peers/{PEER_A}"
    assert kwargs["headers"]["X-Internal-Key"] == ticket.peer_lookup_key(SECRET)
    assert SECRET not in json.dumps(kwargs)


@pytest.mark.asyncio
async def test_lookup_cannot_be_steered_by_the_peer_id(monkeypatch):
    monkeypatch.setenv("API_URL", "http://api:8000")
    ctx, client = _client_yielding(_response(200, {"managed": False}))
    with patch.object(ticket.httpx, "AsyncClient", return_value=ctx):
        await ticket.peer_is_enrolled("../../users/me?x=1", SECRET)
    url = client.get.await_args.args[0]
    assert url.startswith("http://api:8000/internal/peers/")
    assert "/" not in url[len("http://api:8000/internal/peers/"):]
    assert "?" not in url


@pytest.mark.asyncio
async def test_lookup_reports_a_standalone_host(monkeypatch):
    ctx, _ = _client_yielding(_response(200, {"managed": False}))
    with patch.object(ticket.httpx, "AsyncClient", return_value=ctx):
        assert await ticket.peer_is_enrolled(PEER_A, SECRET) is False


@pytest.mark.asyncio
@pytest.mark.parametrize("response,error", [
    (_response(404), None),
    (_response(500), None),
    (_response(200, {"managed": "yes"}), None),
    (None, Exception("connection refused")),
])
async def test_lookup_failures_are_unknown_not_standalone(response, error):
    """Reading a failure as 'standalone' would let an API outage switch
    enforcement off."""
    ctx, _ = _client_yielding(response, error)
    with patch.object(ticket.httpx, "AsyncClient", return_value=ctx):
        assert await ticket.peer_is_enrolled(PEER_A, SECRET) is None


def test_lookup_budget_sums_to_three_seconds():
    t = ticket.LOOKUP_TIMEOUT
    assert t.connect + t.read + t.write + t.pool <= 3.0
