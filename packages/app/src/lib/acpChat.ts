// A chat session over the Agent Client Protocol (the "Chat (ACP)" way to run an agent): the typed commands, the state
// event, and the pure rules the views use. The conversation itself is the ordinary session chat (`sessionChat.ts`,
// source `acp`); a question the agent asks is an ordinary question card (kind `acp_permission`). This file is only
// what is new: stop, the session's state, and which cards belong to a pane.
import type { UnlistenFn } from '@tauri-apps/api/event';
import { localHost } from './host/local';
import type { Host } from './host/host';
import type { Question } from './questions';
import type { AcpInitCheck } from './agentWizardAcp';
import { blockOf } from './acpAddon';
import { RUN_WAYS } from './glossary';
import { t, type MessageKey } from '../i18n';
import { paneOutboxTransport } from './paneOutbox';
import { desktopSignIn, type ChatSignIn } from './chatMore';

/** `PaneInfo.lane` of a chat session. */
export const ACP_LANE = 'acp';
/** `Question.kind` of the card for the agent's own permission request. */
export const ACP_PERMISSION_KIND = 'acp_permission';
/** The badge on the pane (the name of the way to run, never an agent's product name). */
export const ACP_BADGE = RUN_WAYS.chat;
/** The same badge in the current language (screens call this at render). */
export const acpBadge = (): string => t('state.chat.badge');

/** One permission question of the agent, as the session reports it. */
export interface AcpPermission {
  askId: number;
  title: string | null;
  toolKind: string | null;
  /** `agent`: a minion's ask kept for the agent that started it (its question is not listed). */
  audience?: 'agent' | 'person' | null;
  /** The option ids the agent that started this chat may pick itself. */
  agentOptions?: string[];
  /** The question card that stands for it (absent for a moment before it is raised). */
  questionId: string | null;
  options: { id: string; name: string; kind: string }[] | null;
  sinceMs: number;
  /** What the call would change, as the agent described it (Rust `ask_facts::Change`): untrusted text, already bounded. */
  change?: { text: string; cut: boolean } | null;
}

/** Who drives a chat (Rust `acp::chat::drive`). `typing_ms` is how much longer the typing signal counts, from when the state came. */
export interface AcpDrive {
  driver?: { id: string; name: string; typing: boolean; typing_ms: number } | null;
  /** This PC took the chat back; the other device must take over to send. */
  took_back?: { by: string; by_name: string; from: string | null } | null;
}

/** The session behind a chat pane (Rust `AcpChat::state`). */
export interface AcpChatState {
  lane: 'acp';
  agent: string;
  label: string;
  /** starting, idle, working, needs_input, cancelling, resuming, dormant, exited. */
  phase: string;
  status: 'running' | 'waiting_input' | 'idle' | 'error';
  turnInFlight: boolean;
  /** What it is doing right now (the newest tool that has not ended), or null. A short live line for the lists. */
  doing?: string | null;
  /** How many files the running turn has changed or is changing. */
  editing?: number;
  /** Stop was asked and the agent has not ended the turn yet. */
  stopping: boolean;
  /** The agent has said nothing for this many seconds and the person is asked: Stop or Keep waiting. Absent/null: not asked. */
  quietSecs?: number | null;
  /** The agent takes text while it works (a message is then sent into the running turn). */
  canSteer: boolean;
  turn: number;
  title: string | null;
  usage: { used: number; size: number } | null;
  permissions: AcpPermission[];
  closed: boolean;
  /** Why the adapter is not running (phase `exited`): `closed` | `crashed` | `hung` | `write_stalled` | `start_failed`. */
  exit?: { kind: string; code: number | null; reason: string | null } | null;
  /** The agent refused the last message until the person signs in (the sign-in card shows). */
  signIn?: { needed: boolean; hint: string; /** The kept message (at most 2000 characters), when the backend says it. */ text?: string | null; /** The chat runs on the person's own key or provider: that was refused, not a sign-in. */ way?: 'saved_key' | 'key' | 'provider' | null };
  /** The saved conversation's id (== the pane id) when the chat is a saved conversation, else null. */
  conversation?: string | null;
  /** The conversation was handed to a terminal pane: this chat is paused. `paneId` is that terminal, when known. */
  inTerminal?: { paneId: string | null } | null;
  /** The chat works on a separate copy of its project ("Work on a copy"): `git` (a worktree) or `plain` (a trial copy). */
  copy?: { kind: 'git' | 'plain' } | null;
  /** An agent (one that started this chat through Potato Workspace, or any agent tool) may answer the permission cards. Off by default. */
  agentAnswering?: boolean;
  /** Force yes is on for this chat: the app answers plain asks "yes, once" for the person. Risky asks still come to them. */
  forceYes?: boolean;
  /** Yolo (only with Force yes on): the app also answers asks the risk check would leave to the person. Secrets and fenced files still come to them. */
  yolo?: boolean;
  /** Yolo is on only because of the agent's switch in Settings > Agents. */
  yoloFromSwitch?: boolean;
  /** How many fences the chat's project has. */
  fences?: number;
  /** Tool kinds the person said "don't ask again" for in this chat (memory only; ends with the chat). */
  autoAllow?: string[];
  /**
   * Another device drives this chat (it sent a message or is typing), or this PC took the chat back. Absent when this PC
   * drives and nothing was taken back.
   */
  drive?: AcpDrive | null;
  /** The app closed during a turn (found in the chat journal). The chat says so and offers "Continue" until a new turn starts. */
  interruptedTurn?: boolean;
  /** The task that started this chat waited for a yes to a looser mode and was never sent (nothing has been said here yet). */
  taskNotSent?: boolean;
  /** What the person had asked in that turn, so "Continue" can name it. */
  interruptedRequest?: string | null;
  /** How the newest turn ended; null while one runs or before any has ended. */
  lastTurn?: 'completed' | 'interrupted' | 'failed' | null;
  /** The agent's own settings (model, mode, effort), as ACP reports them. */
  configOptions?: AcpConfigOption[];
  /** The slash commands the agent offers. */
  commands?: AcpCommand[];
}

