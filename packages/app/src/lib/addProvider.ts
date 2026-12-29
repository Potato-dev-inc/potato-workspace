// "Add a provider" for OpenCode, open from anywhere: its page in Settings, or `/connect` and `/add-provider` typed in one of its chats
// (those are screens of OpenCode's own terminal and do nothing in a chat). The form is `components/signin/AddProviderHost.tsx`.
import { invoke } from '@tauri-apps/api/core';
import { useSyncExternalStore } from 'react';
import type { Host } from './host/host';

/** Open; `from` = an added provider whose name and address the form starts with. */
type Opened = { from?: { id: string; name: string; address: string } };
let open: Opened | null = null;
const listeners = new Set<() => void>();
const set = (next: Opened | null) => {
  if (open === next) return;
  open = next;
  listeners.forEach((l) => l());
};

export const openAddProvider = (from?: Opened['from']) => set({ from });
export const closeAddProvider = () => set(null);

export function useAddProviderOpen(): Opened | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => open,
    () => null,
  );
}

/** The message is only a request to add or connect a provider, however a plugin or OpenCode spells it. */
export const asksForProvider = (text: string): boolean => /^\/(connect|login|add[-_ ]?provider|provider[-_ ]?add|providers?)\s*$/i.test(text.trim());

/** This message, sent in a chat of `agent`, opens the form instead. The form changes the OpenCode of this PC, so only for a chat that runs here. */
export const opensAddProvider = (agent: string, host: Pick<Host, 'place'>, text: string): boolean => agent === 'opencode' && host.place.kind === 'local' && asksForProvider(text);

export interface NewProvider {
  name: string;
  address: string;
  key: string;
  /** Typed by the person when the service gives no list. */
  models: string;
  /** Update this added provider instead of adding one. */
  id?: string;
}

/** A provider added in the app. Whether it has a key is OpenCode's to know. */
export interface OwnProvider {
  id: string;
  name: string;
  address: string;
  models: number;
}

export const listProviders = (): Promise<OwnProvider[]> => invoke('opencode_providers');
/** Takes it out of OpenCode, with its saved key. */
export const removeProvider = (id: string): Promise<void> => invoke('opencode_provider_remove', { id });

export const addProvider = (p: NewProvider): Promise<{ name: string; models: number }> =>
  invoke('opencode_provider_add', { name: p.name, address: p.address, key: p.key || null, models: p.models || null, id: p.id ?? null });
