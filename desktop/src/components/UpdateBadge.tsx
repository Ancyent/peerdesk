import { useTranslation } from 'react-i18next';
import { useUpdate } from '../update/UpdateManager';

/** "Update available" in the title bar, a thin view over UpdateManager. Nothing
 *  when there is no update: the version is in Settings. It used to float over
 *  the bottom right corner, where it covered whatever the screen had there. */
export function UpdateBadge({ short = false }: { short?: boolean }) {
  const { t } = useTranslation(['app', 'settings']);
  const { latest, available, isAndroid, openDownloadPage, check } = useUpdate();
  if (!available) return null;

  const onClick = () => {
    if (isAndroid) { void openDownloadPage(); return; }
    void check(true); // re-open the dialog (clears the dismissed flag)
  };

  return (
    <button
      type="button"
      onClick={onClick}
      title={t('app:updateBadge.updateTooltip', { version: latest })}
      style={{
        marginRight: short ? 0 : 8, padding: '3px 10px', font: 'inherit', fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap',
        color: 'var(--accent)', background: 'color-mix(in srgb, var(--accent) 12%, transparent)',
        border: '1px solid var(--border)', borderRadius: 20, cursor: 'pointer',
      }}
    >
      {short ? t('settings:general.updateDots') : t('app:updateBadge.updateAvailable', { version: latest })}
    </button>
  );
}