/** One choice of a config option. */
export interface AcpConfigChoice {
  value: string;
  name: string;
  description?: string | null;
}

/** An agent setting in ACP's raw shape. A grouped list or a type other than `select` is ignored by `configChips`. */
export interface AcpConfigOption {
  id: string;
  name: string;
  description?: string | null;
  /** `model`, `mode`, `thought_level` or something else. */
  category?: string | null;
  type: string;
  currentValue: string;
  options: unknown[];
}

/** A slash command the agent offers. */
export interface AcpCommand {
  name: string;
  description: string;
  /** What to type after the name (shown as the box's hint once the command is picked), or null. */
  hint: string | null;
  /** An app command: picking it puts this prompt in the box instead of the command name. */
  fill?: string;
}

/** The lane an agent runs in. */
export type AcpLane = 'terminal' | 'acp';

/** Every saved "How to run" value (`agent_lane_get`/`agent_lane_set`): the two above plus Chat (terminal). */
export type RunLaneWord = AcpLane | 'terminal_chat';

/** One agent that has an enabled ACP definition (`agent_lane_get`). */
export interface AcpLaneAgent {
  id: string;
  label: string;
  /** The saved choice. */
  lane: RunLaneWord;
  /** What a new session really uses (the choice, unless something stops it). */
  effective_lane: RunLaneWord;
  /** The person saved a choice. `false`: `lane` is only the default. Absent (an older backend): treat as saved. */
  saved?: boolean;
  /** What a helper this agent starts gets when it names no lane: a chat when the agent can, else the terminal. */
  helper_lane?: AcpLane;
  /** The chat add-on is installed. Absent: unknown. */
  addon_installed?: boolean;
  /** Its chats leave out the tools the person set up in the agent itself. */
  own_tools_off?: boolean;
  disabled: boolean;
  disabled_note: string | null;
  /** `adapter` health: "Not tested on version X" after a passing check on another version. Absent: none. */
  adapter_note?: string | null;
  /** The chat comes from the person's own add-on (`acp_overlay_set`), so it can be removed. */
  overlay?: boolean;
  /** The chat add-on files this agent has on disk (the Remove sheet offers to delete them). Absent: none. */
  addon?: { installed: boolean; size_mb: number };
}

/** What `acp_chat_remove` did (it comes with the lane view as `removal`). */
export interface AcpRemoval {
  chats_stopped: number;
  conversations: number;
  overlay_removed: boolean;
  addon_deleted: boolean | null;
  addon_error: string | null;
}

/** An agent that has no chat yet and could get one (`reason`: why it cannot, then the button is off). */
export interface AcpAddable {
  id: string;
  label: string;
  reason?: string;
}

/** An agent that can run as "Chat (terminal)": a normal terminal pane whose Chat tab reads its session file (`agent_lane_get`). */
export interface TerminalChatAgent {
  id: string;
  label: string;
  reads_file: boolean;
  can_resume: boolean;
  /** The profile has a prompt parser, so a question can be answered from the chat. */
  can_answer_prompts: boolean;
  note: string;
  /** The saved "How to run" is Chat (terminal). */
  chosen: boolean;
}

/** `PaneInfo.lane` of a Chat (terminal) pane. */
export const TERMINAL_CHAT_LANE = 'terminal_chat';
/** The name of this way to run, in the switch and the "How to run" popup. Never the agent's product name, never "ACP". */
export const TERMINAL_CHAT_WORD = 'Chat (terminal)';
export const terminalChatWord = (): string => t('state.chat.terminal');
/** The grey badge on a Chat (terminal) pane's header. */
export const TERMINAL_CHAT_BADGE = 'Chat (terminal)';
export const terminalChatBadge = (): string => t('state.chat.terminal');

export interface AcpLaneView {
  labs_enabled: boolean;
  agents: AcpLaneAgent[];
  /** Agents that can run as Chat (terminal). An older backend sends none. */
  terminal_chat?: TerminalChatAgent[];
  /** Agents with no chat yet. An older backend sends none. */
  can_add_chat?: AcpAddable[];
}

/** One guess of how an agent starts as a chat, from its help text (`acp_overlay_detect`). */
export interface OverlayDetect {
  ok: boolean;
  command: string;
  candidates: { command: string; args: string[]; evidence: string; confidence: 'high' | 'medium' }[];
  stdio_hint?: string | null;
  mentions_protocol?: boolean;
  /** The ACP check's answer; `null`/absent when only the help text was read. */
  initialize_check?: AcpInitCheck | null;
}

