// The chat model shared by the desktop cockpit and the phone: the item types, how items merge and how they group
// into turns. Pure code with no Tauri import, so the phone bundle can use it. The desktop's command surface is in
// sessionChat.ts (which re-exports all of this); the phone reads the same items over the bridge (PhoneChatView).
// Agent text and tool output are data: the views show them as plain text only.

import type { ChatAttachment } from './attachFiles';
import { canonPaths } from './samePath';

export type TurnOutcome = 'completed' | 'interrupted' | 'failed';

/** A task's state in the agent's list. */
export type PlanStatus = 'pending' | 'in_progress' | 'completed';

/**
 * One entry of a `plan` item as sent. In a full list (`replace: true`) every entry has a `status`. In an update
 * (`replace: false`) an entry finds its task by `taskId`: a new id adds a task, `status` may be missing (only the
 * text changed), `text` may be empty (only the status changed) and `deleted` removes the task.
 */
export interface PlanEntry {
  text: string;
  status?: PlanStatus | 'deleted';
  taskId?: string;
}

/** One task of the folded list (what a view shows). */
export interface PlanItem {
  text: string;
  status: PlanStatus;
  taskId?: string;
}

/** One parsed line of the session file. Mirrors `ChatItem` in src-tauri/src/session_chat (camelCase). */
export type ChatItem =
  /** `from`: the device that sent it (a device identity id); absent: this PC. */
  | { kind: 'user'; id: string; at: string | null; text: string; attachments?: ChatAttachment[]; from?: string }
  | { kind: 'assistant'; id: string; at: string | null; text: string; model: string | null; finalAnswer: boolean }
  | {
      kind: 'toolCall';
      id: string;
      at: string | null;
      callId: string;
      name: string;
      summary: string;
      /** The tool's input JSON, strings cut and the whole near 8k characters (old/new text of an edit, a patch). */
      input?: unknown;
      /** Files the call touches, in order. */
      paths?: string[];
      /** The call changes the files in `paths` (an edit or write, not a read). */
      writes?: boolean;
      /** The call starts a helper agent (a sub-agent thread). */
      helper?: boolean;
    }
  | { kind: 'toolResult'; id: string; at: string | null; callId: string; ok: boolean; output: string }
  | { kind: 'turnEnd'; id: string; at: string | null; outcome: TurnOutcome; durationMs: number | null }
  /** The agent's own reasoning, when it shares it (a chat over ACP). `durationMs`: first words to last, when known. */
  | { kind: 'thinking'; id: string; at: string | null; text: string; durationMs?: number | null }
  | {
      kind: 'usage';
      id: string;
      at: string | null;
      inputTokens: number;
      outputTokens: number;
      contextWindow: number | null;
    }
  | { kind: 'session'; id: string; at: string | null; model: string | null; cliVersion: string | null }
  | { kind: 'plan'; id: string; at: string | null; items: PlanEntry[]; replace: boolean }
  /** `noticeKind`: `compacted`, `error`, `pr` or `title`; another value is shown as a plain note. */
  | { kind: 'notice'; id: string; at: string | null; noticeKind: string; text: string; url?: string | null };

export type UserItem = Extract<ChatItem, { kind: 'user' }>;
export type AssistantItem = Extract<ChatItem, { kind: 'assistant' }>;
export type ToolCallItem = Extract<ChatItem, { kind: 'toolCall' }>;
export type ToolResultItem = Extract<ChatItem, { kind: 'toolResult' }>;
export type TurnEndItem = Extract<ChatItem, { kind: 'turnEnd' }>;
export type ThinkingItem = Extract<ChatItem, { kind: 'thinking' }>;
export type UsageItem = Extract<ChatItem, { kind: 'usage' }>;
export type PlanChatItem = Extract<ChatItem, { kind: 'plan' }>;
export type NoticeItem = Extract<ChatItem, { kind: 'notice' }>;

/**
 * Where a pane's chat is read from: the agent's own session file, the agent's local session API (an agent that serves
 * its session; the terminal's text is read while the API does not answer), or the terminal's text (an agent with
 * neither), or an agent that pushes its conversation over a protocol (`acp`, a chat session: no file, no screen).
 */
export type ChatSource = 'file' | 'api' | 'screen' | 'acp';

