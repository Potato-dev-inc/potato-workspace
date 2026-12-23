// Wire types of the Potato Workspace HTTP bridge: projections returned by the Rust side, request/response
// shapes, the BridgeClient interface and the SSE event union. Pure types; no runtime code.
import type { LoopKind } from './loop-guard';
import type {
  AgentContextProfile,
  AgentModelInspection,
  McpLogEntry,
  PaneInfo,
} from '@potato-workspace/shared';
import type { PublicSettings } from './bridge-settings';
import type { PreviewUrl } from './pane-preview';
import type { AttentionAnswerBody, AttentionAnswerOutcome, AttentionSnapshot } from './attention';
import type { Question, QuestionAnswer } from './questions';
import type { ChatItem, PhoneChatReply } from './sessionChatModel';
import type { ChatSearchAnswer } from './chatSearch';
import type { OutboxMessage } from './paneOutbox';
import type { ChatAttachment } from './attachFiles';
import type { PhoneUploadBody, PaneResult } from './phone-upload';
import type { CompanionView, FeedItem, MemoryView, PendingDecision } from './companion';
import type { PlansReport } from './plans-report';
import type { AcpChatState } from './acpChat';

export interface WriteInputOptions {
  viaOpencodeApi?: boolean;
  modelProvider?: string;
  modelId?: string;
}

export interface PaneStateProjection {
  pane_id: string;
  agent_type: string | null;
  pid: number | null;
  cwd: string | null;
  role: PaneRole | null;
  status: string;
  input_events: number;
  output_events: number;
  killed: boolean;
}

export interface WorkspaceStateProjection {
  panes: PaneStateProjection[];
  task_count: number;
  lock_count: number;
}

export interface TaskProjection {
  id: string;
  title: string;
  status: string;
  exclusive: boolean;
  claimed_by: string | null;
  lease_expires_at_ms: number | null;
  reviewer_id: string | null;
  evidence: string | null;
  blocked_reason: string | null;
}

export interface LockProjection {
  resource_id: string;
  resource_type: string;
  owner: string;
  lease_expires_at_ms: number | null;
}

export interface AuditEntryProjection {
  event_id: string;
  timestamp_ms: number;
  actor: string;
  event_type: string;
}

export type PaneRole = 'implementer' | 'reviewer' | 'shell' | 'orchestrator' | 'observer';

export interface PaneDigest {
  pane_id: string;
  summary: string;
  source: string;
  updated_at_ms: number;
}

export interface OpenCodeWorkerStatus {
  pane_id: string;
  pane_status: string;
  serve_healthy: boolean;
  session_id: string;
  pending_permission_count: number;
  pending_permission_ids: string[];
  active_key_profile: string | null;
  key_swap_pending: boolean;
  key_swap_kind?: string | null;
  from_profile?: string | null;
  to_profile?: string | null;
}

export interface OpenCodeWaitSnapshot {
  serve_healthy: boolean;
  pending_permission_count: number;
  pending_permission_ids: string[];
  pending_key_swap?: {
    kind: string;
    from_profile: string;
    to_profile?: string | null;
  } | null;
  session_model?: { providerID: string; modelID: string } | null;
  last_user_model?: { providerID: string; modelID: string } | null;
  tui_attached?: boolean;
  reattaching?: boolean;
}

export interface WaitForPanesResult {
  reason: string;
  pane_id: string;
  status: string | null;
  opencode: OpenCodeWaitSnapshot | null;
  from_profile?: string | null;
  to_profile?: string | null;
  task_id?: string | null;
  task_status?: string | null;
}

export interface SuggestedWait {
  tool: string;
  args: Record<string, unknown>;
}

export interface MutateToolResult {
  ok: boolean;
  snapshot?: unknown;
  suggested_wait?: SuggestedWait;
  pane_id?: string;
  written?: boolean;
  task_id?: string | null;
  target_pane_id?: string | null;
  prompt?: string;
}

export interface OpenCodeWorkerEvent {
  pane_id: string;
  event: string;
  pane_status: string;
  serve_healthy: boolean;
  pending_permission_count: number;
  pending_permission_ids: string[];
  from_profile?: string | null;
  to_profile?: string | null;
  reason?: string | null;
  auto_rotated?: boolean | null;
}

export interface SessionTimelineEvent {
  timestamp_ms: number;
  actor: string;
  event_type: string;
  summary: string;
}

