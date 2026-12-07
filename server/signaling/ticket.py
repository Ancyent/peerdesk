"""Connect tickets: enforcing team-access grants at connect time.

The API decides whether a user may reach a machine and signs the answer
(server/api/connect_ticket.py; this file must stay byte-compatible with it,
and both test suites pin the same vector). Signaling still has no database:
it checks the signature, the expiry, that the ticket names the peer being
joined, and that it has not been used before.

Which joins need a ticket
-------------------------
Only joins to an ENROLLED machine, i.e. one that belongs to an account and so
has grants to enforce. A standalone host (the desktop or Android app hosting
without an API key) belongs to no account; nobody can mint a ticket for it,
and its password remains the only gate, exactly as before. Signaling cannot
tell the two apart on its own, so for a join that arrives WITHOUT a ticket it
asks the API (`GET /internal/peers/{peer_id}`). A join that carries a valid
ticket needs no lookup at all.

The switch
----------
REQUIRE_CONNECT_TICKET off (the default): every join is admitted as before and
the decision that WOULD have been taken is logged, so an operator can see who
would be locked out before turning it on. On: a join to an enrolled machine
without a valid ticket is refused, and so is a ticketless join whose target
cannot be classified because the API did not answer (fail closed: a viewer
that could get a ticket needed the API anyway).

The check runs only after the machine password has been verified, so refusals
never tell someone without the password whether a peer id is enrolled.
"""
import base64
import datetime
import hashlib
import hmac
import json
import os
import time
from dataclasses import dataclass, field
from typing import Any, Callable, Optional
from urllib.parse import quote

import httpx

TICKET_VERSION = "v1"
_PEER_LOOKUP_LABEL = b"peerdesk-peer-lookup-v1"

# Same budget, and the same reasoning, as identity.RESOLVE_TIMEOUT: httpx times
# the four phases separately, so they must sum to the bound we mean (3s).
LOOKUP_TIMEOUT = httpx.Timeout(connect=1.0, read=1.0, write=0.5, pool=0.5)

# Refusal codes sent to the viewer.
CODE_REQUIRED = "ticket_required"
CODE_INVALID = "ticket_invalid"
CODE_CHECK_FAILED = "ticket_check_failed"


def _truthy(value: Optional[str]) -> bool:
    return (value or "").strip().lower() in ("1", "true", "yes", "on")


def ticket_required() -> bool:
    return _truthy(os.environ.get("REQUIRE_CONNECT_TICKET"))


def ticket_secret() -> str:
    return os.environ.get("CONNECT_TICKET_SECRET", "").strip()


def api_url() -> str:
    return os.environ.get("API_URL", "http://api:8000")


def check_configuration() -> None:
    """Refuse to start when enforcement is on but nothing could ever verify a
    ticket: every join to an enrolled machine would be refused, and the
    reason would only show up as a stream of identical refusals."""
    if ticket_required() and not ticket_secret():
        raise RuntimeError(
            "REQUIRE_CONNECT_TICKET is on but CONNECT_TICKET_SECRET is empty; "
            "set the same secret on the api and signaling services"
        )