/** What the official ACP registry says about a ready-made adapter (`acp_overlay_resolve`). Plain text only: render, never run. */
export interface RegistryInfo {
  id: string;
  name: string;
  version: string;
  authors: string[];
  license: string;
  repository?: string;
  distribution: 'npx' | 'binary' | 'uvx';
  /** Roughly how big the download is, when known. */
  size_hint?: string | null;
}

/** What the built-in bridge gives an agent: a chat over its non-interactive mode, text only. */
export interface BridgeInfo {
  /** A later message continues the earlier ones. False: each message starts fresh. */
  has_memory: boolean;
  read_only_supported?: boolean;
  note?: string;
}

/** A key a reviewed adapter asks for: its variable name and label. Never a value. */
export interface AdapterKeyRow {
  env: string;
  label: string;
}

/** A plain setting a reviewed adapter reads, with its public default. */
export interface AdapterSettingRow {
  env: string;
  label: string;
  default: string;
  /** Public choices offered with a picker; the person may also type another value. */
  options?: AdapterSettingOption[];
}

/** One public choice for a setting. `needs_key` names the adapter key it works with (null: none). */
export interface AdapterSettingOption {
  value: string;
  label: string;
  needs_key?: string | null;
}

/** Whether a key a reviewed adapter asks for is saved (`acp_adapter_key_status`). `shared`: it lives in Keys settings. */
export interface AdapterKeyStatus {
  env: string;
  label: string;
  set: boolean;
  shared: boolean;
}

/** One way to give an agent a chat (`acp_overlay_resolve`), best first. */
export interface OverlayOption {
  initialize_check?: AcpInitCheck | null;
  /** `adapter`: the reviewed adapter's id and the version it was tested on. */
  adapter?: { id: string; tested_version: string };
  /** `adapter`: the keys it asks for, and the plain settings with their defaults. */
  env_keys?: AdapterKeyRow[];
  env_settings?: AdapterSettingRow[];
  /** `adapter`: each group needs at least one of its keys saved (`key_groups` in adapter.toml). */
  key_groups?: string[][];
  /** `adapter`: the version this PC's program prints, when it can be read. */
  installed_version?: string | null;
  /** `adapter`: a passing health check on a version the adapter was not tested on ("Not tested on version X"). */
  note?: string | null;
  /** `native`: the program you have already starts chat; `registry`: a download from the official ACP registry; `bridge`: the built-in bridge. */
  kind: 'native' | 'registry' | 'adapter' | 'terminal_chat' | 'bridge';
  label: string;
  summary: string;
  command_line?: string;
  /** `native`: the exact program and arguments to save. */
  acp?: OverlayAcp;
  registry?: RegistryInfo;
  /** `bridge`: what the made-by-Potato-Workspace chat will be like. */
  bridge?: BridgeInfo;
  /** `terminal_chat`: what Chat (terminal) gives this agent. */
  terminal_chat?: { reads_file: boolean; can_resume: boolean; can_answer_prompts: boolean; note: string };
  available: boolean;
  /** Why it is not available. */
  reason?: string;
}

export interface OverlayResolve {
  ok: boolean;
  options: OverlayOption[];
}

/** What the person confirmed for a download. `id` and `version` are what the screen showed; the app refuses if the registry moved. */
export type OverlayInstallOption =
  | { kind: 'registry'; id?: string; version?: string }
  | { kind: 'bridge' }
  | { kind: 'terminal_chat' }
  /** The key names the person approved (never values) and the plain setting values. */
  | { kind: 'adapter'; approved_keys: string[]; settings: Record<string, string> };

/** The confirm text for the built-in bridge. */
export function bridgeSentence(label: string, hasMemory: boolean): string {
  return t('addChat.bridge', { agent: label, memory: t(hasMemory ? 'addChat.remembers' : 'addChat.forgets') });
}

/** Progress of a download, from the `acp-addon-changed` event. */
export interface OverlayProgress {
  state: 'installing' | 'installed' | 'failed' | 'not_installed';
  lines: string[];
  detail: string;
}

/** The first option that can be used now, or -1. */
export function firstAvailable(options: readonly OverlayOption[] | null | undefined): number {
  return (options ?? []).findIndex((o) => o && o.available === true);
}

/** Clean list from the wire: unknown kinds dropped, text fields defaulted. */
export function normalizeOptions(raw: OverlayResolve | null | undefined): OverlayOption[] {
  const list = Array.isArray(raw?.options) ? raw!.options : [];
  return list
    .filter((o) => o && (o.kind === 'native' || o.kind === 'registry' || o.kind === 'adapter' || o.kind === 'terminal_chat' || o.kind === 'bridge'))
    .map((o) => ({ ...o, label: String(o.label ?? ''), summary: String(o.summary ?? ''), available: o.available === true }));
}

/** "Alice, Bob" (at most three names, then "and others"); empty when the registry names nobody. */
export function authorsText(authors: readonly string[] | null | undefined): string {
  const names = (authors ?? []).filter((a) => typeof a === 'string' && a.trim() !== '');
  if (names.length === 0) return '';
  return names.length > 3 ? t('addChat.andOthers', { names: names.slice(0, 3).join(', ') }) : names.join(', ');
}

