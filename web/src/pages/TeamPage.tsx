import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../auth/useAuth';
import {
  api, ApiError, type TeamMemberOut, type InvitationOut, type InvitationCreatedOut,
} from '../api/client';
import { localizeError } from '../api/errors';
import { copyText } from '../lib/clipboard';
import { MemberAccessEditor } from '../components/MemberAccessEditor';
import { formatDate } from '../i18n/format';
import { Button, InlineError, Input, useConfirm, useNotify } from '@pd/ui';
import { PageHeader } from '../components/PageHeader';

const rowStyle = {
  display: 'flex', flexWrap: 'wrap' as const, alignItems: 'center', gap: 12, padding: '12px 16px',
  background: 'var(--bg-surface)', border: '1px solid var(--border-dim)', borderRadius: 8,
};
// Kit buttons sized to the compact rows they sit in.
const smallBtn = { padding: '5px 10px', fontSize: 12, borderRadius: 6 };
const dangerOutline = { ...smallBtn, background: 'var(--red-bg)', color: 'var(--red)', borderColor: 'var(--red)' };
// The text block of a row: takes the free space, but wraps the controls onto
// their own line rather than shrinking below this.
const rowText = { flex: '1 1 200px', minWidth: 0 };
const selectStyle = {
  padding: '5px 8px', fontSize: 12, border: '1px solid var(--border-dim)', borderRadius: 6,
  background: 'var(--bg-hover)', color: 'var(--text-1)',
};

