// Settings > Advanced > "Show a watch link ...": the view-only watch page for agents other apps started. Backed by the Tauri
// commands `get_watch_page_settings` and `set_watch_page_enabled` (the desktop window only).
import { invoke } from '@tauri-apps/api/core';

export interface WatchPageSettings {
  enabled: boolean;
  /** Where the page listens, once it is on. */
  address: string | null;
  /** `false` where the page cannot work (not Windows): the switch is hidden. */
  supported?: boolean;
  /** A plain sentence when the port could not be opened or is not the usual one. */
  problem?: string | null;
  /** The same sentence in Traditional Chinese. */
  problem_zh?: string | null;
}

const isTauri = (): boolean => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) throw new Error(`Desktop shell required: ${command}`);
  return invoke<T>(command, args);
}

export const tauriWatchPageApi = {
  get: () => call<WatchPageSettings>('get_watch_page_settings'),
  set: (enabled: boolean) => call<void>('set_watch_page_enabled', { enabled }),
};

export type WatchPageApi = typeof tauriWatchPageApi;