/** `session_chat_open` answer: whether this pane has a chat we can read, where from, and the items so far. */
export interface SessionChatSnapshot {
  available: boolean;
  reason: string | null;
  items: ChatItem[];
  /** Where the items come from; null while the chat is unavailable. Older backends send nothing (a file). */
  source?: ChatSource | null;
  /** While there are no items: one short line saying what the reader is waiting for (where it looks). */
  waitingFor?: string | null;
}

/** Payload of the `session-chat-items` event. `reset`: the file was replaced or truncated, drop old items. */
export interface SessionChatItemsEvent {
  paneId: string;
  items: ChatItem[];
  reset: boolean;
}

/** Payload of the `session-chat-status` event: what an empty chat is waiting for changed (`null`: nothing). */
export interface SessionChatStatusEvent {
  paneId: string;
  waitingFor: string | null;
}

/** Payload of the `session-chat-source` event: a pane's chat is now read from another source (the API went or came back). */
export interface SessionChatSourceEvent {
  paneId: string;
  source: ChatSource;
}

export type ToolStatus = 'running' | 'ok' | 'error';

export interface ToolStep {
  kind: 'tool';
  id: string;
  call: ToolCallItem;
  /** Null until the result arrives: the tool is still running. */
  result: ToolResultItem | null;
  status: ToolStatus;
  /** The person refused the permission this call asked for: it did nothing, so it is not a failure. */
  refused?: boolean;
}

export interface TextStep {
  kind: 'text';
  id: string;
  item: AssistantItem;
}

/** Something that happened to the session (compaction, an error, a pull request): shown in the turn it came in. */
export interface NoticeStep {
  kind: 'notice';
  id: string;
  item: NoticeItem;
}

/** The agent's thoughts, in the turn they came in. */
export interface ThinkingStep {
  kind: 'thinking';
  id: string;
  item: ThinkingItem;
}

export type TurnStep = TextStep | ToolStep | NoticeStep | ThinkingStep;

/** The one grey line a turn of a chat ends with ("Done · 3 files · 2 min"). `reason` is the part after `ending:`. */
export interface TurnEnding {
  id: string;
  reason: string;
  text: string;
}

/** The notice kind prefix of a turn's ending line. */
export const ENDING_PREFIX = 'ending:';
/** The plain line for an agent whose sign-in variable is missing (`endingText` translates it). */
export const CODEX_UNSET = "Codex isn't set up on this PC yet";

/** One exchange: what the person typed, then the agent's steps, then how the turn ended (if it did). */
export interface ChatTurn {
  id: string;
  /** Null for agent output before any person's message (a session opened mid-turn). */
  user: UserItem | null;
  steps: TurnStep[];
  end: TurnEndItem | null;
  outcome: TurnOutcome | null;
  /** A part with no end line of its own (a message sent into a running turn split the turn): how the whole turn then ended. */
  over?: TurnOutcome;
  /** The app closed during this turn (an `interrupted` notice): the agent that held a message sent into it is gone, so it never read it. */
  appClosed?: boolean;
  durationMs: number | null;
  /** How the turn ended in plain words, when the session said (a chat over ACP does); null otherwise. */
  ending: TurnEnding | null;
  /** The task list as it stood after this turn's last plan update; null when the turn did not update it. */
  plan: PlanItem[] | null;
  /** Tokens in the conversation window by the end of this turn (input + output of its last `usage` item), when the agent said. */
  contextTokens?: number;
}

/** A file the agent's tool calls touched. */
export interface OutputFile {
  path: string;
  /** The name of the last tool that touched it. */
  tool: string;
  /** Some call changed it (an edit or write); false when it was only read. */
  wrote: boolean;
  /** When the last call that changed it ran (null when unknown). */
  at?: string | null;
}

export interface GroupedChat {
  turns: ChatTurn[];
  /** Latest known model (a `session` or `assistant` item) and CLI version (a `session` item). */
  model: string | null;
  cliVersion: string | null;
  /** Latest `usage` item. */
  usage: UsageItem | null;
  /** The task list now (every plan update folded in); empty when the agent made none. */
  plan: PlanItem[];
  /** The newest session title a `title` notice gave. */
  title: string | null;
  /** Files touched by tool calls: unique paths in order of first touch. */
  outputs: OutputFile[];
}

