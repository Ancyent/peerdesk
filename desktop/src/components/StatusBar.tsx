import { useTranslation } from 'react-i18next';

interface StatusBarProps {
  approvalStatus: 'pending' | 'approved' | 'denied' | 'standalone';
  serverUrl: string | null;
}

export function StatusBar({ approvalStatus, serverUrl }: StatusBarProps) {
  const { t } = useTranslation('app');
  const isPending = approvalStatus === 'pending';
  const isDenied = approvalStatus === 'denied';

  const text = isDenied
    ? t('app:statusbar.accessDenied')
    : isPending
      ? t('app:statusbar.pendingApproval')
      : serverUrl
        ? t('app:statusbar.connectedTo', { host: serverUrl.replace(/^https?:\/\//, '') })
        : t('app:statusbar.standalone');

  // Tints of the theme's own status colours, so the bar follows light, dark
  // and uploaded themes. The old fixed teal gradient put #b2ebf2 text on
  // #00838f, about 3.5:1 at 10px.
  const tone = isDenied ? '--red' : isPending ? '--yellow' : '--accent';
  const background = `color-mix(in srgb, var(${tone}) 14%, var(--bg-sidebar))`;
  const color = isDenied ? 'var(--red)' : isPending ? 'var(--yellow)' : 'var(--text-2)';
  const dot = `var(${tone})`;

  return (
    <div
      style={{
        background,
        padding: '4px 16px',
        fontSize: 10,
        color,
        display: 'flex',
        alignItems: 'center',
        gap: 8,
      }}
    >
      <div
        style={{
          width: 6,
          height: 6,
          background: dot,
          borderRadius: '50%',
          flexShrink: 0,
          animation: !isPending && !isDenied ? 'pulsedot 2s infinite' : undefined,
        }}
      />
      {text}
      <style>{`@keyframes pulsedot{0%,100%{opacity:1}50%{opacity:.3}}`}</style>
    </div>
  );
}
