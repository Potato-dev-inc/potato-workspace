// Typed wrappers for exactly the commands and events in docs/design/cockpit-contract.md.
import { invoke } from '@tauri-apps/api/core';
import { type UnlistenFn } from '@tauri-apps/api/event';
import { listen } from './events';
import { emit } from '@tauri-apps/api/event';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import type { UserGesture } from './user-gesture';
import type { Host } from './host/host';
import { forHost } from './host/hostApi';
import type { SwitchStyle } from './mode-switch/model';
import { SWITCH_EVENT, type BeginSpec, type ModeSwitchPlan, type SwitchEvent } from './mode-switch/protocol';
import type { PackageList } from './package-check';

export type UiMode = 'orchestration' | 'individual';

export interface PromptChoice {
  id: string;
  label: string;
  /** "Don't ask again" / "allow all" style answer (set by the backend; older builds omit it). */
  broad?: boolean;
}

export type RiskLevel = 'low' | 'medium' | 'high';

/** Plain-language risk of what saying yes would do (backend `prompt_risk`). */
export interface PromptRisk {
  level: RiskLevel;
  headline: string;
  reasons: string[];
}

export interface PanePrompt {
  promptId: string;
  kind: string;
  text: string;
  summary?: string;
  choices: PromptChoice[];
  /** Absent on older backends: the UI then shows the plain question. */
  risk?: PromptRisk;
  /** Package check: the packages this command installs. Absent when it installs none. */
  packages?: PackageList;
  /** Set by the app, never the backend: the answer was sent but this question is still on the screen. */
  stalled?: boolean;
  /** Set by the app, never the backend: the answer was refused or never reached the pane, and the question is still up. */
  failed?: boolean;
}

export interface PaneRunInfo {
  handle: string;
  status: string;
  receipt: unknown | null;
  /** Why the run failed: the typed code (and the backend's message). Absent while it did not fail. */
  error?: { code: string; message?: string } | null;
}

export interface PaneTranscript {
  chunks: { stream: string; text: string }[];
}

export interface WorktreeItem {
  handle: string;
  branch: string;
  base: string;
  /** Origin project the worktree belongs to. */
  repo: string;
  path: string;
  exists: boolean;
  /** `active`: an agent is still working in it. `unreviewed`: finished, not merged or discarded. */
  state: 'active' | 'unreviewed' | 'missing';
  summary: { files_changed: number; additions: number; deletions: number } | null;
  /** The agent type that works in it (for "Fix with <agent>"). */
  agent_type?: string | null;
  /** What preparing the copy did (setup steps, files copied in). */
  setup?: import('./ship-api').SetupReport | null;
  /** The pull request made from this copy, with the last result of its GitHub checks. */
  pr?: import('./ship-api').PrRef | null;
}

/** Who last changed a file in a project folder, from its turn summaries (`changes_blame`). */
export interface ChangeBlame {
  /** The agent's display name ("Codex"). */
  agent: string;
  /** The pane's title when the pane is still open. */
  paneTitle: string | null;
  /** When the turn that changed the file ended (epoch ms). */
  atMs: number;
}

export interface WorktreeFile {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  additions: number;
  deletions: number;
  binary: boolean;
}

export interface WorktreeDiff {
  branch: string;
  base: string;
  changes: { files: WorktreeFile[]; files_changed: number; additions: number; deletions: number; truncated: boolean };
  patch: string;
  patch_truncated: boolean;
}

export interface WorktreeMergeOutcome {
  merged: boolean;
  reason?: string;
  merge_commit: string | null;
  files: string[];
  branch: string;
  into: string;
}

export type SpawnStage = 'claiming' | 'spawning' | 'attached' | 'ready' | 'failed';

export interface SpawnStageEvent {
  agent_id: string;
  pane_id: string | null;
  stage: SpawnStage;
  warm: boolean;
  message?: string;
}

import type { Question } from './questions';

export interface Checkpoint {
  id: string;
  commit: string;
  paneId: string;
  turn: number;
  kind: 'before' | 'after' | 'answer' | 'undo' | string;
  label: string;
  note: string;
  atMs: number;
  files: number;
  added: number;
  deleted: number;
  /** On a "Before undo" row: the save point the files were put back to. */
  restoredTo?: string;
}

export interface CheckpointList {
  state: 'ok' | 'off' | 'no_git' | 'too_big';
  message: string;
  /** Newest first. */
  items: Checkpoint[];
}

export interface FileChange {
  path: string;
  status: 'A' | 'M' | 'D' | string;
  added: number;
  deleted: number;
  binary: boolean;
}