/** The sentence on the confirm screen for a download from the registry. */
export function registrySentence(info: RegistryInfo): string {
  const by = authorsText(info.authors);
  const license = info.license?.trim() ? ` (${info.license.trim()})` : '';
  const size = info.size_hint?.trim() ? ` ${t('addChat.registrySize', { size: info.size_hint.trim() })}` : '';
  const what = `${info.name} ${info.version}`;
  return `${t('addChat.registry', { what: `${by ? t('addChat.registryBy', { what, authors: by }) : what}${license}` })}${size}`;
}

/** The `[acp]` table the person confirmed. */
export interface OverlayAcp {
  command: string;
  args: string[];
  env_allow: string[];
  resume_command?: string[];
}

/** A lane view from the wire with every newer field defaulted (an old backend must not break the screens). */
export function normalizeLaneView(raw: AcpLaneView | null | undefined): AcpLaneView {
  const agents = Array.isArray(raw?.agents) ? raw!.agents : [];
  const addable = Array.isArray(raw?.can_add_chat) ? raw!.can_add_chat.filter((a) => a && typeof a.id === 'string') : [];
  const terminalChat = Array.isArray(raw?.terminal_chat) ? raw!.terminal_chat.filter((a) => a && typeof a.id === 'string') : [];
  return { labs_enabled: raw?.labs_enabled === true, agents, can_add_chat: addable, terminal_chat: terminalChat };
}

/** The agents that could get a chat (Labs on), in the backend's order. */
export function addableChat(view: AcpLaneView | null): AcpAddable[] {
  return view && view.labs_enabled ? (view.can_add_chat ?? []) : [];
}

/** `acp_chat_start`. */
export interface AcpStarted {
  pane_id: string;
  agent: string;
  lane: 'acp';
}

/** An answer to a hand-over: done, or "ask the person first". */
export type HandOver<T> = { ok: true; result: T } | { ok: false; ask: string; reason: string };
export interface OpenedInTerminal {
  conversation: string;
  pane_id: string;
  agent: string;
  session_id: string;
}
export interface BackInChat {
  conversation: string;
  session_id: string;
  how: string;
}
/** `acp_conversation_of_terminal`: the chat conversation a terminal pane holds. */
export interface TerminalConversation {
  conversation: string;
  agent: string;
}

export interface AcpChatApi {
  state: (paneId: string) => Promise<AcpChatState | null>;
  /** The message box got the focus: start the chat's adapter if it sleeps, so its "/" commands are there. */
  warm?: (paneId: string) => Promise<void>;
  cancel: (paneId: string) => Promise<boolean>;
  /** "Keep waiting" on a quiet agent: the quiet window starts again. */
  keepWaiting?: (paneId: string) => Promise<boolean>;
  /** "Take back": this PC drives the chat again; the other device is told. Resolves to the id of the device that was driving, or null. */
  takeBack?: (paneId: string) => Promise<string | null>;
  /** "I'm signed in — try again": sends the message that was waiting. Rejects with the agent's reason. */
  retrySignIn?: (paneId: string) => Promise<void>;
  /** The agent's own sign-in in a hidden pane ("Sign in without a terminal"). Absent: the card opens the agent's terminal as a pane. */
  signIn?: (paneId: string) => ChatSignIn;
  watch: (cb: (paneId: string, state: AcpChatState) => void) => Promise<UnlistenFn>;
  /** Change one of the agent's settings (model, mode, effort). Refused with `BUSY…` while a turn runs. */
  setConfig: (paneId: string, optionId: string, value: string) => Promise<AcpChatState>;
  /** Let (or stop letting) an agent answer this chat's permission questions. */
  setAgentAnswering: (paneId: string, allowed: boolean) => Promise<AcpChatState>;
  /** Turn Force yes on or off for this chat (the person's own switch; off by default). */
  setForceYes?: (paneId: string, on: boolean, yolo?: boolean) => Promise<AcpChatState>;
  /** "Don't ask again in this chat" for one kind of tool call (`on`), or "Turn back on" (off). Refused for deleting and moving. */
  setAutoAllow?: (paneId: string, kind: string, on: boolean) => Promise<AcpChatState>;
  /** Hand the conversation to a terminal pane. `force` stops the running turn first. */
  openInTerminal: (conversation: string, force?: boolean) => Promise<HandOver<OpenedInTerminal>>;
  /** Hand the conversation back to its chat pane. `force` stops the terminal first. */
  backToChat: (conversation: string, force?: boolean) => Promise<HandOver<BackInChat>>;
  /** Which chat conversation an ordinary terminal pane holds, if any. */
  conversationOfTerminal: (paneId: string) => Promise<TerminalConversation | null>;
  /** Fires after every hand-over (no payload). */
  watchConversations: (cb: () => void) => Promise<UnlistenFn>;
  laneGet: () => Promise<AcpLaneView>;
  laneSet: (agentId: string, lane: RunLaneWord) => Promise<AcpLaneView>;
  /** Start a chat session. `explicit`: the person picked Chat for this session, so the saved choice is not needed. */
  /** `accountId`: run the chat under that sign-in (an account, or a borrowed `lend:<grant>`); absent: the agent's own login. */
  start: (agentId: string, folder: string, explicit?: boolean, accountId?: string, separateCopy?: boolean) => Promise<AcpStarted>;
  /** Read the agent's help text for how it starts as a chat. Runs nothing but help. */
  overlayDetect?: (agent: string) => Promise<OverlayDetect>;
  /** Every way to give the agent a chat (its own program, the official ACP registry, the built-in bridge), best first. */
  overlayResolve?: (agent: string) => Promise<OverlayResolve>;
  /** Download and set up the registry's adapter. Refused unless `confirmed`; resolves when it is installed, rejects with the reason. */
  overlayInstall?: (agent: string, option: OverlayInstallOption, confirmed: boolean) => Promise<unknown>;
  /** Stop a running `overlayInstall` for this agent; that call then rejects and nothing was added. */
  overlayCancel?: (agent: string) => Promise<void>;
  /** Each key a reviewed adapter asks for: names, labels and whether a value is saved. Never a value. */
  adapterKeyStatus?: (adapterId: string) => Promise<AdapterKeyStatus[]>;
  /** Save one key of a reviewed adapter. The value is sent once and never returned. */
  adapterKeySet?: (adapterId: string, env: string, value: string) => Promise<void>;
  /** Progress lines of a download for `agent`. Returns the stop function. */
  overlayProgress?: (agent: string, cb: (p: OverlayProgress) => void) => Promise<UnlistenFn>;
  /** Give an agent a chat. Refused (rejects with the reason) unless `confirmed`. Answers with the agent's lane row. */
  overlaySet?: (agent: string, acp: OverlayAcp, confirmed: boolean) => Promise<AcpLaneAgent>;
  /** Take the added chat away again. */
  overlayRemove?: (agent: string) => Promise<void>;
  /** Remove Chat for any agent: stops its chats, back to Terminal, drops an added chat, and with `removeAddon` deletes the add-on files. */
  chatRemove?: (agent: string, opts: { removeAddon: boolean }) => Promise<AcpLaneView & { removal?: AcpRemoval }>;
  /** "Restart chat": brings the adapter of a stopped chat back. */
  restart?: (paneId: string) => Promise<AcpChatState>;
  /** "Continue" after the app closed in the middle of a turn: the person's click sends one ordinary message. */
  continueTurn?: (paneId: string, request?: string | null) => Promise<unknown>;
}

