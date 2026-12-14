import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../auth/useAuth';
import { api, ApiError, type GrantOut, type GrantIn } from '../api/client';
import { localizeError } from '../api/errors';
import { Button, ROW_BUTTON } from '@pd/ui';
import { ErrorBar } from './ErrorBar';
import { OrgTree, type OrgNode } from './OrgTree';
import type { GrantNode } from './orgTreeOps';

interface Props {
  membershipId: string;
}

function matchesNode(g: GrantOut, node: GrantNode): boolean {
  if (node.type === 'company')  return g.company_id  === node.id;
  if (node.type === 'location') return g.location_id === node.id;
  if (node.type === 'group')    return g.group_id    === node.id;
  return g.machine_id === node.id;
}

function toGrantIn(g: GrantOut): GrantIn {
  return { company_id: g.company_id, location_id: g.location_id, group_id: g.group_id, machine_id: g.machine_id };
}

export function MemberAccessEditor({ membershipId }: Props) {
  const { t } = useTranslation('team');
  const { accessToken } = useAuth();
  const [grants, setGrants] = useState<GrantOut[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<OrgNode>({ type: 'all' });
  // Whether grants also gate connecting (REQUIRE_CONNECT_TICKET on the
  // server). Until known, or if the question fails, say the weaker thing:
  // understating what a grant does is safe, overstating it is not.
  const [enforced, setEnforced] = useState(false);

  const errorMessage = (e: unknown, fallback: string) => (e instanceof ApiError ? localizeError(e) : fallback);

  useEffect(() => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    api.team.grants(accessToken, membershipId)
      .then(g => { setGrants(g); setDirty(false); })
      .catch(e => setError(errorMessage(e, t('team:access.errors.loadFailed'))))
      .finally(() => setLoading(false));
  }, [accessToken, membershipId]);

  useEffect(() => {
    if (!accessToken) return;
    let live = true;
    api.connect.policy(accessToken)
      .then(p => { if (live) setEnforced(p.enforced === true); })
      .catch(() => { /* keep the conservative wording */ });
    return () => { live = false; };
  }, [accessToken]);

  // Checking a node adds a direct grant on it; unchecking drops the direct
  // grant on it. A node covered only by inheritance renders `disabled` in
  // OrgTree, so this is only ever reached for a node's own grant.
  const handleToggle = (node: GrantNode, checked: boolean) => {
    setGrants(prev => {
      if (checked) {
        if (prev.some(g => matchesNode(g, node))) return prev;
        const added: GrantOut = {
          id: `pending-${node.type}-${node.id}`,
          company_id: node.type === 'company' ? node.id : null,
          location_id: node.type === 'location' ? node.id : null,
          group_id: node.type === 'group' ? node.id : null,
          machine_id: node.type === 'machine' ? node.id : null,
          created_at: '',
        };
        return [...prev, added];
      }
      return prev.filter(g => !matchesNode(g, node));
    });
    setDirty(true);
  };

  const save = async () => {
    if (!accessToken) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await api.team.setGrants(accessToken, membershipId, grants.map(toGrantIn));
      setGrants(updated);
      setDirty(false);
    } catch (e) {
      setError(errorMessage(e, t('team:access.errors.saveFailed')));
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <p style={{ color: 'var(--text-2)' }}>{t('team:access.loading')}</p>;

  return (
    <div style={{ display: 'grid', gap: 10 }}>
      <p style={{ color: 'var(--text-2)' }}>{t('team:access.explainCheckbox')}</p>
      <p style={{ color: 'var(--text-2)' }}>
        {t(enforced ? 'team:access.explainEnforced' : 'team:access.explainVisibility')}
      </p>

      {error && <ErrorBar onClose={() => setError(null)}>{error}</ErrorBar>}

      <div style={{ height: 280, border: '1px solid var(--border-dim)', borderRadius: 10, overflow: 'hidden' }}>
        <OrgTree
          selected={selected}
          onSelect={setSelected}
          machineCounts={{}}
          selectable={{ grants, onToggle: handleToggle }}
        />
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 12 }}>
        {dirty && <span style={{ color: 'var(--yellow)' }}>{t('team:access.unsaved')}</span>}
        <Button onClick={save} disabled={!dirty || saving} style={ROW_BUTTON}>
          {saving ? t('team:access.saving') : t('team:access.save')}
        </Button>
      </div>
    </div>
  );
}
