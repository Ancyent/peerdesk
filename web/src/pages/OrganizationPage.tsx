import { useTranslation } from 'react-i18next';
import { ListEmpty, Notice, placesOf, toRow } from '@pd/machines';
import { type OrgNode } from '../components/OrgTree';
import { PageTitle } from '../components/PageHeader';
import { MachineBrowser } from '../machines/MachineBrowser';
import { useMachinesData } from '../machines/MachinesContext';

interface Props {
  onConnect: (peerId: string) => void;
  orgNode: OrgNode;
}

/** The machines of the part of the organization picked in the tree beside it. */
export function OrganizationPage({ onConnect, orgNode }: Props) {
  const { t } = useTranslation(['organization', 'home']);
  const { machines, places, status } = useMachinesData();
  const names = placesOf(places);
  const rows = machines
    .filter(m => orgNode.type === 'all'
      || (orgNode.type === 'company' && m.company_id === orgNode.id)
      || (orgNode.type === 'location' && m.location_id === orgNode.id)
      || (orgNode.type === 'group' && m.group_id === orgNode.id))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(m => toRow(m, names));

  return (
    <MachineBrowser
      rows={rows} onConnect={onConnect}
      header={<PageTitle>{orgNode.type === 'all' ? t('organization:page.allMachines') : t('organization:page.machinesCount', { count: rows.length })}</PageTitle>}
      empty={status === 'ready'
        ? <Notice title={t('organization:page.empty')} />
        : <ListEmpty t={t} query="" scope="all" loading={status === 'loading'} failed={status === 'error'} />}
    />
  );
}
