import { getConfig } from '../config';
import { createRefresher, sameIdentity, getTokens, setTokens as storeSetTokens, clear as clearStore, getStorageKind } from '@pd/auth';
import i18n from '../i18n';

export { storeSetTokens as setTokens };

export class ApiError extends Error {
  status: number;
  /** The response's `detail`, as the server sent it. Structured for some
   *  endpoints (a rejected theme carries `{ code, issues }`). */
  detail?: unknown;
  constructor(status: number, message: string, detail?: unknown) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

/** The message to show for an error `detail` of any shape the API uses. */
export function detailMessage(detail: unknown): string {
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail)) {
    return detail.map((e: { loc?: string[]; msg?: string }) => e.msg ?? JSON.stringify(e)).join('; ');
  }
  if (detail && typeof detail === 'object' && typeof (detail as { message?: unknown }).message === 'string') {
    return (detail as { message: string }).message;
  }
  return 'Request failed';
}

let onAuthFailure: (() => void) | null = null;
export function setOnAuthFailure(cb: () => void) { onAuthFailure = cb; }
let onRefreshed: (() => void) | null = null;
/** Called when a request renewed the stored tokens on its way. */
export function setOnRefreshed(cb: () => void) { onRefreshed = cb; }

/** A renewal left hanging would hold up every request waiting for it. */
const REFRESH_TIMEOUT_MS = 10_000;

export const refreshAccessToken = createRefresher({
  getTokens,
  // The stored preference, not a hard `true` — passing `true` unconditionally
  // would move a non-remembered session's tokens from sessionStorage into
  // localStorage on every refresh.
  setTokens: (t) => storeSetTokens(t, getStorageKind() === 'local'),
  clearTokens: clearStore,
  // Only a refusal by the server ends the session here. A network error (a
  // laptop waking before Wi-Fi is back) must not wipe it: the keeper swallows
  // refresh failures on purpose, and the request() interceptor below still
  // clears on any failure it cannot recover from.
  shouldClear: (e) => e instanceof ApiError && (e.status === 401 || e.status === 403),
  post: async (refreshToken) => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), REFRESH_TIMEOUT_MS);
    try {
      const res = await fetch(`${getConfig().apiUrl}/auth/refresh`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: refreshToken }), signal: abort.signal,
      });
      if (!res.ok) throw new ApiError(res.status, i18n.t('errors:refreshFailed'));
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  },
});

/** A token to ask again with, after `sent` was refused.
 *
 *  Tabs share what is stored: by now it may be another person's, or another
 *  account's. Asking again with that would show, or change, their machines
 *  under this tab's name, so the request ends here instead. */
async function renewed(sent: string): Promise<string> {
  try {
    await refreshAccessToken();
  } catch (e) {
    // Still stored: the server was out of reach, it did not end the session.
    if (getTokens()) throw e;
    onAuthFailure?.();
    throw new ApiError(401, i18n.t('errors:sessionExpired'));
  }
  const fresh = getTokens()?.access;
  onRefreshed?.();
  if (!fresh) throw new ApiError(401, i18n.t('errors:sessionExpired'));
  if (!sameIdentity(sent, fresh)) throw new ApiError(401, i18n.t('errors:accountChanged'));
  return fresh;
}