export function TeamPage() {
  const { t } = useTranslation('team');
  const { accessToken } = useAuth();
  const [members, setMembers] = useState<TeamMemberOut[]>([]);
  const [invitations, setInvitations] = useState<InvitationOut[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const confirm = useConfirm();
  const { notify } = useNotify();
  const inviteEmailId = useId();
  const [expandedAccess, setExpandedAccess] = useState<string | null>(null);

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'admin' | 'member'>('member');
  const [inviting, setInviting] = useState(false);
  const [newInvite, setNewInvite] = useState<InvitationCreatedOut | null>(null);
  const [copied, setCopied] = useState(false);

  const errorMessage = (e: unknown, fallback: string) => (e instanceof ApiError ? localizeError(e) : fallback);

  const load = async () => {
    if (!accessToken) return;
    setLoading(true);
    try {
      const [m, inv] = await Promise.all([
        api.team.members(accessToken),
        api.team.invitations(accessToken),
      ]);
      setMembers(m);
      setInvitations(inv);
    } catch (e) {
      // Real error surfacing (not console.error): a member who lands here at
      // all is an admin (App.tsx gates the route), so a failure here is a
      // real problem worth reading, not routine noise.
      setError(errorMessage(e, t('team:errors.loadFailed')));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [accessToken]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleRoleChange = async (membershipId: string, role: string) => {
    if (!accessToken) return;
    setError(null);
    try {
      const updated = await api.team.setRole(accessToken, membershipId, role);
      setMembers(prev => prev.map(m => (m.membership_id === membershipId ? updated : m)));
      notify.success(t('notify:team.roleChanged'));
    } catch (e) {
      // The last-admin guard lives here: demoting the account's only admin
      // returns 400 with a message the user has to read.
      setError(errorMessage(e, t('team:errors.roleChangeFailed')));
    }
  };

  const handleRemove = async (member: TeamMemberOut) => {
    if (!accessToken) return;
    const membershipId = member.membership_id;
    const ok = await confirm({
      title: t('team:members.removeTitle'),
      message: t('team:members.removeMessage', { name: member.name, email: member.email }),
      confirmLabel: t('team:members.remove'),
      cancelLabel: t('notify:cancel'),
      tone: 'danger',
    });
    if (!ok) return;
    setError(null);
    try {
      await api.team.removeMember(accessToken, membershipId);
      setMembers(prev => prev.filter(m => m.membership_id !== membershipId));
      notify.success(t('notify:team.removed'));
    } catch (e) {
      // Same last-admin guard as above, on the delete path.
      setError(errorMessage(e, t('team:errors.removeFailed')));
    }
  };

  const handleInvite = async () => {
    if (!accessToken) return;
    setError(null);
    setInviting(true);
    try {
      const created = await api.team.invite(accessToken, inviteEmail.trim() || null, inviteRole);
      setNewInvite(created);
      setInviteEmail('');
      setInviteRole('member');
      const inv = await api.team.invitations(accessToken).catch(() => null);
      if (inv) setInvitations(inv);
    } catch (e) {
      setError(errorMessage(e, t('team:errors.inviteFailed')));
    } finally {
      setInviting(false);
    }
  };

  const handleRevoke = async (inv: InvitationOut) => {
    if (!accessToken) return;
    const id = inv.id;
    const ok = await confirm({
      title: t('team:invitations.revokeTitle'),
      message: inv.email
        ? t('team:invitations.revokeMessage', { email: inv.email })
        : t('team:invitations.revokeMessageOpen'),
      confirmLabel: t('team:invitations.revoke'),
      cancelLabel: t('notify:cancel'),
      tone: 'danger',
    });
    if (!ok) return;
    setError(null);
    try {
      await api.team.revokeInvite(accessToken, id);
      setInvitations(prev => prev.filter(i => i.id !== id));
      notify.success(t('notify:team.revoked'));
    } catch (e) {
      setError(errorMessage(e, t('team:errors.revokeFailed')));
    }
  };

  const handleCopy = async (text: string) => {
    if (!(await copyText(text))) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const inviteLink = newInvite ? `${window.location.origin}/invite/${newInvite.token}` : '';

  return (
    <div style={{ padding: '20px 24px', maxWidth: 760, minHeight: '100%' }}>
      <PageHeader title={t('team:title')} subtitle={t('team:subtitle')} />

      {error && (
        <div style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
          marginBottom: 20, padding: '10px 14px', background: 'var(--red-bg)',
          border: '1px solid var(--red)', borderRadius: 8,
        }}>
          <InlineError size={13}>{error}</InlineError>
          <Button variant="icon" onClick={() => setError(null)} title={t('team:close')} aria-label={t('team:close')}
            style={{ color: 'var(--red)', width: 26, height: 26, fontSize: 13 }}>✕</Button>
        </div>
      )}

      {/* Invite form */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 20, padding: 16, background: 'var(--bg-surface)', borderRadius: 8, border: '1px solid var(--border-dim)' }}>
        <div className="pd-form-row-field">
          <label htmlFor={inviteEmailId} className="pd-sr-only">{t('team:invite.emailLabel')}</label>
          <Input
            id={inviteEmailId}
            type="email"
            value={inviteEmail}
            onChange={setInviteEmail}
            placeholder={t('team:invite.emailPlaceholder')}
            autoComplete="off"
            style={{ padding: '7px 12px', fontSize: 13 }}
            onKeyDown={e => { if (e.key === 'Enter') void handleInvite(); }}
          />
        </div>
        <select aria-label={t('team:invite.roleLabel')} value={inviteRole} onChange={e => setInviteRole(e.target.value as 'admin' | 'member')} style={selectStyle}>
          <option value="member">{t('team:role.member')}</option>
          <option value="admin">{t('team:role.admin')}</option>
        </select>
        <Button
          onClick={handleInvite}
          disabled={inviting}
          style={{ padding: '7px 16px', fontSize: 13 }}
        >
          {inviting ? t('team:invite.submitting') : t('team:invite.submit')}
        </Button>
      </div>

      {/* Newly created invitation — shown once, dismissible, never re-fetchable */}
      {newInvite && (
        <div style={{ marginBottom: 20, padding: 16, background: 'var(--green-bg)', border: '1px solid var(--green-glow)', borderRadius: 8 }}>
          <p style={{ margin: '0 0 8px', fontSize: 13, fontWeight: 600, color: 'var(--green)' }}>
            {t('team:invite.created')}
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            {/* Read-only and selected on focus, which the kit Input cannot do. */}
            <input
              readOnly
              aria-label={t('team:invite.linkLabel')}
              value={inviteLink}
              onFocus={e => e.currentTarget.select()}
              style={{ flex: '1 1 220px', minWidth: 0, padding: '6px 10px', background: 'rgba(0,229,160,0.15)', border: 'none', borderRadius: 4, fontSize: 12, fontFamily: 'monospace', color: 'var(--text-1)' }}
            />
            <Button onClick={() => handleCopy(inviteLink)} style={{ padding: '6px 12px', fontSize: 12, borderRadius: 6 }}>
              {copied ? t('team:invite.copied') : t('team:invite.copy')}
            </Button>
            <Button variant="secondary" onClick={() => setNewInvite(null)} style={{ padding: '6px 12px', fontSize: 12, borderRadius: 6, color: 'var(--text-2)' }}>
              {t('team:invite.dismiss')}
            </Button>
          </div>
          <p style={{ margin: '8px 0 0', fontSize: 12, color: 'var(--text-2)' }}>
            {t('team:invite.oneTimeNotice')}
          </p>
        </div>
      )}

      {loading && <p style={{ color: 'var(--text-3)', fontSize: 13 }}>{t('team:loading')}</p>}

      {/* Members */}
      {!loading && (
        <>
          <h3 style={{ margin: '0 0 10px', fontSize: 13, fontWeight: 600, color: 'var(--text-2)', textTransform: 'uppercase', letterSpacing: 0.4 }}>
            {t('team:members.heading')}
          </h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 24 }}>
            {members.map(m => (
              <div key={m.membership_id} style={{ display: 'flex', flexDirection: 'column' }}>
                <div style={rowStyle}>
                  <div style={rowText}>
                    <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-1)' }}>{m.name}</div>
                    <div style={{ fontSize: 12, color: 'var(--text-2)' }}>
                      {m.email} · {t('team:members.memberSince', { date: formatDate(m.created_at) })}
                    </div>
                  </div>
                  <select aria-label={t('team:members.roleLabel', { name: m.name })} value={m.role} onChange={e => handleRoleChange(m.membership_id, e.target.value)} style={selectStyle}>
                    <option value="member">{t('team:role.member')}</option>
                    <option value="admin">{t('team:role.admin')}</option>
                  </select>
                  <Button
                    variant="secondary"
                    aria-pressed={expandedAccess === m.membership_id}
                    onClick={() => setExpandedAccess(id => (id === m.membership_id ? null : m.membership_id))}
                    style={{ ...smallBtn, color: 'var(--text-2)' }}
                  >
                    {t('team:members.access')}
                  </Button>
                  <Button variant="secondary" onClick={() => handleRemove(m)} style={dangerOutline}>
                    {t('team:members.remove')}
                  </Button>
                </div>
                {expandedAccess === m.membership_id && (
                  <div style={{
                    padding: '12px 16px', background: 'var(--bg-hover)', border: '1px solid var(--border-dim)',
                    borderTop: 'none', borderRadius: '0 0 8px 8px',
                  }}>
                    <MemberAccessEditor membershipId={m.membership_id} />
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* Pending invitations */}
          <h3 style={{ margin: '0 0 10px', fontSize: 13, fontWeight: 600, color: 'var(--text-2)', textTransform: 'uppercase', letterSpacing: 0.4 }}>
            {t('team:invitations.heading')}
          </h3>
          {invitations.length === 0 ? (
            <div style={{ padding: 24, border: '1px dashed var(--border)', borderRadius: 8, textAlign: 'center', color: 'var(--text-3)', fontSize: 13 }}>
              {t('team:invitations.empty')}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {invitations.map(inv => (
                <div key={inv.id} style={rowStyle}>
                  <div style={rowText}>
                    <div style={{ fontSize: 13, color: 'var(--text-1)' }}>
                      {inv.email ?? t('team:invitations.openLink')}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-3)' }}>
                      {inv.role === 'admin' ? t('team:role.admin') : t('team:role.member')} · {t('team:invitations.expires', { date: formatDate(inv.expires_at) })}
                    </div>
                  </div>
                  <Button variant="secondary" onClick={() => handleRevoke(inv)} style={dangerOutline}>
                    {t('team:invitations.revoke')}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
