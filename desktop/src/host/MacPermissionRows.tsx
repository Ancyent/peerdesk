import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Row, useNotify } from '@pd/ui';
import { Icon } from '@pd/machines';
import { allowOnMac, reopenOnMac, type MacPermissions } from './macPermissions';

const ROWS = [
  ['screen', 'home:mac.screen', 'home:mac.screenOn', 'home:mac.screenOff'],
  ['control', 'home:mac.control', 'home:mac.controlOn', 'home:mac.controlOff'],
] as const satisfies ReadonlyArray<readonly ['screen' | 'control', string, string, string]>;

/** The two things macOS has to allow, each with its state or the way to it.
 *  For inside a Group. */
export function MacPermissionRows({ now }: { now: MacPermissions }) {
  const { t } = useTranslation(['home', 'notify']);
  const { notify } = useNotify();
  // Sent to System Settings, and it still does not count: either the app has
  // to be opened again, or the list there has an earlier copy of it.
  const [asked, setAsked] = useState<Partial<Record<'screen' | 'control', true>>>({});
  const reopenButton = (
    <Button
      style={{ flex: 'none', padding: '8px 13px', fontSize: 13 }}
      onClick={() => { reopenOnMac().catch(e => notify.error(t('notify:macReopenFailed'), { detail: String(e) })); }}
    >
      {t('home:mac.reopen')}
    </Button>
  );
  return ROWS.map(([what, name, on, off]) => {
    const reopen = what === 'control' && !now.control && now.reopen;
    return (
    <Row key={what} strong label={t(name)} note={t(now[what] ? on : reopen ? 'home:mac.controlReopen' : asked[what] ? 'home:mac.stillOff' : off)}>
      {now[what] ? (
        <span style={{ display: 'flex', flex: 'none', alignItems: 'center', gap: 6, fontWeight: 500, color: 'var(--green)' }}>
          <Icon name="check" size={18} />{t('home:mac.allowed')}
        </span>
      ) : reopen ? reopenButton : (
        <span style={{ display: 'flex', flex: 'none', flexDirection: 'column', gap: 6 }}>
          <Button
            variant="secondary" style={{ flex: 'none', padding: '8px 13px', fontSize: 13 }} aria-label={t('home:mac.openFor', { what: t(name) })}
            onClick={() => {
              allowOnMac(what).then(() => setAsked(was => ({ ...was, [what]: true })))
                .catch(e => notify.error(t('notify:macSettingsFailed'), { detail: String(e) }));
            }}
          >
            {t('home:mac.open')}
          </Button>
          {asked[what] && reopenButton}
        </span>
      )}
    </Row>
    );
  });
}
