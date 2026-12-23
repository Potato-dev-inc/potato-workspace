// The New agent page: the rules that need no screen. Greeting, example tasks, which agent can start, the run-as
// choice, pinned home cards, and the request the page hands to whoever starts the agent. No React, no IPC.
import { signInLabel, type Account } from '../../../lib/accounts';
import type { AgentDescriptor } from '../../../lib/agentRegistry';
import { t } from '../../../i18n';
import type { WorkflowPlanView } from './api';

// ---------- greeting ----------

/** The longest name kept (the settings schema says the same). */
export const MAX_NAME_CHARS = 60;

/** The name as saved: trimmed, one line, not too long. Empty means "no name". */
export function cleanName(raw: string | null | undefined): string {
  return (raw ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_CHARS);
}

/**
 * "What's up next, Sam?" with a name, "What's up next?" without. The name only ever comes from the setting the
 * person typed; nothing here looks at the computer or the account.
 */
export function greeting(name: string | null | undefined): string {
  const who = cleanName(name);
  return who ? t('newAgent.greetingName', { name: who }) : t('newAgent.greeting');
}

// ---------- example tasks ----------

/** Plain example tasks for the empty box (English; the screen shows `exampleAt`, in the language now on). Tab fills the one on screen. */
export const EXAMPLES: readonly string[] = [
  'Find out why the tests are failing and fix them.',
  'Add a short section to the README on how to run this project.',
  'Explain how this project is organised, in a few lines.',
  'Rename a function and update everything that calls it.',
  'Look through the last few commits and write release notes.',
  'Add a test for the part of the code that has none.',
];

/** How long one example stays before the next one fades in. */
export const EXAMPLE_MS = 6000;

/** The index after `index`, wrapping round. Anything odd starts again at the first. */
export function nextExample(index: number, count: number = EXAMPLES.length): number {
  if (!Number.isInteger(index) || count <= 0) return 0;
  return (index + 1) % count;
}

const EXAMPLE_KEYS = ['newAgent.example0', 'newAgent.example1', 'newAgent.example2', 'newAgent.example3', 'newAgent.example4', 'newAgent.example5'] as const;

/** The example on screen for `index` (wrapped, so any number is safe), in the language now on. */
export function exampleAt(index: number): string {
  const n = EXAMPLE_KEYS.length;
  return t(EXAMPLE_KEYS[((Math.trunc(index) % n) + n) % n]);
}

// ---------- agents ----------

/** One row of the agent picker: an agent, or an agent under one of its saved logins. */
export interface AgentChoice {
  /** `agentId` or `agentId:accountId`. */
  key: string;
  agentId: string;
  accountId?: string;
  label: string;
  /** The agent's own name, without the sign-in (`Claude` for `Claude · My sign-in from Desk PC`). */
  agentLabel?: string;
  /** `ready`: can start now. `missing`: the program is not installed. `unavailable`: cannot open a pane. */
  state: 'ready' | 'missing' | 'unavailable';
  hint: string;
  /** Shown instead of "ready" when this PC's own login is signed out (what a plain start will use). */
  note?: string;
  /** A lent sign-in of an agent that cannot chat on one: Chat is off for this choice. */
  noChat?: boolean;
}

/** The short note beside an agent that cannot start now (or "ready"), in the language now on. */
export function hintOf(state: AgentChoice['state']): string {
  return state === 'ready' ? t('newAgent.hintReady') : state === 'missing' ? t('newAgent.hintMissing') : t('newAgent.hintUnavailable');
}

/**
 * The picker's rows from the agent registry. An agent with saved logins gets its default row first, then one row
 * per login. Agents that cannot open a visible pane are listed but cannot be picked.
 */
export function agentChoices(agents: readonly AgentDescriptor[], accounts: readonly Account[]): AgentChoice[] {
  const out: AgentChoice[] = [];
  for (const agent of agents) {
    if (!agent.modes.visible && !agent.modes.headless) continue;
    // A shell is not an agent: a message typed into it would run as a command.
    if (agent.kind === 'shell') continue;
    const label = agent.label || agent.id;
    const state: AgentChoice['state'] = !agent.modes.visible ? 'unavailable' : agent.installed ? 'ready' : 'missing';
    const hint = state === 'ready' ? 'ready' : state === 'missing' ? 'not installed' : 'only for tasks from other agents';
    const logins = accounts.filter((a) => a.agent_id === agent.id);
    out.push({ key: agent.id, agentId: agent.id, label, state, hint });
    for (const login of logins) {
      out.push({ key: `${agent.id}:${login.id}`, agentId: agent.id, accountId: login.id, label: `${label} · ${signInLabel(login)}`, agentLabel: label, state, hint, noChat: login.borrowed && login.chat === false });
    }
  }
  return out;
}

