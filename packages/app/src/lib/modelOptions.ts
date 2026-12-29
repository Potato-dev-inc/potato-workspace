// The models an agent can start on, for the model pickers (New agent page, Settings > Agents > Helper agents).
// One command, `agent_model_options`; the answer is kept for the session so a second picker does not ask again.
import { invoke } from '@tauri-apps/api/core';
import { useEffect, useMemo, useState } from 'react';

/** `agent_model_options`: what one agent offers. */
export interface ModelOptions {
  /** A terminal pane can start on a model (the agent has a launch flag for it). Chats always can. */
  terminal: boolean;
  /** The model the agent uses when none is asked for, if it can be told. */
  defaultModel: string | null;
  /** Models worth listing, best known first. Empty: the picker offers a typed id. */
  models: string[];
  /** The agent's own list as it last sent it (the chat picker's list), with names and descriptions. null: never reported. */
  live?: LiveModel[] | null;
  /** The agent definition's own preset names (what a terminal launch flag knows); `models` is the live ids when there are any. */
  presetModels?: string[];
  /** The agent's own list could not be read just now (the probe failed): the picker says so quietly and keeps Default and a typed id. */
  liveFailed?: boolean;
  /** The agent's own permission-mode and effort settings, as its chat pickers list them. A missing one: the agent has none to pick. */
  settings?: { mode: AgentSetting | null; effort: AgentSetting | null };
}

/** One of the agent's own settings: `current` is what a new chat starts on. */
export interface AgentSetting {
  id: string;
  current: string;
  choices: LiveModel[];
}

/** One model the agent itself offers: `value` is what a chat is told, exactly as the chat picker sends it. */
export interface LiveModel {
  value: string;
  name: string;
  description: string | null;
}

export type ModelListState = { status: 'loading' } | { status: 'ready'; options: ModelOptions } | { status: 'failed' };

export interface ModelOptionsApi {
  /** `folder`: the project the agent would start in (a project can add models of its own). */
  get: (agentId: string, folder?: string | null) => Promise<ModelOptions>;
}

interface Wire {
  terminal?: unknown;
  default_model?: unknown;
  models?: unknown;
  live?: unknown;
  live_failed?: unknown;
  settings?: unknown;
}

/** The permission-mode (`mode`) and effort (`thought_level`) entries of the wire list; anything not a plain list of named choices is left out. */
export function settingsFromWire(list: unknown): NonNullable<ModelOptions['settings']> {
  const out: NonNullable<ModelOptions['settings']> = { mode: null, effort: null };
  if (!Array.isArray(list)) return out;
  for (const o of list) {
    const e = (o ?? {}) as { id?: unknown; category?: unknown; currentValue?: unknown };
    const choices = liveFromWire(e);
    const kind = e.category === 'mode' ? 'mode' : e.category === 'thought_level' ? 'effort' : null;
    if (!kind || out[kind] || !choices || typeof e.id !== 'string') continue;
    out[kind] = { id: e.id, current: typeof e.currentValue === 'string' ? e.currentValue : '', choices };
  }
  return out;
}

/** The agent's `configOptions` model entry as a list; anything that is not a plain list of named choices is "never reported". */
export function liveFromWire(live: unknown): LiveModel[] | null {
  const list = (live as { options?: unknown } | null | undefined)?.options;
  if (!Array.isArray(list) || list.length < 2) return null;
  const out: LiveModel[] = [];
  for (const o of list) {
    const { value, name, description } = (o ?? {}) as Record<string, unknown>;
    if (typeof value !== 'string' || typeof name !== 'string') return null;
    out.push({ value, name, description: typeof description === 'string' && description.trim() ? description : null });
  }
  return out;
}

/** The command's answer as ModelOptions. Anything odd is "nothing known". */
export function optionsFromWire(wire: Wire | null | undefined): ModelOptions {
  const models = Array.isArray(wire?.models) ? [...new Set(wire.models.filter((m): m is string => typeof m === 'string' && m.trim() !== '').map((m) => m.trim()))] : [];
  const def = typeof wire?.default_model === 'string' && wire.default_model.trim() ? wire.default_model.trim() : null;
  const live = liveFromWire(wire?.live);
  // With a live list the ids to remember and check against are the agent's own.
  return { terminal: wire?.terminal === true, defaultModel: def, models: live ? live.map((m) => m.value) : models, live, presetModels: models, ...(wire?.live_failed === true && !live ? { liveFailed: true } : {}), settings: settingsFromWire(wire?.settings) };
}

/** A list without the agent's own models: what a terminal pane takes (the launch flag knows the preset names). */
export function presetOnly(options: ModelOptions): ModelOptions {
  return options.live ? { ...options, live: null, models: options.presetModels ?? options.models } : options;
}

// ----- the last list the agent sent, kept per agent so it survives restarts and shows while a fresh one loads -----

const LIVE_KEY = 'pm.agent.models.live';

