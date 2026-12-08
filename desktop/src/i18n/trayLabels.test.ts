import { describe, it, expect, vi, afterEach } from 'vitest';

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

import i18n from './index';
import { syncTrayLabels } from './trayLabels';

afterEach(async () => {
  invokeMock.mockReset();
  await i18n.changeLanguage('en');
});

describe('syncTrayLabels', () => {
  it('sends the tray labels at start, keeping {name} for Rust to fill in', async () => {
    invokeMock.mockResolvedValue(undefined);
    await i18n.changeLanguage('en');
    const stop = syncTrayLabels(i18n);
    expect(invokeMock).toHaveBeenCalledWith('set_tray_labels', { show: 'Show {name}', quit: 'Quit' });
    stop();
  });

  it('retitles the tray when the language changes', async () => {
    invokeMock.mockResolvedValue(undefined);
    const stop = syncTrayLabels(i18n);
    invokeMock.mockClear();
    await i18n.changeLanguage('ro');
    expect(invokeMock).toHaveBeenCalledTimes(1);
    const [, args] = invokeMock.mock.calls[0] as [string, { show: string; quit: string }];
    expect(args.show).toContain('{name}');
    expect(args.show).not.toBe('Show {name}');
    stop();
  });

  it('stops following the language once unsubscribed', async () => {
    invokeMock.mockResolvedValue(undefined);
    const stop = syncTrayLabels(i18n);
    stop();
    invokeMock.mockClear();
    await i18n.changeLanguage('ro');
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
