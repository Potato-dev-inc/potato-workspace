// Team ("Heads-up"): what the cockpit shows about teammates' pushes and my own.
//
// The Rust side (src-tauri/src/team) holds everything; this file is the typed command surface and
// the copy. A teammate's event is untrusted data: the cockpit renders it as plain text only (never
// as HTML or Markdown), the note is always shown in quotes, and nothing here runs on arrival.
import { invoke } from '@tauri-apps/api/core';
import { type UnlistenFn } from '@tauri-apps/api/event';
import { listen } from './events';
import type { WorktreeDiff } from './cockpit-api';
import { t } from '../i18n';
import { oneRelay } from './relay';
import { tauri } from './tauri';

export type TeamEventKind =
  | 'pushed'
  | 'pr_opened'
  | 'pr_ready'
  | 'pr_updated'
  | 'pr_merged'
  | 'pr_closed'
  | 'ci_failed'
  | 'ci_passed'
  | 'review_requested'
  | 'please_review'
  | 'note'
  /** War Room: someone is on a red default branch (never a card; it marks the banner). */
  | 'ci_claimed'
  | 'ci_released'
  // Reserved for the capacity module, built separately: 'capacity.request' | 'capacity.offer' |
  // 'capacity.grant' | 'capacity.revoke' | 'session.transfer'. Nothing here sends or shows them.
  | string;

export interface TeamEvent {
  v: number;
  id: string;
  team: string;
  project: { key: string; name: string };
  actor: { member: string; device: string; display: string; agent?: { label: string; role?: string } };
  kind: TeamEventKind;
  atMs: number;
  subject: {
    branch?: string;
    base?: string;
    commit?: string;
    forced?: boolean;
    pr?: { number: number; title: string; url: string; state: string; draft: boolean; files?: number; additions?: number; deletions?: number };
    paths?: string[];
    stats?: { files: number; additions: number; deletions: number };
    /** GitHub checks on a PR or a branch (ci_failed / ci_passed). On a default branch, failedJobs are workflow names. */
    ci?: { conclusion: 'failure' | 'success' | 'pending' | 'none'; failedJobs: string[]; url: string };
    /** A push to the default branch: how many commits, and the oldest one's subject. */
    commits?: number;
    firstCommit?: string;
  };
  note?: string;
  to?: string[];
  tierHint: 'interrupt' | 'ambient' | 'digest';
  dedupeKey: string;
  expiresAtMs: number;
  source: string;
}

/** "Tell the team?" for one of my pushes, or one my agent drafted. Never sent without a click. */
export interface TeamDraft {
  id: string;
  event: TeamEvent;
  repo: string;
  createdAtMs: number;
  /** Set when an agent drafted it (the MCP tool `team_notify`): the label it gave, or "An agent". */
  draftedBy?: string | null;
}

export interface LocalFacts {
  projectPath: string;
  currentBranch: string | null;
  dirty: boolean;
  upToDate: boolean;
  canPull: boolean;
  canQueue: boolean;
  note: string | null;
}

export interface PaneChoice {
  paneId: string;
  label: string;
  status: string;
  title?: string | null;
}

export interface TeamCard {
  id: string;
  event: TeamEvent;
  receivedAtMs: number;
  state: 'new' | 'pulled' | 'queued' | 'dismissed';
  /** My copy of the project; null when it isn't on this computer. */
  local: LocalFacts | null;
  /** Agent panes open in that project (for Queue my agent). */
  panes: PaneChoice[];
  /** War Room: who is on this red default branch. The earliest claim wins on every teammate's app. */
  claim?: { member: string; display: string; atMs: number; mine: boolean } | null;
}

/** `needs_start`: the merge stopped on conflicts and the agent would run commands without asking, so it waits for my click. */
export type JobState = 'waiting' | 'needs_start' | 'working' | 'ready' | 'failed' | 'applied' | 'discarded';

