import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { AgentStatus, AppSettings, PermissionProfile } from '../types';
import { Toggle } from '../components/Toggle';

/** Which profile this machine's password selects now. Mirrors the agent's rule
 *  (`select_profile` in agent/src/permissions.rs): the generated password this
 *  app shows means attended, one that is set but never shown unattended. Null
 *  when the app cannot tell. */
export function profileInUseFor(
  password: AgentStatus['password'], passwordSet: AgentStatus['password_set'],
): PermissionProfile | null {
  if (password) return 'attended';
  return passwordSet ? 'unattended' : null;
}

/** Whether someone here is asked before a connection with that password.
 *  Mirrors `AppSettings::asks`. */
export const asks = (s: AppSettings, p: PermissionProfile) =>
  p === 'attended' ? s.show_approval_dialog : s.ask_with_own_password ?? s.show_approval_dialog;

export interface TableRow {
  label: string;
  note?: string;
  value: (p: PermissionProfile) => boolean;
  set: (p: PermissionProfile, v: boolean) => void;
}

const PROFILES: PermissionProfile[] = ['attended', 'unattended'];

/** What each of the two passwords lets someone do. */
export function PermissionTable({ first, rows, settings, inUse }: {
  first: ReactNode; rows: TableRow[]; settings: AppSettings; inUse: PermissionProfile | null;
}) {
  const { t } = useTranslation('settings');
  return (
    <table data-pd-set-table>
      <thead>
        <tr>
          <th scope="col">{first}</th>
          {PROFILES.map(p => (
            <th key={p} scope="col" data-profile={p}>
              {t(`settings:access.${p}`)}
              <small>{t(asks(settings, p) ? 'settings:access.youApprove' : `settings:access.${p}Open`)}</small>
              {inUse === p && <span data-pd-set-now>{t('settings:access.inUse')}</span>}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(r => (
          <tr key={r.label}>
            <th scope="row">{r.label}{r.note && <small>{r.note}</small>}</th>
            {PROFILES.map(p => (
              <td key={p}><Toggle label={`${r.label}: ${t(`settings:access.${p}`)}`} value={r.value(p)} onChange={v => r.set(p, v)} /></td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