/** The choice to start with: the remembered one if it can start, else the first that can. */
export function defaultChoice(choices: readonly AgentChoice[], remembered: string | null): AgentChoice | null {
  const ok = (c: AgentChoice) => c.state === 'ready';
  return choices.find((c) => c.key === remembered && ok(c)) ?? choices.find(ok) ?? null;
}

// ---------- run as ----------

export type RunAs = 'terminal' | 'chat';

/** What `agent_lane_get` says, trimmed to what the page uses. */
export interface LaneView {
  labsEnabled: boolean;
  agents: { id: string; lane: 'terminal' | 'acp'; disabled: boolean }[];
}

/** Whether the Terminal | Chat switch is drawn for this agent: Chat is on in Labs and the agent has a chat way to run. */
export function chatAvailable(lanes: LaneView | null, agentId: string | null): boolean {
  if (!lanes || !lanes.labsEnabled || !agentId) return false;
  const found = lanes.agents.find((a) => a.id.toLowerCase() === agentId.toLowerCase());
  return !!found && !found.disabled;
}

/**
 * The way the agent runs unless the person flips the switch: Chat when the agent has one that can start now (the
 * same default as the "+" menu), else Terminal. The saved "how to run" lane does not change this default.
 */
export function defaultRunAs(lanes: LaneView | null, agentId: string | null, chatReady: boolean = true): RunAs {
  return chatReady && chatAvailable(lanes, agentId) ? 'chat' : 'terminal';
}

/** The model the picker can show: a remembered id the agent no longer lists is dropped (blank = the agent's default). */
export function usableModel(remembered: string, list: { models: readonly string[] } | null): string {
  if (!remembered || !list || list.models.length === 0) return remembered;
  return list.models.includes(remembered) ? remembered : '';
}

/**
 * The model the picker starts on: the last pick for this agent and sign-in when it is still usable, else the agent's
 * saved Default model (Settings > Agents), else blank (the agent's own default). A saved default the agent no longer
 * lists is ignored, and a listed one is matched in any case and used as listed.
 */
export function startingModel(remembered: string, saved: string, list: { models: readonly string[] } | null): string {
  const picked = usableModel(remembered, list);
  if (picked) return picked;
  const wanted = saved.trim();
  if (!wanted) return '';
  if (!list || list.models.length === 0) return wanted;
  return list.models.find((m) => m.toLowerCase() === wanted.toLowerCase()) ?? '';
}

/** The "Terminal | Chat" choice last made on the page, or null when none was made (or storage is blocked). */
export function parseRunAs(raw: unknown): RunAs | null {
  return raw === 'terminal' || raw === 'chat' ? raw : null;
}

// ---------- the request ----------

/** What the page asks for when the person sends. */
export interface StartRequest {
  agentId: string;
  accountId?: string;
  /** The project folder; absent: the app's default folder. */
  folder?: string;
  /** Work in a separate copy of the project. */
  isolated: boolean;
  runAs: RunAs;
  /** What to tell the agent first (already trimmed, never empty). */
  prompt: string;
  /** The model to start on; absent: the agent's own default. */
  model?: string;
  /** The permission mode (an id the agent lists) the person picked on the page; absent: the chat starts on the agent's own. */
  mode?: string;
  /** The effort (an id the agent lists) the person picked; absent: the agent's own. */
  effort?: string;
  /**
   * Started from a workflow: the chat folds the brief (the start of `prompt`) into a "Using workflow" card, and this chat is that
   * workflow's front (slug and front role), so its live view shows in the chat. The name is the plan's, for both.
   */
  workflow?: { slug: string; name: string; front: string; brief: string };
}

/** Why Send is off right now, or null when the person can send. */
export function sendBlock(input: { prompt: string; choice: AgentChoice | null; runAs: RunAs; folder: string | null; busy: boolean }): string | null {
  if (input.busy) return t('newAgent.blockStarting');
  if (!input.choice) return t('newAgent.blockNoAgent');
  if (input.choice.state !== 'ready') return t('newAgent.blockNotReady', { name: input.choice.label, hint: hintOf(input.choice.state) });
  if (input.runAs === 'chat' && !input.folder) return t('newAgent.blockFolder');
  if (!input.prompt.trim()) return t('newAgent.blockWrite');
  return null;
}

export { pathForMessage, withPaths } from '../../../lib/attachFiles';

// ---------- home cards ----------

export type CardKind = 'recent' | 'running' | 'needs' | 'prompt';

export interface HomeCard {
  id: string;
  kind: CardKind;
  /** A saved prompt's text. */
  text?: string;
}

export const MAX_CARDS = 12;
export const MAX_PROMPT_CHARS = 2000;