/** A "Queue my agent" update and its result. */
export interface TeamJob {
  id: string;
  cardId: string;
  project: string;
  paneId?: string | null;
  agentType: string;
  agentLabel: string;
  who: string;
  theirBranch: string;
  commit: string;
  note?: string | null;
  into: string;
  state: JobState;
  handle: string;
  copyBranch?: string | null;
  conflicts: string[];
  agentRan: boolean;
  stats?: { files: number; additions: number; deletions: number } | null;
  message?: string | null;
  when: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export type TeamTransport = 'folder' | 'relay';
/**
 * How the relay connection is doing (null for a shared folder or when Team is off). `connecting`: the first
 * connect has not finished. `denied`: the relay turned this computer away (it is not on the access list).
 */
export type TeamLink = 'live' | 'polling' | 'connecting' | 'denied' | 'offline';

/** How much of what I am doing teammates see. Default `here`: the project name and the chat title are shared only when the person turns them on. */
export type ShareLevel = 'nothing' | 'here' | 'project' | 'title';

export interface ShareView {
  level: ShareLevel;
  /** Project folders that never share their name or titles (the level drops to `here` for them). */
  exclude: string[];
}

export const DEFAULT_SHARE: ShareView = { level: 'here', exclude: [] };

/** One teammate's presence as this app knows it. A member who is absent is "not here". project/title are null unless that person shares them. */
export interface PresenceView {
  member: string;
  state: 'here' | 'away' | 'gone';
  atMs: number;
  sinceMs: number;
  project: string | null;
  title: string | null;
  running: number;
  waiting: number;
}

/** What the cockpit knows about me right now. The Rust side applies the share level and cleans the words before anything is sent. */
export interface PresenceReport {
  away: boolean;
  projectName: string | null;
  projectPath: string | null;
  title: string | null;
  running: number;
  waiting: number;
}

/** What the relay link is doing right now. Absent from an older backend and for a shared folder. Words only: no raw error text. */
export interface TeamLinkDetail {
  /** The relay's host name. */
  host: string | null;
  /** `socket` (opening the live connection), `poll` (asking for news), `waiting` (before the next try), `idle`. */
  step: 'socket' | 'poll' | 'waiting' | 'idle';
  /** A try is going on right now: the only time the page may spin. */
  attempting: boolean;
  /** Why the last try failed; null when it did not. */
  problem: 'dns' | 'refused' | 'timeout' | 'tls' | 'refused_by_relay' | 'unknown_team' | 'signature' | 'busy' | 'down' | 'unreadable' | 'relay_gone' | 'other' | null;
  /** Seconds until the next try, while waiting. */
  retryInS: number | null;
}

export interface TeamState {
  enabled: boolean;
  active: boolean;
  me: string;
  /** Teammates' names (not mine). */
  members: string[];
  transport: TeamTransport | null;
  link: TeamLink | null;
  /** Absent from an older backend. */
  linkDetail?: TeamLinkDetail | null;
  error: string | null;
  /** The "no longer on this team" line is showing; Dismiss (team leave) forgets the team here for good. Absent from an older backend. */
  removed?: boolean;
  /** How many teammate updates are known to be missing. */
  missing: number;
  drafts: TeamDraft[];
  cards: TeamCard[];
  jobs: TeamJob[];
  /** Absent from an older backend: nobody is known to be here. */
  presence?: PresenceView[];
  /** Absent from an older backend: the default level. */
  share?: ShareView;
}

export type TeamRole = 'watch' | 'approve' | 'admin';

export interface MemberView {
  id: string;
  name: string;
  roles: TeamRole[];
  admin: boolean;
  me: boolean;
  github: string | null;
  githubConfirmed: boolean;
  devices: number;
  /** The member's computers by name (Request usage lists them). Absent from an older backend: `devices` is all there is. */
  deviceList?: { id: string; name: string; current?: boolean }[];
}

/** Someone waiting for my yes (admin only). */
export interface JoinView {
  id: string;
  name: string;
  github: string | null;
  device: string;
  receivedAtMs: number;
  /** More than one person used this invite's code. */
  warning?: string | null;
}

export interface TeamConfigView {
  enabled: boolean;
  /** The team id. Never shown. '' means "not on a team". */
  team: string;
  teamName: string;
  relay: string;
  folder: string;
  /** My name. */
  name: string;
  projects: string[];
  profile: string | null;
  /** team.json exists but couldn't be read. */
  readError: string | null;
  error: string | null;
  /** Facts for "Why am I seeing this?". Absent from an older backend. */
  why?: { teamSaved: boolean; onRoster: boolean; removed: boolean; lastCheck: string | null };
  /** The team's name while waiting for the admin's yes. */
  joining: string | null;
  admin: boolean;
  members: MemberView[];
  joins: JoinView[];
  epoch: number;
  /** Where the keys live, e.g. "Windows Credential Manager". */
  keyStore: string;
  transport: TeamTransport | null;
  link: TeamLink | null;
}

export interface TeamConfigInput {
  enabled: boolean;
  projects: string[];
}

/** Exactly one of `relay` / `folder` is non-empty. */
export interface TeamCreateInput {
  teamName: string;
  name: string;
  relay: string;
  folder: string;
}

export interface TeamJoinInput {
  link: string;
  code: string;
  name: string;
  github?: string | null;
}

/** What an invite link says before the person says yes (asked of the Worker; never uses the invite up). */
export interface InviteLookup {
  host: string;
  teamName: string;
  inviter: string;
  expiresAtMs: number;
}

/** What an invite link says before the person says yes (asked of the Worker; never uses the invite up). */
export interface InviteLookup {
  host: string;
  teamName: string;
  inviter: string;
  expiresAtMs: number;
}

export interface InviteView {
  link: string;
  code: string;
  expiresAtMs: number;
  /** The one-time link on the Potato Worker (works once, 24 hours), when the relay can make one. */
  joinUrl?: string;
  /** Why there is no one-time link: "update-worker" (an older deploy) or a short sentence. */
  joinUrlNote?: string;
}

/** "Create team relay": the deploy steps, in order, as `team://relay-deploy` names them when each starts. */
export type RelayDeployStep = 'token' | 'upload' | 'subdomain' | 'health' | 'done';

export interface CloudflareAccount {
  id: string;
  name: string;
}

/** The token sees several accounts (deploy again with one), or the relay is up at `url`. */
export type RelayDeployResult = { status: 'pick_account'; accounts: CloudflareAccount[] } | { status: 'done'; url: string };

/** The "Merge when green" sheet: every field but the method is GitHub's own answer, not the card's. */
export interface MergePlan {
  /** owner/repo */
  repo: string;
  number: number;
  title: string;
  /** GitHub login of the pull request's author. */
  author: string;
  headRef: string;
  /** The commit the pull request is at; the arm is bound to it. */
  headSha: string;
  baseRef: string;
  method: 'merge' | 'squash' | 'rebase';
  /** "squashed into one commit" */
  methodWords: string;
  autoMergeOff: boolean;
}

/** One computer of the team, timed by Ping. `via`: "direct" / "relay" on the PC link, "mailbox" through the team relay. */
export interface DevicePing {
  member_id: string;
  device_id: string;
  device_name: string;
  ok: boolean;
  ms: number | null;
  via: 'direct' | 'relay' | 'mailbox' | null;
  /** The plain reason when `ok` is false. */
  message: string | null;
}

/** "182 ms direct", "240 ms via relay", "95 ms relay", or "Not reachable". */
export function pingText(p: DevicePing): string {
  if (!p.ok || p.ms == null) return 'Not reachable';
  const via = p.via === 'direct' ? ' direct' : p.via === 'relay' ? ' via relay' : p.via === 'mailbox' ? ' relay' : '';
  return `${p.ms} ms${via}`;
}

export interface TeamApi {
  state: () => Promise<TeamState>;
  configGet: () => Promise<TeamConfigView>;
  /** A first guess for "Your name": this computer's sign-in or computer name. */
  defaultName: () => Promise<string>;
  configSet: (config: TeamConfigInput) => Promise<TeamConfigView>;
  create: (input: TeamCreateInput) => Promise<TeamConfigView>;
  invite: () => Promise<InviteView>;
  join: (input: TeamJoinInput) => Promise<TeamConfigView>;
  /** What an invite link (https://<worker>/join/<code>) says, for the "Join?" popup. Absent from an older backend. */
  inviteLookup?: (link: string) => Promise<InviteLookup>;
  /** Joins through an invite link: the Worker burns it, the team owner still has to say yes. */
  inviteAccept?: (input: { link: string; name: string; github?: string | null }) => Promise<TeamConfigView>;
  leave: () => Promise<TeamConfigView>;
  approveJoin: (joinId: string) => Promise<TeamConfigView>;
  declineJoin: (joinId: string) => Promise<TeamConfigView>;
  removeMember: (memberId: string) => Promise<TeamConfigView>;
  /** Admin: the member's claimed GitHub login is theirs (GitHub facts about it then show as theirs). */
  confirmGithub: (memberId: string) => Promise<TeamConfigView>;
  clearGaps: () => Promise<void>;
  /** "Try again" on the link line: start the relay link again and, for the team's owner, set the team up again on a relay that forgot it. Absent from an older backend. */
  reconnect?: () => Promise<TeamState>;
  /** The team's owner moves the team to another relay (its health is checked first). */
  moveRelay?: (relay: string) => Promise<TeamState>;
  /** The relay this person already uses on Connect > Devices, if one is set up. */
  workingRelay?: () => Promise<{ address: string; host: string } | null>;
  /** My own domain, once it is verified to lead straight to this PC (null otherwise). Absent from an older backend. */
  myDomain?: () => Promise<{ address: string; host: string } | null>;
  /** Starts the team relay on this PC behind my own domain; rejects with a plain sentence. */
  myDomainEnable?: () => Promise<{ address: string; host: string }>;
  /** Tells the backend what I am doing (every 30 s and when it changes). Absent from an older backend. */
  presenceReport?: (report: PresenceReport) => Promise<void>;
  /** "Share what I am doing": the level and the projects that share nothing but "here". Absent from an older backend. */
  shareSet?: (level: ShareLevel, exclude: string[]) => Promise<ShareView>;
  /** Times every other computer of the team (relay teams only). Absent from an older backend. */
  ping?: () => Promise<DevicePing[]>;
  mergePlan: (cardId: string) => Promise<MergePlan>;
  /** Arms auto-merge at `headSha`, the commit the sheet showed. */
  mergeWhenGreen: (cardId: string, headSha: string) => Promise<string>;
  send: (draftId: string, note?: string) => Promise<void>;
  dismissDraft: (draftId: string) => Promise<void>;
  dismissCard: (cardId: string) => Promise<void>;
  /** War Room: "Claim it" (true) or "Release" (false) on the red-default-branch banner. */
  claimCi: (cardId: string, claim: boolean) => Promise<void>;
  pull: (cardId: string) => Promise<string>;
  queue: (cardId: string, paneId: string, when: 'idle' | 'now') => Promise<TeamJob>;
  /** Starts the agent on a `needs_start` update, in a visible pane (desktop only). */
  startJob: (jobId: string) => Promise<void>;
  apply: (jobId: string) => Promise<string>;
  discard: (jobId: string) => Promise<void>;
  diff: (jobId: string) => Promise<WorktreeDiff>;
  /** Deploys the bundled relay into the person's own Cloudflare account. The token is used once and not kept. */
  deployRelay: (token: string, accountId?: string | null) => Promise<RelayDeployResult>;
  onRelayDeployStep: (cb: (step: RelayDeployStep) => void) => Promise<UnlistenFn>;
  onChanged: (cb: () => void) => Promise<UnlistenFn>;
  onDraft: (cb: (draft: TeamDraft) => void) => Promise<UnlistenFn>;
}

const isTauri = (): boolean => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
const noop: UnlistenFn = () => {};

function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) return Promise.reject(new Error(`Desktop shell required: ${command}`));
  return invoke<T>(command, args);
}