async function request<T>(path: string, options: RequestInit = {}, retried = false): Promise<T> {
  const res = await fetch(`${getConfig().apiUrl}${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...options.headers },
  });
  if (res.status === 401 && !retried && !path.startsWith('/auth/')) {
    const headers = { ...options.headers } as Record<string, string>;
    const sent = headers.Authorization?.replace(/^Bearer /, '');
    if (sent) {
      headers.Authorization = `Bearer ${await renewed(sent)}`;
      return request<T>(path, { ...options, headers }, true);
    }
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({ detail: res.statusText }));
    const detail = body.detail;
    throw new ApiError(res.status, detailMessage(detail), detail);
  }
  if (res.status === 204) return undefined as T;
  return res.json();
}

/** For bodies that are not JSON (an upload, a ZIP download, an image):
 *  same base URL, same one-shot token refresh on 401, the raw Response back
 *  on success, ApiError (with the parsed detail) on failure. */
async function requestRaw(path: string, token: string, init: RequestInit = {}, retried = false): Promise<Response> {
  const res = await fetch(`${getConfig().apiUrl}${path}`, {
    ...init,
    headers: { ...init.headers, Authorization: `Bearer ${token}` },
  });
  if (res.status === 401 && !retried) {
    return requestRaw(path, await renewed(token), init, true);
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({ detail: res.statusText }));
    throw new ApiError(res.status, detailMessage(body.detail), body.detail);
  }
  return res;
}

function authHeaders(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

export interface TokenResponse {
  access_token: string;
  refresh_token: string;
  token_type: string;
  /** The password was right and the account also wants a code: the tokens here
   *  are empty, and `temp_token` goes with the code (loginCode). */
  requires_2fa?: boolean;
  temp_token?: string | null;
}

export interface UserOut {
  id: string;
  email: string;
  name: string;
  created_at: string;
  language?: string | null;
  /** 'top' | 'left' | 'bottom' | 'right'; null until the user picks one. */
  toolbar_position?: string | null;
}

export interface AccountSettings {
  inactive_after_days: number;
}

export interface MachineOut {
  id: string; peer_id: string; name: string; os: string | null;
  is_online: boolean; last_seen_at: string | null; created_at: string;
  company_id: string | null; location_id: string | null; group_id: string | null;
  /** Absent from servers older than the web page. */
  group_name?: string | null;
  approval_status: string;   // "pending" | "approved" | "denied"
  api_key_id: string | null;
  has_saved_password: boolean;
  auto_update: boolean;
  update_check_interval: string;
  /** Set when the agent reported `--uninstall-service`; cleared when it comes back. */
  uninstalled_at?: string | null;
  agent_version: string | null;
}

export interface ApiKeyOut {
  id: string;
  key: string;
  name: string;
  auto_approve: boolean;
  is_active: boolean;
  created_at: string;
  last_used_at: string | null;
}

export interface ApiKeyListOut {
  id: string;
  key_preview: string;  // masked, e.g. "pd_abc123de••••••••••••••••"
  name: string;
  auto_approve: boolean;
  is_active: boolean;
  created_at: string;
  last_used_at: string | null;
  machine_count: number;
}

export interface CompanyOut {
  id: string; name: string; created_at: string;
}
export interface LocationOut {
  id: string; name: string; company_id: string; created_at: string;
}
export interface GroupOut {
  id: string; name: string; location_id: string; created_at: string;
}
export interface ConnectTicketOut {
  ticket: string; peer_id: string; expires_at: string; expires_in: number;
}
export interface RegistrationTokenOut {
  id: string; token: string; expires_at: string; used_at: string | null;
  company_id: string | null; location_id: string | null; group_id: string | null;
  name?: string | null;
}

/** What the public setup page learns about its link. */
export interface TokenState {
  state: 'valid' | 'used' | 'expired' | 'unknown';
  name: string | null;
  expires_at: string | null;
}

/** The account's own identity values; null means "use the theme's". */
export interface BrandingOverrides {
  brand_name: string | null;
  logo_data_url: string | null;
  accent_color: string | null;
}

/** What the active uploaded theme contributes to the identity. */
export interface BrandingThemeInfo {
  id: string;
  name: string;
  brand_name: string;
  accent_color: string;
  /** Relative to the API root; null when the theme has no logo. */
  logo_url: string | null;
}

/** The effective identity: overrides, then the active theme, then the
 *  built-in theme. The last three fields are absent from older servers. */
export interface BrandingConfig {
  brand_name: string;
  /** The override logo only (a data URL). */
  logo_data_url: string | null;
  accent_color: string;
  /** The logo to show: a data URL, a URL relative to the API root, or null. */
  logo_url?: string | null;
  overrides?: BrandingOverrides;
  theme?: BrandingThemeInfo | null;
}

export interface ThemeIssue {
  file: string;
  code: string;
  message: string;
  line: number | null;
}

export interface ThemePreview {
  src: string;
  caption?: string | null;
  theme?: string | null;
  target?: string | null;
}

/** The manifest as the server validated it (python field names). */
export interface ThemeManifest {
  description?: string;
  preview?: ThemePreview[];
  targets?: string[];
  themes?: string[];
  logo?: string | null;
  created_at?: string;
  author?: { name: string; url?: string | null };
  brand?: { name: string; accent: string };
}

/** Plain colour values per scheme, keyed by token name ('--accent'...). */
export type ThemeSwatch = Record<'dark' | 'light', Record<string, string>>;

export interface ThemeOut {
  id: string;
  theme_key: string;
  name: string;
  version: string;
  author_name: string;
  schema_version: number;
  surface_version: number;
  validated_surface: number;
  checksum: string;
  total_bytes: number;
  archive_bytes: number;
  is_active: boolean;
  created_by_id: string | null;
  created_at: string;
  updated_at: string;
  manifest: ThemeManifest;
  /** Relative to the API root; append an archive path. */
  asset_base: string;
  swatch: ThemeSwatch;
  invalid_at?: string | null;
  invalid_issues?: ThemeIssue[] | null;
}

export interface BuiltinThemeOut {
  theme_key: string;
  name: string;
  version: string;
  author_name: string;
  description: string;
  swatch: ThemeSwatch;
  is_active: boolean;
}

export interface ThemeListOut {
  themes: ThemeOut[];
  builtin: BuiltinThemeOut;
  usage: { count: number; bytes: number };
  limits: { max_themes: number; max_bytes: number; max_archive_bytes: number };
  surface: number;
}

export interface ThemeUploadOut {
  theme: ThemeOut;
  ignored: string[];
  replaced: boolean;
}

export interface TurnCredentials {
  urls: string[];
  username: string;
  credential: string;
  ttl: number;
}

export interface AccountMembershipOut {
  account_id: string;
  name: string;
  role: string;   // "admin" | "member"
}

export interface TeamMemberOut {
  membership_id: string;
  user_id: string;
  name: string;
  email: string;
  role: string;   // "admin" | "member"
  created_at: string;
}

export interface InvitationOut {
  id: string;
  email: string | null;
  role: string;
  expires_at: string;
  created_at: string;
}

export interface InvitationCreatedOut extends InvitationOut {
  token: string;   // shown once, never returned again
}

export interface GrantIn {
  company_id?: string | null;
  location_id?: string | null;
  group_id?: string | null;
  machine_id?: string | null;
}

export interface GrantOut {
  id: string;
  company_id: string | null;
  location_id: string | null;
  group_id: string | null;
  machine_id: string | null;
  created_at: string;
}

export interface ReleaseAsset {
  name: string;
  size: number;
  browser_download_url: string;
}

export interface Release {
  tag_name: string;
  html_url: string;
  assets: ReleaseAsset[];
  /** Present only on locally built releases whose manifest recorded it. */
  linux_package?: string;
}

export const api = {
  auth: {
    register: (email: string, name: string, password: string, remember_me = false) =>
      request<TokenResponse>('/auth/register', {
        method: 'POST',
        body: JSON.stringify({ email, name, password, remember_me }),
      }),
    login: (email: string, password: string, remember_me = false) =>
      request<TokenResponse>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password, remember_me }),
      }),
    /** `code` is the one from an authenticator app. */
    loginCode: (temp_token: string, code: string, remember_me = false) =>
      request<TokenResponse>('/auth/login/2fa', {
        method: 'POST',
        body: JSON.stringify({ temp_token, code, remember_me }),
      }),
    logout: (refresh_token: string) =>
      request<void>('/auth/logout', { method: 'POST', body: JSON.stringify({ refresh_token }) }),
    listAccounts: (token: string) =>
      request<AccountMembershipOut[]>('/auth/accounts', { headers: authHeaders(token) }),
    switchAccount: (token: string, accountId: string) =>
      request<{ access_token: string }>('/auth/switch-account', {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({ account_id: accountId }),
      }),
    // No required token argument -- the accepter may have no account yet.
    // `accessToken`, when passed, attaches the invitation to that signed-in
    // user server-side and the body's `email` is ignored there; omit it for
    // the signed-out (registration) path.
    acceptInvite: (
      body: { token: string; email: string; name?: string; password?: string },
      accessToken?: string,
    ) =>
      request<TokenResponse>('/auth/accept-invite', {
        method: 'POST',
        headers: accessToken ? authHeaders(accessToken) : undefined,
        body: JSON.stringify(body),
      }),
  },
  users: {
    me: (token: string) =>
      request<UserOut>('/users/me', { headers: authHeaders(token) }),
    update: (token: string, data: { name?: string; email?: string; language?: string; toolbar_position?: string }) =>
      request<UserOut>('/users/me', { method: 'PATCH', headers: authHeaders(token), body: JSON.stringify(data) }),
    changePassword: (token: string, current_password: string, new_password: string) =>
      request<void>('/users/me/password', { method: 'POST', headers: authHeaders(token), body: JSON.stringify({ current_password, new_password }) }),
  },
  accountSettings: {
    get: (token: string) =>
      request<AccountSettings>('/account-settings', { headers: authHeaders(token) }),
    update: (token: string, body: AccountSettings) =>
      request<AccountSettings>('/account-settings', {
        method: 'PATCH',
        headers: authHeaders(token),
        body: JSON.stringify(body),
      }),
  },
  machines: {
    list: (token: string) =>
      request<MachineOut[]>('/machines', { headers: authHeaders(token) }),
    get: (token: string, machineId: string) =>
      request<MachineOut>(`/machines/${machineId}`, { headers: authHeaders(token) }),
    register: (token: string, peer_id: string, name: string, os?: string) =>
      request<MachineOut>('/machines', {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({ peer_id, name, os }),
      }),
    approve: (token: string, machineId: string) =>
      request<MachineOut>(`/machines/${machineId}/approve`, {
        method: 'POST',
        headers: authHeaders(token),
      }),
    deny: (token: string, machineId: string) =>
      request<MachineOut>(`/machines/${machineId}/deny`, {
        method: 'POST',
        headers: authHeaders(token),
      }),
    listByStatus: (token: string, status: string) =>
      request<MachineOut[]>(`/machines?status=${encodeURIComponent(status)}`, {
        headers: authHeaders(token),
      }),
    remove: (token: string, machineId: string) =>
      request<void>(`/machines/${machineId}`, {
        method: 'DELETE',
        headers: authHeaders(token),
      }),
    /** Delete what the Inactive / Uninstalled tab showed; the server skips any
     *  machine that no longer belongs there. */
    cleanup: (token: string, category: 'inactive' | 'uninstalled', ids: string[]) =>
      request<{ deleted: string[] }>('/machines/cleanup', {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({ category, ids }),
      }),
    rename: (token: string, machineId: string, name: string) =>
      request<MachineOut>(`/machines/${machineId}`, { method: 'PATCH', headers: authHeaders(token), body: JSON.stringify({ name }) }),
    setUpdatePolicy: (token: string, machineId: string, body: { auto_update?: boolean; update_check_interval?: string }) =>
      request<MachineOut>(`/machines/${machineId}/update-policy`, {
        method: 'PATCH',
        headers: authHeaders(token),
        body: JSON.stringify(body),
      }),
    getSavedPassword: (token: string, machineId: string) =>
      request<{ password: string }>(`/machines/${machineId}/saved-password`, {
        headers: authHeaders(token),
      }),
    saveSavedPassword: (token: string, machineId: string, password: string) =>
      request<void>(`/machines/${machineId}/saved-password`, {
        method: 'PUT',
        headers: authHeaders(token),
        body: JSON.stringify({ password }),
      }),
    clearSavedPassword: (token: string, machineId: string) =>
      request<void>(`/machines/${machineId}/saved-password`, {
        method: 'DELETE',
        headers: authHeaders(token),
      }),
  },
  branding: {
    /** Public. `accountId` picks the account; without it the server uses the
     *  oldest one, which is what the sign-in page of a single-tenant install
     *  shows. */
    get: (accountId?: string | null) =>
      request<BrandingConfig>(
        accountId ? `/branding?account=${encodeURIComponent(accountId)}` : '/branding',
      ),
    /** An empty string clears an override, so the field follows the theme. */
    update: (token: string, data: Partial<Record<'brand_name' | 'logo_data_url' | 'accent_color', string | null>>) =>
      request<BrandingConfig>('/branding', {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify(data),
      }),
  },
  themes: {
    list: (token: string) =>
      request<ThemeListOut>('/themes', { headers: authHeaders(token) }),
    /** Multipart upload of a theme ZIP. A rejected theme throws ApiError with
     *  status 422 and detail `{ code: 'theme_rejected', issues }`. */
    upload: async (token: string, file: File | Blob, name = 'theme.zip') => {
      const form = new FormData();
      form.append('file', file, name);
      const res = await requestRaw('/themes', token, { method: 'POST', body: form });
      return res.json() as Promise<ThemeUploadOut>;
    },
    activate: (token: string, id: string) =>
      request<ThemeOut>(`/themes/${encodeURIComponent(id)}/activate`, {
        method: 'POST', headers: authHeaders(token),
      }),
    deactivate: (token: string, id: string) =>
      request<ThemeOut>(`/themes/${encodeURIComponent(id)}/deactivate`, {
        method: 'POST', headers: authHeaders(token),
      }),
    remove: (token: string, id: string) =>
      request<void>(`/themes/${encodeURIComponent(id)}`, {
        method: 'DELETE', headers: authHeaders(token),
      }),
    /** The example theme ZIP, generated by the server. */
    template: async (token: string) => (await requestRaw('/themes/template', token)).blob(),
    /** A theme asset by its path relative to the API root. An inactive
     *  theme's assets need the bearer token, which an <img> cannot send. */
    asset: async (token: string, relativePath: string) =>
      (await requestRaw(`/${relativePath.replace(/^\/+/, '')}`, token)).blob(),
  },
  apiKeys: {
    list: (token: string) =>
      request<ApiKeyListOut[]>('/api-keys', { headers: authHeaders(token) }),
    create: (token: string, name: string, autoApprove = false) =>
      request<ApiKeyOut>('/api-keys', {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({ name, auto_approve: autoApprove }),
      }),
    revoke: (token: string, id: string) =>
      request<void>(`/api-keys/${id}`, {
        method: 'DELETE',
        headers: authHeaders(token),
      }),
    reveal: (token: string, id: string, password: string) =>
      request<{ key: string }>(`/api-keys/${id}/reveal`, {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({ password }),
      }),
  },
  companies: {
    list: (token: string) =>
      request<CompanyOut[]>('/companies', { headers: authHeaders(token) }),
    create: (token: string, name: string) =>
      request<CompanyOut>('/companies', { method: 'POST', headers: authHeaders(token), body: JSON.stringify({ name }) }),
    update: (token: string, id: string, name: string) =>
      request<CompanyOut>(`/companies/${id}`, { method: 'PATCH', headers: authHeaders(token), body: JSON.stringify({ name }) }),
    delete: (token: string, id: string) =>
      request<void>(`/companies/${id}`, { method: 'DELETE', headers: authHeaders(token) }),
  },
  locations: {
    list: (token: string, companyId: string) =>
      request<LocationOut[]>(`/companies/${companyId}/locations`, { headers: authHeaders(token) }),
    create: (token: string, companyId: string, name: string) =>
      request<LocationOut>(`/companies/${companyId}/locations`, { method: 'POST', headers: authHeaders(token), body: JSON.stringify({ name }) }),
    update: (token: string, id: string, name: string) =>
      request<LocationOut>(`/locations/${id}`, { method: 'PATCH', headers: authHeaders(token), body: JSON.stringify({ name }) }),
    delete: (token: string, id: string) =>
      request<void>(`/locations/${id}`, { method: 'DELETE', headers: authHeaders(token) }),
  },
  groups: {
    list: (token: string, locationId: string) =>
      request<GroupOut[]>(`/locations/${locationId}/groups`, { headers: authHeaders(token) }),
    create: (token: string, locationId: string, name: string) =>
      request<GroupOut>(`/locations/${locationId}/groups`, { method: 'POST', headers: authHeaders(token), body: JSON.stringify({ name }) }),
    update: (token: string, id: string, name: string) =>
      request<GroupOut>(`/groups/${id}`, { method: 'PATCH', headers: authHeaders(token), body: JSON.stringify({ name }) }),
    delete: (token: string, id: string) =>
      request<void>(`/groups/${id}`, { method: 'DELETE', headers: authHeaders(token) }),
  },
  placement: {
    set: (token: string, machineId: string, data: { company_id?: string | null; location_id?: string | null; group_id?: string | null }) =>
      request<MachineOut>(`/machines/${machineId}/placement`, { method: 'PATCH', headers: authHeaders(token), body: JSON.stringify(data) }),
  },
  tokens: {
    create: (token: string, placement?: { company_id?: string; location_id?: string; group_id?: string; name?: string; valid_days?: 1 | 7 }) =>
      request<RegistrationTokenOut>('/tokens', { method: 'POST', headers: authHeaders(token), body: JSON.stringify(placement ?? {}) }),
    /** Public: whether a setup link still works. */
    state: (token: string) => request<TokenState>(`/tokens/${encodeURIComponent(token)}/state`),
  },
  turn: {
    credentials: (token: string) =>
      request<TurnCredentials>('/turn/credentials', { headers: authHeaders(token) }),
  },
  connect: {
    /** A short-lived signed ticket proving this user may reach `peerId`;
     *  signaling checks it on join. 404 when the caller has no access (or the
     *  peer is a standalone host no account governs). */
    ticket: (token: string, peerId: string) =>
      request<ConnectTicketOut>('/connect-tickets', {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({ peer_id: peerId }),
      }),
    /** Whether this server enforces grants when connecting. */
    policy: (token: string) =>
      request<{ enforced: boolean }>('/connect-tickets/policy', { headers: authHeaders(token) }),
  },
  releases: {
    latest: () => request<Release>('/releases/latest'),
  },
  team: {
    members: (token: string) =>
      request<TeamMemberOut[]>('/team/members', { headers: authHeaders(token) }),
    setRole: (token: string, membershipId: string, role: string) =>
      request<TeamMemberOut>(`/team/members/${membershipId}`, {
        method: 'PATCH', headers: authHeaders(token), body: JSON.stringify({ role }),
      }),
    removeMember: (token: string, membershipId: string) =>
      request<void>(`/team/members/${membershipId}`, {
        method: 'DELETE', headers: authHeaders(token),
      }),
    invitations: (token: string) =>
      request<InvitationOut[]>('/team/invitations', { headers: authHeaders(token) }),
    invite: (token: string, email: string | null, role: string) =>
      request<InvitationCreatedOut>('/team/invitations', {
        method: 'POST', headers: authHeaders(token), body: JSON.stringify({ email, role }),
      }),
    revokeInvite: (token: string, invitationId: string) =>
      request<void>(`/team/invitations/${invitationId}`, {
        method: 'DELETE', headers: authHeaders(token),
      }),
    grants: (token: string, membershipId: string) =>
      request<GrantOut[]>(`/team/members/${membershipId}/grants`, { headers: authHeaders(token) }),
    setGrants: (token: string, membershipId: string, grants: GrantIn[]) =>
      request<GrantOut[]>(`/team/members/${membershipId}/grants`, {
        method: 'PUT', headers: authHeaders(token), body: JSON.stringify({ grants }),
      }),
  },
};
