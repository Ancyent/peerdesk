import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { Button, Group } from '@pd/ui';
import { useSessionStyles } from '@pd/viewer';
import { useAgentContext, useSettingsContext } from '../context/AppContext';
import { asks, profilesInUse } from '../settings/PermissionTable';
import type { AppSettings } from '../types';
import { MacPermissionRows } from './MacPermissionRows';
import type { MacPermissions } from './macPermissions';
import { canControl, formatDuration, formatWhen, useNow, type PastConnection, type Visitor } from './visitor';

interface Props {
  visitor: Visitor | null;
  /** What macOS allows; null on other systems. */
  mac?: MacPermissions | null;
  onSetUp: () => void;
}

const MODES = [
  ['full', 'home:access.full', 'home:host.fullNote'],
  ['view_only', 'home:access.viewOnly', 'home:host.viewOnlyNote'],
  ['no_incoming', 'home:access.none', 'home:host.noneNote'],
] as const satisfies ReadonlyArray<readonly [AppSettings['access_mode'], string, string]>;

const OUTCOMES: Record<Exclude<PastConnection['outcome'], 'connected'>, string> = {
  declined: 'home:host.declined', unanswered: 'home:host.unanswered', access_off: 'home:host.accessOff', screen_not_allowed: 'home:host.screenNotAllowed',
};

const H2 = { fontSize: 15, fontWeight: 600, color: 'var(--text-1)' } as const;

function Row({ when, from, could, lasted, live }: { when: string; from: ReactNode; could: string; lasted: string; live?: boolean }) {
  return (
    <tr>
      <td style={live ? { fontWeight: 600, color: 'var(--accent)' } : undefined}>{when}</td>
      <td>{from}</td>
      <td>{could}</td>
      <td data-pd-host-for>{lasted}</td>
    </tr>
  );
}

/** Who can use this machine, and who did. */
export function HostAccessPage({ visitor, mac = null, onSetUp }: Props) {
  useSessionStyles();
  const { t, i18n } = useTranslation('home');
  const { status } = useAgentContext();
  const { settings, updateSetting } = useSettingsContext();
  const [past, setPast] = useState<PastConnection[] | null>(null);
  const now = useNow(visitor !== null);

  // A refused request changes no visitor, so the list is also asked for again.
  useEffect(() => {
    let gone = false;
    const load = () => {
      invoke<PastConnection[]>('connection_history')
        .then((rows) => { if (!gone) setPast(Array.isArray(rows) ? rows : []); })
        .catch(() => { if (!gone) setPast(rows => rows ?? []); });
    };
    load();
    const timer = setInterval(load, 5_000);
    return () => { gone = true; clearInterval(timer); };
  }, [visitor]);

  // The service takes its settings from the administrator, not from this app.
  const managed = status.managed_by_service !== null && status.managed_by_service !== undefined;
  const inUse = profilesInUse(status);
  const own = inUse.includes('unattended');
  const unattended = own && !asks(settings, 'unattended');
  const note = own && !inUse.includes('attended') ? (unattended ? 'home:host.noteOwn' : 'home:host.noteAsks')
    : !asks(settings, 'attended') ? 'home:host.noteOpen' : unattended ? 'home:host.noteBoth' : 'home:host.noteAsks';
  const mode = MODES.find(m => m[0] === settings.access_mode) ?? MODES[0];
  const rows = (past ?? []).filter(p => !(visitor && p.outcome === 'connected' && p.at === visitor.since));
  const who = (p: { name: string | null; remote_ip: string }) => (p.name
    ? <><span style={{ display: 'block', color: 'var(--text-1)' }}>{p.name}</span><small>{p.remote_ip}</small></>
    : p.remote_ip);
  const could = (control: boolean) => t(control ? 'home:access.full' : 'home:access.viewOnly');

  return (
    <>
      <div>
        <h1 style={{ fontSize: 22, fontWeight: 700, letterSpacing: '-0.01em', color: 'var(--text-1)' }}>{t('home:host.title')}</h1>
        <p style={{ marginTop: 2, color: 'var(--text-2)' }}>
          {t(managed ? 'home:serviceManaged' : note)}
        </p>
      </div>

      {!managed && (
        <section>
          <h2 style={{ ...H2, marginBottom: 10 }}>{t('home:host.whatTheyCan')}</h2>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 14 }}>
            <div data-pd-seg role="group" aria-label={t('home:host.whatTheyCan')}>
              {MODES.map(([value, label]) => (
                <button key={value} type="button" aria-pressed={value === mode[0]} onClick={() => updateSetting('access_mode', value)}>
                  {t(label)}
                </button>
              ))}
            </div>
            <span style={{ flex: '1 1 220px', color: 'var(--text-2)' }}>{t(mode[0] === 'full' && mac && !mac.control ? 'home:mac.needsControl' : mode[2])}</span>
          </div>
        </section>
      )}

      {mac && (
        <section>
          <h2 style={{ ...H2, marginBottom: 10 }}>{t('home:mac.title')}</h2>
          <Group><MacPermissionRows now={mac} /></Group>
        </section>
      )}

      <section>
        <h2 style={{ ...H2, marginBottom: 6 }}>{t('home:host.whoConnected')}</h2>
        {visitor || rows.length > 0 ? (
          <table data-pd-table data-pd-host-table>
            <thead>
              <tr>
                <th scope="col">{t('home:host.when')}</th>
                <th scope="col">{t('home:host.from')}</th>
                <th scope="col">{t('home:host.could')}</th>
                <th scope="col" data-pd-host-for>{t('home:host.for')}</th>
              </tr>
            </thead>
            <tbody>
              {visitor && (
                <Row
                  live when={t('home:host.now')} from={who(visitor)} could={could(canControl(visitor))}
                  lasted={formatDuration(now - visitor.since, t)}
                />
              )}
              {rows.map((p, i) => (
                <Row
                  key={`${p.at}-${i}`} when={formatWhen(p.at, i18n.language)} from={who(p)}
                  could={p.outcome === 'connected' ? could(p.control) : t(OUTCOMES[p.outcome])}
                  lasted={p.outcome === 'connected' && p.seconds !== null ? formatDuration(p.seconds, t) : '–'}
                />
              ))}
            </tbody>
          </table>
        ) : past !== null && (
          <p style={{ color: 'var(--text-2)' }}>{t('home:host.nobodyYet')}</p>
        )}
      </section>

      {!managed && (
        <section style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 14 }}>
          <div style={{ flex: '1 1 280px' }}>
            <h2 style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-1)' }}>{t('home:host.unattended')}</h2>
            <p style={{ color: 'var(--text-2)' }}>{t(unattended ? 'home:host.unattendedOn' : own ? 'home:host.unattendedAsks' : 'home:host.unattendedNote')}</p>
          </div>
          <Button variant="secondary" onClick={onSetUp} style={{ padding: '8px 13px', fontSize: 13 }}>{t(own ? 'home:host.change' : 'home:host.setUp')}</Button>
        </section>
      )}
    </>
  );
}