def _b64url_decode(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


@dataclass
class Verified:
    ok: bool
    reason: str
    claims: dict = field(default_factory=dict)


def verify(ticket: str, peer_id: str, secret: str, now: Optional[float] = None) -> Verified:
    """Signature, expiry and peer binding. Never raises."""
    if not secret:
        return Verified(False, "not_configured")
    try:
        version, payload, sig = ticket.split(".")
    except (AttributeError, ValueError):
        return Verified(False, "malformed")
    if version != TICKET_VERSION:
        return Verified(False, "malformed")
    expected = hmac.new(
        secret.encode("utf-8"), f"{version}.{payload}".encode("ascii", "replace"), hashlib.sha256
    ).digest()
    try:
        given = _b64url_decode(sig)
    except Exception:
        return Verified(False, "malformed")
    if not hmac.compare_digest(expected, given):
        return Verified(False, "bad_signature")
    try:
        claims = json.loads(_b64url_decode(payload))
        exp = int(claims["exp"])
        pid = str(claims["pid"])
    except Exception:
        return Verified(False, "malformed")
    if (time.time() if now is None else now) > exp:
        return Verified(False, "expired", claims)
    # Bytes, so a non-ASCII peer id is a mismatch rather than a TypeError.
    if not hmac.compare_digest(pid.encode("utf-8"), str(peer_id).encode("utf-8")):
        # A ticket for one machine never opens another -- in particular, a
        # ticket minted in account A cannot reach a machine in account B.
        return Verified(False, "wrong_peer", claims)
    return Verified(True, "valid", claims)


def peer_lookup_key(secret: str) -> str:
    return hmac.new(secret.encode("utf-8"), _PEER_LOOKUP_LABEL, hashlib.sha256).hexdigest()


async def peer_is_enrolled(peer_id: str, secret: str) -> Optional[bool]:
    """True/False from the API; None when it cannot be established."""
    if not secret:
        return None
    try:
        async with httpx.AsyncClient(timeout=LOOKUP_TIMEOUT) as client:
            response = await client.get(
                # Quoted: a peer id is whatever an agent registered with,
                # and must not be able to steer this request elsewhere.
                f"{api_url()}/internal/peers/{quote(str(peer_id), safe='')}",
                headers={"X-Internal-Key": peer_lookup_key(secret)},
            )
        if response.status_code != 200:
            return None
        managed = response.json().get("managed")
        return managed if isinstance(managed, bool) else None
    except Exception:
        return None


async def _consume(redis, claims: dict) -> bool:
    """Marks the ticket used. False when it already was (a replay)."""
    jti = str(claims.get("jti", ""))
    if not jti:
        return False
    ttl = max(int(claims.get("exp", 0)) - int(time.time()), 1) + 5
    try:
        return bool(await redis.set(f"connect_ticket:{jti}", "1", nx=True, ex=ttl))
    except Exception:
        # Redis trouble must not turn a genuine ticket into a refusal; the
        # 60-second lifetime and the peer binding still bound a replay.
        return True


def _log(**fields: Any) -> None:
    print(json.dumps({
        "event": "connect_ticket",
        "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
        **fields,
    }), flush=True)


@dataclass
class Decision:
    admit: bool
    code: Optional[str] = None   # the error code to send when not admitted
    ticket: str = "missing"      # missing | valid | invalid:<reason>
    managed: Optional[bool] = None
    claims: dict = field(default_factory=dict)


async def gate(
    redis,
    peer_id: str,
    ticket: Optional[str],
    viewer_ip: str = "unknown",
    *,
    log: Callable[..., None] = _log,
    lookup: Optional[Callable[[str, str], Any]] = None,
) -> Decision:
    """Whether a viewer that has already proven the machine password may join."""
    required = ticket_required()
    secret = ticket_secret()
    lookup = lookup or peer_is_enrolled

    if ticket:
        result = verify(ticket, peer_id, secret)
        if result.ok and not await _consume(redis, result.claims):
            result = Verified(False, "replayed", result.claims)
        if result.ok:
            decision = Decision(True, ticket="valid", managed=True, claims=result.claims)
        else:
            decision = Decision(
                admit=not required,
                code=None if not required else CODE_INVALID,
                ticket=f"invalid:{result.reason}",
                claims=result.claims,
            )
    else:
        managed = await lookup(peer_id, secret)
        if managed is False:
            decision = Decision(True, managed=False)
        elif not required:
            decision = Decision(True, managed=managed)
        else:
            decision = Decision(
                False,
                code=CODE_REQUIRED if managed else CODE_CHECK_FAILED,
                managed=managed,
            )

    # What enforcement would have done, logged in both modes: with the switch
    # off this is the line an operator reads to see who would be locked out.
    would_refuse = not (decision.ticket == "valid" or decision.managed is False)
    log(
        peer_id=peer_id,
        viewer_ip=viewer_ip,
        enforced=required,
        outcome="admitted" if decision.admit else "refused",
        ticket=decision.ticket,
        managed=decision.managed,
        would_refuse=would_refuse,
        user=decision.claims.get("sub"),
        account=decision.claims.get("acc"),
    )
    return decision
