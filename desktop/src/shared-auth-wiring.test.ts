import { describe, it, expect } from 'vitest';
import { SHARED_AUTH_VERSION } from '@pd/auth';

describe('@pd/auth wiring', () => {
  it('resolves from the desktop app', () => {
    // A bare smoke value: if the alias is missing from vite.config.ts or the
    // tsconfig paths, this import fails outright rather than failing an
    // assertion — which is the point.
    expect(SHARED_AUTH_VERSION).toBe(1);
  });
});