export const teamApi: TeamApi = {
  state: () => call('team_state'),
  configGet: () => call('team_config_get'),
  defaultName: () => call('team_default_name'),
  configSet: (config) => call('team_config_set', { config }),
  create: (input) => call('team_create', { input }),
  invite: () => call('team_invite'),
  join: (input) => call('team_join', { input }),
  inviteLookup: (link) => call('team_invite_lookup', { link }),
  inviteAccept: (input) => call('team_invite_accept', { input }),
  leave: () => call('team_leave'),
  approveJoin: (joinId) => call('team_join_approve', { joinId }),
  declineJoin: (joinId) => call('team_join_decline', { joinId }),
  removeMember: (memberId) => call('team_member_remove', { memberId }),
  confirmGithub: (memberId) => call('team_member_confirm_github', { memberId }),
  clearGaps: () => call('team_gaps_clear'),
  reconnect: () => call('team_reconnect'),
  moveRelay: (relay) => call('team_move_relay', { relay }),
  workingRelay: async () => {
    const r = oneRelay(await tauri.getTunnelStatus());
    return r ? { address: r.address, host: r.host } : null;
  },
  myDomain: () => call('team_my_domain'),
  myDomainEnable: () => call('team_my_domain_enable'),
  presenceReport: (report) => call('team_presence_report', { report }),
  shareSet: (level, exclude) => call('team_share_set', { level, exclude }),
  ping: () => call('team_ping'),
  mergePlan: (cardId) => call('team_merge_plan', { cardId }),
  mergeWhenGreen: (cardId, headSha) => call('team_merge_when_green', { cardId, headSha }),
  send: (draftId, note) => call('team_send', { draftId, note: note ?? null }),
  dismissDraft: (draftId) => call('team_draft_dismiss', { draftId }),
  dismissCard: (cardId) => call('team_card_dismiss', { cardId }),
  claimCi: (cardId, claim) => call('team_ci_claim', { cardId, claim }),
  pull: (cardId) => call('team_pull', { cardId }),
  queue: (cardId, paneId, when) => call('team_queue', { cardId, paneId, when }),
  startJob: (jobId) => call('team_job_start', { jobId }),
  apply: (jobId) => call('team_job_apply', { jobId }),
  discard: (jobId) => call('team_job_discard', { jobId }),
  diff: (jobId) => call('team_job_diff', { jobId }),
  deployRelay: (token, accountId) => call('team_relay_deploy', { token, accountId: accountId ?? null }),
  onRelayDeployStep: (cb) =>
    isTauri() ? listen<{ step: RelayDeployStep }>('team://relay-deploy', (e) => cb(e.payload.step)) : Promise.resolve(noop),
  onChanged: (cb) => (isTauri() ? listen('team://changed', () => cb()) : Promise.resolve(noop)),
  onDraft: (cb) => (isTauri() ? listen<TeamDraft>('team://draft', (e) => cb(e.payload)) : Promise.resolve(noop)),
};

