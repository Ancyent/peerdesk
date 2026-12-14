import asyncio
import hashlib
import hmac as hmac_lib
import secrets
import uuid
import json
from dataclasses import dataclass, field
from typing import Callable, Dict, Optional
from fastapi import WebSocket
import redis.asyncio as aioredis
import bcrypt

from identity import ViewerIdentity, resolve_viewer
import ticket as connect_ticket


def compute_hmac_key(password: str) -> str:
    return hmac_lib.new(b"peerdesk-v1", password.encode(), hashlib.sha256).hexdigest()


def generate_nonce() -> str:
    return secrets.token_hex(16)


def verify_challenge_response(nonce: str, response: str, stored_hmac_key: str) -> bool:
    expected = hmac_lib.new(
        stored_hmac_key.encode(), nonce.encode(), hashlib.sha256
    ).hexdigest()
    return hmac_lib.compare_digest(expected, response)


def _text(record: dict, name: str) -> str:
    raw = record.get(name.encode()) or record.get(name) or ""
    return raw.decode() if isinstance(raw, bytes) else raw


def password_used(record: dict, field_name: str, accepts: Callable[[str], bool]) -> Optional[str]:
    """Which of a host's passwords a viewer proved, or None when neither.

    A host has its main password and, besides its owner's own one, may have a
    temporary one. What a visitor may do there depends on which they used:
    "permanent" or "generated" (`PasswordKind` in agent/src/permissions.rs).
    Empty for a host with one password, which knows its kind itself.
    """
    main, temporary = _text(record, field_name), _text(record, f"temporary_{field_name}")
    if main and accepts(main):
        return "permanent" if temporary else ""
    if temporary and accepts(temporary):
        return "generated"
    return None


# The clients match on these words (shared/viewer/viewerErrors.ts).
HOST_GONE = {"type": "denied", "reason": "Host not connected"}


@dataclass
class ConnectionState:
    # peer_id → WebSocket for registered agents
    agent_connections: Dict[str, WebSocket] = field(default_factory=dict)
    # viewer_session_id → WebSocket for active viewers
    viewer_connections: Dict[str, WebSocket] = field(default_factory=dict)
    # viewer_session_id → peer_id
    viewer_to_agent: Dict[str, str] = field(default_factory=dict)
    # peer_id → viewer_session_id
    agent_to_viewer: Dict[str, str] = field(default_factory=dict)
    # viewer_session_id → WebSocket for viewers awaiting approval
    viewer_pending: Dict[str, WebSocket] = field(default_factory=dict)
    # viewer_session_id → peer_id it asked, while awaiting approval
    pending_for: Dict[str, str] = field(default_factory=dict)
    # viewer_session_id → {"id": ..., "name": ...}; absent when unidentified
    viewer_identity: Dict[str, ViewerIdentity] = field(default_factory=dict)
    # viewer_session_id → the session it continues; absent for a new request
    viewer_resumes: Dict[str, str] = field(default_factory=dict)


# Tasks nobody waits for, kept here or they could be collected half way.
_closing: set = set()


async def _close_replaced(ws: WebSocket) -> None:
    try:
        await ws.close(code=1012, reason="reconnected")
    except Exception:
        pass


async def _turn_away_waiting(state: ConnectionState, peer_id: str) -> None:
    """Tell whoever waits for this host that it is gone.

    Their request went out on a link that no longer exists, so no decision can
    be counted on. Told at once, a client that was coming back asks again.
    """
    for viewer_id in [v for v, p in state.pending_for.items() if p == peer_id]:
        state.pending_for.pop(viewer_id, None)
        viewer_ws = state.viewer_pending.pop(viewer_id, None)
        state.viewer_identity.pop(viewer_id, None)
        if viewer_ws:
            try:
                await viewer_ws.send_text(json.dumps(HOST_GONE))
            except Exception:
                pass


