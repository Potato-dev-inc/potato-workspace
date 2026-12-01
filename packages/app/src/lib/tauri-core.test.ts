// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { tauriCoreShim } from '../../vite-tauri-core';
import { pendingInvokes, resetIpcGuard } from './ipc-guard';

// The lowest level: the real package calls window.__TAURI_INTERNALS__.invoke. The guard sits above it (via the Vite plugin).
describe('invoke from @tauri-apps/api/core', () => {
  afterEach(() => {
    resetIpcGuard();
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });

  it('is the guarded one: counted, and identical reads share one call', async () => {
    let release!: (v: string) => void;
    const low = vi.fn(() => new Promise<string>((r) => (release = r)));
    (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = { invoke: low };
    const a = invoke('lend_state', { id: 1 });
    const b = invoke('lend_state', { id: 1 });
    expect(low).toHaveBeenCalledTimes(1);
    expect(pendingInvokes()).toBe(1);
    expect((window as unknown as { __pendingInvokes: () => number }).__pendingInvokes()).toBe(1);
    release('ok');
    expect(await a).toBe('ok');
    expect(await b).toBe('ok');
    expect(pendingInvokes()).toBe(0);
  });

  it('still re-exports other helpers such as convertFileSrc', () => {
    expect(typeof convertFileSrc).toBe('function');
  });

  it('skips aliasing during Vite esbuild dep-scan and avoids case-mismatch self-alias on Windows', () => {
    const plugin = tauriCoreShim();
    const resolveId = plugin.resolveId as (source: string, importer?: string, options?: { scan?: boolean }) => string | null;
    const shimPath = resolveId('@tauri-apps/api/core', 'D:/pm-wt/ui-replan/packages/app/src/lib/files-api.ts');
    expect(shimPath).toMatch(/\/src\/lib\/tauri-core\.ts$/);
    expect(resolveId('@tauri-apps/api/core', 'D:/pm-wt/ui-replan/packages/app/src/lib/files-api.ts', { scan: true })).toBeNull();
    expect(resolveId('@tauri-apps/api/core', shimPath!)).toBeNull();
    if (process.platform === 'win32') {
      const lowerDrive = shimPath!.replace(/^[A-Z]:/, (m) => m.toLowerCase());
      expect(resolveId('@tauri-apps/api/core', lowerDrive)).toBeNull();
    }
  });
});