export interface RestoreReport {
  safetyId: string | null;
  written: number;
  removed: number;
  failed: string[];
  /** Every file the restore changed (project-relative); a far PC that does not send it leaves this out. */
  paths?: string[];
}

export interface CheckpointsApi {
  checkpointsList: (paneId: string) => Promise<CheckpointList>;
  checkpointDiff: (paneId: string, id: string) => Promise<FileChange[]>;
  /** Refused with `CHANGED_SINCE` when newer edits would be lost, unless `force`. */
  checkpointRestore: (paneId: string, id: string, force?: boolean) => Promise<RestoreReport>;
  checkpointUndoLast: (paneId: string) => Promise<RestoreReport>;
}

/** The checkpoint calls of a place: this PC's `cockpitApi`, or the same four calls on another PC (`pclink/calls_files.rs`). */
export const checkpointsApiFor = (host: Host): CheckpointsApi =>
  forHost<CheckpointsApi>(host, cockpitApi, (h) => ({
    checkpointsList: (paneId) => h.invoke<CheckpointList>('checkpoints_list', { paneId }),
    checkpointDiff: (paneId, id) => h.invoke<FileChange[]>('checkpoint_diff', { paneId, id }),
    checkpointRestore: (paneId, id, force) => h.invoke<RestoreReport>('checkpoint_restore', { paneId, id, ...(force && { force }) }),
    checkpointUndoLast: (paneId) => h.invoke<RestoreReport>('checkpoint_undo_last', { paneId }),
  }));

/** The calls that read and settle the separate copy a chat works on. */
export type WorktreeApi = Pick<typeof cockpitApi, 'paneWorktree' | 'worktreeDiff' | 'worktreeMerge' | 'worktreeDiscard'>;

/**
 * The copy calls of the chat `paneId` at a place: this PC's `cockpitApi`, or the same four calls on another PC (`pclink/calls_files.rs`). The far PC
 * finds the copy from the chat and takes only that copy's handle; the project path of a copy never travels back to it.
 */
export const worktreeApiFor = (host: Host, paneId: string): WorktreeApi =>
  forHost<WorktreeApi>(host, cockpitApi, (h) => ({
    // A chat that is not on a copy comes back as nothing (`{}` on the link): only a copy with a handle is one.
    paneWorktree: async (id) => {
      const found = await h.invoke<WorktreeItem | null>('pane_worktree', { paneId: id });
      return found && found.handle ? found : null;
    },
    worktreeDiff: (_project, handle, path) => h.invoke<WorktreeDiff>('worktree_diff', { paneId, handle, path: path ?? null }),
    worktreeMerge: (_project, handle) => h.invoke<WorktreeMergeOutcome>('worktree_merge', { paneId, handle }),
    worktreeDiscard: (_project, handle) => h.invoke<void>('worktree_discard', { paneId, handle }),
  }));

export interface TurnFileStats {
  count: number;
  added: number;
  deleted: number;
  paths: string[];
}

export interface TurnApproval {
  atMs: number;
  promptId: string;
  prompt: string;
  kind: string;
  decision: "allow" | "deny" | "answer" | string;
}

/** What one agent turn did, built without an LLM (Rust: turn_summary). */
export interface TurnSummary {
  paneId: string;
  agent: string;
  turn: number;
  startedAtMs: number;
  endedAtMs: number;
  durationMs: number;
  /** null = unknown (no checkpoints for this pane). */
  files: TurnFileStats | null;
  approvals: TurnApproval[];
  /** `stopped`: the person stopped the turn, or closed the agent in the middle of it. */
  end: { kind: "idle" | "waiting_input" | "error" | "stopped" | string; prompt?: string };
  receipt?: { checks: string; outcome: string };
  /** One plain sentence, ready to show. */
  sentence: string;
}

export interface DigestLine {
  paneId: string;
  agent: string;
  turns: number;
  sentence: string;
  endedAtMs: number;
  end: "idle" | "waiting_input" | "error" | string;
}

export interface NeedsYou {
  /** The attention item this line is (a stable key); absent from older builds. */
  id?: string;
  /** Empty for something that has no pane (a question with no pane, a consent card). */
  paneId: string;
  agent: string;
  status: "waiting_input" | "error" | string;
  prompt?: string;
}

/** "While you were away": built from turn summaries since the away start. */
export interface Digest {
  sinceMs: number;
  nowMs: number;
  agentsWorked: number;
  turns: number;
  lines: DigestLine[];
  needsYou: NeedsYou[];
}

export interface TurnSummaryApi {
  turnSummaries: (paneId: string) => Promise<TurnSummary[]>;
}

