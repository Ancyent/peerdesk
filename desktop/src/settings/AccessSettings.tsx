import { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';
import { Button, useNotify } from '@pd/ui';
import type { AgentStatus, AppSettings, PermissionProfile, PermissionToggles } from '../types';
import { Toggle } from '../components/Toggle';
import { OwnPasswordDialog, ServicePasswordDialog, useConfirmPasswordReset } from './OwnPassword';
import { PermissionTable, asks, profileInUseFor, type TableRow } from './PermissionTable';
import { Group, ROW_BUTTON, Row, SwitchRow } from './ui';

export interface PageProps {
  settings: AppSettings;
  updateSetting: <K extends keyof AppSettings>(k: K, v: AppSettings[K]) => void;
  status: AgentStatus;
}

/** One permission in both profiles. The attended one lives in
 *  `attended_permissions`; the unattended one is the flat `allow_*` keys (see
 *  `AppSettings` in agent/src/config.rs). */
export function permissionRow(
  key: keyof PermissionToggles, label: string, note: string | undefined,
  { settings, updateSetting }: Pick<PageProps, 'settings' | 'updateSetting'>,
): TableRow {
  return {
    label, note,
    value: (p: PermissionProfile) => (p === 'unattended' ? settings[key] : settings.attended_permissions[key]),
    set: (p, v) => (p === 'unattended'
      ? updateSetting(key, v)
      : updateSetting('attended_permissions', { ...settings.attended_permissions, [key]: v })),
  };
}

const MINUTES = [5, 10, 15, 30, 60];

export function AccessSettings({ settings, updateSetting, status, onPasswordChanged }: PageProps & { onPasswordChanged: () => void }) {
  const { t } = useTranslation(['settings', 'home', 'notify']);
  const { notify } = useNotify();
  const [dialog, setDialog] = useState(false);
  const [resetting, setResetting] = useState(false);
  const confirmReset = useConfirmPasswordReset(status);

  if (status.managed_by_service) {
    return (
      <>
        <p data-pd-set-note>{t('settings:access.managed')}</p>
        <Group>
          <Row strong label={t('settings:password.title')} note={t('settings:password.byAdministrator')}>
            <Button variant="secondary" style={ROW_BUTTON} onClick={() => setDialog(true)}>{t('settings:password.howTo')}</Button>
          </Row>
        </Group>
        {dialog && <ServicePasswordDialog onClose={() => setDialog(false)} />}
      </>
    );
  }

  const isSet = status.password_set === true && !status.password;
  const asking = asks(settings, 'unattended');
  const minutes = settings.auto_disconnect_minutes;
  const row = (key: keyof PermissionToggles, label: string, note?: string) => permissionRow(key, label, note, { settings, updateSetting });

  const backToTemporary = async () => {
    if (!(await confirmReset())) return;
    setResetting(true);
    try {
      await invoke('reset_password');
      notify.success(t('settings:password.temporaryNow'));
      onPasswordChanged();
    } catch (e) {
      notify.error(t('notify:passwordResetFailed'), { detail: String(e) });
    } finally {
      setResetting(false);
    }
  };

  return (
    <>
      <Group title={t('settings:access.title')} note={t('settings:access.note')}>
        <PermissionTable
          first={t('settings:access.allow')} settings={settings} inUse={profileInUseFor(status.password, status.password_set)}
          rows={[
            row('allow_keyboard_mouse', t('settings:access.input')),
            row('allow_clipboard', t('settings:access.clipboard')),
            row('allow_file_transfer', t('settings:access.files')),
            row('allow_audio', t('settings:access.sound')),
          ]}
        />
      </Group>
      {settings.access_mode !== 'full' && (
        <p data-pd-set-note>{t(settings.access_mode === 'view_only' ? 'settings:access.onlyWatch' : 'settings:access.off')}</p>
      )}

      <Group>
        <Row
          strong label={t('settings:password.title')}
          note={t(!isSet ? 'settings:password.notSet' : asking ? 'settings:password.setAsks' : 'settings:password.setOpen')}
        >
          {isSet && <Button variant="ghost" loading={resetting} style={ROW_BUTTON} onClick={backToTemporary}>{t('settings:password.stop')}</Button>}
          <Button variant="secondary" style={ROW_BUTTON} onClick={() => setDialog(true)}>{t(isSet ? 'settings:password.changeDots' : 'settings:password.setDots')}</Button>
        </Row>
        <SwitchRow
          label={t('settings:access.lock')} note={t('settings:access.lockNote')}
          value={settings.lock_screen_after_session} onChange={v => updateSetting('lock_screen_after_session', v)}
        />
        <Row label={t('settings:access.idle')} note={t('settings:access.idleNote')}>
          {minutes !== null && (
            <select data-pd-select aria-label={t('settings:access.idleAfter')} value={minutes} onChange={e => updateSetting('auto_disconnect_minutes', Number(e.target.value))}>
              {[...new Set([...MINUTES, minutes])].sort((a, b) => a - b).map(n => <option key={n} value={n}>{t('settings:access.minutes', { n })}</option>)}
            </select>
          )}
          <Toggle label={t('settings:access.idle')} value={minutes !== null} onChange={v => updateSetting('auto_disconnect_minutes', v ? 30 : null)} />
        </Row>
      </Group>

      {dialog && (
        <OwnPasswordDialog
          isSet={isSet} asking={asking} onClose={() => setDialog(false)}
          onSaved={ask => { setDialog(false); updateSetting('ask_with_own_password', ask); onPasswordChanged(); }}
        />
      )}
    </>
  );
}