/** Whether a pane's chat can be read at all. */
export type SessionChatState = 'loading' | 'ready' | 'unavailable';

/**
 * `GET /panes/{id}/chat?since=<rev>` (the phone): the newest items, or only what changed since revision `since`.
 * `reset`: drop the list held and show `items` instead (the file was replaced, or the phone fell too far behind).
 */
export interface PhoneChatReply {
  available: boolean;
  reason: string | null;
  source: ChatSource | null;
  waitingFor: string | null;
  /** Ask for what is newer than this next time. */
  rev: number;
  reset: boolean;
  items: ChatItem[];
}

/**
 * Add `incoming` to `prev`, one entry per `id`. An item whose `id` is already there is replaced by the newest copy
 * in place, so the order is the order of first arrival (a chat read from the screen sends a growing reply again
 * under the same id). `reset` drops `prev` first (the file was replaced, or an item went away).
 * Only the latest `usage` item is kept, plus the last one before each `turnEnd` (so a turn can say how much the
 * window grew): every agent message carries one and only these are used.
 */
export function mergeItems(prev: readonly ChatItem[], incoming: readonly ChatItem[], reset: boolean): ChatItem[] {
  const byId = new Map<string, ChatItem>();
  if (!reset) for (const item of prev) byId.set(item.id, item);
  for (const item of incoming) byId.set(item.id, item);
  const merged = [...byId.values()];
  const latestUsage = merged.map((item) => item.kind).lastIndexOf('usage');
  // The newest usage item before each turn end stays.
  const endOfTurn = new Set<number>();
  let lastUsage = -1;
  merged.forEach((item, index) => {
    if (item.kind === 'usage') lastUsage = index;
    else if (item.kind === 'turnEnd' && lastUsage >= 0) {
      endOfTurn.add(lastUsage);
      lastUsage = -1;
    }
  });
  return merged.filter((item, index) => item.kind !== 'usage' || index === latestUsage || endOfTurn.has(index));
}

/**
 * Fold one `plan` item into the task list `plan` and return the new list (`plan` itself is not changed).
 * A full list (`replace`) replaces everything. An update changes the task with its `taskId`: unknown ids are added
 * (an update for a task created before the list started shows as "Task <id>"), `deleted` removes, an empty `text`
 * or a missing `status` keeps what the task had. An update with no `taskId` is ignored.
 */
export function foldPlan(plan: readonly PlanItem[], item: PlanChatItem): PlanItem[] {
  const entries = Array.isArray(item.items) ? item.items : [];
  if (item.replace) {
    return entries
      .filter((entry) => entry && typeof entry.text === 'string')
      .map((entry) => ({
        text: entry.text,
        status: entry.status === 'in_progress' || entry.status === 'completed' ? entry.status : 'pending',
        ...(entry.taskId ? { taskId: entry.taskId } : {}),
      }));
  }
  let next = [...plan];
  for (const entry of entries) {
    if (!entry || !entry.taskId) continue;
    const at = next.findIndex((task) => task.taskId === entry.taskId);
    if (entry.status === 'deleted') {
      if (at >= 0) next.splice(at, 1);
      continue;
    }
    const status = entry.status ?? (at >= 0 ? next[at]!.status : 'pending');
    const text = entry.text || (at >= 0 ? next[at]!.text : `Task ${entry.taskId}`);
    const task: PlanItem = { text, status, taskId: entry.taskId };
    if (at >= 0) next[at] = task;
    else next = [...next, task];
  }
  return next;
}

/**
 * Group items into turns. A turn starts at a `user` item and ends at its `turnEnd`. A tool result attaches
 * to the call with the same `callId` (a call without one is still running). Calls that repeat a `callId`
 * (a tool shown first as started, then as finished) are one row: the latest call item replaces the first.
 * Agent output before any user item starts a turn with no `user`.
 *
 * A `turnEnd` that comes after the turn already ended (an agent writes the turn's real length in a later line) only
 * fills in the turn's `durationMs`. `plan` items are folded (see `foldPlan`) into the session `plan` and, per turn,
 * the list as it stood after the turn's last update. A `notice` becomes a step of the turn it came in (after the
 * turn ended: of the turn before), except `title`, which sets `title`, and a pull request link seen before. The
 * files of tool calls are collected into `outputs`. Items of a kind this code does not know are ignored.
 *
 * `previous` (the last result): a turn, and each step of it, that holds exactly what it held there is returned as the
 * same object, so a view can skip it (`memo`). The function stays pure; the caller keeps the last result.
 */