export interface LockConflictProjection {
  resource_id: string;
  requested_owner_id: string;
  existing_owner_id: string;
  timestamp_ms: number;
}

export interface OrchestratorStateProjection {
  standby_poll_ms: number;
  standby_max_ms: number;
}

export interface SessionContextProjection {
  current_goal: string | null;
  pane_roles: Record<string, PaneRole>;
  pane_digests: Record<string, PaneDigest>;
  timeline: SessionTimelineEvent[];
  lock_conflicts: LockConflictProjection[];
  orchestrator: OrchestratorStateProjection;
}

export interface DelegateTaskRequest {
  task_id?: string;
  target_pane_id?: string;
  intent: string;
  acceptance_criteria: string[];
  locked_resources?: string[];
  evidence_required?: string[];
  token_budget_hint?: number;
  timeout_ms?: number;
}

export interface DelegateTaskResponse {
  ok: boolean;
  task_id?: string | null;
  target_pane_id?: string | null;
  prompt: string;
}

export interface McpRegistryTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  safety: 'read_only' | 'mutating' | 'destructive';
  visibility: { sidebar: boolean; external_mcp: boolean };
  method: string;
  path: string;
}

export interface McpRegistryResource {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

export interface McpRegistryPrompt {
  name: string;
  description: string;
  arguments: Array<{ name: string; description: string; required: boolean }>;
}

export interface ContextPackRequest {
  task_id?: string;
  agent_id?: string;
  user_constraints?: string[];
  manager_instructions?: string;
  raw_scrollback?: string;
}

export interface ContextPack {
  prompt: string;
  expected_report_format: string[];
  allowed_tools: string[];
  ownership_boundaries: string[];
  evidence_requirements: string[];
  estimated_raw_scrollback_bytes: number;
  context_pack_bytes: number;
  project_ir_included: boolean;
  project_ir_stale: boolean;
  project_ir_indexer_command: string;
}

export interface LibrarianPromptResponse {
  prompt: string;
  delegate_to: string;
  completion_marker: string;
}

export interface ProjectIrStatus {
  ir_exists: boolean;
  git_sha: string | null;
  indexed_git_sha: string | null;
  stale: boolean;
  generated_at_ms: number | null;
  indexer_command: string;
}

/** Answer of `POST /panes/{id}/viewport`. `held`: whether this viewer holds the pane's size now. */
export interface PaneViewportResponse {
  ok?: boolean;
  leased?: boolean;
  held?: boolean;
  cols?: number;
  rows?: number;
  restored?: { cols: number; rows: number } | null;
}

/** One row of `GET /phone/done`: a chat whose last turn finished today. */
export interface PhoneDoneRow {
  paneId: string;
  agent: string;
  endedAtMs: number;
  files: { count: number; added: number; deleted: number };
  checks: string | null;
  sentence: string;
  /** The turn was stopped before it finished. Absent from an older PC. */
  stopped?: boolean;
}
export interface PhoneDoneReply {
  now: number;
  since: number;
  rows: PhoneDoneRow[];
}

/** One standby helper of `GET /phone/helpers` (the folder's name only, never the path). */
export interface PhoneHelper {
  id: string;
  name: string;
  agent: string;
  model: string | null;
  folder: string;
  state: 'ready' | 'busy' | 'starting' | 'asleep' | 'problem';
  note: string | null;
}
export interface PhoneHelpersReply {
  helpers: PhoneHelper[];
  max: number;
}

/** One background task the person put in the sidebar on the PC (`GET /phone/tasks`). `under` is the agent it sits under, null: on its own. */
export interface PhoneTaskRow {
  taskId: string;
  kind: 'minion' | 'command';
  owner: string;
  under: string | null;
  name: string;
  status: string;
}
export interface PhoneTasksReply {
  rows: PhoneTaskRow[];
}

/** Body of `GET /team/cards`; `can` is what this phone's pairing allows. */
export interface TeamCardsReply {
  enabled: boolean;
  active: boolean;
  missing: number;
  error: string | null;
  cards: import('./team').TeamCard[];
  jobs: import('./team').TeamJob[];
  can: { dismiss: boolean; act: boolean };
}

/** One agent's own remote rule (`mobile_pairing/pane_rules.rs`): whether phones may reach it, and how far. */
export interface PaneRuleView {
  remote: boolean;
  level: 'watch' | 'answer' | 'full';
}

export interface BridgeClient {
  baseUrl: string;
  listPanes(): Promise<PaneInfo[]>;
  /** Dev-server URLs per pane (display only; ports are never proxied). Absent on old bridges. */
  listPreviews?(): Promise<Record<string, PreviewUrl[]>>;
  spawnPane(args: {
    agent_type: string;
    cwd?: string;
    cols?: number;
    rows?: number;
    pane_id?: string;
    /** A phone spawning the pane: it holds the pane's size (`cols`x`rows`) from the start. */
    viewer?: string;
  }): Promise<{ pane_id: string }>;
  killPane(paneId: string): Promise<void>;
  /** Panic button: interrupt every running agent pane. */
  stopAllPanes(): Promise<{ stopped: { pane_id: string; agent_type: string; cwd: string; checkpoint_id?: string }[]; failed: [string, string][] }>;
  /** `POST /panes/{id}/interrupt`: stop one agent's turn (needs `type`, and the agent's own remote rule must allow it). Phone only. */
  interruptPane?(paneId: string): Promise<{ pane_id: string; stopped: boolean }>;
  /** `GET /pane-rules`: the agents that have their own remote rule (the default is on, full). Phone only; absent on old PCs. */
  paneRules?(): Promise<Record<string, PaneRuleView>>;
  /** `POST /control-asks`: ask the person on the PC for control of one agent. One ask per agent per 5 minutes. Phone only. */
  askControl?(paneId: string): Promise<{ asked: boolean; reason?: string }>;
  /** Pending `ask_user` questions. */
  listQuestions(): Promise<Question[]>;
  /** The one list of things that need the person (`GET /attention`). Absent on old bridges. */
  attention?(): Promise<AttentionSnapshot>;
  /**
   * A paired person answers one item of the attention list (`POST /attention/{id}/answer`). Resolves with
   * what the PC did (answered, already answered, changed, gone, failed); rejects with an
   * `AttentionAnswerError` when it refuses the request, or with the network error when it never got there.
   */
  answerAttention?(itemId: string, body: AttentionAnswerBody, signal?: AbortSignal): Promise<AttentionAnswerOutcome>;
  answerQuestion(id: string, answer: QuestionAnswer): Promise<{ accepted: boolean }>;
  dismissQuestion(id: string): Promise<{ accepted: boolean }>;
  /**
   * `POST /panes/{id}/viewport`: while `active`, the pane is sized to this phone's grid (renew
   * every few seconds or it lapses); `active: false` releases this phone's hold (the pane keeps the
   * size). `renew_only: true` only extends an existing hold and never resizes; its `held` answer says
   * whether this phone still holds the pane (false: the desktop took it back).
   */
  setPaneViewport(
    paneId: string,
    view: { cols: number; rows: number; active: boolean; viewer?: string; renew_only?: boolean },
  ): Promise<PaneViewportResponse>;
  /** `GET /agents/types`: the registered agents (body of the desktop `agents_list`). */
  listAgentTypes(): Promise<unknown>;
  /** `GET /digest`: what happened since `since` (default: this device's last visit); `seen` stores now as the last visit. */
  digest?(opts?: { since?: number; seen?: boolean }): Promise<import('./cockpit-api').Digest & { empty: boolean; previousSeenMs: number | null }>;
  /** `GET /team/cards` (needs `watch`): teammates' updates and my queued ones. Absent on old bridges. */
  teamCards?(): Promise<TeamCardsReply>;
  /** `GET /phone/done?since=` (needs `watch`): the chats whose turn finished since `since` (the phone's local midnight). Absent on old PCs. */
  phoneDone?(since: number): Promise<PhoneDoneReply>;
  /** `GET /phone/helpers` (needs `watch`): the standby helpers and their state. Absent on old PCs. */
  phoneHelpers?(): Promise<PhoneHelpersReply>;
  /** `GET /phone/tasks` (needs `watch`): the background tasks the person put in the sidebar on the PC. Absent on old PCs. */
  phoneTasks?(): Promise<PhoneTasksReply>;
  /** The team action routes (`/team/cards/{id}/dismiss|pull|queue`, `/team/jobs/{id}/apply|discard`). */
  teamDismiss?(cardId: string): Promise<{ ok: boolean }>;
  teamPull?(cardId: string): Promise<{ ok: boolean; result: string }>;
  teamQueue?(cardId: string, paneId: string, when: 'idle' | 'now'): Promise<{ ok: boolean; result: import('./team').TeamJob }>;
  teamApply?(jobId: string): Promise<{ ok: boolean; result: string }>;
  teamDiscard?(jobId: string): Promise<{ ok: boolean }>;
  readBuffer(paneId: string, lines: number): Promise<string>;
  readRawBuffer(paneId: string, lines: number): Promise<number[]>;
  /** `GET /panes/{id}/screen`: the pane redrawn at its current size, for a viewer to replay. */
  readScreen(paneId: string): Promise<{ data: Uint8Array; cols: number; rows: number; offset?: number }>;
  readSnapshot(paneId: string): Promise<string>;
  listAgentContexts(): Promise<AgentContextProfile[]>;
  readAgentContext(args: { agent_type?: string; pane_id?: string }): Promise<unknown>;
  inspectAgentModel(paneId: string, lines?: number): Promise<AgentModelInspection>;
  switchAgentModel(
    paneId: string,
    args: { model_id: string; model_provider?: string },
  ): Promise<{ ok: boolean; provider_id: string; model_id: string; tui_synced?: boolean }>;
  writeInput(paneId: string, text: string, appendNewline?: boolean, options?: WriteInputOptions): Promise<void>;
  resize(paneId: string, cols: number, rows: number): Promise<void>;
  getWorkspaceState(): Promise<WorkspaceStateProjection>;
  listMcpTools(): Promise<McpRegistryTool[]>;
  listMcpResources(): Promise<McpRegistryResource[]>;
  listMcpPrompts(): Promise<McpRegistryPrompt[]>;
  listTasks(): Promise<TaskProjection[]>;
  createTask(args: { title: string; exclusive?: boolean }): Promise<{ task_id: string }>;
  claimTask(taskId: string, args: { agent_id: string; lease_ms?: number }): Promise<unknown>;
  patchTaskStatus(taskId: string, args: { status: string }): Promise<unknown>;
  completeTask(taskId: string, args: { agent_id: string; evidence?: string }): Promise<unknown>;
  blockTask(taskId: string, args: { agent_id: string; reason: string }): Promise<unknown>;
  listLocks(): Promise<LockProjection[]>;
  acquireResourceLock(args: {
    resource_type: string;
    name: string;
    owner_id: string;
    lease_ms?: number;
  }): Promise<{ resource_id: string; locked: boolean }>;
  releaseResourceLock(args: {
    resource_type: string;
    name: string;
    owner_id: string;
  }): Promise<unknown>;
  getAudit(): Promise<AuditEntryProjection[]>;
  readSessionContext(): Promise<SessionContextProjection>;
  updateSessionContext(patch: { current_goal?: string | null }): Promise<SessionContextProjection>;
  setPaneRole(paneId: string, role: PaneRole): Promise<SessionContextProjection>;
  readPaneDigest(paneId: string): Promise<PaneDigest>;
  updatePaneDigest(args: { pane_id: string; summary: string; source?: string }): Promise<PaneDigest>;
  delegateTask(args: DelegateTaskRequest): Promise<DelegateTaskResponse>;
  readOrchestratorState(): Promise<OrchestratorStateProjection>;
  updateOrchestratorState(patch: Partial<OrchestratorStateProjection>): Promise<OrchestratorStateProjection>;
  buildContextPack(args: ContextPackRequest): Promise<ContextPack>;
  readProjectIrStatus(): Promise<ProjectIrStatus>;
  readLibrarianPrompt(): Promise<LibrarianPromptResponse>;
  waitForPanes(args: {
    pane_ids: string[];
    until?: string[];
    timeout_ms?: number;
    task_id?: string;
    output_regex?: string;
    match?: { provider_id?: string; model_id?: string };
  }): Promise<WaitForPanesResult>;
  waitForModel(args: {
    pane_id: string;
    provider_id?: string;
    model_id?: string;
    timeout_ms?: number;
  }): Promise<WaitForPanesResult>;
  waitForTask(args: {
    pane_id: string;
    task_id: string;
    until?: string[];
    timeout_ms?: number;
  }): Promise<WaitForPanesResult>;
  readRecentEvents(args?: {
    limit?: number;
    pane_id?: string;
    types?: string[];
    since_id?: string;
  }): Promise<unknown[]>;
  readOpencodeWorkerStatus(paneId: string): Promise<OpenCodeWorkerStatus>;
  readOpencodeMessages(
    paneId: string,
    args?: { limit?: number; role?: 'all' | 'user' | 'assistant' },
  ): Promise<unknown>;
  replyOpencodePermission(paneId: string, requestId: string, reply: string): Promise<void>;
  replyOpencodeQuestion(
    paneId: string,
    args: { answer: string; request_id?: string },
  ): Promise<unknown>;
  getSettings(): Promise<PublicSettings>;
  /**
   * `GET /panes/{id}/chat`: the read-only chat of an agent pane (needs `watch`). With `since` (the `rev` of the last
   * answer) only what changed. Absent on clients that are not a phone.
   */
  paneChat?(paneId: string, since?: number): Promise<PhoneChatReply>;
  /**
   * `GET /panes/{id}/chat/earlier?before=&limit=`: "Show earlier". The items right before the oldest one the phone holds
   * (`limit` 0 only asks whether there are more). Needs `watch`; the agent's remote rule applies. Absent on old PCs.
   */
  paneChatEarlier?(paneId: string, before: string, limit?: number): Promise<{ items: ChatItem[]; more: boolean }>;
  /** `GET /panes/{id}/picture?path=`: a picture the agent named, as a data URL. Only a file in the chat's project folder (the PC checks). Needs `watch`. */
  panePicture?(paneId: string, path: string): Promise<{ name: string; mime: string; size: number; dataUrl: string }>;
  /** `GET /panes/{id}/draft`: the half-written message the PC holds for this chat (empty text: none). Needs `watch`. */
  paneDraft?(paneId: string): Promise<{ text: string; at: number }>;
  /** `POST /panes/{id}/draft`: keeps the half-written message on the PC (empty text clears it). Needs `type`. */
  setPaneDraft?(paneId: string, text: string): Promise<{ text: string; at: number }>;
  /**
   * `GET /acp/sessions/{pane}`: the state of a chat session over ACP (what it is doing, what waits on the person).
   * Needs `watch`. Absent on clients that are not a phone.
   */
  acpSession?(paneId: string): Promise<AcpChatState>;
  /** `POST /acp/sessions/{pane}/typing`: tells the PC this phone is typing in the chat (needs `type`). Refused with `TOOK_BACK` after "This PC took this back". */
  acpTyping?(paneId: string): Promise<unknown>;
  /** `POST /acp/sessions/{pane}/claim`: "Take over" after the PC took the chat back (needs `type`). */
  acpClaim?(paneId: string): Promise<unknown>;
  /** `GET /devices/names`: every device's name by id (this PC, paired phones, paired PCs), for "from <name>" under a message. */
  deviceNames?(): Promise<Record<string, { name: string; kind: string }>>;
  /** `POST /pair/me {name}`: this phone tells the PC its own name again (its model). The person's own name for it wins. */
  tellName?(name: string): Promise<unknown>;
  /** `POST /acp/sessions/{pane}/cancel`: stops the running turn of a chat session (needs `type`). Absent on clients that are not a phone. */
  acpCancel?(paneId: string): Promise<unknown>;
  /**
   * `GET /chats/search?q=&limit=`: the search across every chat (needs `watch`). `enabled` is false when the person
   * turned the index off on the PC. Absent on old PCs and clients that are not a phone.
   */
  searchChats?(query: string, limit?: number): Promise<ChatSearchAnswer>;
  /** What this phone may do (`GET /pair/me`). Absent on clients that are not a phone. */
  pairMe?(): Promise<{ local: boolean; device_id?: string; caps: string[] }>;
  /**
   * `POST /panes/{id}/messages`: a message for the pane's agent, sent when the agent is free (needs `type`). Rejects
   * with the PC's plain reason when it refuses. Absent on clients that are not a phone.
   */
  /** `GET /phone/new-chat`: the agents and known projects the new-chat screen offers (needs `watch`). Absent on old PCs and non-phone clients. */
  phoneNewChat?(): Promise<PhoneNewChatOptions>;
  /** `GET /phone/new-chat/models?agent=`: the models one agent offers (the desktop `agent_model_options` answer). Needs `control`. Absent on a PC from before the route (the pill stays hidden). */
  phoneModelOptions?(agent: string): Promise<unknown>;
  /** `POST /phone/chats`: starts a chat or a terminal in a project the PC knows (needs `control`). */
  phoneStartChat?(args: { agent: string; project: string; lane: 'chat' | 'terminal'; cols?: number; rows?: number; viewer?: string }): Promise<{ pane_id: string; agent: string; lane: string }>;
  /** `POST /phone/warm`: the New chat screen has an agent and a project picked; the PC starts that agent's chat program ahead of Send (needs `control`). Absent on old PCs. */
  phoneWarm?(args: { agent: string; project: string }): Promise<{ warming: boolean }>;
  /** `POST /acp/sessions/{pane}/config`: sets the model, mode or effort (needs `control`). `hold` says the person pressed and held for a full-access mode. */
  acpSetConfig?(paneId: string, optionId: string, value: string, hold?: boolean): Promise<AcpChatState>;
  /** `GET /acp/closed`: the closed chats (needs `watch`). */
  acpClosed?(): Promise<PhoneClosedChat[]>;
  /** `POST /acp/closed/{id}/reopen`: the chat is live again (needs `control`). */
  acpReopen?(id: string): Promise<{ pane_id: string }>;
  sendPaneMessage?(paneId: string, text: string, attachments?: readonly ChatAttachment[]): Promise<OutboxMessage>;
  /**
   * `POST /panes/{id}/uploads`: a photo or file for the agent, saved in the PC's phone-uploads folder (needs `type`; 10 MB, pictures,
   * PDF and common text files). Resolves the attachment to send with the next message. Absent on old PCs.
   */
  uploadPaneFile?(paneId: string, body: PhoneUploadBody): Promise<ChatAttachment>;
  /**
   * `GET /panes/{id}/artifacts/{artifactId}?v=N`: one version of a page the agent made (needs `watch`; the agent's own remote rule
   * applies, so a locked agent answers 403). Absent on old PCs.
   */
  paneArtifact?(paneId: string, id: string, version?: number): Promise<PhoneArtifact>;
  /**
   * `POST /panes/{id}/artifacts/{artifactId}/share`: a read-only link to one version of a page that ends by itself (needs `control`).
   * `link` is null when the PC has no public address. Absent on old PCs.
   */
  shareArtifact?(paneId: string, id: string, version: number, ttlHours?: number): Promise<{ link: string | null; version: number; expiresAt: number; reason?: string | null }>;
  /** `GET /panes/{id}/result[?patch=1]`: what the agent's last turn did (needs `watch`). Absent on old PCs. */
  paneResult?(paneId: string, withPatch?: boolean): Promise<PaneResult>;
  /** `DELETE /panes/{id}/messages/{messageId}`: cancels a message that has not started to be typed (needs `type`). */
  cancelPaneMessage?(paneId: string, messageId: string): Promise<OutboxMessage>;
  /** `POST /panes/{id}/messages/{messageId}/hold`: keeps a waiting message back while it is edited (needs `type`). Absent on old PCs. */
  holdPaneMessage?(paneId: string, messageId: string, hold: boolean): Promise<OutboxMessage>;
  /** `POST /panes/{id}/messages/{messageId}/edit`: new text for a waiting message (needs `type`). Absent on old PCs. */
  editPaneMessage?(paneId: string, messageId: string, text: string): Promise<OutboxMessage>;
  /** `GET /panes/{id}/messages`: the pane's waiting messages and the ones that just finished (needs `watch`). */
  listPaneMessages?(paneId: string): Promise<OutboxMessage[]>;
  /** The companion routes (`/companions`, needs `watch`; wake and sleep need `control`). Absent on old PCs. */
  companionList?(): Promise<CompanionView[]>;
  companionGet?(id: string): Promise<CompanionView>;
  companionFeed?(id: string, sinceMs: number): Promise<FeedItem[]>;
  companionMemory?(id: string): Promise<MemoryView>;
  companionDecidePending?(id: string, itemId: string, decision: PendingDecision): Promise<MemoryView>;
  companionWake?(id: string): Promise<CompanionView>;
  companionSleep?(id: string): Promise<CompanionView>;
  /** "Your plans" (`GET /plans?month=2026-10`, read only). Absent on old PCs. */
  plansReport?(month?: string): Promise<PlansReport>;
  /** The Today page (`GET /timeline/{date}`, `/timeline/point/*`; reads need `watch`, the restore needs `control`). Absent on old PCs. */
  timelineDay?(date: string): Promise<import('./timeline').TimelineDay>;
  timelinePointDiff?(point: import('./timeline').PointRef): Promise<import('./timeline').PointFile[]>;
  timelineNowDiff?(point: import('./timeline').PointRef): Promise<import('./timeline').NowDiff>;
  timelinePatch?(point: import('./timeline').PointRef, path: string, side: 'now' | 'turn'): Promise<{ patch: string; truncated: boolean }>;
  timelineGoBack?(point: import('./timeline').PointRef): Promise<import('./timeline').GoBackReport>;
  patchSettings(patch: Partial<PublicSettings>): Promise<PublicSettings>;
}

/** What the phone shows for a stuck agent (a subset of the loop guard's signal). */
export interface LoopSignalInfo {
  kind: LoopKind;
  /** Turns involved (for `stalled`: minutes). */
  turns: number;
  summary: string;
  evidence_lines?: string[];
}

export type BridgeEvent =
  | { type: 'panes'; panes: PaneInfo[] }
  | { type: 'log'; entry: McpLogEntry }
  /** `offset`: where the chunk starts in the pane's byte stream (absent from older backends). */
  | { type: 'terminal'; pane_id: string; data: Uint8Array | number[]; offset?: number }
  | { type: 'terminal-snapshot'; pane_id: string; snapshot: string }
  | { type: 'pane-status'; pane_id: string; status: PaneInfo['status'] }
  | { type: 'pane-preview'; pane_id: string; urls: PreviewUrl[] }
  | { type: 'opencode-worker'; event: OpenCodeWorkerEvent }
  /** `offset`: the stream position the resize falls after (absent from older backends). */
  | { type: 'pane-resize'; pane_id: string; cols: number; rows: number; offset?: number }
  /** A pane looks stuck (`signal`) or the warning cleared (`null`). Sent by the loop guard. */
  | { type: 'loop-signal'; pane_id: string; signal: LoopSignalInfo | null }
  | { type: 'settings'; settings: PublicSettings }
  /** Pending `ask_user` questions changed; refetch the list. `revision` increases with each change. */
  | { type: 'questions'; revision: number }
  /** The full attention snapshot (what needs the person); apply it only when its `rev` is newer. */
  | { type: 'attention'; snapshot: AttentionSnapshot }
  /** The PC refused typed input over the socket (`input-error` frame): `error` is its reason. */
  | { type: 'input-refused'; pane_id: string; error: string }
  /** Long-poll only: events were missed (phone asleep, app restarted); re-read pane state. */
  /** The pane's message box changed (watch only, text already redacted): the whole list of the pane. */
  | { type: 'pane-outbox'; paneId: string; messages: OutboxMessage[] }
  /** Every companion changed (SPEC-1028 section 11): the phone's list, without folders. */
  | { type: 'companion'; companions: CompanionView[] }
  | { type: 'resync' };

/** One agent the phone's new-chat screen can start: a chat session, a terminal, or both (`GET /phone/new-chat`). */
export interface PhoneNewChatAgent {
  id: string;
  label: string;
  chat: boolean;
  terminal: boolean;
}

/** A project the PC already knows: an opaque id and the folder's name (the path never reaches the phone). */
export interface PhoneNewChatProject {
  id: string;
  name: string;
  state: string;
}

export interface PhoneNewChatOptions {
  agents: PhoneNewChatAgent[];
  projects: PhoneNewChatProject[];
  /** The PC's "Show terminals" setting. `false`: no Terminal pill, and a terminal start is refused. Absent (an older PC): terminals are allowed. */
  terminals?: boolean;
  /** How many agents the PC left out because they only run in a terminal (only while `terminals` is false). */
  need_terminals?: number;
}

/** A closed chat the drawer lists (`GET /acp/closed`). `folder` is the folder's name only. */
export interface PhoneClosedChat {
  id: string;
  agent: string;
  label: string;
  folder: string;
  updated_ms: number;
  title: string | null;
}

/** A page the agent made, as the PC tells a phone (never a file path). `content` is left out when the page is too big for the phone. */
export interface PhoneArtifact {
  id: string;
  title: string;
  kind: 'html' | 'markdown' | 'svg' | 'mermaid';
  latest: number;
  version: number;
  versions: { n: number; at: string; bytes: number }[];
  updatedAt: string;
  content?: string;
  tooLarge?: boolean;
}
