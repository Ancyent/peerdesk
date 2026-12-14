import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../auth/useAuth';
import {
  api, ApiError, type TeamMemberOut, type InvitationOut, type InvitationCreatedOut,
} from '../api/client';
import { localizeError } from '../api/errors';
import { MemberAccessEditor } from '../components/MemberAccessEditor';
import { formatDate } from '../i18n/format';
import { Button, Group, Input, Row, ROW_BUTTON, useConfirm, useNotify } from '@pd/ui';
import { ErrorBar } from '../components/ErrorBar';
import { OneTime } from '../components/OneTime';
import { PageHeader } from '../components/PageHeader';

const REMOVE = { ...ROW_BUTTON, color: 'var(--red)' };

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

  const inviteLink = newInvite ? `${window.location.origin}/invite/${newInvite.token}` : '';

  const roles = (
    <>
      <option value="member">{t('team:role.member')}</option>
      <option value="admin">{t('team:role.admin')}</option>
    </>
  );

  return (
    <div data-pd-page>
      <PageHeader title={t('team:title')} subtitle={t('team:subtitle')} />

      {error && <ErrorBar onClose={() => setError(null)}>{error}</ErrorBar>}

      <Group title={t('team:invite.heading')}>
        <div data-pd-form-row>
          <div>
            <label htmlFor={inviteEmailId} className="pd-sr-only">{t('team:invite.emailLabel')}</label>
            <Input
              id={inviteEmailId}
              type="email"
              value={inviteEmail}
              onChange={setInviteEmail}
              placeholder={t('team:invite.emailPlaceholder')}
              autoComplete="off"
              onKeyDown={e => { if (e.key === 'Enter' && !inviting) void handleInvite(); }}
            />
          </div>
          <select data-pd-select aria-label={t('team:invite.roleLabel')} value={inviteRole} onChange={e => setInviteRole(e.target.value as 'admin' | 'member')} style={{ height: 36 }}>
            {roles}
          </select>
          <Button onClick={handleInvite} disabled={inviting}>
            {inviting ? t('team:invite.submitting') : t('team:invite.submit')}
          </Button>
        </div>
      </Group>

      {/* Newly created invitation: shown once, never re-fetchable. */}
      {newInvite && (
        <OneTime
          key={newInvite.id}
          title={t('team:invite.created')} label={t('team:invite.linkLabel')} value={inviteLink}
          copy={t('team:invite.copy')} copied={t('team:invite.copied')} dismiss={t('team:invite.dismiss')}
          onDismiss={() => setNewInvite(null)}
        />
      )}

      {loading && <p style={{ color: 'var(--text-2)' }}>{t('team:loading')}</p>}

      {!loading && (
        <>
          <Group title={t('team:members.heading')}>
            {members.map(m => (
              <div key={m.membership_id}>
                <Row strong label={m.name} note={<>{m.email} · {t('team:members.memberSince', { date: formatDate(m.created_at) })}</>}>
                  <select data-pd-select aria-label={t('team:members.roleLabel', { name: m.name })} value={m.role} onChange={e => handleRoleChange(m.membership_id, e.target.value)}>
                    {roles}
                  </select>
                  <button
                    type="button" data-pd-link aria-expanded={expandedAccess === m.membership_id}
                    onClick={() => setExpandedAccess(id => (id === m.membership_id ? null : m.membership_id))}
                  >
                    {t('team:members.access')}
                  </button>
                  <Button variant="secondary" onClick={() => handleRemove(m)} style={REMOVE}>
                    {t('team:members.remove')}
                  </Button>
                </Row>
                {expandedAccess === m.membership_id && (
                  <div style={{ padding: '4px 16px 16px' }}>
                    <MemberAccessEditor membershipId={m.membership_id} />
                  </div>
                )}
              </div>
            ))}
          </Group>

          <Group title={t('team:invitations.heading')}>
            {invitations.length === 0 && <Row label={<span style={{ color: 'var(--text-2)' }}>{t('team:invitations.empty')}</span>} />}
            {invitations.map(inv => (
              <Row
                key={inv.id} strong label={inv.email ?? t('team:invitations.openLink')}
                note={<>{inv.role === 'admin' ? t('team:role.admin') : t('team:role.member')} · {t('team:invitations.expires', { date: formatDate(inv.expires_at) })}</>}
              >
                <Button variant="secondary" onClick={() => handleRevoke(inv)} style={REMOVE}>
                  {t('team:invitations.revoke')}
                </Button>
              </Row>
            ))}
          </Group>
        </>
      )}
    </div>
  );
}
