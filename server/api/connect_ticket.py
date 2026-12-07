"""Signed connect tickets: proof, for the signaling server, that the API let
this user reach this machine a moment ago.

Signaling has no database, and that is deliberate, so it cannot ask "may this
user connect to that machine?". Instead the API answers the question once, at
`POST /connect-tickets`, and signs the answer. Signaling checks only the
signature, the expiry and that the ticket names the peer being joined (see
server/signaling/ticket.py, which must stay byte-compatible with this file:
both test suites pin the same vector).

Format: ``v1.<payload>.<signature>``, where ``payload`` is the base64url (no
padding) of a compact, key-sorted JSON object and ``signature`` is the
base64url HMAC-SHA256 of ``v1.<payload>`` under CONNECT_TICKET_SECRET.

Claims:
  sub  user id                  -- who asked
  acc  account id               -- in which account access was decided
  mid  machine id               -- the API's id for the target
  pid  peer id                  -- what signaling binds the ticket to
  iat  issued at (unix seconds)
  exp  expiry (unix seconds), iat + TICKET_TTL_SECONDS
  jti  random id, so signaling can refuse a replay

The secret is separate from JWT_SECRET on purpose: signaling must hold this
one, and a compromise there must not become the ability to mint access tokens.
"""
import base64
import hashlib
import hmac
import json
import os
import secrets
import time

TICKET_VERSION = "v1"
TICKET_TTL_SECONDS = 60

# The signaling server asks the API whether a peer id belongs to an enrolled
# machine. That internal call authenticates with a key derived from the ticket
# secret rather than with the secret itself, so the value sent over the wire
# can never be used to sign a ticket.
_PEER_LOOKUP_LABEL = b"peerdesk-peer-lookup-v1"


def ticket_secret() -> str:
    """The shared secret, read at call time so tests and a restarted process
    see the current environment. Empty means tickets are not configured."""
    return os.getenv("CONNECT_TICKET_SECRET", "").strip()


def enforcement_announced() -> bool:
    """What the API tells the UI about REQUIRE_CONNECT_TICKET. Signaling is
    what actually enforces; this only mirrors the same env var, and claims
    enforcement only when tickets can be minted at all."""
    flag = os.getenv("REQUIRE_CONNECT_TICKET", "").strip().lower() in ("1", "true", "yes", "on")
    return flag and bool(ticket_secret())


def _b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def sign(claims: dict, secret: str) -> str:
    payload = _b64url(
        json.dumps(claims, sort_keys=True, separators=(",", ":")).encode("utf-8")
    )
    signing_input = f"{TICKET_VERSION}.{payload}"
    sig = hmac.new(secret.encode("utf-8"), signing_input.encode("ascii"), hashlib.sha256).digest()
    return f"{signing_input}.{_b64url(sig)}"


def mint(
    *,
    user_id: str,
    account_id: str,
    machine_id: str,
    peer_id: str,
    secret: str,
    now: int | None = None,
) -> tuple[str, int]:
    """A fresh ticket and its expiry (unix seconds)."""
    iat = int(time.time()) if now is None else int(now)
    exp = iat + TICKET_TTL_SECONDS
    claims = {
        "sub": user_id,
        "acc": account_id,
        "mid": machine_id,
        "pid": peer_id,
        "iat": iat,
        "exp": exp,
        "jti": secrets.token_urlsafe(12),
    }
    return sign(claims, secret), exp


def peer_lookup_key(secret: str) -> str:
    return hmac.new(secret.encode("utf-8"), _PEER_LOOKUP_LABEL, hashlib.sha256).hexdigest()
