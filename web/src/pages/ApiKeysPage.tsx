import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Group, InlineError, Input, Modal, Row, ROW_BUTTON, useConfirm, useNotify } from '@pd/ui';
import { Notice } from '@pd/machines';
import { OneTime } from '../components/OneTime';
import { PageHeader } from '../components/PageHeader';
import { useAuth } from '../auth/useAuth';
import { api, ApiError, type ApiKeyListOut } from '../api/client';
import { localizeError } from '../api/errors';
import { copyText } from '../lib/clipboard';
import { formatDate } from '../i18n/format';
import { isPlainLeftClick } from '../routing/paths';

interface Props {
  /** Deep-links to /machines?key=<id>, filtered to that key's machines. */
  onNavigateToMachines?: (keyId: string) => void;
}

export function ApiKeysPage({ onNavigateToMachines }: Props) {
  const { t } = useTranslation(['apikeys', 'common']);
  const { accessToken } = useAuth();
  const { notify } = useNotify();
  const confirm = useConfirm();
  const [keys, setKeys] = useState<ApiKeyListOut[]>([]);
  const [loading, setLoading] = useState(true);
  const [newName, setNewName] = useState('');
  const [autoApprove, setAutoApprove] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [revealTarget, setRevealTarget] = useState<ApiKeyListOut | null>(null);
  const [revealPassword, setRevealPassword] = useState('');
  const [revealError, setRevealError] = useState<string | null>(null);
  const [revealSubmitting, setRevealSubmitting] = useState(false);
  const [revealedKeys, setRevealedKeys] = useState<Record<string, string>>({});
  // The revealed key whose "Copy" was just used.
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const revealTitleId = useId();
  const nameFieldId = useId();
  const approveFieldId = useId();

  const load = () => {
    if (!accessToken) return;
    api.apiKeys.list(accessToken)
      .then(setKeys)
      .catch((e) => notify.error(t('notify:loadFailed'), { detail: localizeError(e) }))
      .finally(() => setLoading(false));
  };

  useEffect(() => { load(); }, [accessToken]);

  const handleCreate = async () => {
    if (!accessToken || !newName.trim()) return;
    setCreating(true);
    try {
      const created = await api.apiKeys.create(accessToken, newName.trim(), autoApprove);
      setNewKey(created.key);
      setNewName('');
      setAutoApprove(false);
      load();
      notify.success(t('notify:apiKeys.created'));
    } catch (e) {
      notify.error(t('notify:apiKeys.createFailed'), { detail: localizeError(e) });
    }
    finally { setCreating(false); }
  };

  const handleRevoke = async (key: ApiKeyListOut) => {
    if (!accessToken) return;

    const ok = await confirm({
      title: t('apikeys:revokeConfirm.title'),
      message: key.machine_count > 0
        ? t('apikeys:revokeConfirm.withMachines', { name: key.name, count: key.machine_count })
        : t('apikeys:revokeConfirm.noMachines', { name: key.name }),
      confirmLabel: t('apikeys:revokeConfirm.action'),
      cancelLabel: t('notify:cancel'),
      tone: 'danger',
    });
    if (!ok) return;

    try {
      await api.apiKeys.revoke(accessToken, key.id);
      notify.success(t('notify:apiKeys.revoked'));
      load();
    } catch (e) {
      notify.error(t('notify:apiKeys.revokeFailed'), { detail: localizeError(e) });
    }
  };

  const handleCopy = async (id: string, text: string) => {
    if (!(await copyText(text))) return;
    setCopiedId(id);
    // Guard against a second, later copy's timeout being clobbered by this
    // one: only clear if we're still the most recent "copied" id.
    setTimeout(() => setCopiedId(prev => (prev === id ? null : prev)), 2000);
  };

  const openReveal = (key: ApiKeyListOut) => {
    setRevealTarget(key);
    setRevealPassword('');
    setRevealError(null);
  };

  const closeReveal = () => {
    setRevealTarget(null);
    setRevealPassword('');
    setRevealError(null);
  };

  const handleRevealSubmit = async () => {
    if (!accessToken || !revealTarget || !revealPassword) return;
    setRevealSubmitting(true);
    setRevealError(null);
    try {
      const result = await api.apiKeys.reveal(accessToken, revealTarget.id, revealPassword);
      setRevealedKeys(prev => ({ ...prev, [revealTarget.id]: result.key }));
      closeReveal();
    } catch (e) {
      setRevealError(e instanceof ApiError && e.status === 403 ? t('apikeys:reveal.failed') : localizeError(e));
    } finally {
      setRevealSubmitting(false);
    }
  };

  return (
    <div data-pd-page>
      <PageHeader title={t('apikeys:title')} subtitle={t('apikeys:subtitle')} />

      <Group title={t('apikeys:newHeading')}>
        <div data-pd-form-row>
          <div>
            <label htmlFor={nameFieldId} className="pd-sr-only">{t('apikeys:nameLabel')}</label>
            <Input
              id={nameFieldId}
              value={newName}
              onChange={setNewName}
              placeholder={t('apikeys:namePlaceholder')}
              autoComplete="off"
              onKeyDown={e => { if (e.key === 'Enter' && !creating) void handleCreate(); }}
            />
          </div>
          <Button onClick={handleCreate} disabled={creating || !newName.trim()}>
            {creating ? t('apikeys:creating') : t('apikeys:create')}
          </Button>
        </div>
        <Row label={<label htmlFor={approveFieldId}>{t('apikeys:autoApprove')}</label>} note={t('apikeys:autoApproveNote')}>
          <input id={approveFieldId} type="checkbox" checked={autoApprove} onChange={e => setAutoApprove(e.target.checked)} />
        </Row>
      </Group>

      {newKey && (
        <OneTime
          key={newKey}
          title={t('apikeys:created.notice')} label={t('apikeys:title')} value={newKey}
          copy={t('apikeys:copy')} copied={t('apikeys:copied')} dismiss={t('apikeys:dismiss')}
          onDismiss={() => setNewKey(null)}
        >
          {t('apikeys:created.deployLabel')} <code style={{ overflowWrap: 'anywhere' }}>peerdesk-agent --server=YOUR_SERVER --api-key={newKey}</code>
        </OneTime>
      )}

      {loading && <p style={{ color: 'var(--text-2)' }}>{t('common:loading')}</p>}
      {!loading && keys.length === 0 && <Notice title={t('apikeys:empty')} />}

      {keys.length > 0 && (
        <Group title={t('apikeys:listHeading')}>
          {keys.map(k => (
            <Row
              key={k.id} strong
              label={<>{k.name}{k.auto_approve && <span data-pd-tag>{t('apikeys:autoApprove')}</span>}</>}
              note={
                <>
                  <code style={{ overflowWrap: 'anywhere', userSelect: revealedKeys[k.id] ? 'all' : undefined }}>{revealedKeys[k.id] ?? k.key_preview}</code>
                  {' · '}
                  {k.machine_count === 0 ? (
                    <span data-testid="key-machine-count">{t('apikeys:machineCount', { count: k.machine_count })}</span>
                  ) : (
                    <a
                      href={`/machines?key=${encodeURIComponent(k.id)}`}
                      data-testid="key-machine-count"
                      onClick={(e) => {
                        if (!isPlainLeftClick(e)) return;
                        e.preventDefault();
                        onNavigateToMachines?.(k.id);
                      }}
                      style={{ color: 'var(--accent)', textDecoration: 'none' }}
                    >
                      {t('apikeys:machineCount', { count: k.machine_count })}
                    </a>
                  )}
                  {k.last_used_at && <> · {t('apikeys:lastUsed', { date: formatDate(k.last_used_at) })}</>}
                </>
              }
            >
              {revealedKeys[k.id] ? (
                <Button onClick={() => handleCopy(k.id, revealedKeys[k.id])} style={ROW_BUTTON}>
                  {copiedId === k.id ? t('apikeys:copied') : t('apikeys:copy')}
                </Button>
              ) : (
                <Button variant="secondary" onClick={() => openReveal(k)} style={ROW_BUTTON}>{t('apikeys:reveal.action')}</Button>
              )}
              <Button variant="secondary" onClick={() => handleRevoke(k)} style={{ ...ROW_BUTTON, color: 'var(--red)' }}>{t('apikeys:revoke')}</Button>
            </Row>
          ))}
        </Group>
      )}

      <Modal open={revealTarget !== null} onClose={closeReveal} labelledBy={revealTitleId}>
        <div id={revealTitleId} style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-1)', marginBottom: 8 }}>
          {t('apikeys:reveal.title')}
        </div>
        <p style={{ fontSize: 13, color: 'var(--text-2)', marginBottom: 14, lineHeight: 1.5 }}>
          {t('apikeys:reveal.prompt')}
        </p>
        <Input
          type="password"
          label={t('apikeys:reveal.password')}
          autoComplete="current-password"
          value={revealPassword}
          onChange={setRevealPassword}
          style={{ padding: '7px 12px', fontSize: 13 }}
          onKeyDown={e => { if (e.key === 'Enter' && !revealSubmitting) void handleRevealSubmit(); }}
        />
        <div style={{ marginTop: 8 }}>
          <InlineError>{revealError}</InlineError>
        </div>
        <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
          <Button variant="secondary" onClick={closeReveal} style={{ flex: 1, fontSize: 13 }}>
            {t('notify:cancel')}
          </Button>
          <Button
            onClick={handleRevealSubmit}
            disabled={revealSubmitting || !revealPassword}
            style={{ flex: 1, fontSize: 13 }}
          >
            {t('apikeys:reveal.submit')}
          </Button>
        </div>
      </Modal>
    </div>
  );
}