// ------------------------------------------------------------------------------------- copy

/** Longest note a teammate sees (the Rust side cuts there too). */
export const MAX_NOTE = 280;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** "Maya's Claude" or "Maya". */
export function whoDid(event: TeamEvent): string {
  const agent = event.actor.agent?.label;
  return agent ? `${event.actor.display}'s ${agent}` : event.actor.display;
}

/** `acme/billing` for a GitHub project, else its short name. */
export function repoName(event: TeamEvent): string {
  const key = event.project.key;
  return key.startsWith('github.com/') ? key.slice('github.com/'.length) : event.project.name;
}

/** War Room: a red default branch (not a PR's checks). The Inbox shows it as the banner, not a card. */
export function isRedBanner(card: TeamCard): boolean {
  return card.event.kind === 'ci_failed' && !card.event.subject.pr && card.state !== 'dismissed';
}

/** The red banners that count toward the Inbox badge: nobody has claimed them yet. */
export function unclaimedRed(state: TeamState | null): { id: string; receivedAtMs: number }[] {
  if (!state?.enabled) return [];
  return state.cards.filter((c) => isRedBanner(c) && !c.claim).map((c) => ({ id: c.id, receivedAtMs: c.receivedAtMs }));
}

/** A branch the way a person says it: "feat/invoices" is "invoices". The default branch stays as it is. */
export function friendlyBranch(branch: string): string {
  return branch.replace(/^(feat|feature|fix|bugfix|hotfix|chore|docs|refactor|perf|test)\//i, '');
}

/** "review request 142" (a pull request, in plain words); `start` capitalises it for the start of a line. */
export function reviewRequest(number: number, start = false): string {
  return t(start ? 'team.reviewRequestStart' : 'team.reviewRequest', { n: number });
}

/** "main is red in acme/billing · CI" */
export function redBannerText(event: TeamEvent): string {
  const workflow = event.subject.ci?.failedJobs?.[0];
  return `${event.subject.branch ?? 'main'} is red in ${repoName(event)}${workflow ? ` · ${workflow}` : ''}`;
}

/** Where "Open on GitHub" goes: the PR, the failed run, or the pushed commit. Only https GitHub links. */
export function githubUrl(event: TeamEvent): string | null {
  const s = event.subject;
  const url = s.pr?.url || s.ci?.url || '';
  if (url.startsWith('https://github.com/')) return url;
  if (event.project.key.startsWith('github.com/') && s.commit && /^[0-9a-f]{40,64}$/.test(s.commit)) {
    return `https://${event.project.key}/commit/${s.commit}`;
  }
  return null;
}

/** The link of the review request a card is about: its GitHub page, only an https GitHub link. */
export function reviewRequestUrl(event: TeamEvent): string | null {
  const url = event.subject.pr?.url ?? '';
  return url.startsWith('https://github.com/') ? url : null;
}

/** Where the words "review request N" sit in a card's title, so the card can make them a link; null if they don't. */
export function reviewRequestSpan(event: TeamEvent, title: string): { before: string; text: string; after: string } | null {
  const n = event.subject.pr?.number;
  if (n === undefined) return null;
  for (const text of [reviewRequest(n), reviewRequest(n, true)]) {
    const at = title.indexOf(text);
    if (at >= 0) return { before: title.slice(0, at), text, after: title.slice(at + text.length) };
  }
  return null;
}

/**
 * War Room: one sentence for a PR or a push to the default branch, or null for other cards.
 * "Kai opened review request 482 in acme/app · relay-rooms into main · 14 files +612 −88"
 * "Kai pushed 3 commits to main in acme/app"
 */
export function warRoomLine(event: TeamEvent): string | null {
  const who = whoDid(event);
  const s = event.subject;
  if (event.kind === 'pr_opened' && s.pr) {
    const pr = s.pr;
    const branches = s.branch && s.base ? t('team.branchInto', { from: friendlyBranch(s.branch), to: friendlyBranch(s.base) }) : friendlyBranch(s.branch ?? '');
    const stats = pr.files !== undefined ? statsText({ files: pr.files, additions: pr.additions ?? 0, deletions: pr.deletions ?? 0 }) : statsText(s.stats);
    return [t('team.openedIn', { who, what: reviewRequest(pr.number), repo: repoName(event) }), branches, stats].filter(Boolean).join(' · ');
  }
  if (event.kind === 'pushed' && s.commits !== undefined) {
    return t('team.pushedCommits', { who, count: s.commits, branch: s.branch ?? 'main', repo: repoName(event) });
  }
  return null;
}

/** The muted line under a War Room sentence: the PR's title and checks, or the first commit. */
function warRoomMeta(event: TeamEvent): string {
  const s = event.subject;
  if (event.kind === 'pr_opened') {
    const ci = s.ci?.conclusion;
    const checks = ci === 'failure' ? t('team.checksFailing') : ci === 'success' ? t('team.checksPassed') : ci === 'pending' ? t('team.checksRunning') : '';
    return [s.pr?.title, checks].filter(Boolean).join(' · ');
  }
  return [s.firstCommit, s.commit?.slice(0, 7)].filter(Boolean).join(' · ');
}

/** The bold first line of a teammate's card. */
export function cardTitle(event: TeamEvent): string {
  const line = warRoomLine(event);
  if (line) return line;
  const who = whoDid(event);
  const pr = event.subject.pr;
  if (pr && (event.kind === 'pr_opened' || event.kind === 'pr_ready')) return t('team.opened', { who, what: reviewRequest(pr.number) });
  if (pr && event.kind === 'pr_updated') return t('team.updated', { who, what: reviewRequest(pr.number) });
  if (pr && event.kind === 'pr_merged') {
    const base = event.subject.base;
    return base ? t('team.mergedInto', { who, what: reviewRequest(pr.number), base: friendlyBranch(base) }) : t('team.merged', { what: reviewRequest(pr.number, true) });
  }
  if (pr && event.kind === 'pr_closed') return t('team.closedNoMerge', { what: reviewRequest(pr.number, true) });
  if (event.kind === 'please_review') {
    const what = pr ? t('team.requestN', { n: pr.number }) : friendlyBranch(event.subject.branch ?? t('team.aBranch'));
    return t('team.asksReview', { who, what });
  }
  if (event.kind === 'note') return t('team.leftNote', { who });
  if (event.kind === 'ci_failed' || event.kind === 'ci_passed') {
    const on = pr ? t('team.requestN', { n: pr.number }) : friendlyBranch(event.subject.branch ?? t('team.aBranch'));
    return t(event.kind === 'ci_failed' ? 'team.checksFailedOn' : 'team.checksPassedOn', { on });
  }
  const branch = event.subject.branch ?? t('team.aBranch');
  return t(event.subject.forced ? 'team.forcePushed' : 'team.pushed', { who, branch });
}

/** "3 files +10 −2", or "" when unknown. */
export function statsText(stats?: { files: number; additions: number; deletions: number } | null): string {
  if (!stats || stats.files === 0) return '';
  return `${t('team.files', { count: stats.files })} +${stats.additions} −${stats.deletions}`;
}

/** The muted second line: project · branch · files ± · PR title. */
export function cardMeta(event: TeamEvent): string {
  if (warRoomLine(event)) return warRoomMeta(event);
  const parts = [event.project.name];
  const pr = event.subject.pr;
  if (pr?.title) parts.push(pr.title);
  if (event.subject.branch) parts.push(event.subject.base ? t('team.branchInto', { from: friendlyBranch(event.subject.branch), to: friendlyBranch(event.subject.base) }) : friendlyBranch(event.subject.branch));
  const stats = statsText(event.subject.stats);
  if (stats) parts.push(stats);
  const failed = event.subject.ci?.failedJobs ?? [];
  if (event.kind === 'ci_failed' && failed.length > 0) parts.push(t('team.failedJobs', { jobs: failed.join(', ') }));
  return parts.filter(Boolean).join(' · ');
}

/** Merge when green applies to a GitHub pull request only. */
export function isGithubPr(event: TeamEvent): boolean {
  return !!event.subject.pr && event.project.key.startsWith('github.com/');
}

/** A GitHub fact (merged, closed, checks) has no commit to pull, so the pull/queue note does not apply. */
const hasNothingToPull = (event: TeamEvent): boolean => !event.subject.commit;

/** "Tell Leo", "Tell Leo and Sam", "Tell Leo, Sam and Priya", "Tell the team". */
export function tellLabel(members: string[]): string {
  if (members.length === 0) return 'Tell the team';
  if (members.length === 1) return `Tell ${members[0]}`;
  if (members.length <= 3) return `Tell ${members.slice(0, -1).join(', ')} and ${members[members.length - 1]}`;
  return 'Tell the team';
}

/** Headline of the "Tell the team?" prompt for my own push. */
export function draftTitle(draft: TeamDraft): string {
  const e = draft.event;
  const pr = e.subject.pr;
  if (pr && (e.kind === 'pr_opened' || e.kind === 'pr_ready')) return `${t('team.draftOpen', { what: reviewRequest(pr.number, true) })}${pr.title ? ` · ${pr.title}` : ''}`;
  if (e.kind === 'please_review') return t('team.draftAsk', { what: pr ? t('team.requestN', { n: pr.number }) : friendlyBranch(e.subject.branch ?? t('team.aBranch')) });
  if (e.kind === 'note') return t('team.draftNote');
  const who = e.actor.agent?.label ?? t('team.you');
  const stats = statsText(e.subject.stats);
  return `${t('team.pushed', { who, branch: e.subject.branch ?? t('team.aBranch') })}${stats ? ` · ${stats}` : ''}`;
}

/** Which actions a teammate card shows. At most two buttons, plus Dismiss. */
export interface CardActions {
  primary: 'pull' | 'queue' | null;
  /** "Merge when green": an open pull request on a card this app learned from GitHub itself (never a teammate's). */
  mergeWhenGreen: boolean;
  /** Why nothing is offered (a plain sentence), when it isn't. */
  note: string | null;
}

export function cardActions(card: TeamCard): CardActions {
  // A teammate's card can name any repository, number and title, so only GitHub's own facts offer it.
  const mergeWhenGreen = card.event.source === 'github' && isGithubPr(card.event) && card.event.subject.pr?.state === 'open';
  // Checks have no commit to bring in (a red default branch names its commit for the banner only).
  if (card.event.kind === 'ci_failed' || card.event.kind === 'ci_passed') return { primary: null, mergeWhenGreen, note: null };
  if (!card.local && hasNothingToPull(card.event)) return { primary: null, mergeWhenGreen, note: null };
  if (!card.local) return { primary: null, mergeWhenGreen, note: "This project isn't open here. Open an agent in it to pull or queue." };
  if (card.state === 'queued') return { primary: null, mergeWhenGreen, note: 'Queued for your agent.' };
  if (card.state === 'pulled') return { primary: null, mergeWhenGreen, note: 'Pulled.' };
  if (card.local.canPull) return { primary: 'pull', mergeWhenGreen, note: null };
  if (card.local.canQueue) return { primary: 'queue', mergeWhenGreen, note: null };
  return { primary: null, mergeWhenGreen, note: card.local.note };
}

/** "merge invoices work into billing": what a queued update does, with no git words. */
export function mergeWork(job: Pick<TeamJob, 'theirBranch' | 'into'>): string {
  return t('team.mergeWork', { from: friendlyBranch(job.theirBranch), to: friendlyBranch(job.into) });
}

/** The bold line of a queued update's card. */
export function jobTitle(job: TeamJob): string {
  switch (job.state) {
    case 'waiting':
      return t('team.job.queued', { work: mergeWork(job) });
    case 'needs_start':
      return t('team.job.conflicts', { count: job.conflicts.length, work: mergeWork(job) });
    case 'working':
      return job.agentRan ? t('team.job.merging', { agent: job.agentLabel, branch: friendlyBranch(job.theirBranch) }) : t('team.job.mergingPlain', { branch: friendlyBranch(job.theirBranch) });
    case 'ready':
      return t('team.job.ready', { into: friendlyBranch(job.into) });
    case 'failed':
      return t('team.job.failed', { from: friendlyBranch(job.theirBranch), to: friendlyBranch(job.into) });
    case 'applied':
      return t('team.job.applied', { into: friendlyBranch(job.into) });
    default:
      return t('team.job.discarded', { into: friendlyBranch(job.into) });
  }
}

/** The muted line under it. */
export function jobSub(job: TeamJob, paneName?: string): string {
  if (job.state === 'waiting') {
    return job.when === 'now' ? 'Starting now.' : `Starts when ${paneName ?? job.agentLabel} finishes its current turn.`;
  }
  if (job.state === 'working') {
    return job.agentRan ? `Resolving ${plural(job.conflicts.length, 'conflict')} in a separate copy.` : 'In a separate copy.';
  }
  const stats = statsText(job.stats);
  return [job.message, stats].filter(Boolean).join(' · ');
}

export const plain = { plural };