export const CARD_KINDS: readonly { kind: CardKind; label: string; hint: string }[] = [
  { kind: 'recent', label: 'Recent projects', hint: 'Your last folders, one click to use.' },
  { kind: 'running', label: 'Running agents', hint: 'Who is working now.' },
  { kind: 'needs', label: 'Needs you', hint: 'Agents waiting for an answer.' },
  { kind: 'prompt', label: 'A saved prompt', hint: 'Text you use often.' },
];

const KIND_TEXT = {
  recent: ['newAgent.cardRecent', 'newAgent.cardRecentHint'],
  running: ['newAgent.cardRunning', 'newAgent.cardRunningHint'],
  needs: ['newAgent.cardNeeds', 'newAgent.cardNeedsHint'],
  prompt: ['newAgent.cardPrompt', 'newAgent.cardPromptHint'],
} as const;

/** A card kind's name and one-line hint, in the language now on. */
export const kindLabel = (kind: CardKind): string => t(KIND_TEXT[kind][0]);
export const kindHint = (kind: CardKind): string => t(KIND_TEXT[kind][1]);

export const cardTitle = (card: HomeCard): string => (CARD_KINDS.some((k) => k.kind === card.kind) ? kindLabel(card.kind) : t('newAgent.cardFallback'));

/** Cards as they were saved, with anything unreadable dropped. Never throws. */
export function parseCards(raw: unknown): HomeCard[] {
  if (!Array.isArray(raw)) return [];
  const out: HomeCard[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const { id, kind, text } = item as Record<string, unknown>;
    if (typeof id !== 'string' || !id || seen.has(id)) continue;
    if (kind !== 'recent' && kind !== 'running' && kind !== 'needs' && kind !== 'prompt') continue;
    seen.add(id);
    const card: HomeCard = { id, kind };
    if (kind === 'prompt') card.text = typeof text === 'string' ? text.slice(0, MAX_PROMPT_CHARS) : '';
    out.push(card);
  }
  return out.slice(0, MAX_CARDS);
}

/** A card id nobody else has. */
export function newCardId(cards: readonly HomeCard[], seed: number = Date.now()): string {
  let n = seed;
  const used = new Set(cards.map((c) => c.id));
  while (used.has(`c${n.toString(36)}`)) n += 1;
  return `c${n.toString(36)}`;
}

/** Whether another card of this kind may be added: the list is not full, and only a prompt card may repeat. */
export function canAdd(cards: readonly HomeCard[], kind: CardKind): boolean {
  if (cards.length >= MAX_CARDS) return false;
  return kind === 'prompt' || !cards.some((c) => c.kind === kind);
}

export function addCard(cards: readonly HomeCard[], kind: CardKind, text?: string, id: string = newCardId(cards)): HomeCard[] {
  if (!canAdd(cards, kind)) return [...cards];
  if (kind === 'prompt') {
    const body = (text ?? '').trim().slice(0, MAX_PROMPT_CHARS);
    if (!body) return [...cards];
    return [...cards, { id, kind, text: body }];
  }
  return [...cards, { id, kind }];
}

export const removeCard = (cards: readonly HomeCard[], id: string): HomeCard[] => cards.filter((c) => c.id !== id);

/** Moves a card one place up (-1) or down (+1). At an end it stays. */
export function moveCard(cards: readonly HomeCard[], id: string, by: -1 | 1): HomeCard[] {
  const at = cards.findIndex((c) => c.id === id);
  const to = at + by;
  if (at < 0 || to < 0 || to >= cards.length) return [...cards];
  const next = [...cards];
  [next[at], next[to]] = [next[to], next[at]];
  return next;
}

/**
 * The one read-only line a picked workflow shows in place of the agent and model pickers, like
 * "Front: Haiku. Helpers: Sonnet (hard tasks, minion), DeepSeek (easy tasks, minion)." Pure.
 */
export function workflowSummary(
  plan: Pick<WorkflowPlanView, 'front_agent' | 'front_model' | 'helpers'>,
  names: { agent: (id: string) => string; model: (agent: string, model: string) => string },
): string {
  const who = (agent: string, model: string | null) => (model ? names.model(agent, model) : names.agent(agent));
  const others =
    plan.helpers.length === 0
      ? t('newAgent.wf.noHelpers')
      : plan.helpers
          .map((h) => t(h.when_to_use.trim() ? 'newAgent.wf.helper' : 'newAgent.wf.helperNoWhen', { name: who(h.agent_type, h.model), when: h.when_to_use, kind: t(h.kind === 'spin_off' ? 'newAgent.wf.kind.spin_off' : 'newAgent.wf.kind.minion') }))
          .join(', ');
  return t('newAgent.wf.summary', { front: who(plan.front_agent, plan.front_model), others });
}
