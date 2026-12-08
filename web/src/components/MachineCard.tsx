import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Button, InlineError, Input, styleOnce, surfaceStyle } from '@pd/ui';
import { api, ApiError, type MachineOut } from '../api/client';
import { useAuth } from '../auth/useAuth';
import { localizeError } from '../api/errors';
import { pathFor, isPlainLeftClick } from '../routing/paths';

/* Hover moved out of onMouseEnter/onMouseLeave handlers and into a real :hover
 * rule. The imperative version wrote inline styles and then cleared them to '',
 * which meant hover state could survive a re-render, and it had to repeat the
 * colour logic in two places. */
const CSS = `
[data-pd-machine] {
  overflow: hidden;
  cursor: pointer;
  padding: 0;
  transition: transform 180ms ease-out, border-color 180ms ease-out;
}
[data-pd-machine]:hover { transform: translateY(-3px); border-color: var(--border); }
[data-pd-machine][data-offline='1'] { opacity: 0.55; }

@media (prefers-reduced-motion: reduce) {
  [data-pd-machine] { transition: border-color 180ms ease-out; }
  [data-pd-machine]:hover { transform: none; }
  [data-pd-scan] { animation: none; }
}
`;

interface Props {
  machine: MachineOut;
  onConnect: (machine: MachineOut) => void;
  onDelete?: (id: string) => void;
  onForget?: (machine: MachineOut) => void;
  /** Shown in the Inactive / Uninstalled tab: removing it is the main action. */
  cleanup?: 'inactive' | 'uninstalled';
}

function getOsIcon(os: string | null): string {
  const s = os?.toLowerCase() ?? '';
  if (s.includes('windows')) return '🪟';
  if (s.includes('mac')) return '🍎';
  return '🐧';
}

function formatLastSeen(ts: string | null, t: TFunction): string {
  if (!ts) return '';
  const m = Math.floor((Date.now() - new Date(ts).getTime()) / 60000);
  if (m < 1) return t('machines:card.justNow');
  if (m < 60) return t('machines:card.minutesShort', { n: m });
  const h = Math.floor(m / 60);
  if (h < 24) return t('machines:card.hoursShort', { n: h });
  return t('machines:card.daysShort', { n: Math.floor(h / 24) });
}

const UNIT_MINUTES: Record<string, number> = { m: 1, h: 60, d: 1440, w: 10080 };

/** Mirrors the server: <integer><m|h|d|w>, 5m..90d inclusive. Returns the
 *  normalized value, or null when invalid. */
function normalizeInterval(raw: string): string | null {
  const v = raw.trim().toLowerCase();
  const m = /^(\d+)([mhdw])$/.exec(v);
  if (!m) return null;
  const minutes = parseInt(m[1], 10) * UNIT_MINUTES[m[2]];
  if (minutes < 5 || minutes > 90 * 1440) return null;
  return v;
}

