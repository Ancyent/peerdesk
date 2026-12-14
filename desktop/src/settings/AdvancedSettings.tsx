import { useTranslation } from 'react-i18next';
import { TOOLBAR_POSITIONS, VIDEO_FORMATS, formatPeerId, toToolbarPosition, toVideoFormat } from '@pd/viewer';
import { CopyButton } from '../components/CopyButton';
import { LogPanel } from '../components/LogPanel';
import { StatusPill, approvalTone } from '../components/StatusPill';
import { canHost, systemName } from '../lib/platform';
import { useUpdate } from '../update/UpdateManager';
import { VIEW_MODES, toViewMode } from '../sessions/prefs';
import type { PermissionProfile } from '../types';
import { permissionRow, type PageProps } from './AccessSettings';
import { PermissionTable, asks, profilesInUse } from './PermissionTable';
import { ChoiceRow, Group, ROW_BUTTON, Row, SwitchRow } from '@pd/ui';

export function AdvancedSettings({ settings, updateSetting, status }: PageProps) {
  const { t } = useTranslation('settings');
  const { current } = useUpdate();

  const setAsk = (p: PermissionProfile, v: boolean) => {
    if (p === 'unattended') { updateSetting('ask_with_own_password', v); return; }
    // Undecided, the other one follows this: it keeps what it says now.
    if (settings.ask_with_own_password == null) updateSetting('ask_with_own_password', asks(settings, 'unattended'));
    updateSetting('show_approval_dialog', v);
  };

  return (
    <>
      {canHost && (
        <Group title={t('settings:advanced.here')}>
          {!status.managed_by_service && (
            <PermissionTable
              first="" settings={settings} inUse={profilesInUse(status)}
              rows={[
                { label: t('settings:advanced.ask'), note: t('settings:advanced.askNote'), value: p => asks(settings, p), set: setAsk },
                permissionRow('allow_terminal', t('settings:advanced.terminal'), t('settings:advanced.terminalNote'), { settings, updateSetting }),
              ]}
            />
          )}
          <SwitchRow
            label={t('settings:advanced.hostBar')} note={t('settings:advanced.hostBarNote')}
            value={settings.show_host_bar} onChange={v => updateSetting('show_host_bar', v)}
          />
          {!status.managed_by_service && (
            <SwitchRow
              label={t('settings:advanced.cursor')} note={t('settings:advanced.cursorNote')}
              value={settings.show_remote_cursor} onChange={v => updateSetting('show_remote_cursor', v)}
            />
          )}
        </Group>
      )}

      <Group title={t('settings:advanced.there')}>
        <ChoiceRow
          label={t('settings:advanced.size')} value={toViewMode(settings.view_mode)}
          options={VIEW_MODES.map(m => ({ value: m, label: t(`settings:advanced.${m}`) }))}
          onChange={v => updateSetting('view_mode', v)}
        />
        <ChoiceRow
          label={t(canHost ? 'settings:advanced.bar' : 'settings:advanced.barSideways')}
          value={canHost || settings.toolbar_position === 'left' ? toToolbarPosition(settings.toolbar_position) : 'right'}
          // Upright they are at the bottom, where a thumb is.
          options={(canHost ? TOOLBAR_POSITIONS : ['left', 'right'] as const).map(p => ({ value: p, label: t(`settings:advanced.${p}`) }))}
          onChange={v => updateSetting('toolbar_position', v)}
        />
        <ChoiceRow
          label={t('settings:advanced.codec')} note={t('settings:advanced.codecNote')} value={toVideoFormat(settings.codec)}
          options={VIDEO_FORMATS.map(f => ({ value: f, label: f === 'h264' ? 'H.264' : t('settings:advanced.auto') }))}
          onChange={v => updateSetting('codec', v)}
        />
        <Row label={t('settings:advanced.hardware')}><span data-pd-set-value>{t('settings:advanced.notYet')}</span></Row>
      </Group>

      <Group title={t('settings:advanced.machine')}>
        {status.peer_id && (
          <Row label={t('settings:advanced.id')}>
            <span data-pd-set-value style={{ fontVariantNumeric: 'tabular-nums' }}>{formatPeerId(status.peer_id)}</span>
            <CopyButton text={status.peer_id} label={t('settings:copy')} style={ROW_BUTTON} />
          </Row>
        )}
        {/* The service does not say. */}
        {canHost && !status.managed_by_service && (
          <Row label={t('settings:advanced.onServer')}>
            <StatusPill tone={approvalTone(status.approval_status)} dot>{t(`settings:advanced.state.${status.approval_status}`)}</StatusPill>
          </Row>
        )}
        <Row label={t('settings:advanced.system')}><span data-pd-set-value>{systemName()}</span></Row>
        <Row label={t('settings:advanced.version')}><span data-pd-set-value>{current || '–'}</span></Row>
      </Group>

      {/* Of the host, which a phone is not. */}
      {canHost && <LogPanel />}
    </>
  );
}
