// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NotifyProvider } from '@pd/ui';
import '../i18n';
import { useSettings } from './useSettings';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('../lib/platform', () => ({ canHost: false, isAndroid: true, isMac: false }));

let now: ReturnType<typeof useSettings>;
function Probe() { now = useSettings(); return null; }
const open = async () => {
  const root = createRoot(document.createElement('div'));
  await act(async () => { root.render(<NotifyProvider><Probe /></NotifyProvider>); });
  return () => act(() => root.unmount());
};
afterEach(() => localStorage.clear());

describe('settings on the phone', () => {
  it('are still there after the app was closed', async () => {
    let close = await open();
    expect(now.loaded).toBe(true);
    expect(now.settings.image_quality).toBe('balanced');
    act(() => { now.updateSetting('image_quality', 'best'); });
    await act(() => new Promise(r => setTimeout(r, 600)));
    close();
    close = await open();
    expect(now.settings.image_quality).toBe('best');
    expect(now.settings.play_sound).toBe(true);
    expect(invoke).not.toHaveBeenCalled();
    close();
  });
});
