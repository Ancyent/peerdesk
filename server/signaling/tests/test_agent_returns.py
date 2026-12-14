"""A host that loses its link and registers again.

Its old socket can stay half open for a long time (a laptop that changed
networks says goodbye to nobody), so the two overlap on the server.
"""
import asyncio
import json
import os
import sys

import fakeredis.aioredis
import pytest
from unittest.mock import AsyncMock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from session import ConnectionState, handle_approval, register_agent, request_approval, unregister_agent

PEER = "123456789"
HOST_GONE = {"type": "denied", "reason": "Host not connected"}


def _redis():
    return fakeredis.aioredis.FakeRedis()


def _sent(ws) -> list:
    return [json.loads(c.args[0]) for c in ws.send_text.call_args_list]


async def _registered(state, redis, ws):
    assert await register_agent(state, redis, PEER, "hash", ws, "key")


@pytest.mark.asyncio
async def test_cleaning_up_the_old_socket_keeps_the_new_registration():
    state, redis = ConnectionState(), _redis()
    old, new, viewer = AsyncMock(), AsyncMock(), AsyncMock()
    await _registered(state, redis, old)
    state.agent_to_viewer[PEER] = "v"
    state.viewer_to_agent["v"] = PEER
    state.viewer_connections["v"] = viewer
    await _registered(state, redis, new)

    await unregister_agent(state, redis, PEER, old)

    assert state.agent_connections[PEER] is new
    assert await redis.hgetall(f"agent:{PEER}"), "viewers would be told there is no such host"
    assert state.agent_to_viewer[PEER] == "v", "a session that goes on keeps its way to the host"
    assert _sent(viewer) == []

    await unregister_agent(state, redis, PEER, new)
    assert PEER not in state.agent_connections
    assert not await redis.hgetall(f"agent:{PEER}")


@pytest.mark.asyncio
async def test_registering_again_does_not_wait_for_a_dead_socket_to_close():
    state, redis = ConnectionState(), _redis()
    old, new = AsyncMock(), AsyncMock()
    never = asyncio.Event()

    async def hang(**_):
        await never.wait()

    old.close.side_effect = hang
    await _registered(state, redis, old)

    await asyncio.wait_for(_registered(state, redis, new), 1)

    assert state.agent_connections[PEER] is new
    await asyncio.sleep(0)
    old.close.assert_called_once()
    never.set()


@pytest.mark.asyncio
@pytest.mark.parametrize("how", ["gone", "registered again"])
async def test_whoever_waits_is_told_the_host_went_away(how):
    state, redis = ConnectionState(), _redis()
    agent, viewer, elsewhere = AsyncMock(), AsyncMock(), AsyncMock()
    await _registered(state, redis, agent)
    state.agent_connections["987654321"] = AsyncMock()
    await request_approval(state, PEER, "v", viewer, "ip")
    await request_approval(state, "987654321", "w", elsewhere, "ip")
    assert _sent(viewer) == []

    if how == "gone":
        await unregister_agent(state, redis, PEER, agent)
    else:
        await _registered(state, redis, AsyncMock())

    assert _sent(viewer) == [HOST_GONE]
    assert "v" not in state.viewer_pending and "v" not in state.pending_for
    assert _sent(elsewhere) == [], "another host's viewer still waits"
    await handle_approval(state, "987654321", "w", True)
    assert _sent(elsewhere)[0]["type"] == "joined"
    assert state.pending_for == {}
