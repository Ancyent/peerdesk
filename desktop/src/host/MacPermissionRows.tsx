import { useTranslation } from 'react-i18next';
import { Button, Row, useNotify } from '@pd/ui';
import { Icon } from '@pd/machines';
import { allowOnMac, type MacPermissions } from './macPermissions';

const ROWS = [
  ['screen', 'home:mac.screen', 'home:mac.screenOn', 'home:mac.screenOff'],
  ['control', 'home:mac.control', 'home:mac.controlOn', 'home:mac.controlOff'],
] as const satisfies ReadonlyArray<readonly [keyof MacPermissions, string, string, string]>;

/** The two things macOS has to allow, each with its state or the way to it.
 *  For inside a Group. */
export function MacPermissionRows({ now }: { now: MacPermissions }) {
  const { t } = useTranslation(['home', 'notify']);
  const { notify } = useNotify();
  return ROWS.map(([what, name, on, off]) => (
    <Row key={what} strong label={t(name)} note={t(now[what] ? on : off)}>
      {now[what] ? (
        <span style={{ display: 'flex', flex: 'none', alignItems: 'center', gap: 6, fontWeight: 500, color: 'var(--green)' }}>
          <Icon name="check" size={18} />{t('home:mac.allowed')}
        </span>
      ) : (
        <Button
          variant="secondary" style={{ flex: 'none', padding: '8px 13px', fontSize: 13 }} aria-label={t('home:mac.openFor', { what: t(name) })}
          onClick={() => { allowOnMac(what).catch(e => notify.error(t('notify:macSettingsFailed'), { detail: String(e) })); }}
        >
          {t('home:mac.open')}
        </Button>
      )}
    </Row>
  ));
}
