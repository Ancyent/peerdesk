import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNotify } from '@pd/ui';
import { useAuth } from '../auth/useAuth';
import { api, type MachineOut } from '../api/client';
import { localizeError } from '../api/errors';
import { type OrgNode } from '../components/OrgTree';
import { MachineCard } from '../components/MachineCard';
import { MACHINE_GRID } from '../components/machineGrid';
import { PageHeader } from '../components/PageHeader';

interface Props {
  onConnect: (machine: MachineOut) => void;
  orgNode: OrgNode;
}

export function OrganizationPage({ onConnect, orgNode }: Props) {
  const { t } = useTranslation('organization');
  const { accessToken } = useAuth();
  const { notify } = useNotify();
  const [machines, setMachines] = useState<MachineOut[]>([]);
  // `machines` starts empty, so without this the empty state flashed while
  // the first request was still in flight.
  const [loading, setLoading] = useState(true);

  const load = () => {
    if (!accessToken) return;
    api.machines.list(accessToken)
      .then(setMachines)
      .catch((e) => notify.error(t('notify:loadFailed'), { detail: localizeError(e) }))
      .finally(() => setLoading(false));
  };

  useEffect(() => { load(); }, [accessToken]);

  const handleForget = async (m: MachineOut) => {
    if (!accessToken) return;
    try {
      await api.machines.clearSavedPassword(accessToken, m.id);
      notify.success(t('notify:machines.forgotten'));
    } catch (e) {
      notify.error(t('notify:machines.forgetFailed'), { detail: localizeError(e) });
    }
    load();
  };

  const filtered = machines
    .filter(m => {
      if (orgNode.type === 'all') return true;
      if (orgNode.type === 'company')  return m.company_id  === orgNode.id;
      if (orgNode.type === 'location') return m.location_id === orgNode.id;
      if (orgNode.type === 'group')    return m.group_id    === orgNode.id;
      return false;
    })
    .sort((a, b) => Number(b.is_online) - Number(a.is_online));

  return (
    <div style={{ padding: '20px 24px', maxWidth: 900, minHeight: '100%' }}>
      <PageHeader
        title={orgNode.type === 'all' ? t('organization:page.allMachines') : t('organization:page.machinesCount', { count: filtered.length })}
      />
      {loading ? (
        <p role="status" style={{ color: 'var(--text-3)' }}>{t('organization:page.loading')}</p>
      ) : filtered.length === 0 ? (
        <div style={{ padding: 32, border: '1px dashed var(--border)', borderRadius: 8, textAlign: 'center', color: 'var(--text-3)' }}>
          {t('organization:page.empty')}
        </div>
      ) : (
        <div style={MACHINE_GRID}>
          {filtered.map(m => <MachineCard key={m.id} machine={m} onConnect={onConnect} onForget={handleForget} />)}
        </div>
      )}
    </div>
  );
}
