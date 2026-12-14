import uuid
import secrets
import string
from datetime import datetime, timezone
from sqlalchemy import (
    BigInteger, Boolean, CheckConstraint, DateTime, ForeignKey, Index, Integer, String, Text,
    UniqueConstraint, text, false,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship
from database import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    email: Mapped[str] = mapped_column(String, unique=True, nullable=False, index=True)
    name: Mapped[str] = mapped_column(String, nullable=False)
    password_hash: Mapped[str] = mapped_column(String, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    totp_secret: Mapped[str | None] = mapped_column(String, nullable=True)
    totp_enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    language: Mapped[str | None] = mapped_column(String(8), nullable=True)
    # Where the in-session viewer toolbar sits (top/left/bottom/right). NULL
    # means never chosen; each viewer then keeps its own default.
    toolbar_position: Mapped[str | None] = mapped_column(String(8), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    def __init__(self, **kwargs):
        if "id" not in kwargs:
            kwargs["id"] = str(uuid.uuid4())
        if "is_active" not in kwargs:
            kwargs["is_active"] = True
        if "totp_secret" not in kwargs:
            kwargs["totp_secret"] = None
        if "totp_enabled" not in kwargs:
            kwargs["totp_enabled"] = False
        if "language" not in kwargs:
            kwargs["language"] = None
        if "toolbar_position" not in kwargs:
            kwargs["toolbar_position"] = None
        if "created_at" not in kwargs:
            kwargs["created_at"] = utcnow()
        super().__init__(**kwargs)


class Account(Base):
    __tablename__ = "accounts"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    # Days offline before a machine shows under Inactive; NULL = default (30).
    inactive_after_days: Mapped[int | None] = mapped_column(Integer, nullable=True)

    def __init__(self, **kwargs):
        if "id" not in kwargs:
            kwargs["id"] = str(uuid.uuid4())
        if "created_at" not in kwargs:
            kwargs["created_at"] = utcnow()
        super().__init__(**kwargs)


class Membership(Base):
    """Links a user to an account with a role. A user may hold memberships in
    many accounts, with a different role in each."""

    __tablename__ = "memberships"
    __table_args__ = (UniqueConstraint("user_id", "account_id", name="uq_membership_user_account"),)

    id: Mapped[str] = mapped_column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id: Mapped[str] = mapped_column(String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    account_id: Mapped[str] = mapped_column(String, ForeignKey("accounts.id", ondelete="CASCADE"), nullable=False, index=True)
    role: Mapped[str] = mapped_column(String(10), nullable=False, default="member")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    def __init__(self, **kwargs):
        if "id" not in kwargs:
            kwargs["id"] = str(uuid.uuid4())
        if "role" not in kwargs:
            kwargs["role"] = "member"
        if "created_at" not in kwargs:
            kwargs["created_at"] = utcnow()
        super().__init__(**kwargs)


class Machine(Base):
    __tablename__ = "machines"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    peer_id: Mapped[str] = mapped_column(String(9), unique=True, nullable=False, index=True)
    name: Mapped[str] = mapped_column(String, nullable=False, default="My Machine")
    # Somebody chose the name: the hostname an agent sends leaves it alone.
    name_given: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    os: Mapped[str | None] = mapped_column(String, nullable=True)
    account_id: Mapped[str] = mapped_column(String, ForeignKey("accounts.id", ondelete="CASCADE"), nullable=False, index=True)
    # Audit only — who enrolled this machine. Never consulted for authorization.
    created_by_id: Mapped[str | None] = mapped_column(String, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    is_online: Mapped[bool] = mapped_column(Boolean, default=False)
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    company_id: Mapped[str | None] = mapped_column(String, ForeignKey("companies.id", ondelete="SET NULL"), nullable=True)
    location_id: Mapped[str | None] = mapped_column(String, ForeignKey("locations.id", ondelete="SET NULL"), nullable=True)
    group_id: Mapped[str | None] = mapped_column(String, ForeignKey("groups.id", ondelete="SET NULL"), nullable=True)
    approval_status: Mapped[str] = mapped_column(String(10), default="approved")
    api_key_id: Mapped[str | None] = mapped_column(
        String, ForeignKey("api_keys.id", ondelete="SET NULL"), nullable=True
    )

    # NULL policy = default (on / 24h), resolved when read.
    auto_update: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    update_check_interval: Mapped[str | None] = mapped_column(String(8), nullable=True)
    agent_version: Mapped[str | None] = mapped_column(String(32), nullable=True)
    # Set when the agent reports `--uninstall-service`; cleared when it comes back.
    uninstalled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    api_key_rel: Mapped["ApiKey | None"] = relationship("ApiKey", back_populates="machines")

    def __init__(self, **kwargs):
        if "id" not in kwargs:
            kwargs["id"] = str(uuid.uuid4())
        if "name" not in kwargs:
            kwargs["name"] = "My Machine"
        if "is_online" not in kwargs:
            kwargs["is_online"] = False
        if "created_at" not in kwargs:
            kwargs["created_at"] = utcnow()
        if "company_id" not in kwargs:
            kwargs["company_id"] = None
        if "location_id" not in kwargs:
            kwargs["location_id"] = None
        if "group_id" not in kwargs:
            kwargs["group_id"] = None
        if "approval_status" not in kwargs:
            kwargs["approval_status"] = "approved"
        if "api_key_id" not in kwargs:
            kwargs["api_key_id"] = None
        super().__init__(**kwargs)


class Session(Base):
    __tablename__ = "sessions"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    host_peer_id: Mapped[str] = mapped_column(String(9), nullable=False, index=True)
    viewer_user_id: Mapped[str | None] = mapped_column(
        String, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    connection_type: Mapped[str] = mapped_column(String(10), default="p2p")  # p2p | relay
    bytes_transferred: Mapped[int] = mapped_column(default=0)

    def __init__(self, **kwargs):
        if "id" not in kwargs:
            kwargs["id"] = str(uuid.uuid4())
        if "connection_type" not in kwargs:
            kwargs["connection_type"] = "p2p"
        if "bytes_transferred" not in kwargs:
            kwargs["bytes_transferred"] = 0
        if "started_at" not in kwargs:
            kwargs["started_at"] = utcnow()
        super().__init__(**kwargs)


class AuthSession(Base):
    __tablename__ = "auth_sessions"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id: Mapped[str] = mapped_column(String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    token_hash: Mapped[str] = mapped_column(String, nullable=False, index=True)
    remember_me: Mapped[bool] = mapped_column(Boolean, default=False)
    # The active account at the time of the last login or switch-account, so a
    # refresh can keep it instead of falling back to the oldest membership.
    # Nullable: sessions created before this column existed have none, and
    # /auth/refresh treats NULL as "fall back", not as an error.
    account_id: Mapped[str | None] = mapped_column(
        String, ForeignKey("accounts.id", ondelete="SET NULL"), nullable=True, index=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    last_used_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    revoked: Mapped[bool] = mapped_column(Boolean, default=False)

    def __init__(self, **kwargs):
        if "id" not in kwargs:
            kwargs["id"] = str(uuid.uuid4())
        if "remember_me" not in kwargs:
            kwargs["remember_me"] = False
        if "account_id" not in kwargs:
            kwargs["account_id"] = None
        now = utcnow()
        if "created_at" not in kwargs:
            kwargs["created_at"] = now
        if "last_used_at" not in kwargs:
            kwargs["last_used_at"] = kwargs["created_at"]
        if "revoked" not in kwargs:
            kwargs["revoked"] = False
        super().__init__(**kwargs)


class Branding(Base):
    __tablename__ = "branding"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    account_id: Mapped[str] = mapped_column(String, ForeignKey("accounts.id", ondelete="CASCADE"), nullable=False, unique=True, index=True)
    # The per-account override layer over the active theme (or the built-in
    # one). NULL means "not overridden": the value comes from the active
    # theme's manifest, else from the built-in theme. See routers/branding.py
    # for the precedence.
    brand_name: Mapped[str | None] = mapped_column(String(100), nullable=True)
    logo_data_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    accent_color: Mapped[str | None] = mapped_column(String(7), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        if self.updated_at is None:
            self.updated_at = utcnow()


class Company(Base):
    __tablename__ = "companies"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    account_id: Mapped[str] = mapped_column(String, ForeignKey("accounts.id", ondelete="CASCADE"), nullable=False, index=True)
    # Audit only — who created this company. Never consulted for authorization.
    created_by_id: Mapped[str | None] = mapped_column(String, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    locations: Mapped[list["Location"]] = relationship("Location", back_populates="company", cascade="all, delete-orphan")

    def __init__(self, **kwargs):
        if "id" not in kwargs:
            kwargs["id"] = str(uuid.uuid4())
        if "created_at" not in kwargs:
            kwargs["created_at"] = utcnow()
        super().__init__(**kwargs)


class Location(Base):
    __tablename__ = "locations"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    company_id: Mapped[str] = mapped_column(String, ForeignKey("companies.id", ondelete="CASCADE"), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    company: Mapped["Company"] = relationship("Company", back_populates="locations")
    groups: Mapped[list["Group"]] = relationship("Group", back_populates="location", cascade="all, delete-orphan")

    def __init__(self, **kwargs):
        if "id" not in kwargs:
            kwargs["id"] = str(uuid.uuid4())
        if "created_at" not in kwargs:
            kwargs["created_at"] = utcnow()
        super().__init__(**kwargs)


class Group(Base):
    __tablename__ = "groups"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    location_id: Mapped[str] = mapped_column(String, ForeignKey("locations.id", ondelete="CASCADE"), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    location: Mapped["Location"] = relationship("Location", back_populates="groups")

    def __init__(self, **kwargs):
        if "id" not in kwargs:
            kwargs["id"] = str(uuid.uuid4())
        if "created_at" not in kwargs:
            kwargs["created_at"] = utcnow()
        super().__init__(**kwargs)


def _gen_token() -> str:
    chars = string.ascii_uppercase + string.digits
    return (''.join(secrets.choice(chars) for _ in range(4)) + '-' +
            ''.join(secrets.choice(chars) for _ in range(4)))


class RegistrationToken(Base):
    __tablename__ = "registration_tokens"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    account_id: Mapped[str] = mapped_column(String, ForeignKey("accounts.id", ondelete="CASCADE"), nullable=False, index=True)
    token: Mapped[str] = mapped_column(String(9), unique=True, nullable=False, default=_gen_token)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    name: Mapped[str | None] = mapped_column(String, nullable=True)
    created_by: Mapped[str] = mapped_column(String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    company_id: Mapped[str | None] = mapped_column(String, ForeignKey("companies.id", ondelete="SET NULL"), nullable=True)
    location_id: Mapped[str | None] = mapped_column(String, ForeignKey("locations.id", ondelete="SET NULL"), nullable=True)
    group_id: Mapped[str | None] = mapped_column(String, ForeignKey("groups.id", ondelete="SET NULL"), nullable=True)

    def __init__(self, **kwargs):
        if "id" not in kwargs:
            kwargs["id"] = str(uuid.uuid4())
        if "token" not in kwargs:
            kwargs["token"] = _gen_token()
        if "used_at" not in kwargs:
            kwargs["used_at"] = None
        super().__init__(**kwargs)


def _gen_api_key() -> str:
    return "pd_" + secrets.token_hex(16)


class ApiKey(Base):
    __tablename__ = "api_keys"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    account_id: Mapped[str] = mapped_column(String, ForeignKey("accounts.id", ondelete="CASCADE"), nullable=False, index=True)
    key: Mapped[str] = mapped_column(String(40), unique=True, nullable=False, default=_gen_api_key)
    name: Mapped[str] = mapped_column(String(200), nullable=False, default="Default Key")
    created_by: Mapped[str] = mapped_column(String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    auto_approve: Mapped[bool] = mapped_column(Boolean, default=False)

    machines: Mapped[list["Machine"]] = relationship("Machine", back_populates="api_key_rel")

    def __init__(self, **kwargs):
        if "id" not in kwargs:
            kwargs["id"] = str(uuid.uuid4())
        if "key" not in kwargs:
            kwargs["key"] = _gen_api_key()
        if "is_active" not in kwargs:
            kwargs["is_active"] = True
        if "auto_approve" not in kwargs:
            kwargs["auto_approve"] = False
        if "created_at" not in kwargs:
            kwargs["created_at"] = utcnow()
        super().__init__(**kwargs)


class AccessGrant(Base):
    """One grant of access, anchored to a membership so it belongs by
    construction to a single (person, account) pair — a grant cannot leak
    across accounts, and that is a property of the schema rather than an
    invariant application code has to maintain.

    Exactly one target column is set. A grant with two targets has no defined
    meaning, so the CHECK makes it impossible rather than merely unlikely.
    """

    __tablename__ = "access_grants"
    __table_args__ = (
        CheckConstraint(
            "(CASE WHEN company_id  IS NULL THEN 0 ELSE 1 END + "
            " CASE WHEN location_id IS NULL THEN 0 ELSE 1 END + "
            " CASE WHEN group_id    IS NULL THEN 0 ELSE 1 END + "
            " CASE WHEN machine_id  IS NULL THEN 0 ELSE 1 END) = 1",
            name="ck_access_grant_exactly_one_target",
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    membership_id: Mapped[str] = mapped_column(
        String, ForeignKey("memberships.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # Audit only — who granted this.
    created_by_id: Mapped[str | None] = mapped_column(
        String, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    company_id: Mapped[str | None] = mapped_column(String, ForeignKey("companies.id", ondelete="CASCADE"), nullable=True)
    location_id: Mapped[str | None] = mapped_column(String, ForeignKey("locations.id", ondelete="CASCADE"), nullable=True)
    group_id: Mapped[str | None] = mapped_column(String, ForeignKey("groups.id", ondelete="CASCADE"), nullable=True)
    machine_id: Mapped[str | None] = mapped_column(String, ForeignKey("machines.id", ondelete="CASCADE"), nullable=True)

    def __init__(self, **kwargs):
        if "id" not in kwargs:
            kwargs["id"] = str(uuid.uuid4())
        for target in ("company_id", "location_id", "group_id", "machine_id"):
            kwargs.setdefault(target, None)
        if "created_at" not in kwargs:
            kwargs["created_at"] = utcnow()
        super().__init__(**kwargs)


class SavedConnectPassword(Base):
    """One person's stored connect password for one machine.

    Per (membership, machine) rather than per machine so that revoking someone's
    grant can delete their credential. The encryption key is still the server's,
    not per-user -- this buys meaningful revocation, not confidentiality from
    the operator.
    """

    __tablename__ = "saved_connect_passwords"
    __table_args__ = (
        UniqueConstraint("membership_id", "machine_id", name="uq_saved_password_membership_machine"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    membership_id: Mapped[str] = mapped_column(
        String, ForeignKey("memberships.id", ondelete="CASCADE"), nullable=False, index=True
    )
    machine_id: Mapped[str] = mapped_column(
        String, ForeignKey("machines.id", ondelete="CASCADE"), nullable=False, index=True
    )
    password_enc: Mapped[str] = mapped_column(String, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    def __init__(self, **kwargs):
        if "id" not in kwargs:
            kwargs["id"] = str(uuid.uuid4())
        if "updated_at" not in kwargs:
            kwargs["updated_at"] = utcnow()
        super().__init__(**kwargs)


class Invitation(Base):
    """A single-use invitation into an account.

    Only the SHA-256 of the token is stored: the plaintext is shown once, at
    creation, and cannot be recovered afterwards. There is no email
    infrastructure in this project, and adding SMTP is a real operational
    dependency for a self-hosted product, so the link is handed over out of band.
    """

    __tablename__ = "invitations"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    account_id: Mapped[str] = mapped_column(
        String, ForeignKey("accounts.id", ondelete="CASCADE"), nullable=False, index=True
    )
    token_hash: Mapped[str] = mapped_column(String, nullable=False, unique=True, index=True)
    email: Mapped[str | None] = mapped_column(String, nullable=True)
    role: Mapped[str] = mapped_column(String(10), nullable=False, default="member")
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    accepted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by_id: Mapped[str | None] = mapped_column(
        String, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    def __init__(self, **kwargs):
        if "id" not in kwargs:
            kwargs["id"] = str(uuid.uuid4())
        if "role" not in kwargs:
            kwargs["role"] = "member"
        if "accepted_at" not in kwargs:
            kwargs["accepted_at"] = None
        if "created_at" not in kwargs:
            kwargs["created_at"] = utcnow()
        super().__init__(**kwargs)


class Theme(Base):
    """An uploaded theme package, installed for one account.

    The files live on the theme volume under <account_id>/<storage_key>/; this
    row is what makes them a theme. storage_key changes on every upload, so a
    re-upload of the same theme_key flips this row to a fresh directory rather
    than overwriting files a reader may be fetching.

    surface_version is what the manifest declared; validated_surface is the
    surface this server provided when it validated the archive. They differ for
    a theme written against an older surface, and validated_surface is what
    tells a later surface bump which installed themes predate it.
    """

    __tablename__ = "themes"
    __table_args__ = (
        UniqueConstraint("account_id", "theme_key", name="uq_themes_account_theme_key"),
        # At most one active theme per account, held by the database rather
        # than by the order two concurrent requests happen to commit in.
        Index(
            "uq_themes_one_active_per_account", "account_id", unique=True,
            postgresql_where=text("is_active"), sqlite_where=text("is_active"),
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    account_id: Mapped[str] = mapped_column(
        String, ForeignKey("accounts.id", ondelete="CASCADE"), nullable=False, index=True
    )
    theme_key: Mapped[str] = mapped_column(String(64), nullable=False)
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    version: Mapped[str] = mapped_column(String(40), nullable=False)
    author_name: Mapped[str] = mapped_column(String(80), nullable=False)
    schema_version: Mapped[int] = mapped_column(Integer, nullable=False)
    surface_version: Mapped[int] = mapped_column(Integer, nullable=False)
    validated_surface: Mapped[int] = mapped_column(Integer, nullable=False)
    checksum: Mapped[str] = mapped_column(String(64), nullable=False)
    storage_key: Mapped[str] = mapped_column(String(32), nullable=False)
    # path -> {"size", "content_type", "sha256"}: the only paths ever served.
    files_json: Mapped[str] = mapped_column(Text, nullable=False)
    manifest_json: Mapped[str] = mapped_column(Text, nullable=False)
    total_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    archive_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_by_id: Mapped[str | None] = mapped_column(
        String, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    # Set when the theme failed validation again after the server's theme
    # surface changed (theme_maintenance.revalidate_installed_themes). A
    # flagged theme is never active and cannot be activated until a fixed
    # version is uploaded; the issues say why, in the upload's own format.
    invalid_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    invalid_issues_json: Mapped[str | None] = mapped_column(Text, nullable=True)

    def __init__(self, **kwargs):
        if "id" not in kwargs:
            kwargs["id"] = str(uuid.uuid4())
        if "is_active" not in kwargs:
            kwargs["is_active"] = False
        now = utcnow()
        kwargs.setdefault("created_at", now)
        kwargs.setdefault("updated_at", now)
        super().__init__(**kwargs)