const noopUnlisten: UnlistenFn = () => {};

/** A chat state from a far PC that is still starting up can miss its lists; give it empty ones so no screen maps over undefined. */
export const whole = (s: AcpChatState | null | undefined): AcpChatState | null => (s ? { ...s, permissions: s.permissions ?? [] } : null);

/** The chat-session calls of one place. Every call is `host.invoke(<same command>, <same args>)`. */
export function acpChatApi(host: Host): AcpChatApi {
  const call = <T,>(command: string, args?: Record<string, unknown>): Promise<T> => host.invoke<T>(command, args);
  const invoke = call;
  const listen = host.listen;
  const isTauri = (): boolean => host.live;
  return {
  state: async (paneId) => {
    if (!isTauri()) return null;
    return whole(await invoke<AcpChatState | null>('acp_chat_state', { paneId }));
  },
  warm: async (paneId) => {
    if (isTauri()) await invoke<void>('acp_chat_warm', { paneId });
  },
  cancel: (paneId) => call<boolean>('acp_chat_cancel', { paneId }),
  keepWaiting: (paneId) => call<boolean>('acp_chat_keep_waiting', { paneId }),
  takeBack: (paneId) => call<string | null>('acp_chat_take_back', { paneId }),
  retrySignIn: async (paneId) => {
    if (!isTauri()) throw new Error('Desktop shell required: acp_chat_retry_sign_in');
    await invoke<void>('acp_chat_retry_sign_in', { paneId });
  },
  signIn: (paneId) => desktopSignIn(paneId, host),
  watch: async (cb) => {
    if (!isTauri()) return noopUnlisten;
    return listen<{ paneId: string; state: AcpChatState }>('acp-chat-state', (p) => cb(p.paneId, whole(p.state) as AcpChatState));
  },
  setConfig: (paneId, optionId, value) => call<AcpChatState>('acp_chat_set_config', { paneId, optionId, value }),
  setAgentAnswering: (paneId, allowed) => call<AcpChatState>('acp_chat_set_agent_answering', { paneId, allowed }),
  setForceYes: (paneId, on, yolo) => call<AcpChatState>('acp_chat_set_force_yes', yolo ? { paneId, on, yolo } : { paneId, on }),
  setAutoAllow: (paneId, kind, on) => call<AcpChatState>('acp_chat_set_auto_allow', { paneId, kind, on }),
  openInTerminal: (conversation, force) => call<HandOver<OpenedInTerminal>>('acp_open_in_terminal', { conversation, force: force ?? false }),
  backToChat: (conversation, force) => call<HandOver<BackInChat>>('acp_back_to_chat', { conversation, force: force ?? false }),
  conversationOfTerminal: async (paneId) => {
    if (!isTauri()) return null;
    return (await invoke<TerminalConversation | null>('acp_conversation_of_terminal', { paneId })) ?? null;
  },
  watchConversations: async (cb) => {
    if (!isTauri()) return noopUnlisten;
    return listen<unknown>('acp-conversations-changed', () => cb());
  },
  laneGet: async () => normalizeLaneView(await call<AcpLaneView>('agent_lane_get')),
  laneSet: async (agentId, lane) => normalizeLaneView(await call<AcpLaneView>('agent_lane_set', { id: agentId, lane })),
  start: (agentId, folder, explicit, accountId, separateCopy) =>
    call<AcpStarted>('acp_chat_start', { agentId, folder, explicit: explicit ?? false, ...(accountId ? { accountId } : {}), ...(separateCopy ? { separateCopy: true } : {}) }),
  overlayDetect: (agent) => call<OverlayDetect>('acp_overlay_detect', { agent }),
  overlayResolve: async (agent) => ({ ok: true, options: normalizeOptions(await call<OverlayResolve>('acp_overlay_resolve', { agent })) }),
  overlayInstall: (agent, option, confirmed) => call<unknown>('acp_overlay_install', { agent, option, confirmed }),
  overlayCancel: async (agent) => {
    await call<unknown>('acp_overlay_cancel', { agent });
  },
  adapterKeyStatus: (adapterId) => call<AdapterKeyStatus[]>('acp_adapter_key_status', { adapterId }),
  adapterKeySet: (adapterId, env, value) => call<void>('acp_adapter_key_set', { adapterId, env, value }),
  overlayProgress: async (agent, cb) => {
    if (!isTauri()) return noopUnlisten;
    return listen<{ agent: string; status?: { state?: string; lines?: unknown; detail?: unknown } }>('acp-addon-changed', (payload) => {
      if (String(payload?.agent ?? '').toLowerCase() !== agent.toLowerCase()) return;
      const st = payload?.status;
      const state = st?.state === 'installing' || st?.state === 'installed' || st?.state === 'failed' ? st.state : 'not_installed';
      cb({ state, lines: Array.isArray(st?.lines) ? st!.lines.filter((l): l is string => typeof l === 'string') : [], detail: typeof st?.detail === 'string' ? st.detail : '' });
    });
  },
  overlaySet: (agent, acp, confirmed) => call<AcpLaneAgent>('acp_overlay_set', { agent, acp, confirmed }),
  overlayRemove: async (agent) => {
    await call<unknown>('acp_overlay_remove', { agent });
  },
  chatRemove: async (agent, opts) => {
    const view = await call<AcpLaneView & { removal?: AcpRemoval }>('acp_chat_remove', { agent, opts: { remove_addon: opts.removeAddon } });
    return { ...normalizeLaneView(view), removal: view.removal };
  },
  restart: (paneId) => call<AcpChatState>('acp_chat_restart', { paneId }),
  continueTurn: (paneId, request) => paneOutboxTransport(host).send(paneId, continueText(request)),
  };
}