export function groupTurns(items: readonly ChatItem[], previous?: GroupedChat | null): GroupedChat {
  const turns: ChatTurn[] = [];
  const calls = new Map<string, ToolStep>();
  const outputs = new Map<string, OutputFile>();
  // The calls that write each file: a file counts as written only once one of them has finished well (a write waiting for a permission has not happened).
  const writers = new Map<string, string[]>();
  const seenLinks = new Set<string>();
  let current: ChatTurn | null = null;
  let model: string | null = null;
  let cliVersion: string | null = null;
  let usage: UsageItem | null = null;
  let plan: PlanItem[] = [];
  let title: string | null = null;

  const newTurn = (id: string, user: UserItem | null): ChatTurn => {
    const turn: ChatTurn = { id, user, steps: [], end: null, outcome: null, durationMs: null, ending: null, plan: null };
    turns.push(turn);
    return turn;
  };
  const turnFor = (id: string): ChatTurn => {
    current ??= newTurn(id, null);
    return current;
  };

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    switch (item.kind) {
      case 'user':
        current = newTurn(item.id, item);
        break;
      case 'assistant':
        // Codex without its sign-in variable says it as a plain reply: it is the turn's ending (Sign in), not an answer.
        if (/^\s*Missing environment variable: \S+\s*$/i.test(item.text ?? '')) {
          turnFor(item.id).ending = { id: item.id, reason: 'signed_out', text: CODEX_UNSET };
          break;
        }
        turnFor(item.id).steps.push({ kind: 'text', id: item.id, item });
        // A session item need not name the model (it is on each message); the newest one that does wins.
        model = item.model ?? model;
        break;
      case 'thinking':
        if (typeof item.text === 'string' && item.text.trim() !== '') turnFor(item.id).steps.push({ kind: 'thinking', id: item.id, item });
        break;
      case 'toolCall': {
        for (const path of Array.isArray(item.paths) ? item.paths : []) {
          outputs.set(path, { path, tool: item.name, wrote: false, at: item.writes === true ? item.at : (outputs.get(path)?.at ?? null) });
          if (item.writes === true) writers.set(path, [...(writers.get(path) ?? []), item.callId]);
        }
        const known = calls.get(item.callId);
        if (known) {
          known.call = item;
          break;
        }
        const step: ToolStep = { kind: 'tool', id: item.id, call: item, result: null, status: 'running' };
        calls.set(item.callId, step);
        turnFor(item.id).steps.push(step);
        break;
      }
      case 'toolResult': {
        const step = calls.get(item.callId);
        if (step) {
          step.result = item;
          step.status = item.ok ? 'ok' : 'error';
        }
        break;
      }
      case 'turnEnd': {
        const last = turns[turns.length - 1];
        if (!current && last?.end) {
          // A late line for a turn that already ended: only the length is new.
          last.durationMs = item.durationMs ?? last.durationMs;
          break;
        }
        const turn = turnFor(item.id);
        for (let i = turns.length - 2; i >= 0 && !turns[i]!.end && !turns[i]!.over; i--) turns[i]!.over = item.outcome;
        turn.end = item;
        turn.outcome = item.outcome;
        turn.durationMs = item.durationMs;
        current = null;
        break;
      }
      case 'usage': {
        usage = item;
        const owner = current ?? turns[turns.length - 1];
        if (owner) owner.contextTokens = item.inputTokens + item.outputTokens;
        break;
      }
      case 'session':
        model = item.model ?? model;
        cliVersion = item.cliVersion ?? cliVersion;
        break;
      case 'plan':
        plan = foldPlan(plan, item);
        (current ?? turns[turns.length - 1] ?? turnFor(item.id)).plan = plan;
        break;
      case 'notice': {
        if (item.noticeKind.startsWith(ENDING_PREFIX)) {
          const turn = current ?? turns[turns.length - 1] ?? turnFor(item.id);
          // A missing sign-in variable ("Missing environment variable: SABLE_API_KEY.") is a setup problem, not a crash: say so and offer Sign in.
          const unset = /Missing environment variable/i.test(item.text);
          // The call the person said no to ended as an error; it did not fail, it was not allowed to run.
          if (item.noticeKind === `${ENDING_PREFIX}said_no`) {
            const refused = [...turn.steps].reverse().find((s): s is ToolStep => s.kind === 'tool' && s.status === 'error');
            if (refused) refused.refused = true;
          }
          turn.ending = { id: item.id, reason: unset ? 'signed_out' : item.noticeKind.slice(ENDING_PREFIX.length), text: unset ? CODEX_UNSET : item.text };
          break;
        }
        if (item.noticeKind === 'title') {
          title = item.text || title;
          break;
        }
        // The CLI can write one background-task notification twice; the kind carries its task id.
        if (item.noticeKind.startsWith('background:')) {
          if (seenLinks.has(item.noticeKind)) break;
          seenLinks.add(item.noticeKind);
        }
        if (item.url) {
          if (seenLinks.has(item.url)) break;
          seenLinks.add(item.url);
        }
        (current ?? turns[turns.length - 1] ?? turnFor(item.id)).steps.push({ kind: 'notice', id: item.id, item });
        if (item.noticeKind === 'interrupted') {
          // The messages sent into the turn are turns of their own (`u1.s1`): mark them back to the one that started it.
          for (let i = turns.length - 1; i >= 0; i--) {
            turns[i]!.appClosed = true;
            if (!/^u\d+\.s\d+$/.test(turns[i]!.user?.id ?? '')) break;
          }
        }
        break;
      }
    }
  }
  // One file is one output however the agent spelled its path ("u1.txt" and the full path): the merged row keeps the newest write time.
  const canon = canonPaths(outputs.keys());
  const merged = new Map<string, OutputFile>();
  for (const o of outputs.values()) {
    const key = canon.get(o.path) ?? o.path;
    const wrote = (writers.get(o.path) ?? []).some((id) => calls.get(id)?.status === 'ok');
    const had = merged.get(key);
    merged.set(key, had ? { ...had, wrote: had.wrote || wrote, tool: o.tool, at: o.at ?? had.at ?? null } : { ...o, path: key, wrote });
  }
  return { turns: previous ? reuseTurns(turns, previous.turns) : turns, model, cliVersion, usage, plan, title, outputs: [...merged.values()] };
}

