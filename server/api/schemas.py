from datetime import datetime
from typing import Annotated, Literal, Optional
from pydantic import BaseModel, ConfigDict, EmailStr, Field, StringConstraints, field_validator, model_validator
from machine_lifecycle import MAX_INACTIVE_AFTER_DAYS, MIN_INACTIVE_AFTER_DAYS

from update_interval import normalize_interval

# Width of machines.agent_version; longer reports are truncated, not refused.
AGENT_VERSION_MAX = 32

SUPPORTED_LANGUAGES = {"en", "ro"}
TOOLBAR_POSITIONS = {"top", "left", "bottom", "right"}


class UserRegister(BaseModel):
    email: EmailStr
    name: str
    password: str
    remember_me: bool = False


class UserLogin(BaseModel):
    email: EmailStr
    password: str
    remember_me: bool = False


class TokenResponse(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    requires_2fa: bool = False
    temp_token: Optional[str] = None


class UserOut(BaseModel):
    id: str
    email: str
    name: str
    created_at: datetime
    language: str | None = None
    toolbar_position: str | None = None
    model_config = {"from_attributes": True}


class MachineRegister(BaseModel):
    peer_id: str
    name: str = "My Machine"
    os: Optional[str] = None


class MachineOut(BaseModel):
    id: str
    peer_id: str
    name: str
    os: Optional[str]
    is_online: bool
    last_seen_at: Optional[datetime]
    created_at: datetime
    company_id: Optional[str] = None
    location_id: Optional[str] = None
    group_id: Optional[str] = None
    # Only where the caller may see the group; filled in by the route.
    group_name: Optional[str] = None
    approval_status: str = "approved"
    api_key_id: Optional[str] = None
    has_saved_password: bool = False
    auto_update: bool = True
    update_check_interval: str = "24h"
    agent_version: Optional[str] = None
    uninstalled_at: Optional[datetime] = None
    model_config = {"from_attributes": True}

    @field_validator("auto_update", mode="before")
    @classmethod
    def _default_auto_update(cls, v):
        return True if v is None else v

    @field_validator("update_check_interval", mode="before")
    @classmethod
    def _default_interval(cls, v):
        return "24h" if v is None else v


class MachineRename(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]

    @field_validator("name")
    @classmethod
    def _one_line(cls, v):
        if not v.isprintable():
            raise ValueError("The name must be one line of text")
        return v


class MachineUpdatePolicy(BaseModel):
    auto_update: Optional[bool] = None
    update_check_interval: Optional[str] = None

    @field_validator("update_check_interval")
    @classmethod
    def _check_interval(cls, v):
        return None if v is None else normalize_interval(v)


class SavedPasswordIn(BaseModel):
    password: str


class SavedPasswordOut(BaseModel):
    password: str


class TokenRedeemResponse(MachineOut):
    api_key: str


class RefreshRequest(BaseModel):
    refresh_token: str


class TOTPSetupResponse(BaseModel):
    secret: str
    qr_uri: str


class TOTPVerifyRequest(BaseModel):
    code: str


class LoginStep2Request(BaseModel):
    temp_token: str
    code: str
    remember_me: bool = False


class BrandingOverrides(BaseModel):
    """The account's own identity values; None means "use the theme's"."""
    brand_name: Optional[str] = None
    logo_data_url: Optional[str] = None
    accent_color: Optional[str] = None


class BrandingTheme(BaseModel):
    """What the active uploaded theme contributes to the identity."""
    id: str
    name: str
    brand_name: str
    accent_color: str
    # Relative to the API root, like ThemeOut.asset_base; None without a logo.
    logo_url: Optional[str] = None


class BrandingOut(BaseModel):
    """The effective identity: overrides, then the active theme, then the
    built-in theme. See routers/branding.py for the precedence."""
    brand_name: str
    # The override logo only (a data URL), as before themes existed.
    logo_data_url: Optional[str]
    accent_color: str
    # The logo to show: the override, else the active theme's logo (a URL
    # relative to the API root), else None for the built-in mark.
    logo_url: Optional[str] = None
    overrides: BrandingOverrides = BrandingOverrides()
    theme: Optional[BrandingTheme] = None


class BrandingUpdate(BaseModel):
    """None leaves a field as it is; an empty string clears the override, so
    the field follows the active theme again."""
    brand_name: Optional[str] = None
    logo_data_url: Optional[str] = None
    accent_color: Optional[str] = None


class CompanyCreate(BaseModel):
    name: str


class CompanyOut(BaseModel):
    id: str
    name: str
    created_at: datetime
    model_config = {"from_attributes": True}


class LocationCreate(BaseModel):
    name: str


class LocationOut(BaseModel):
    id: str
    name: str
    company_id: str
    created_at: datetime
    model_config = {"from_attributes": True}


class GroupCreate(BaseModel):
    name: str


class GroupOut(BaseModel):
    id: str
    name: str
    location_id: str
    created_at: datetime
    model_config = {"from_attributes": True}


class MachinePlacement(BaseModel):
    company_id: Optional[str] = None
    location_id: Optional[str] = None
    group_id: Optional[str] = None


class RegistrationTokenCreate(BaseModel):
    company_id: Optional[str] = None
    location_id: Optional[str] = None
    group_id: Optional[str] = None
    name: Optional[str] = None
    # A setup link sent to someone who may open it days later can last a week.
    valid_days: Literal[1, 7] = 1


class TokenStateOut(BaseModel):
    """What the public setup page may know about a link: whether it still
    works, the name it gives the machine, and until when. Nothing about the
    account that made it."""
    state: Literal["valid", "used", "expired", "unknown"]
    name: Optional[str] = None
    expires_at: Optional[datetime] = None


class RegistrationTokenOut(BaseModel):
    id: str
    token: str
    expires_at: datetime
    used_at: Optional[datetime]
    company_id: Optional[str]
    location_id: Optional[str]
    group_id: Optional[str]
    name: Optional[str] = None
    model_config = {"from_attributes": True}


class TokenRedeemRequest(BaseModel):
    token: str
    peer_id: str
    name: str = "My Machine"
    os: Optional[str] = None


class UserUpdate(BaseModel):
    name: Optional[str] = None
    email: Optional[EmailStr] = None
    language: Optional[str] = None
    toolbar_position: Optional[str] = None


class PasswordChange(BaseModel):
    current_password: str
    new_password: str


class ApiKeyCreate(BaseModel):
    name: str = "Default Key"
    auto_approve: bool = False


class ApiKeyOut(BaseModel):
    id: str
    key: str
    name: str
    auto_approve: bool
    is_active: bool
    created_at: datetime
    last_used_at: Optional[datetime]

    model_config = {"from_attributes": True}


class ApiKeyRevealIn(BaseModel):
    password: str


class ApiKeyRevealOut(BaseModel):
    key: str


class ApiKeyListOut(BaseModel):
    id: str
    key_preview: str   # first 10 chars of key, e.g. "pd_abc123de..."
    name: str
    auto_approve: bool
    is_active: bool
    created_at: datetime
    last_used_at: Optional[datetime]
    machine_count: int = 0

    model_config = {"from_attributes": False}


class MachineRegisterViaKey(BaseModel):
    peer_id: str
    name: str = "My Machine"
    os: Optional[str] = None
    agent_version: Optional[str] = None
    auto_update: Optional[bool] = None
    update_check_interval: Optional[str] = None
    update_policy_explicit: bool = False

    @field_validator("agent_version")
    @classmethod
    def _clip_version(cls, v):
        # The column holds 32 chars; an odd build string must not cost the
        # machine its registration.
        return None if v is None else v[:AGENT_VERSION_MAX]

    @field_validator("update_check_interval")
    @classmethod
    def _check_interval(cls, v):
        return None if v is None else normalize_interval(v)


class MachineApprovalStatus(BaseModel):
    peer_id: str
    approval_status: str  # pending | approved | denied


class LogoutRequest(BaseModel):
    refresh_token: str


class SwitchAccountIn(BaseModel):
    account_id: str


class AccountMembershipOut(BaseModel):
    account_id: str
    name: str
    role: str


class TeamMemberOut(BaseModel):
    membership_id: str
    user_id: str
    name: str
    email: str
    role: str          # "admin" | "member"
    created_at: datetime


class TeamMemberRoleUpdate(BaseModel):
    role: Literal["admin", "member"]


class InvitationCreate(BaseModel):
    # EmailStr so a typo'd address (e.g. "alice@@corp.com") is rejected at
    # creation time rather than minting an invitation nobody can ever redeem
    # -- accept-invite's email check now enforces this address by comparison
    # (see _emails_match in routers/auth.py), so an unvalidated typo here
    # fails silently at accept time with the generic "Invalid or expired
    # invitation", giving the admin no hint why.
    email: EmailStr | None = None
    role: Literal["admin", "member"] = "member"


class InvitationOut(BaseModel):
    id: str
    email: str | None
    role: str
    expires_at: datetime
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class InvitationCreatedOut(InvitationOut):
    # Shown once, at creation. Never returned by the list endpoint.
    token: str


class AcceptInviteRequest(BaseModel):
    token: str
    # Every other user-creating path (UserRegister.email above) validates
    # with EmailStr; this is the only route into the users table that used
    # to skip it.
    email: EmailStr
    # Only needed when the accepter has no account yet.
    name: str | None = None
    password: str | None = None


class GrantIn(BaseModel):
    company_id: str | None = None
    location_id: str | None = None
    group_id: str | None = None
    machine_id: str | None = None

    @model_validator(mode="after")
    def exactly_one_target(self):
        targets = [self.company_id, self.location_id, self.group_id, self.machine_id]
        if sum(t is not None for t in targets) != 1:
            raise ValueError("a grant must target exactly one of company, location, group or machine")
        return self


class GrantsIn(BaseModel):
    # Bounded so a single PUT can't force the endpoint into an unbounded
    # number of visibility-check round trips or hold the per-member row lock
    # (see set_grants in routers/team.py) for an unbounded stretch. 500 is
    # far above any real admin's use of the UI.
    grants: list[GrantIn] = Field(max_length=500)


class GrantOut(BaseModel):
    id: str
    company_id: str | None
    location_id: str | None
    group_id: str | None
    machine_id: str | None
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class AccountSettingsOut(BaseModel):
    inactive_after_days: int


class AccountSettingsUpdate(BaseModel):
    inactive_after_days: int = Field(ge=MIN_INACTIVE_AFTER_DAYS, le=MAX_INACTIVE_AFTER_DAYS)


class MachineCleanupIn(BaseModel):
    category: Literal["inactive", "uninstalled"]
    ids: list[str] = Field(max_length=5000)


class MachineCleanupOut(BaseModel):
    deleted: list[str]


class ThemeOut(BaseModel):
    id: str
    theme_key: str
    name: str
    version: str
    author_name: str
    schema_version: int
    surface_version: int
    validated_surface: int
    checksum: str
    total_bytes: int
    archive_bytes: int
    is_active: bool
    created_by_id: Optional[str]
    created_at: datetime
    updated_at: datetime
    # The manifest as validated (description, previews, brand, targets...).
    manifest: dict
    # Where this theme's assets are served, relative to the API root:
    # append an archive path such as "images/logo.svg".
    asset_base: str
    # Plain colour values read from the theme's tokens.css, per scheme, for
    # drawing a swatch when the theme ships no preview images.
    swatch: dict[str, dict[str, str]]
    # Set when re-validation after a theme surface change rejected the theme;
    # it is then inactive and cannot be activated. Issues as in an upload's 422.
    invalid_at: Optional[datetime] = None
    invalid_issues: Optional[list[dict]] = None


class ThemeUploadOut(BaseModel):
    theme: ThemeOut
    # Archive entries that were not part of the theme and were not written.
    ignored: list[str]
    # True when an existing theme with the same manifest id was replaced.
    replaced: bool


class ThemeUsage(BaseModel):
    count: int
    bytes: int


class ThemeLimits(BaseModel):
    max_themes: int
    max_bytes: int
    max_archive_bytes: int


class BuiltinThemeOut(BaseModel):
    """The theme that ships with the server; active when no uploaded one is."""
    theme_key: str
    name: str
    version: str
    author_name: str
    description: str
    swatch: dict[str, dict[str, str]]
    is_active: bool


class ThemeListOut(BaseModel):
    themes: list[ThemeOut]
    builtin: BuiltinThemeOut
    usage: ThemeUsage
    limits: ThemeLimits
    # The theme surface this server provides.
    surface: int