export const tauriAcpChatApi: AcpChatApi = acpChatApi(localHost);

/** The permission cards that belong to `paneId`, oldest first. A card the chat's own state names (`permissions[].questionId`) belongs to it too,
 * whatever pane or kind the list says: a far PC's list may not carry them, its chat state always does. */
export function permissionCards(questions: readonly Question[], paneId: string, named: readonly (string | null)[] = []): Question[] {
  return questions.filter((q) => q.state === 'pending' && ((q.kind === ACP_PERMISSION_KIND && q.pane_id === paneId) || named.includes(q.id)));
}

/** The cards for the asks the chat's state names as the agent's alone: the same question id and choices, built from the state. */
export function agentOnlyCards(state: AcpChatState, paneId: string): Question[] {
  return (state.permissions ?? []).flatMap((p) =>
    p.audience === 'agent' && p.questionId && p.options?.length
      ? [{ id: p.questionId, pane_id: paneId, kind: ACP_PERMISSION_KIND, question: p.title ?? '', choices: p.options.map((o) => ({ id: o.id, label: o.name })), allow_free_text: false, urgency: 'high' as const, created_at_ms: p.sinceMs, expires_at_ms: 0, state: 'pending' as const }]
      : [],
  );
}

/** The strip's own words and the message each one is shown as (the view translates; `text` stays English for logic and tests). */
export const RUN_STRIP_KEYS: Readonly<Record<string, MessageKey>> = {
  'Working…': 'chat.status.working',
  'Stopping…': 'chat.status.stopping',
  'Waiting for your answer': 'chat.status.waitingAnswer',
};

/**
 * What the strip above the message box says and does. `null`: nothing runs, no strip. `asked`: the person pressed
 * Stop and the backend's state has not come back yet, so the strip already reads "Stopping…".
 */
export function runStrip(state: AcpChatState | null, asked = false): { text: string; stopping: boolean; waking?: boolean } | null {
  // The adapter is starting or coming back from its nap: say so (the view puts it in the person's language).
  if (state && !state.closed && !asked && (state.phase === 'starting' || state.phase === 'resuming')) return { text: 'Waking up…', stopping: false, waking: true };
  if (!state || state.closed || !state.turnInFlight) return null;
  if (state.stopping || asked) return { text: 'Stopping…', stopping: true };
  if (state.phase === 'needs_input') return { text: 'Waiting for your answer', stopping: false };
  return { text: 'Working…', stopping: false };
}

