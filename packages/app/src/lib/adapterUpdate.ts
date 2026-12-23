// Keeping the chat adapters up to date. Typed commands for the desktop app plus the pure words the Settings card uses. Only
// agent ids and two switches go to the backend; the backend decides what is installed (a version from the signed, tested list).
import { invoke } from '@tauri-apps/api/core';
import { type UnlistenFn } from '@tauri-apps/api/event';
import { listen } from './events';

export type UpdateMode = 'ask' | 'auto';

export interface AdapterOffer {
  version: string;
  adds: string[];
  tested: string;
}

/** One agent's adapter, as `adapter_update_status` reports it. */
export interface AdapterCard {
  agent: string;
  label: string;
  current: string;
  offer: AdapterOffer | null;
  rollback_to: string | null;
  /** Why the last update did not go through, in a plain sentence. */
  failure: string | null;
  /** start_test | not_tested_file | install | other: the screen words each itself. */
  failure_kind: string | null;
  /** The agent's own program is newer than the newest tested one: a soft note, nothing is blocked. */
  program_newer: boolean;
  installing: boolean;
}

export interface AdapterUpdateView {
  check: boolean;
  mode: UpdateMode;
  last_check: number;
  agents: AdapterCard[];
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function parseOffer(raw: unknown): AdapterOffer | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.version !== 'string') return null;
  return { version: r.version, adds: Array.isArray(r.adds) ? r.adds.filter((a): a is string => typeof a === 'string') : [], tested: str(r.tested) };
}

function parseCard(raw: unknown): AdapterCard | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.agent !== 'string' || typeof r.current !== 'string') return null;
  return {
    agent: r.agent,
    label: str(r.label) || r.agent,
    current: r.current,
    offer: parseOffer(r.offer),
    rollback_to: typeof r.rollback_to === 'string' ? r.rollback_to : null,
    failure: typeof r.failure === 'string' && r.failure ? r.failure : null,
    failure_kind: typeof r.failure_kind === 'string' ? r.failure_kind : null,
    program_newer: r.program_newer === true,
    installing: r.installing === true,
  };
}

/** The view from the wire, or null when it is not one. */
export function parseView(raw: unknown): AdapterUpdateView | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.check !== 'boolean') return null;
  const agents = Array.isArray(r.agents) ? r.agents.map(parseCard).filter((c): c is AdapterCard => c !== null) : [];
  return { check: r.check, mode: r.mode === 'auto' ? 'auto' : 'ask', last_check: typeof r.last_check === 'number' ? r.last_check : 0, agents };
}

export interface AdapterUpdateApi {
  status: () => Promise<AdapterUpdateView | null>;
  apply: (agentId: string) => Promise<void>;
  rollBack: (agentId: string) => Promise<void>;
  set: (check: boolean, mode: UpdateMode) => Promise<void>;
  checkNow: () => Promise<void>;
  watch: (cb: (view: AdapterUpdateView) => void) => Promise<UnlistenFn>;
}

const isTauri = (): boolean => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export const tauriAdapterUpdateApi: AdapterUpdateApi = {
  status: async () => {
    if (!isTauri()) return null;
    try {
      return parseView(await invoke<unknown>('adapter_update_status'));
    } catch {
      return null; // an older build without the command
    }
  },
  apply: async (agentId) => void (await invoke('adapter_update_apply', { agentId })),
  rollBack: async (agentId) => void (await invoke('adapter_update_roll_back', { agentId })),
  set: async (check, mode) => void (await invoke('adapter_update_set', { check, mode })),
  checkNow: async () => void (await invoke('adapter_update_check_now')),
  watch: async (cb) => {
    if (!isTauri()) return () => {};
    return listen<{ view: unknown }>('adapter-update-changed', (e) => {
      const view = parseView(e.payload?.view);
      if (view) cb(view);
    });
  },
};
