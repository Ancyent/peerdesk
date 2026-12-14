import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Group, styleOnce } from '@pd/ui';
import { useSettingsContext } from '../context/AppContext';
import { MacPermissionRows } from '../host/MacPermissionRows';
import { lastAccess } from '../host/lastAccess';
import { useMacPermissions } from '../host/macPermissions';
import { isMac } from '../lib/platform';
import { MAC_BAR } from '../components/macButtons';

const DONE = 'pd-first-screen';

/** Only a Mac has something to ask for before others can use it. */
export const firstTime = () => {
  try { return isMac && localStorage.getItem(DONE) === null; } catch { return false; }
};

const CSS = `
[data-pd-first] { display: flex; flex: 1; flex-direction: column; min-height: 0; overflow-y: auto; font-size: 13px; line-height: 1.45; color: var(--text-1); background: var(--bg-base); }
[data-pd-first] :is(h1, p) { margin: 0; }
[data-pd-first] main { display: flex; flex: 1; flex-direction: column; gap: 24px; box-sizing: border-box; width: 100%; max-width: 680px; margin: 0 auto; padding: 12px 32px 32px; }
[data-pd-first] svg[data-pd-first-line] { width: 100%; height: 48px; color: var(--accent); }
[data-pd-uses] { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
[data-pd-uses] > button { display: flex; flex-direction: column; gap: 3px; padding: 15px 18px; font: inherit; text-align: left; color: var(--text-2); background: var(--bg-hover); border: 2px solid transparent; border-radius: 14px; cursor: pointer; }
[data-pd-uses] > button > strong { font-size: 15px; font-weight: 600; color: var(--text-1); }
[data-pd-uses] > button[aria-pressed='true'] { background: color-mix(in srgb, var(--accent) 12%, transparent); border-color: var(--accent); }
`;

/** Asked once: whether others will connect to this Mac, and then what macOS has
 *  to allow for it. */
export function FirstScreen({ onDone }: { onDone: () => void }) {
  styleOnce('pd-desktop-first', CSS);
  const { t } = useTranslation('home');
  const { settings, loaded, updateSetting } = useSettingsContext();
  const mac = useMacPermissions();
  const [picked, setPicked] = useState<'host' | 'view' | null>(null);
  if (!loaded) return <div data-pd-first />;

  const off = settings.access_mode === 'no_incoming';
  const host = (picked ?? (off ? 'view' : 'host')) === 'host';
  const ready = !host || (mac?.screen && mac.control);
  const go = () => {
    if (host === off) updateSetting('access_mode', host ? lastAccess() : 'no_incoming');
    try { localStorage.setItem(DONE, '1'); } catch { /* asked again next time */ }
    onDone();
  };
  const use = (which: 'host' | 'view', on: boolean, title: string, note: string) => (
    <button type="button" aria-pressed={on} onClick={() => setPicked(which)}><strong>{title}</strong><span>{note}</span></button>
  );

  return (
    <div data-pd-first>
      <div data-tauri-drag-region style={{ flex: 'none', height: MAC_BAR }} />
      <main>
        <svg data-pd-first-line aria-hidden viewBox="0 0 616 48" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
          <rect x="4" y="4" width="54" height="34" rx="4" /><path d="M1 46h60" />
          <rect x="556" y="2" width="56" height="34" rx="4" /><path d="M571 46h26" />
          <path d="M84 24h446" strokeDasharray={ready ? undefined : '2 10'} />
          <g fill="currentColor" stroke="none"><circle cx="31" cy="21" r="5" /><circle cx="584" cy="19" r="5" /></g>
        </svg>
        <div>
          <h1 style={{ fontSize: 24, fontWeight: 700, letterSpacing: '-0.01em' }}>{t('home:first.title')}</h1>
          <p style={{ marginTop: 4, fontSize: 14, color: 'var(--text-2)' }}>{t('home:first.note')}</p>
        </div>
        <div data-pd-uses>
          {use('view', !host, t('home:first.view'), t('home:first.viewNote'))}
          {use('host', host, t('home:first.host'), t('home:first.hostNote'))}
        </div>
        {host ? mac && <Group><MacPermissionRows now={mac} /></Group>
          : <p style={{ padding: '14px 18px', borderRadius: 14, color: 'var(--text-2)', background: 'var(--bg-hover)' }}>{t('home:first.nothing')}</p>}
        <div style={{ flex: 1 }} />
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 14 }}>
          {!ready && <span style={{ color: 'var(--text-2)' }}>{t('home:first.later')}</span>}
          <Button onClick={go}>{t('home:first.continue')}</Button>
        </div>
      </main>
    </div>
  );
}