/**
 * The question under a turn whose agent has said nothing for the quiet window: "No answer for 5 min", with Stop and
 * Keep waiting. `null` when the agent is not quiet, or a stop is already on its way.
 */
export function quietStrip(state: AcpChatState | null, asked = false): { text: string } | null {
  if (!state || state.closed || !state.turnInFlight || state.stopping || asked) return null;
  if (state.phase === 'needs_input' || !state.quietSecs) return null;
  return { text: `No answer for ${Math.max(1, Math.round(state.quietSecs / 60))} min` };
}

const STOPPED_WHY: Record<string, string> = {
  crashed: 'the agent stopped unexpectedly',
  hung: 'the agent stopped answering',
  write_stalled: 'the agent stopped reading messages',
  start_failed: 'the agent could not start',
};

/**
 * The line shown when the adapter is gone for a reason that is not the person's doing: "The chat stopped: <why>" with a
 * Restart button. `null` while it runs, was closed on purpose, or is only napping. No spinner goes with it.
 */
export function stoppedStrip(state: AcpChatState | null): { text: string } | null {
  if (!state || state.closed || state.phase !== 'exited' || !state.exit) return null;
  const why = STOPPED_WHY[state.exit.kind];
  if (!why) return null;
  const detail = state.exit.kind === 'start_failed' && state.exit.reason ? `: ${state.exit.reason.replace(/\s+/g, ' ').trim().slice(0, 160)}` : state.exit.kind === 'crashed' && state.exit.code != null ? ` (exit code ${state.exit.code})` : '';
  return { text: `The chat stopped: ${why}${detail}` };
}

// ---- Settings chips (model, mode, effort) -------------------------------------------------------------------------

/** One compact select under the message box. */
export interface ConfigChip {
  id: string;
  /** The setting's name ("Model"), used as the label for screen readers. */
  label: string;
  category: string | null;
  value: string;
  choices: { value: string; name: string; description: string | null }[];
}

function plainChoices(options: unknown[]): ConfigChip['choices'] | null {
  const out: ConfigChip['choices'] = [];
  for (const o of options) {
    if (!o || typeof o !== 'object') return null;
    const { value, name, description } = o as Record<string, unknown>;
    // A grouped list (`{group, options}`) has no `value`: the whole setting is left out.
    if (typeof value !== 'string' || typeof name !== 'string') return null;
    out.push({ value, name, description: typeof description === 'string' ? description : null });
  }
  return out;
}

const CATEGORY_ORDER: Record<string, number> = { model: 0, mode: 1, thought_level: 2 };

/** The settings to show as chips: plain `select`s with at least two choices. Model first, then mode, then effort. */
export function configChips(state: AcpChatState | null): ConfigChip[] {
  const chips: ConfigChip[] = [];
  for (const option of state?.configOptions ?? []) {
    if (!option || option.type !== 'select' || !Array.isArray(option.options)) continue;
    const choices = plainChoices(option.options);
    if (!choices || choices.length < 2) continue;
    chips.push({ id: option.id, label: option.name || option.id, category: option.category ?? null, value: option.currentValue, choices });
  }
  const rank = (chip: ConfigChip) => CATEGORY_ORDER[chip.category ?? ''] ?? 9;
  // `sort` is stable: settings of one kind keep the order the agent listed them in.
  return chips.sort((a, b) => rank(a) - rank(b));
}

/** The name of the choice a chip currently holds (its value when the agent lists none by that value). */
export function chipValueName(chip: ConfigChip): string {
  return chip.choices.find((c) => c.value === chip.value)?.name ?? chip.value;
}

/** The chips are switched off while the agent works: ACP changes settings between turns. */
export function chipsDisabled(state: AcpChatState | null): boolean {
  return !state || state.turnInFlight || state.closed || !!state.inTerminal;
}

// ---- Slash commands -----------------------------------------------------------------------------------------------

const bare = (name: string): string => name.replace(/^\/+/, '');

/**
 * The text typed after the first "/" while the person is still choosing a command, or null when the menu does not
 * apply: the text must start with "/" and have no space or line break yet.
 */
export function slashQuery(text: string): string | null {
  if (!text.startsWith('/')) return null;
  const rest = text.slice(1);
  return /\s/.test(rest) ? null : rest;
}

/** The commands whose name starts with what was typed (case-insensitive), in the agent's order. */
export function filterCommands(commands: readonly AcpCommand[], text: string): AcpCommand[] {
  const query = slashQuery(text);
  if (query === null) return [];
  const q = query.toLowerCase();
  return commands.filter((c) => bare(c.name).toLowerCase().startsWith(q));
}

/** What picking a command puts in the box. */
export function commandText(command: AcpCommand): string {
  if (command.fill) return command.fill;
  return `/${bare(command.name)} `;
}

/** The hint to show in the empty rest of the box once `text` is exactly a command and a space. */
export function commandHint(commands: readonly AcpCommand[], text: string): string | null {
  const m = /^\/(\S+) $/.exec(text);
  if (!m) return null;
  return commands.find((c) => bare(c.name).toLowerCase() === m[1].toLowerCase())?.hint ?? null;
}

// ---- Errors, start fallback, hand-over ------------------------------------------------------------------------------