function samePlan(a: PlanItem[] | null, b: PlanItem[] | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((task, i) => task.text === b[i]!.text && task.status === b[i]!.status && task.taskId === b[i]!.taskId);
}

function sameStep(a: TurnStep, b: TurnStep): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind || a.id !== b.id) return false;
  if (a.kind === 'tool' && b.kind === 'tool') return a.call === b.call && a.result === b.result && a.status === b.status && a.refused === b.refused;
  return a.kind !== 'tool' && b.kind !== 'tool' && a.item === b.item;
}

function sameTurn(a: ChatTurn, b: ChatTurn): boolean {
  return (
    a.id === b.id &&
    a.user === b.user &&
    a.end === b.end &&
    a.outcome === b.outcome &&
    a.over === b.over &&
    a.appClosed === b.appClosed &&
    a.durationMs === b.durationMs &&
    a.contextTokens === b.contextTokens &&
    a.ending?.id === b.ending?.id &&
    a.ending?.text === b.ending?.text &&
    a.ending?.reason === b.ending?.reason &&
    samePlan(a.plan, b.plan) &&
    a.steps.length === b.steps.length &&
    a.steps.every((step, i) => step === b.steps[i])
  );
}

/** Swap in the turn (and steps) of `before` wherever `turns` holds the same thing. Item objects keep their identity through `mergeItems`. */
function reuseTurns(turns: ChatTurn[], before: readonly ChatTurn[]): ChatTurn[] {
  const old = new Map(before.map((turn) => [turn.id, turn]));
  return turns.map((turn) => {
    const known = old.get(turn.id);
    if (!known) return turn;
    turn.steps = turn.steps.map((step, i) => {
      const was = known.steps[i];
      return was && sameStep(was, step) ? was : step;
    });
    return sameTurn(known, turn) ? known : turn;
  });
}