export function readCachedOptions(agentId: string): ModelOptions | null {
  try {
    const raw = localStorage.getItem(`${LIVE_KEY}.${agentId.toLowerCase()}`);
    return raw ? optionsFromWire(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function writeCachedOptions(agentId: string, options: ModelOptions): void {
  try {
    // The mode and effort lists too, so the chips show at once on the next visit instead of only after the fresh answer.
    const wireSetting = (category: string, s: AgentSetting | null) => (s ? [{ id: s.id, category, type: 'select', currentValue: s.current, options: s.choices }] : []);
    const settings = [...wireSetting('mode', options.settings?.mode ?? null), ...wireSetting('thought_level', options.settings?.effort ?? null)];
    if (options.live) localStorage.setItem(`${LIVE_KEY}.${agentId.toLowerCase()}`, JSON.stringify({ terminal: options.terminal, default_model: options.defaultModel, models: options.presetModels ?? [], live: { options: options.live }, settings }));
  } catch {
    /* a convenience only */
  }
}

const cache = new Map<string, { at: number; hit: Promise<ModelOptions> }>();
/** A fresh look is taken after this long: a chat may have reported a newer list meanwhile. */
const FRESH_MS = 30_000;

/** Forgets what was asked in the last seconds (tests; and a way to force a fresh look). */
export function clearModelOptionsCache(): void {
  cache.clear();
  askedAgain.clear();
}

export const tauriModelOptionsApi: ModelOptionsApi = {
  get: (agentId, folder) => {
    const key = `${agentId.toLowerCase()}|${folder ?? ''}`;
    let entry = cache.get(key);
    if (!entry || Date.now() - entry.at > FRESH_MS) {
      const hit = invoke<Wire>('agent_model_options', { agentId, ...(folder ? { folder } : {}) }).then(optionsFromWire).then((o) => {
        writeCachedOptions(agentId, o);
        return o;
      });
      // A failure is not remembered: the next look asks again. Neither is an answer without any mode or effort list (the agent may
      // not have been ready, or the probe failed): the next look asks again instead of keeping an empty answer.
      hit.then((o) => !hasSettings(o) && cache.delete(key), () => cache.delete(key));
      entry = { at: Date.now(), hit };
      cache.set(key, entry);
    }
    return entry.hit;
  },
};

/** The agent listed a permission-mode or effort setting to pick. */
export const hasSettings = (o: ModelOptions): boolean => !!(o.settings?.mode || o.settings?.effort);

/** Agents already asked a second time this session because the first answer had no settings (once is enough). */
const askedAgain = new Set<string>();
const AGAIN_MS = 6_000;

/** The list for one agent: loading, then ready or failed. A new agent starts loading again. */
export function useModelOptions(agentId: string | null, api: ModelOptionsApi = tauriModelOptionsApi, useCache = true, folder: string | null = null): ModelListState {
  const [state, setState] = useState<{ agentId: string | null; value: ModelListState }>({ agentId: null, value: { status: 'loading' } });
  // While the answer loads, the last list this agent sent (kept on this computer) is shown.
  // (Another PC's list never falls back to this PC's saved one: `useCache` is false there.)
  const cached = useMemo(() => (agentId && useCache ? readCachedOptions(agentId) : null), [agentId, useCache]);
  useEffect(() => {
    if (!agentId) return undefined;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = (again: boolean) =>
      api
        .get(agentId, folder)
        .then((options) => {
          if (!live) return;
          setState({ agentId, value: { status: 'ready', options } });
          // No mode or effort list yet (the agent was not ready when it was read): look once more, so the chips appear without a reload.
          if (!again && !hasSettings(options) && !askedAgain.has(agentId)) {
            timer = setTimeout(() => {
              askedAgain.add(agentId);
              void ask(true);
            }, AGAIN_MS);
          }
        })
        .catch(() => live && !again && setState({ agentId, value: { status: 'failed' } }));
    void ask(false);
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [agentId, api, folder]);
  if (agentId && state.agentId === agentId) return state.value.status === 'failed' && cached ? { status: 'ready', options: cached } : state.value;
  return cached ? { status: 'ready', options: cached } : { status: 'loading' };
}

// ----- the person's Default model per agent (Settings > Agents) -----

export interface AgentDefaultsApi {
  get: () => Promise<Record<string, string>>;
}

/** The saved map as text values only, keyed by lower-case agent id. */
export function defaultsFromSettings(saved: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return out;
  for (const [id, model] of Object.entries(saved as Record<string, unknown>)) {
    if (typeof model === 'string' && model.trim() !== '') out[id.trim().toLowerCase()] = model.trim();
  }
  return out;
}

export const tauriAgentDefaultsApi: AgentDefaultsApi = {
  get: async () => {
    const { loadSettings } = await import('./settings');
    return defaultsFromSettings((await loadSettings()).agent_default_models);
  },
};

/** The saved Default models, read when the page opens. Until then (or when unreadable) there are none. */
export function useAgentDefaults(api: AgentDefaultsApi = tauriAgentDefaultsApi): Record<string, string> {
  const [map, setMap] = useState<Record<string, string>>({});
  useEffect(() => {
    let live = true;
    api
      .get()
      .then((m) => live && setMap(m))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [api]);
  return map;
}

// ----- the last model picked on the New agent page, per agent (and sign-in) -----

const KEY = 'pm.newagent.model';
const slot = (agentId: string, accountId?: string): string => `${KEY}.${agentId.toLowerCase()}${accountId ? `:${accountId}` : ''}`;

/** The model last picked for this agent and sign-in; '' (the default) when none or storage is blocked. */
export function readPickedModel(agentId: string, accountId?: string): string {
  try {
    return localStorage.getItem(slot(agentId, accountId)) ?? '';
  } catch {
    return '';
  }
}

export function writePickedModel(agentId: string, accountId: string | undefined, model: string): void {
  try {
    if (model) localStorage.setItem(slot(agentId, accountId), model);
    else localStorage.removeItem(slot(agentId, accountId));
  } catch {
    /* a convenience only */
  }
}