/** A command's error as one plain sentence: the leading `CODE: ` is dropped. */
export function errorSentence(error: unknown): string {
  // Any value in, one plain string out, never an object: a far PC's reply may be {} or {code, message}.
  const o = typeof error === 'object' && error !== null ? (error as { message?: unknown; error?: unknown }) : null;
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : typeof o?.message === 'string' ? o.message : typeof o?.error === 'string' ? o.error : o ? '' : String(error ?? '');
  return text.replace(/^[A-Z][A-Z0-9_]*:\s*/, '').trim();
}

const TERMINAL_FALLBACK = 'The terminal can run this agent instead.';

/** A failed start: its sentence, and whether the terminal can run the agent instead (then offer "Start in terminal"). */
export function startFailure(error: unknown): { sentence: string; terminalFallback: boolean } {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : String(error);
  // The chat add-on is not installed: say where to install it, and the terminal still runs the agent.
  if (blockOf(raw) === 'addon') return { sentence: `${errorSentence(error)} You can install it in Settings, under Agents › Chat.`, terminalFallback: true };
  return { sentence: errorSentence(error), terminalFallback: /^ACP_/.test(raw.trim()) && raw.includes(TERMINAL_FALLBACK) };
}

/** Which way a hand-over goes. */
export type HandOverKind = 'toTerminal' | 'toChat';

/** The buttons of the sheet that asks first, in plain words. */
export const HANDOVER_WORDS: Record<HandOverKind, { yes: string; title: string }> = {
  toTerminal: { yes: 'Stop it and open in terminal', title: 'Open in terminal?' },
  toChat: { yes: 'Stop the terminal and go back to chat', title: 'Go back to chat?' },
};

/** The sentence to ask the person when the backend answered `ok: false`, else null. */
export function handOverAsk<T>(reply: HandOver<T>): { ask: string; reason: string } | null {
  return reply.ok ? null : { ask: reply.ask.trim() || 'The agent is busy.', reason: reply.reason };
}

/** The lane a new session starts in for this agent (the agent's setting). */
export function laneChoiceFor(agent: Pick<AcpLaneAgent, 'effective_lane' | 'lane'> | undefined): AcpLane {
  return (agent?.effective_lane ?? agent?.lane) === 'acp' ? 'acp' : 'terminal';
}

/** The agents the person can choose Chat for: Labs on, and not disabled. */
export function chatCapable(view: AcpLaneView | null): AcpLaneAgent[] {
  return view && view.labs_enabled ? view.agents.filter((a) => !a.disabled) : [];
}

/** Is this pane a Chat (terminal) pane? Takes the raw `PaneInfo.lane` (its type only knows the ACP lane). */
export function isTerminalChatLane(lane: string | null | undefined): boolean {
  return lane === TERMINAL_CHAT_LANE;
}

/** The agents that can run as Chat (terminal): Labs on. An older backend sends none. */
export function terminalChatCapable(view: AcpLaneView | null): TerminalChatAgent[] {
  return view && view.labs_enabled && Array.isArray(view.terminal_chat) ? view.terminal_chat : [];
}

/** Start an agent as Chat (terminal) (`terminal_chat_start`): a normal terminal pane. Resolves to the new pane id. */
export function startTerminalChat(agentId: string, cwd?: string, accountId?: string): Promise<string> {
  return localHost.invoke<string>('terminal_chat_start', accountId ? { agent: agentId, cwd: cwd ?? null, accountId } : { agent: agentId, cwd: cwd ?? null });
}

// ---- The app closed during a turn (P-29) --------------------------------------------------------------------------

/**
 * What "Continue" sends: an ordinary message, sent by the person's click. It repeats the interrupted request, because
 * an agent that was killed may not have kept it. The cut leaves room under the message limit (8000).
 */
export function continueText(request?: string | null): string {
  const asked = Array.from(request?.trim() ?? '').slice(0, 7500).join('');
  return asked ? t('pending.continueRequest', { request: asked }) : t('pending.continuePlain');
}

/** The newest message the person started a turn with, not one sent into a running turn (`u1.s1`): what Retry sends again. Empty when there is none. */
export function lastRequestText(turns: readonly { user: { id: string; text: string } | null }[]): string {
  const own = turns.filter((turn) => turn.user && !/\.s\d+$/.test(turn.user.id));
  return (own.length > 0 ? own : turns.filter((turn) => turn.user)).at(-1)?.user?.text ?? '';
}

/** The line under the chat after a restart that found a turn the app never saw end: `null` when there is none. */
export function interruptedStrip(state: AcpChatState | null): { text: string } | null {
  if (!state || state.closed || !state.interruptedTurn || state.turnInFlight) return null;
  return { text: 'The app closed during this turn.' };
}

/** What the strip under a chat says about another device driving it: `null` when this PC drives. `typing` ends by itself (`until`). */
export function driveStrip(state: AcpChatState | null, now: number, receivedAt: number): { text: string; typing: boolean; id: string; name: string; until: number | null } | null {
  const driver = state && !state.closed ? state.drive?.driver : null;
  if (!driver) return null;
  const until = driver.typing ? receivedAt + driver.typing_ms : null;
  const typing = until !== null && now < until;
  return { text: t(typing ? 'drive.typing' : 'drive.driving', { name: driver.name }), typing, id: driver.id, name: driver.name, until: typing ? until : null };
}
