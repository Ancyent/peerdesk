// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NotifyProvider } from '@pd/ui';
import { PermanentPassword } from './PermanentPassword';

// react-dom's act() requires this flag when @testing-library isn't in play.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function render(ui: React.ReactNode) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => { root!.render(<NotifyProvider>{ui}</NotifyProvider>); });
}

afterEach(() => {
  act(() => { root?.unmount(); });
  container?.remove();
  root = null;
  container = null;
  document.body.innerHTML = '';
  invokeMock.mockReset();
});

const text = () => document.body.textContent ?? '';
const inputs = () => Array.from(document.body.querySelectorAll<HTMLInputElement>('input[type="password"]'));
const submitButton = () =>
  Array.from(document.body.querySelectorAll('button')).find((b) =>
    /settings:access\.password\.(set|change)$/.test(b.textContent ?? ''),
  ) as HTMLButtonElement;

function type(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function click(el: HTMLElement) {
  await act(async () => {
    el.click();
    await Promise.resolve();
    await Promise.resolve();
  });
}

const BASE = { visiblePassword: 'gen23456', passwordSet: true, managedByService: null } as const;

describe('PermanentPassword', () => {
  it('says the generated password is in use, and offers to set one', () => {
    render(<PermanentPassword {...BASE} />);
    expect(text()).toContain('settings:access.password.statusGenerated');
    expect(submitButton().textContent).toBe('settings:access.password.set');
    // Nothing typed yet: nothing to submit.
    expect(submitButton().disabled).toBe(true);
  });

  it('says a permanent password is set without ever showing it', () => {
    render(<PermanentPassword visiblePassword={null} passwordSet managedByService={null} />);
    expect(text()).toContain('settings:access.password.statusSet');
    expect(submitButton().textContent).toBe('settings:access.password.change');
    for (const i of inputs()) expect(i.value).toBe('');
  });

  it('refuses two different entries without calling the backend', async () => {
    render(<PermanentPassword {...BASE} />);
    const [pw, confirm] = inputs();
    type(pw, 'my permanent pw');
    type(confirm, 'my permanent px');
    await click(submitButton());
    expect(invokeMock).not.toHaveBeenCalled();
    expect(text()).toContain('settings:access.password.errors.password_mismatch');
  });

  it('refuses a short password without calling the backend', async () => {
    render(<PermanentPassword {...BASE} />);
    const [pw, confirm] = inputs();
    type(pw, 'short');
    type(confirm, 'short');
    await click(submitButton());
    expect(invokeMock).not.toHaveBeenCalled();
    expect(text()).toContain('settings:access.password.errors.password_too_short');
  });

  it('sets the password, clears the fields and refreshes the status', async () => {
    invokeMock.mockResolvedValue(undefined);
    const onChanged = vi.fn();
    render(<PermanentPassword {...BASE} onChanged={onChanged} />);
    const [pw, confirm] = inputs();
    type(pw, 'my permanent pw');
    type(confirm, 'my permanent pw');
    await click(submitButton());
    expect(invokeMock).toHaveBeenCalledWith('set_password', { password: 'my permanent pw' });
    expect(onChanged).toHaveBeenCalled();
    for (const i of inputs()) expect(i.value).toBe('');
    expect(text()).toContain('settings:access.password.saved');
  });

  it('translates an error code from the backend', async () => {
    invokeMock.mockRejectedValue('service_managed');
    render(<PermanentPassword {...BASE} />);
    const [pw, confirm] = inputs();
    type(pw, 'my permanent pw');
    type(confirm, 'my permanent pw');
    await click(submitButton());
    expect(text()).toContain('settings:access.password.errors.service_managed');
  });

  it('shows any other backend failure as it is', async () => {
    invokeMock.mockRejectedValue('disk full');
    render(<PermanentPassword {...BASE} />);
    const [pw, confirm] = inputs();
    type(pw, 'my permanent pw');
    type(confirm, 'my permanent pw');
    await click(submitButton());
    expect(text()).toContain('settings:access.password.errors.generic');
  });
});
