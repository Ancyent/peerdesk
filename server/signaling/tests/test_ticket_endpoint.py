"""The ticket gate through the real websocket endpoint, on both viewer paths:
`join` (web) and `request_challenge` -> `auth_response` (desktop/Android).

The unit tests in test_ticket.py prove the decision; these prove main.py and
session.py actually consult it, in the right order, on each path.
"""
import hashlib
import hmac
import os
import sys

import bcrypt
from unittest.mock import AsyncMock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from tests.test_ticket import SECRET, make_ticket

PEER = "123456789"
PASSWORD = "s3cr3t-pw"
PW_HASH = bcrypt.hashpw(PASSWORD.encode(), bcrypt.gensalt()).decode()


def _client(monkeypatch, *, required: bool, managed):
    import main
    import ticket
    from fastapi.testclient import TestClient
    from session import ConnectionState, compute_hmac_key

    monkeypatch.setenv("REQUIRE_CONNECT_TICKET", "1" if required else "0")
    monkeypatch.setenv("CONNECT_TICKET_SECRET", SECRET)
    lookup = AsyncMock(return_value=managed)
    monkeypatch.setattr(ticket, "peer_is_enrolled", lookup)

    fake = AsyncMock()
    hmac_key = compute_hmac_key(PASSWORD)
    fake.hgetall = AsyncMock(return_value={"password_hash": PW_HASH, "hmac_key": hmac_key})
    fake.get = AsyncMock(return_value="nonce-1")
    fake.set = AsyncMock(return_value=True)
    monkeypatch.setattr(main, "redis_client", fake)
    monkeypatch.setattr(main, "state", ConnectionState())
    monkeypatch.setattr(main, "generate_nonce", lambda: "nonce-1")
    monkeypatch.setattr(main, "resolve_viewer", AsyncMock(return_value=None))
    import session
    monkeypatch.setattr(session, "resolve_viewer", AsyncMock(return_value=None))
    main._connection_attempts.clear()
    response = hmac.new(hmac_key.encode(), b"nonce-1", hashlib.sha256).hexdigest()
    return TestClient(main.app), lookup, response


def _register(agent_ws):
    agent_ws.send_json({"type": "register", "peer_id": PEER, "password_hash": PW_HASH, "hmac_key": "k"})
    assert agent_ws.receive_json()["type"] == "registered"


# --- join (web) -------------------------------------------------------------------

def test_join_to_an_enrolled_machine_without_a_ticket_is_refused_when_enforced(monkeypatch):
    client, _, _ = _client(monkeypatch, required=True, managed=True)
    with client.websocket_connect("/ws") as agent_ws:
        _register(agent_ws)
        with client.websocket_connect("/ws") as viewer_ws:
            viewer_ws.send_json({"type": "join", "peer_id": PEER, "password": PASSWORD})
            assert viewer_ws.receive_json() == {"type": "error", "code": "ticket_required"}


def test_join_with_a_valid_ticket_reaches_the_host(monkeypatch):
    client, lookup, _ = _client(monkeypatch, required=True, managed=True)
    with client.websocket_connect("/ws") as agent_ws:
        _register(agent_ws)
        with client.websocket_connect("/ws") as viewer_ws:
            viewer_ws.send_json({"type": "join", "peer_id": PEER, "password": PASSWORD,
                                 "ticket": make_ticket(PEER)})
            assert agent_ws.receive_json()["type"] == "viewer_pending"
    lookup.assert_not_awaited()


def test_join_with_another_machines_ticket_is_refused(monkeypatch):
    client, _, _ = _client(monkeypatch, required=True, managed=True)
    with client.websocket_connect("/ws") as agent_ws:
        _register(agent_ws)
        with client.websocket_connect("/ws") as viewer_ws:
            viewer_ws.send_json({"type": "join", "peer_id": PEER, "password": PASSWORD,
                                 "ticket": make_ticket("999999999")})
            assert viewer_ws.receive_json() == {"type": "error", "code": "ticket_invalid"}


def test_join_to_a_standalone_host_needs_no_ticket_even_when_enforced(monkeypatch):
    client, _, _ = _client(monkeypatch, required=True, managed=False)
    with client.websocket_connect("/ws") as agent_ws:
        _register(agent_ws)
        with client.websocket_connect("/ws") as viewer_ws:
            viewer_ws.send_json({"type": "join", "peer_id": PEER, "password": PASSWORD})
            assert agent_ws.receive_json()["type"] == "viewer_pending"


def test_join_without_a_ticket_is_still_admitted_when_not_enforced(monkeypatch):
    client, _, _ = _client(monkeypatch, required=False, managed=True)
    with client.websocket_connect("/ws") as agent_ws:
        _register(agent_ws)
        with client.websocket_connect("/ws") as viewer_ws:
            viewer_ws.send_json({"type": "join", "peer_id": PEER, "password": PASSWORD})
            assert agent_ws.receive_json()["type"] == "viewer_pending"


def test_the_password_is_checked_before_the_ticket(monkeypatch):
    """Otherwise 'ticket_required' would tell anyone, password or not, that a
    peer id belongs to an account."""
    client, lookup, _ = _client(monkeypatch, required=True, managed=True)
    with client.websocket_connect("/ws") as agent_ws:
        _register(agent_ws)
        with client.websocket_connect("/ws") as viewer_ws:
            viewer_ws.send_json({"type": "join", "peer_id": PEER, "password": "wrong"})
            assert viewer_ws.receive_json() == {"type": "error", "code": "unauthorized"}
    lookup.assert_not_awaited()


# --- request_challenge -> auth_response (desktop, Android) --------------------------

def _hmac_join(client, response, extra):
    with client.websocket_connect("/ws") as agent_ws:
        _register(agent_ws)
        with client.websocket_connect("/ws") as viewer_ws:
            viewer_ws.send_json({"type": "request_challenge", "peer_id": PEER})
            assert viewer_ws.receive_json()["type"] == "challenge"
            viewer_ws.send_json({"type": "auth_response", "peer_id": PEER, "response": response, **extra})
            if extra.get("_expect") == "agent":
                return agent_ws.receive_json()
            return viewer_ws.receive_json()


def test_auth_response_without_a_ticket_is_refused_when_enforced(monkeypatch):
    client, _, response = _client(monkeypatch, required=True, managed=True)
    assert _hmac_join(client, response, {}) == {"type": "error", "code": "ticket_required"}


def test_auth_response_with_a_valid_ticket_reaches_the_host(monkeypatch):
    client, _, response = _client(monkeypatch, required=True, managed=True)
    msg = _hmac_join(client, response, {"ticket": make_ticket(PEER), "_expect": "agent"})
    assert msg["type"] == "viewer_pending"


def test_auth_response_with_an_expired_ticket_is_refused(monkeypatch):
    client, _, response = _client(monkeypatch, required=True, managed=True)
    msg = _hmac_join(client, response, {"ticket": make_ticket(PEER, exp_in=-1)})
    assert msg == {"type": "error", "code": "ticket_invalid"}


def test_auth_response_with_a_wrong_password_never_reaches_the_ticket_check(monkeypatch):
    client, lookup, _ = _client(monkeypatch, required=True, managed=True)
    assert _hmac_join(client, "0" * 64, {})["code"] == "auth_failed"
    lookup.assert_not_awaited()