function UpdatePolicy({ machine }: { machine: MachineOut }) {
  const { t } = useTranslation('machines');
  const { accessToken } = useAuth();
  const [autoUpdate, setAutoUpdate] = useState(machine.auto_update);
  const [saved, setSaved] = useState(machine.update_check_interval);
  const [draft, setDraft] = useState(machine.update_check_interval);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const units = t('machines:card.update.units');

  const save = async (body: { auto_update?: boolean; update_check_interval?: string }) => {
    if (!accessToken) return false;
    setBusy(true);
    try {
      const out = await api.machines.setUpdatePolicy(accessToken, machine.id, body);
      setAutoUpdate(out.auto_update);
      setSaved(out.update_check_interval);
      // Only an interval save settles the field; a toggle save must not wipe
      // an interval the admin is still typing.
      if (body.update_check_interval !== undefined) setDraft(out.update_check_interval);
      setError('');
      return true;
    } catch (e) {
      // 422 = the server rejected the interval (its text is English-only).
      setError(e instanceof ApiError && e.status === 422 && body.update_check_interval !== undefined
        ? t('machines:card.update.invalid', { units })
        : localizeError(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const saveInterval = () => {
    const v = normalizeInterval(draft);
    if (!v) { setError(t('machines:card.update.invalid', { units })); return; }
    void save({ update_check_interval: v });
  };

  return (
    <div style={{ marginBottom: 11, display: 'flex', flexDirection: 'column', gap: 6 }}>
      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--text-2)' }}>
        <input
          type="checkbox" role="switch" checked={autoUpdate} disabled={busy}
          onChange={e => void save({ auto_update: e.target.checked })}
        />
        {t('machines:card.update.auto')}
      </label>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <Input
          type="text" value={draft} onChange={v => { setDraft(v); setError(''); }} disabled={busy} error={Boolean(error)}
          onKeyDown={e => { if (e.key === 'Enter') saveInterval(); }}
          style={{ fontSize: 12, padding: '5px 8px' }}
        />
        <Button variant="secondary" aria-label={t('machines:card.update.saveInterval')} onClick={saveInterval}
                disabled={busy || draft === saved} style={{ fontSize: 11, padding: '5px 10px' }}>
          {t('machines:card.update.save')}
        </Button>
      </div>
      <div style={{ fontSize: 10, color: 'var(--text-3)' }}>{units}</div>
      <InlineError size={11}>{error}</InlineError>
    </div>
  );
}

/** The card's delete control. It used to read "···", which looks like a
 *  "more" menu rather than a delete. */
function TrashIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden style={{ display: 'block' }}>
      <path d="M2.5 4h11M6.5 4V2.5h3V4M4 4l.7 9.5h6.6L12 4M6.8 6.5v4.5M9.2 6.5v4.5"
            fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function MachineCard({ machine: m, onConnect, onDelete, onForget, cleanup }: Props) {
  const { t } = useTranslation('machines');
  const { role } = useAuth();
  styleOnce('pd-machine-card', CSS);

  const icon = getOsIcon(m.os);
  const online = m.is_online;
  const saved = m.has_saved_password;
  const uninstalled = !online && Boolean(m.uninstalled_at);
  const removable = Boolean(cleanup && onDelete && role === 'admin');

  return (
    <div data-pd-machine data-offline={online ? undefined : '1'} style={surfaceStyle('card')}>
      {/* Thumbnail. The gradient was three hardcoded navy pairs, one per OS,
          which stayed dark in the light theme; it reads off tokens now. */}
      <div style={{ height: 110, position: 'relative', overflow: 'hidden', background: 'var(--bg-raised)' }}>
        <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 46, opacity: 0.15 }}>{icon}</div>
        <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(180deg, transparent 30%, var(--bg-surface) 100%)' }} />
        {online && (
          <div data-pd-scan style={{ position: 'absolute', left: 0, right: 0, height: 1, background: 'linear-gradient(90deg, transparent, var(--accent), transparent)', animation: 'scan-line 4s linear infinite' }} />
        )}
        <div style={{
          position: 'absolute', top: 10, left: 12, borderRadius: 20, padding: '3px 10px',
          fontSize: 10, fontWeight: 600, color: 'var(--text-2)',
          display: 'flex', alignItems: 'center', gap: 6,
          background: 'var(--chrome-bg)',
          border: '1px solid var(--border-dim)',
          // Both spellings: WebKitGTK only ships the prefixed one.
          backdropFilter: 'blur(6px)', WebkitBackdropFilter: 'blur(6px)',
        }}>
          <div style={{ width: 5, height: 5, borderRadius: '50%', background: online ? 'var(--green)' : 'var(--text-3)', boxShadow: online ? '0 0 5px var(--green)' : 'none', animation: online ? 'pulse-dot 2s infinite' : 'none' }} />
          {online
            ? t('machines:card.online')
            : uninstalled
              ? t('machines:card.uninstalled', { time: formatLastSeen(m.uninstalled_at ?? null, t) })
              : t('machines:card.offline')}
        </div>
      </div>

      {/* Body */}
      <div style={{ padding: '13px 15px 15px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
          <span style={{ fontSize: 22 }}>{icon}</span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <a
              href={pathFor('viewer', m.id)}
              onClick={e => {
                if (!isPlainLeftClick(e)) return;
                e.preventDefault();
                if (online) onConnect(m);
              }}
              style={{ display: 'block', fontSize: 13, fontWeight: 600, color: 'var(--text-1)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', textDecoration: 'none' }}
            >{m.name}</a>
            <div style={{ fontSize: 10, color: 'var(--text-3)', fontFamily: 'monospace', marginTop: 2, letterSpacing: 1 }}>
              {m.peer_id.replace(/(\d{3})(\d{3})(\d{3})/, '$1 · $2 · $3')}
            </div>
          </div>
        </div>
        <div style={{ fontSize: 10, color: 'var(--text-2)', marginBottom: 11 }}>
          {m.os ?? t('machines:card.defaultOs')}{!online && m.last_seen_at ? ` · ${t('machines:card.offlineSince', { time: formatLastSeen(m.last_seen_at, t) })}` : online ? ` · ${t('machines:card.lastActivityNow')}` : ''}
        </div>
        <div style={{ fontSize: 10, color: 'var(--text-3)', marginBottom: 11 }}>
          {t('machines:card.update.version', { version: m.agent_version ? `v${m.agent_version}` : '—' })}
        </div>
        {role === 'admin' && <UpdatePolicy key={`${m.id}:${m.auto_update}:${m.update_check_interval}`} machine={m} />}
        {removable ? (
          <Button variant="danger" onClick={() => onDelete!(m.id)}
                  style={{ width: '100%', fontSize: 12, padding: '8px 0' }}>
            🗑 {t('machines:card.removeFromList')}
          </Button>
        ) : (
        <div style={{ display: 'flex', gap: 8 }}>
          <Button
            variant="primary"
            disabled={!online}
            onClick={() => online && onConnect(m)}
            style={{ flex: 1, fontSize: 12, padding: '8px 0' }}
          >
            {online ? (saved ? t('machines:card.connectSaved') : t('machines:card.connect')) : t('machines:card.offline')}
          </Button>
          {saved && onForget && (
            <Button variant="secondary" onClick={() => onForget(m)}
                    title={t('machines:card.forgetPassword')} aria-label={t('machines:card.forgetPassword')}
                    style={{ fontSize: 12, padding: '8px 12px' }}>🔑✕</Button>
          )}
          {onDelete && (
            <Button variant="secondary" onClick={() => onDelete(m.id)}
                    title={t('machines:card.deleteMachine')} aria-label={t('machines:card.deleteMachine')}
                    style={{ fontSize: 12, padding: '8px 12px' }}><TrashIcon /></Button>
          )}
        </div>
        )}
      </div>
    </div>
  );
}
