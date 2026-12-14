"""A host whose owner chose a password keeps a temporary one beside it: both let
a viewer in, and the host is told which one was used."""
import hashlib
import hmac
import os
import sys
from unittest.mock import AsyncMock

import bcrypt
import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from session import compute_hmac_key
from tests.test_signaling import _ws_test_client

PEER = "123456789"
OWN, TEMPORARY = "my own password", "abcd2345"


def _hash(password):
    return bcrypt.hashpw(password.encode(), bcrypt.gensalt(4)).decode()


def _register(temporary=True):
    both = {
        "temporary_password_hash": _hash(TEMPORARY),
        "temporary_hmac_key": compute_hmac_key(TEMPORARY),
    }
    return {
        "type": "register", "peer_id": PEER,
        "password_hash": _hash(OWN), "hmac_key": compute_hmac_key(OWN),
        **(both if temporary else {}),
    }


def _client(monkeypatch):
    """The real endpoint, over a Redis that keeps what the host registered."""
    main, fake, client = _ws_test_client(monkeypatch)
    records = {}

    async def hset(key, mapping):
        records.setdefault(key, {}).update(mapping)

    async def hgetall(key):
        return records.get(key, {})

    fake.hset, fake.hgetall = hset, hgetall
    fake.get = AsyncMock(return_value="nonce-1")
    monkeypatch.setattr(main, "generate_nonce", lambda: "nonce-1")
    return client


def _join(ws, password):
    ws.send_json({"type": "join", "peer_id": PEER, "password": password})


def _challenge(ws, password):
    ws.send_json({"type": "request_challenge", "peer_id": PEER})
    assert ws.receive_json()["type"] == "challenge"
    response = hmac.new(compute_hmac_key(password).encode(), b"nonce-1", hashlib.sha256).hexdigest()
    ws.send_json({"type": "auth_response", "peer_id": PEER, "response": response})


@pytest.mark.parametrize("ask", [_join, _challenge])
@pytest.mark.parametrize("password,kind", [(OWN, "permanent"), (TEMPORARY, "generated")])
def test_either_password_works_and_the_host_learns_which(monkeypatch, ask, password, kind):
    client = _client(monkeypatch)
    with client.websocket_connect("/ws") as host, client.websocket_connect("/ws") as viewer:
        host.send_json(_register())
        assert host.receive_json()["takes_temporary"] is True
        ask(viewer, password)
        pending = host.receive_json()
        assert (pending["type"], pending["password_kind"]) == ("viewer_pending", kind)


@pytest.mark.parametrize("ask,code", [(_join, "unauthorized"), (_challenge, "auth_failed")])
def test_neither_password_is_refused(monkeypatch, ask, code):
    client = _client(monkeypatch)
    with client.websocket_connect("/ws") as host, client.websocket_connect("/ws") as viewer:
        host.send_json(_register())
        host.receive_json()
        ask(viewer, "something else")
        assert viewer.receive_json()["code"] == code


def test_a_host_with_one_password_is_told_of_no_kind(monkeypatch):
    client = _client(monkeypatch)
    with client.websocket_connect("/ws") as host, client.websocket_connect("/ws") as viewer:
        host.send_json(_register(temporary=False))
        host.receive_json()
        _join(viewer, OWN)
        assert "password_kind" not in host.receive_json()


@pytest.mark.parametrize("ask,code", [(_join, "unauthorized"), (_challenge, "auth_failed")])
def test_a_temporary_password_ends_with_the_registration_that_had_it(monkeypatch, ask, code):
    client = _client(monkeypatch)
    with client.websocket_connect("/ws") as host, client.websocket_connect("/ws") as viewer:
        host.send_json(_register())
        host.receive_json()
        host.send_json(_register(temporary=False))
        host.receive_json()
        ask(viewer, TEMPORARY)
        assert viewer.receive_json()["code"] == code