async def register_agent(
    state: ConnectionState,
    redis: aioredis.Redis,
    peer_id: str,
    password_hash: str,
    ws: WebSocket,
    hmac_key: str = "",
    temporary_password_hash: str = "",
    temporary_hmac_key: str = "",
) -> bool:
    """Register an agent for peer_id.

    Returns True on success. If a live agent connection already exists for this
    peer_id, the new registration is only accepted when its credentials match the
    stored ones (i.e. the same legitimate agent reconnecting); otherwise the
    registration is rejected (returns False) and existing state is left untouched.
    """
    existing_ws = state.agent_connections.get(peer_id)
    if existing_ws is not None and existing_ws is not ws:
        stored = await redis.hgetall(f"agent:{peer_id}")

        stored_hmac = _text(stored, "hmac_key")
        stored_pw = _text(stored, "password_hash")
        # Allow the same legitimate agent to reconnect (matching persistent
        # credentials). Prefer the hmac_key; fall back to password_hash.
        matches = (
            (bool(hmac_key) and hmac_lib.compare_digest(hmac_key, stored_hmac))
            or (bool(password_hash) and hmac_lib.compare_digest(password_hash, stored_pw))
        )
        # If the stored record is gone (Redis key expired) we can't verify
        # ownership; a lingering dead in-memory socket must not block the real
        # agent forever, so allow the replacement in that case.
        no_stored = not stored_hmac and not stored_pw
        if not matches and not no_stored:
            return False

    state.agent_connections[peer_id] = ws
    await redis.hset(f"agent:{peer_id}", mapping={
        "password_hash": password_hash,
        "hmac_key": hmac_key,
        # Written also when empty: one the host no longer has must not stay.
        "temporary_password_hash": temporary_password_hash,
        "temporary_hmac_key": temporary_hmac_key,
    })
    # Long TTL refreshed on every (re)register; the record is deleted on
    # disconnect. A short TTL used to expire mid-session and break viewer auth.
    await redis.expire(f"agent:{peer_id}", 86400)
    if existing_ws is not None and existing_ws is not ws:
        # Same agent reconnecting (or replacing a stale socket) — close the old.
        # Not waited for: an agent that changed networks left a socket nobody
        # answers on, and closing it politely takes 20 s.
        task = asyncio.create_task(_close_replaced(existing_ws))
        _closing.add(task)
        task.add_done_callback(_closing.discard)
        await _turn_away_waiting(state, peer_id)
    return True


async def unregister_agent(
    state: ConnectionState,
    redis: aioredis.Redis,
    peer_id: str,
    ws: Optional[WebSocket] = None,
) -> None:
    """Forget an agent whose socket `ws` is gone.

    Does nothing when the agent has registered again on another socket since:
    cleaning up after the old one must not take the new one with it.
    """
    current = state.agent_connections.get(peer_id)
    if ws is not None and current is not None and current is not ws:
        return
    state.agent_connections.pop(peer_id, None)
    await _turn_away_waiting(state, peer_id)
    viewer_id = state.agent_to_viewer.pop(peer_id, None)
    if viewer_id:
        viewer_ws = state.viewer_connections.get(viewer_id)
        if viewer_ws:
            try:
                await viewer_ws.send_text(json.dumps({"type": "agent_disconnected"}))
            except Exception:
                pass
        state.viewer_to_agent.pop(viewer_id, None)
        state.viewer_connections.pop(viewer_id, None)
        state.viewer_identity.pop(viewer_id, None)
    # It may have come back while the viewers above were being told.
    if peer_id not in state.agent_connections:
        await redis.delete(f"agent:{peer_id}")


async def handle_viewer_authenticated(
    state: ConnectionState,
    redis: aioredis.Redis,
    peer_id: str,
    viewer_ws: WebSocket,
    remote_ip: str = "unknown",
    identity: Optional[ViewerIdentity] = None,
    resume: object = None,
    password: str = "",
) -> str:
    """Create viewer session and queue for agent approval. Returns viewer_session_id.

    `resume` is the session this viewer had and lost, sent when its client comes
    back by itself. Such a request never takes the host from someone else.
    `password` is which one they used (`password_used`).
    """
    viewer_id = str(uuid.uuid4())
    if isinstance(resume, str) and resume:
        state.viewer_resumes[viewer_id] = resume
        if await refuse_resume(state, peer_id, viewer_id, viewer_ws):
            return viewer_id
    if identity:
        state.viewer_identity[viewer_id] = identity
    # Don't register yet — wait for agent approval
    await request_approval(state, peer_id, viewer_id, viewer_ws, remote_ip, password)
    return viewer_id


