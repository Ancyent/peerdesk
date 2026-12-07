"""Connect tickets (team access Stage 3).

`POST /connect-tickets` is the one place that decides whether the caller may
reach a machine. The answer travels to signaling as a short-lived signed
ticket (connect_ticket.py), because signaling has no database.

`GET /internal/peers/{peer_id}` answers the signaling server, and only it, one
question: is this peer id an enrolled machine? An enrolled machine belongs to
an account whose grants govern it, so with REQUIRE_CONNECT_TICKET on a join
without a ticket is refused; a standalone host (no account, e.g. the desktop
app hosting without an API key) has no grants to enforce and stays reachable
with its password alone.
"""
import hmac
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

import access
import connect_ticket
from deps import get_current_membership, get_db
from models import Membership

router = APIRouter(tags=["connect"])


class ConnectTicketIn(BaseModel):
    peer_id: str = Field(min_length=1, max_length=64)


class ConnectTicketOut(BaseModel):
    ticket: str
    peer_id: str
    expires_at: datetime
    expires_in: int


class PeerLookupOut(BaseModel):
    managed: bool


class ConnectPolicyOut(BaseModel):
    enforced: bool


@router.get("/connect-tickets/policy", response_model=ConnectPolicyOut)
async def connect_policy(membership: Membership = Depends(get_current_membership)):
    """Whether grants are enforced at connect, so the access editor can say
    what a grant actually does. The switch lives on signaling; compose passes
    the same REQUIRE_CONNECT_TICKET to the API for this answer alone."""
    return ConnectPolicyOut(enforced=connect_ticket.enforcement_announced())


@router.post("/connect-tickets", response_model=ConnectTicketOut)
async def create_connect_ticket(
    body: ConnectTicketIn,
    membership: Membership = Depends(get_current_membership),
    db: AsyncSession = Depends(get_db),
):
    secret = connect_ticket.ticket_secret()
    if not secret:
        # Clients treat any failure as "connect without a ticket", which works
        # for as long as signaling does not require one.
        raise HTTPException(503, "Connect tickets are not configured on this server")

    peer_id = body.peer_id.strip()
    machine = await access.machine_for_connect(db, membership, peer_id)
    if machine is None:
        # Same answer for "no such machine", "another account's machine" and
        # "a machine you hold no grant on": existence itself is private.
        raise HTTPException(404, "Machine not found")

    ticket, exp = connect_ticket.mint(
        user_id=membership.user_id,
        account_id=membership.account_id,
        machine_id=machine.id,
        peer_id=machine.peer_id,
        secret=secret,
    )
    return ConnectTicketOut(
        ticket=ticket,
        peer_id=machine.peer_id,
        expires_at=datetime.fromtimestamp(exp, tz=timezone.utc),
        expires_in=connect_ticket.TICKET_TTL_SECONDS,
    )


@router.get("/internal/peers/{peer_id}", response_model=PeerLookupOut)
async def lookup_peer(
    peer_id: str,
    x_internal_key: str = Header("", alias="X-Internal-Key"),
    db: AsyncSession = Depends(get_db),
):
    secret = connect_ticket.ticket_secret()
    if not secret:
        raise HTTPException(404, "Not found")
    expected = connect_ticket.peer_lookup_key(secret)
    # Compared as bytes: a non-ASCII header must be a plain 404, not a 500.
    if not x_internal_key or not hmac.compare_digest(
        x_internal_key.encode("utf-8"), expected.encode("utf-8")
    ):
        # 404 rather than 401/403: the route is not for anyone but signaling,
        # and nothing about it should be discoverable from outside.
        raise HTTPException(404, "Not found")
    return PeerLookupOut(managed=await access.peer_is_enrolled(db, peer_id))
