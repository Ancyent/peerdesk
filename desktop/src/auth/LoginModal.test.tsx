// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { LoginModal } from './LoginModal';
import { TwoFactorRequiredError, WrongCodeError } from './api';

// react-dom's act() requires this flag when @testing-library isn't in play
// and the test dispatches real DOM events (typing, clicking) rather than
// only calling exposed handlers directly.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));

let root: Root | null = null;
let host: HTMLDivElement;
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); });
afterEach(() => { act(() => { root?.unmount(); }); host.remove(); vi.restoreAllMocks(); });

function mount(props: Partial<Parameters<typeof LoginModal>[0]> = {}) {
  act(() => {
    root = createRoot(host);
    root.render(<LoginModal onSignIn={async () => {}} onCancel={() => {}} {...props} />);
  });
}

// Plain `el.value = value` does not work here: React overrides the instance's
// `value` setter to track dirtiness for controlled inputs, so a direct
// assignment updates React's own tracker too, and the 'input' event that
// follows then finds nothing changed and never calls onChange. Going through
// the prototype's native setter bypasses that tracker, the same trick
// @testing-library/user-event uses internally.
function type(el: HTMLInputElement, value: string) {
  const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
  nativeSetter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

// LoginModal renders @pd/ui's Modal, which portals its contents to
// document.body (see shared/ui/Modal.tsx) rather than into the React root's
// own container. So queries below go through document.body, not `host` —
// matching how web/src/Modal.test.tsx already tests the same component.
describe('LoginModal', () => {
  it('calls onSignIn with what was typed', async () => {
    const onSignIn = vi.fn(async () => {});
    mount({ onSignIn });
    const [email, password] = Array.from(document.body.querySelectorAll('input')) as HTMLInputElement[];
    await act(async () => { type(email, 'ana@example.com'); type(password, 'right'); });
    await act(async () => { (document.body.querySelector('button[type="submit"]') as HTMLButtonElement).click(); });
    expect(onSignIn).toHaveBeenCalledWith('ana@example.com', 'right', '');
  });

  it('asks for the code only of an account that uses one, and signs in with it', async () => {
    const onSignIn = vi.fn(async (_email: string, _password: string, code: string) => {
      if (!code) throw new TwoFactorRequiredError();
      if (code !== '123456') throw new WrongCodeError();
    });
    mount({ onSignIn });
    const codeField = () => document.body.querySelector<HTMLInputElement>('[autocomplete="one-time-code"]');
    const submit = () => act(async () => { (document.body.querySelector('button[type="submit"]') as HTMLButtonElement).click(); });
    const [email, password] = Array.from(document.body.querySelectorAll('input')) as HTMLInputElement[];
    expect(codeField()).toBeNull();
    await act(async () => { type(email, 'ana@example.com'); type(password, 'right'); });
    await submit();
    expect(document.body.textContent).toContain('auth:login.codeNeeded');
    // Nothing went wrong yet, so nothing is announced as an error.
    expect(document.body.querySelector('[role="alert"]')).toBeNull();
    expect(document.activeElement).toBe(codeField());

    await act(async () => { type(codeField()!, '000000'); });
    await submit();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe('auth:login.codeWrong');
    expect(codeField()!.value).toBe('');

    await act(async () => { type(codeField()!, '123 456'); });
    await submit();
    expect(onSignIn).toHaveBeenLastCalledWith('ana@example.com', 'right', '123456');
  });

  it('does not blame the password when the server cannot be reached', async () => {
    mount({ onSignIn: vi.fn(async () => { throw new TypeError('Failed to fetch'); }) });
    await act(async () => { (document.body.querySelector('button[type="submit"]') as HTMLButtonElement).click(); });
    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe('auth:login.unreachable');
  });

  it('shows an inline error when sign-in is refused, and stays open', async () => {
    const onSignIn = vi.fn(async () => { throw new Error('401'); });
    mount({ onSignIn });
    const [email, password] = Array.from(document.body.querySelectorAll('input')) as HTMLInputElement[];
    await act(async () => { type(email, 'ana@example.com'); type(password, 'wrong'); });
    await act(async () => { (document.body.querySelector('button[type="submit"]') as HTMLButtonElement).click(); });
    expect(document.body.textContent).toContain('auth:login.failed');
    expect(document.body.querySelectorAll('input').length).toBe(2); // still open
  });
});