async def refuse_resume(
    state: ConnectionState, peer_id: str, viewer_id: str, viewer_ws: WebSocket
) -> bool:
    """Turn away a client coming back by itself to a host someone else has now.

    Nobody asked for that moment: the person may not even be at the screen. They
    are told who has the host, the same way as if they had been there when it
    was taken, and can take it back on purpose. Returns True when turned away.
    """
    resumes = state.viewer_resumes.get(viewer_id)
    holder = state.agent_to_viewer.get(peer_id)
    if not resumes or not holder or holder in (resumes, viewer_id):
        return False
    state.viewer_resumes.pop(viewer_id, None)
    state.viewer_identity.pop(viewer_id, None)
    try:
        await viewer_ws.send_text(json.dumps(_taken_over_by(state, holder)))
    except Exception:
        # Gone again already; there is nobody to tell.
        pass
    return True


def _taken_over_by(state: ConnectionState, viewer_id: str) -> dict:
    # Name the person when we know it. The key is absent rather than empty when
    # we do not, so the client has one fallback to handle instead of two.
    payload = {"type": "session_taken_over"}
    taker = state.viewer_identity.get(viewer_id)
    if taker:
        payload["by_name"] = taker["name"]
    return payload


def release_viewer(state: ConnectionState, viewer_id: str) -> None:
    """Drop every trace of one viewer session once its socket is gone.

    The agent link is removed only while it still points at this viewer: a
    viewer that was displaced must not unlink the one that took over.
    """
    agent_pid = state.viewer_to_agent.pop(viewer_id, None)
    if agent_pid and state.agent_to_viewer.get(agent_pid) == viewer_id:
        state.agent_to_viewer.pop(agent_pid, None)
    state.viewer_connections.pop(viewer_id, None)
    state.viewer_pending.pop(viewer_id, None)
    state.pending_for.pop(viewer_id, None)
    state.viewer_identity.pop(viewer_id, None)
    state.viewer_resumes.pop(viewer_id, None)


async def handle_join(
    state: ConnectionState,
    redis: aioredis.Redis,
    peer_id: str,
    password: str,
    viewer_ws: WebSocket,
    remote_ip: str = "unknown",
    token: Optional[str] = None,
    ticket: Optional[str] = None,
    resume: object = None,
) -> Optional[str]:
    """Returns viewer_session_id on success, None on failure."""
    agent_data = await redis.hgetall(f"agent:{peer_id}")
    if not agent_data:
        await viewer_ws.send_text(json.dumps({"type": "error", "code": "not_found"}))
        return None

    if not _text(agent_data, "password_hash"):
        await viewer_ws.send_text(json.dumps({"type": "error", "code": "not_found"}))
        return None
    used = password_used(
        agent_data, "password_hash", lambda stored: bcrypt.checkpw(password.encode(), stored.encode())
    )
    if used is None:
        await viewer_ws.send_text(json.dumps({"type": "error", "code": "unauthorized"}))
        return None

    # After the password, never before: a refusal here must not tell someone
    # who lacks the password whether this peer belongs to an account.
    decision = await connect_ticket.gate(redis, peer_id, ticket, remote_ip)
    if not decision.admit:
        await viewer_ws.send_text(json.dumps({"type": "error", "code": decision.code}))
        return None

    identity = await resolve_viewer(token)
    return await handle_viewer_authenticated(
        state, redis, peer_id, viewer_ws, remote_ip, identity=identity, resume=resume,
        password=used,
    )


