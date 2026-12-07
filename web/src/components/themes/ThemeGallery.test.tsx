// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ConfirmProvider, NotifyProvider } from '@pd/ui';
import '../../i18n';

const list = vi.fn();
const upload = vi.fn();
const activate = vi.fn();
const deactivate = vi.fn();
const remove = vi.fn();
const template = vi.fn();
const asset = vi.fn();

vi.mock('../../api/client', () => {
  class ApiError extends Error {
    status: number;
    detail?: unknown;
    constructor(status: number, message: string, detail?: unknown) {
      super(message);
      this.status = status;
      this.detail = detail;
    }
  }
  return {
    ApiError,
    api: {
      themes: {
        list: (...a: unknown[]) => list(...a),
        upload: (...a: unknown[]) => upload(...a),
        activate: (...a: unknown[]) => activate(...a),
        deactivate: (...a: unknown[]) => deactivate(...a),
        remove: (...a: unknown[]) => remove(...a),
        template: (...a: unknown[]) => template(...a),
        asset: (...a: unknown[]) => asset(...a),
      },
    },
  };
});
vi.mock('../../auth/useAuth', () => ({ useAuth: () => ({ accessToken: 'tok', role: 'admin', activeAccountId: 'acct' }) }));

import { ApiError } from '../../api/client';
import { ThemeGallery } from './ThemeGallery';

const SWATCH = { dark: { '--accent': '#1166cc' }, light: { '--accent': '#1166cc' } };

function theme(over: Record<string, unknown> = {}) {
  return {
    id: 't1', theme_key: 'ocean', name: 'Ocean', version: '1.2.0', author_name: 'Tester',
    schema_version: 1, surface_version: 2, validated_surface: 2, checksum: 'c'.repeat(64),
    total_bytes: 2048, archive_bytes: 1024, is_active: true, created_by_id: 'u',
    created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
    manifest: { description: 'Blue.', preview: [] }, asset_base: 'themes/t1/assets/c/',
    swatch: SWATCH, invalid_at: null, invalid_issues: null, ...over,
  };
}

function listing(themes = [theme()]) {
  return {
    themes,
    builtin: {
      theme_key: 'aurora-glass', name: 'Aurora Glass', version: '1.0.0', author_name: 'PeerDesk',
      description: 'Built in.', swatch: SWATCH, is_active: !themes.some(t => t.is_active),
    },
    usage: { count: themes.length, bytes: 2048 },
    limits: { max_themes: 20, max_bytes: 200 * 1024 * 1024, max_archive_bytes: 20 * 1024 * 1024 },
    surface: 2,
  };
}

let root: Root | null = null;

async function render() {
  const c = document.createElement('div');
  document.body.appendChild(c);
  root = createRoot(c);
  await act(async () => {
    root!.render(<NotifyProvider><ConfirmProvider><ThemeGallery /></ConfirmProvider></NotifyProvider>);
  });
}

const buttons = () => [...document.querySelectorAll('button')];
const byText = (text: string) => buttons().find(b => b.textContent?.includes(text));

beforeEach(() => {
  window.history.replaceState(null, '', '/branding');
  sessionStorage.clear();
});

afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = '';
  for (const f of [list, upload, activate, deactivate, remove, template, asset]) f.mockReset();
});

describe('ThemeGallery', () => {
  it('shows the built-in theme and the uploaded ones, with the active badge', async () => {
    list.mockResolvedValue(listing());
    await render();
    const cards = buttons().filter(b => b.getAttribute('aria-label')?.startsWith('Details for'));
    expect(cards.map(c => c.getAttribute('aria-label'))).toEqual(['Details for Aurora Glass', 'Details for Ocean']);
    expect(cards[1].textContent).toContain('Active');
    expect(cards[1].textContent).toContain('v1.2.0 · Tester');
    expect(cards[0].textContent).toContain('Built-in');
    expect(cards[0].textContent).not.toContain('Active');
  });

  it('documents ?theme=off where it is needed', async () => {
    list.mockResolvedValue(listing());
    await render();
    expect(document.body.textContent).toContain('?theme=off');
  });

  it('reverts to the default in one click', async () => {
    list.mockResolvedValue(listing());
    deactivate.mockResolvedValue({});
    await render();
    await act(async () => { byText('Revert to default theme')!.click(); });
    expect(deactivate).toHaveBeenCalledWith('tok', 't1');
  });

  it('cannot revert when the default is already active', async () => {
    list.mockResolvedValue(listing([theme({ is_active: false })]));
    await render();
    expect(byText('Revert to default theme')!.disabled).toBe(true);
  });

  it('lists a rejected upload by file and line', async () => {
    list.mockResolvedValue(listing());
    upload.mockRejectedValue(new ApiError(422, 'Request failed', {
      code: 'theme_rejected',
      issues: [
        { file: 'css/web.css', code: 'selector_rejected', message: 'selector not published', line: 3 },
        { file: 'theme.json', code: 'bad_manifest', message: 'id is missing', line: null },
      ],
    }));
    await render();
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(['zip'], 'mine.zip', { type: 'application/zip' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });

    expect(upload).toHaveBeenCalledWith('tok', file, 'mine.zip');
    const text = document.body.textContent!;
    expect(text).toContain('The theme was not installed');
    expect(text).toContain('css/web.css');
    expect(text).toContain('line 3: selector not published');
    expect(text).toContain('theme.json');
    expect(text).toContain('id is missing');
  });

  it('refuses a file that is not a ZIP without uploading it', async () => {
    list.mockResolvedValue(listing());
    await render();
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { value: [new File(['x'], 'theme.css')] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(upload).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Choose a .zip file');
  });

  it('downloads the example template', async () => {
    list.mockResolvedValue(listing());
    template.mockResolvedValue(new Blob(['zip']));
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    await render();
    await act(async () => { byText('Download example template')!.click(); });
    expect(template).toHaveBeenCalledWith('tok');
  });

  it('opens the detail view and activates a theme', async () => {
    list.mockResolvedValue(listing([theme({ is_active: false })]));
    activate.mockResolvedValue({});
    await render();
    await act(async () => { byText('Ocean')!.click(); });
    expect(document.body.textContent).toContain('Generated from the colours this theme actually applies');
    expect(document.body.textContent).toContain('Validated for theme surface 2');
    await act(async () => { byText('Activate')!.click(); });
    expect(activate).toHaveBeenCalledWith('tok', 't1');
  });

  it('explains a theme flagged by re-validation and will not activate it', async () => {
    list.mockResolvedValue(listing([theme({
      is_active: false, invalid_at: '2026-12-05T00:00:00Z',
      invalid_issues: [{ file: 'theme.json', code: 'surface_too_new', message: 'targets surface 3', line: null }],
    })]));
    await render();
    expect(document.body.textContent).toContain('Needs an update');
    await act(async () => { byText('Ocean')!.click(); });
    expect(document.body.textContent).toContain('no longer passes validation');
    expect(document.body.textContent).toContain('targets surface 3');
    expect(byText('Activate')!.disabled).toBe(true);
  });
});