const noop: UnlistenFn = () => {};

export const isTauri = (): boolean => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) throw new Error(`Desktop shell required: ${command}`);
  return invoke<T>(command, args);
}

async function on<T>(event: string, cb: (payload: T) => void): Promise<UnlistenFn> {
  if (!isTauri()) return noop;
  return listen<T>(event, (e) => cb(e.payload));
}

export const cockpitApi = {
  getUiMode: () => call<UiMode>('get_ui_mode'),
  /** `clickedMsAgo`: how long ago the person clicked (Rust logs click -> first frame of the switch). */
  setUiMode: (mode: UiMode, clickedMsAgo?: number) => call<void>('set_ui_mode', { mode, clickedMsAgo }),
  /** The animated switch: the pop-out rect of every pane that gets a window on the switch, and the mini bar. */
  planModeSwitch: () => call<ModeSwitchPlan>('plan_mode_switch'),
  /** Tell Rust the pane order (active pane, open tiles, sidebar-only) so Individual windows are laid out top-left first. */
  reportPaneOrder: (ids: string[]) => call<void>('report_pane_order', { ids }),
  /** The cockpit's answer to `ui://mode-switch` `prepare`: the proxies to animate (none: switch at once). */
  modeSwitchBegin: (gen: number, spec: BeginSpec) => call<void>('mode_switch_begin', { gen, spec }),
  /** Settings > Appearance > Preview: play the chosen motion over the middle of this screen. */
  modeSwitchPreview: (style: SwitchStyle) => call<void>('mode_switch_preview', { style }),
  onModeSwitch: (cb: (e: SwitchEvent) => void) => on<SwitchEvent>(SWITCH_EVENT, cb),
  /**
   * The mini bar's "New": back to One window, on the New agent page. The Settings window is hidden first (leaving the mode
   * would otherwise carry it into the main window and land there). The page is asked twice: once for a window that is
   * up, once for one that is still loading.
   */
  miniBarNewAgent: async () => {
    if (!isTauri()) throw new Error('Desktop shell required: mini_bar_new_agent');
    try {
      await WebviewWindow.getByLabel('settings').then((w) => w?.hide());
    } catch {}
    await invoke<void>('set_ui_mode', { mode: 'orchestration' });
    const ask = (repeat: boolean) => void emit('cockpit://view', { view: 'newagent', repeat }).catch(() => {});
    ask(false);
    // The repeat is for a window still loading; the cockpit ignores it if the person has moved on since the first.
    setTimeout(() => ask(true), 1500);
  },
  openCockpit: (paneId?: string) => call<void>('open_cockpit', { paneId }),
  /** The mini bar: bring a pane's pop-out forward. */
  miniBarFocusPane: (paneId: string) => call<void>('mini_bar_focus_pane', { paneId }),
  /** Milliseconds of Undo left after the last switch to Individual (0: none). */
  miniBarFit: (width: number) => call<void>('mini_bar_fit', { width }),
  miniBarToastLeft: () => call<number>('mini_bar_toast_left'),
  /** True once when this launch fell back from a saved Individual mode (no panes) to Orchestration. */
  takeIndividualFallback: () => call<boolean>('take_individual_fallback'),
  onMiniBarShown: (cb: (e: { toastMs: number }) => void) => on('mini-bar://shown', cb),
  panePrompt: (paneId: string) => call<PanePrompt | null>('pane_prompt', { paneId }),
  /** A person's answer: `gesture` is their click (`gestureOf(event)`); without one the backend sends
   *  nothing but a refusal of an ordinary prompt (never a yes, never folder trust). */
  answerPanePrompt: (paneId: string, promptId: string, choice: string, gesture: UserGesture) =>
    call<void>('answer_pane_prompt', { paneId, promptId, choice, gesture }),
  /** Potato Workspace's own No (Simple mode, a high-risk command): a refusal needs no click. */
  declinePanePrompt: (paneId: string, promptId: string, choice: string) =>
    call<void>('answer_pane_prompt', { paneId, promptId, choice, gesture: null }),
  interruptPane: (paneId: string) => call<void>('interrupt_pane', { paneId }),
  newPane: (agentId: string, accountId?: string, isolation?: 'none' | 'worktree', projectPath?: string, model?: string) =>
    call<string>('new_pane', {
      agentId,
      accountId: accountId ?? null,
      isolation: isolation ?? null,
      projectPath: projectPath ?? null,
      model: model ?? null,
    }),
  paneWorktree: (paneId: string) => call<WorktreeItem | null>('pane_worktree', { paneId }),
  /** The git branch of the folder the pane works in; null for a folder that is not a git work tree. */
  paneGitBranch: (paneId: string) => call<string | null>('pane_git_branch', { paneId }),
  worktreeDiff: (projectPath: string | null, handle: string, path?: string) =>
    call<WorktreeDiff>('worktree_diff', { projectPath, handle, path: path ?? null }),
  worktreeMerge: (projectPath: string | null, handle: string) =>
    call<WorktreeMergeOutcome>('worktree_merge', { projectPath, handle }),
  worktreeDiscard: (projectPath: string | null, handle: string) =>
    call<void>('worktree_discard', { projectPath, handle }),
  paneRunInfo: (paneId: string) => call<PaneRunInfo | null>('pane_run_info', { paneId }),
  paneTranscript: (paneId: string) => call<PaneTranscript | null>('pane_transcript', { paneId }),
  checkpointsList: (paneId: string) => call<CheckpointList>('checkpoints_list', { paneId }),
  checkpointDiff: (paneId: string, id: string) => call<FileChange[]>('checkpoint_diff', { paneId, id }),
  checkpointRestore: (paneId: string, id: string, force?: boolean) => call<RestoreReport>('checkpoint_restore', { paneId, id, ...(force && { force }) }),
  checkpointUndoLast: (paneId: string) => call<RestoreReport>('checkpoint_undo_last', { paneId }),
  /** Rename a pane; a blank title clears it and automatic titling resumes. */
  paneSetTitle: (paneId: string, title: string) => call<string | null>('pane_set_title', { paneId, title }),
  turnSummaries: (paneId: string) => call<TurnSummary[]>('turn_summaries', { paneId }),
  /** The agent (and pane) that last changed each path in `project`; a file no turn touched has no entry. */
  changesBlame: (project: string, paths: string[]) =>
    call<Record<string, ChangeBlame>>('changes_blame', { project, paths }),
  presenceCockpitFocus: (focused: boolean) => call<void>('presence_cockpit_focus', { focused }),
  awayDigestPending: () => call<Digest | null>('away_digest_pending'),
  awayDigestDismiss: () => call<void>('away_digest_dismiss'),

  onModeChanged: (cb: (e: { mode: UiMode }) => void) => on('ui://mode-changed', cb),
  onSelect: (cb: (e: { pane_id: string }) => void) => on('cockpit://select', cb),
  /** Rust (tray "Open Inbox" / "Talk to Fish") asks the cockpit to show a main view. */
  onView: (cb: (e: { view: string; bot?: string | null; repeat?: boolean }) => void) => on('cockpit://view', cb),
  /** Rust asks the cockpit to show Settings inline (tray "Settings" in Orchestration mode). */
  onSettingsOpen: (cb: (e: { tab?: string | null }) => void) => on('cockpit://settings', cb),
  /** Rust asks a visible Settings window to move into the cockpit (the mode switched to Orchestration). */
  onSettingsToInline: (cb: () => void) => on('settings://to-inline', cb),
  // The event is built where the pane's folder is unknown, so its risk cannot say "outside this
  // project". Re-read the prompt through the command (which knows the folder) before showing it.
  onPrompt: (cb: (e: { pane_id: string; prompt: PanePrompt | null }) => void) =>
    on<{ pane_id: string; prompt: PanePrompt | null }>('pty://prompt', (e) => {
      if (!e.prompt) return cb(e);
      const id = e.prompt.promptId;
      call<PanePrompt | null>('pane_prompt', { paneId: e.pane_id })
        .then((fresh) => cb(fresh && fresh.promptId === id ? { pane_id: e.pane_id, prompt: fresh } : e))
        .catch(() => cb(e));
    }),
  onSpawnStage: (cb: (e: SpawnStageEvent) => void) => on('pane://spawn-stage', cb),
  onTurnSummary: (cb: (e: TurnSummary) => void) => on('turn://summary', cb),
  onDigestReady: (cb: (e: Digest) => void) => on('digest://ready', cb),
  onStandbyChanged: (cb: (e: unknown) => void) => on('standby://ready-changed', cb),

  questionsList: () => call<Question[]>('questions_list'),
  answerQuestion: (id: string, answer: { choice_id?: string; text?: string }) =>
    call<{ accepted: boolean; question: Question }>('question_answer', { id, choiceId: answer.choice_id, text: answer.text }),
  dismissQuestion: (id: string) => call<{ accepted: boolean; question: Question }>('question_dismiss', { id }),
  onQuestionsChanged: (cb: () => void) => on('questions://changed', cb),

  openSettings: (tab?: string) => call<void>('open_settings', { tab }),
};