async def request_approval(
    state: ConnectionState,
    peer_id: str,
    viewer_id: str,
    viewer_ws: WebSocket,
    remote_ip: str,
    password: str = "",
) -> None:
    """Store pending viewer and notify agent to approve/deny."""
    state.viewer_pending[viewer_id] = viewer_ws
    state.pending_for[viewer_id] = peer_id
    agent_ws = state.agent_connections.get(peer_id)
    # Who is asking, when they signed in: the person there decides by it.
    identity = state.viewer_identity.get(viewer_id)
    resumes = state.viewer_resumes.get(viewer_id)
    if agent_ws:
        try:
            await agent_ws.send_text(json.dumps({
                "type": "viewer_pending",
                "viewer_id": viewer_id,
                "remote_ip": remote_ip,
                **({"viewer_name": identity["name"]} if identity else {}),
                # Its own session coming back by itself: the host refuses the
                # one that was ended there.
                **({"resumes": resumes} if resumes else {}),
                # What they may do depends on it.
                **({"password_kind": password} if password else {}),
            }))
            return
        except Exception:
            # The stored agent socket is dead — e.g. the agent dropped or
            # restarted (a client upgrade) and its disconnect wasn't processed
            # yet. Sending used to raise an unhandled RuntimeError that killed
            # the viewer's handler, so the approval never reached the host and
            # the viewer hung at "connecting". Drop the stale socket so a
            # reconnect can re-register cleanly, then fall through to deny.
            if state.agent_connections.get(peer_id) is agent_ws:
                state.agent_connections.pop(peer_id, None)
    # Agent disconnected (or its socket was dead) — deny immediately
    await viewer_ws.send_text(json.dumps(HOST_GONE))
    state.viewer_pending.pop(viewer_id, None)
    state.pending_for.pop(viewer_id, None)
    state.viewer_identity.pop(viewer_id, None)


async def handle_approval(
    state: ConnectionState,
    peer_id: str,
    viewer_id: str,
    approved: bool,
) -> None:
    """Complete or reject the pending connection."""
    viewer_ws = state.viewer_pending.pop(viewer_id, None)
    state.pending_for.pop(viewer_id, None)
    if not viewer_ws:
        return
    if approved:
        # Someone else may have got in while the host was deciding.
        if await refuse_resume(state, peer_id, viewer_id, viewer_ws):
            return
        # The agent closes its previous PeerConnection on every offer
        # (agent/src/lib.rs), so admitting a second viewer ends the first one's
        # session. Say so: otherwise the old window shows the generic
        # "remote disconnected" error and reads like a fault.
        displaced_id = state.agent_to_viewer.get(peer_id)
        if displaced_id and displaced_id != viewer_id:
            displaced_ws = state.viewer_connections.pop(displaced_id, None)
            state.viewer_to_agent.pop(displaced_id, None)
            state.viewer_identity.pop(displaced_id, None)
            if displaced_ws:
                try:
                    await displaced_ws.send_text(json.dumps(_taken_over_by(state, viewer_id)))
                except Exception:
                    # A displaced socket that is already dead must not stop the
                    # new viewer from joining.
                    pass
        state.viewer_connections[viewer_id] = viewer_ws
        state.viewer_to_agent[viewer_id] = peer_id
        state.agent_to_viewer[peer_id] = viewer_id
        # The viewer may have disconnected while awaiting approval; a failed send
        # must not propagate and kill the agent's connection coroutine.
        try:
            await viewer_ws.send_text(json.dumps({
                "type": "joined",
                "viewer_id": viewer_id,
            }))
        except Exception:
            pass
        # Tell the agent the viewer joined so it publishes its monitor list
        # (the agent only sends `display_list` in response to `viewer_joined`).
        agent_ws = state.agent_connections.get(peer_id)
        if agent_ws:
            try:
                await agent_ws.send_text(json.dumps({
                    "type": "viewer_joined",
                    "viewer_id": viewer_id,
                }))
            except Exception:
                pass
    else:
        try:
            await viewer_ws.send_text(json.dumps({
                "type": "denied",
                "reason": "Host denied the connection",
            }))
        except Exception:
            pass
        state.viewer_identity.pop(viewer_id, None)


async def forward_to_peer(
    state: ConnectionState,
    sender_peer_id: Optional[str],
    sender_viewer_id: Optional[str],
    data: dict,
) -> None:
    """Forward SDP offer/answer/ICE between agent and viewer."""
    if sender_peer_id is not None:
        viewer_id = state.agent_to_viewer.get(sender_peer_id)
        ws = state.viewer_connections.get(viewer_id) if viewer_id else None
    else:
        agent_peer_id = state.viewer_to_agent.get(sender_viewer_id)
        ws = state.agent_connections.get(agent_peer_id) if agent_peer_id else None

    if ws:
        await ws.send_text(json.dumps(data))
