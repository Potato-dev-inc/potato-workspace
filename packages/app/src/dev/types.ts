// Scenario contract for the UI evidence harness (dev only).
import type { Account } from '../lib/accounts';
import type { Question } from '../lib/questions';
import type { PaneInfo } from '../lib/tauri-types';
import type { CanaryStatus } from '../lib/canary';

export interface HarnessScenario {
  /** `?harness=<name>`; unique across scenarios. */
  name: string;
  /** Which window to render. */
  route: 'cockpit' | 'settings' | 'phone' | 'askbar';
  /**
   * Window size in CSS px for the screenshot. `scripts/evidence/screenshot.mjs` reads this literal
   * from the scenario file; the default is 1440x900, or 390x844 for route `phone`.
   */
  window?: { width: number; height: number };
  /** Phone route: what the mocked PC bridge answers and how the page starts. */
  phone?: {
    /** Tab opened first: a pane id; default is the Agents list. */
    activeTab?: string;
    /** `false` hides the question card / the away digest. */
    questions?: boolean;
    /** Answer `/questions` with these instead of the example question. */
    questionList?: Question[];
    digest?: boolean;
    /** Answer `/phone/done` and `/phone/helpers` (the Inbox part and the drawer's Ready helpers). */
    home?: boolean;
    /**
     * The Team group: absent or `false` = Team is off (the bridge answers `enabled: false`). An object
     * turns it on; `can` is what this phone may do (default: everything), `missing` the count of
     * updates the PC could not read.
     */
    team?: false | { can?: { dismiss: boolean; act: boolean }; missing?: number };
    /** The Today page on the phone: the PC's switch is on and `/timeline` answers with the example day. */
    timeline?: boolean;
    /** Spoof navigator.userAgent (e.g. an iPhone, for the Add to Home Screen hint). */
    userAgent?: string;
    /** Bridge events delivered once the stream opens (`event: <name>`). */
    events?: { name: string; data: unknown }[];
    /**
     * The PC's attention snapshot `GET /attention` answers; absent = an older PC (404). With `items` the
     * counts are theirs (open blocking ones); without, `blocking` and `ready` are the counts and the list is empty.
     */
    attention?: {
      blocking: number;
      ready?: number;
      items?: import('../lib/attention').AttentionItem[];
      /** What this phone may do (default all). */
      device?: { can_answer: boolean; can_type: boolean; can_control: boolean };
      /**
       * What `POST /attention/{id}/answer` does: `answered` (default), `changed`, `gone`, `already_pc` (answered on
       * the PC first), `failed`, `hang` (never replies), `offline` (the request cannot leave the phone).
       */
      answer?: 'answered' | 'changed' | 'gone' | 'already_pc' | 'failed' | 'hang' | 'offline';
    };
    /** Share to Potato: what the phone's Share menu handed over (the service worker's cache is seeded before the app starts). */
    share?: { title?: string; text?: string; url?: string; picture?: boolean };
    /** Extra launch query, as a notification tap would open it (`item=<id>`, `pane=<id>`). */
    search?: string;
    /** Phone part 2: the agents that have their own remote rule on the PC (`GET /pane-rules`). */
    rules?: Record<string, { remote: boolean; level: 'watch' | 'answer' | 'full' }>;
    /** Leaving my desk: what `GET /desk-away` answers (absent: an older PC, 404). */
    desk?: import('../lib/desk-away-types').DeskAway;
    /** Phone part 2: open as a phone that was just paired (the three setup steps show). */
    setup?: boolean;
    /** Phone chats (phone-acp): what the mocked PC answers for a chat session over ACP, the new-chat choices and the closed chats. */
    acp?: { configOptions?: unknown[]; busy?: boolean; closed?: unknown[]; newChat?: unknown };
    /**
     * Phone compose: which conversation the mocked bridge serves. `finished` (default): the turn ended with a result;
     * `live`: the agent is in the middle of a turn (the progress line); `asking`: the turn ended with a question
     * (quick replies).
     */
    /** Serve one companion (Mochi on OpenCode) with a feed and a chat read off the screen. */
    companion?: boolean;
    chat?: 'finished' | 'live' | 'asking' | 'plan' | 'rich' | 'render';
    /** Sent from: the chat has messages from other devices, the names route answers, and the chat state says another device types (`typing`) or that the PC took the chat back (`tookBack`). */
    sentFrom?: 'typing' | 'tookBack';
  };
  /** Phone route: the abilities this phone was paired with (`GET /pair/me`); default: all four. */
  phoneCaps?: string[];
  /** Phone route: override the panes the mocked bridge lists. */
  phonePanes?: PaneInfo[];
  /** App theme the mocked settings store reports (default dark). */
  theme?: 'dark' | 'light' | 'dim';
  /** Cockpit: start as a brand-new install (no agent was ever opened here). Default: an install that has been used.
   *  A `firstRun` scenario is a brand-new install too. */
  newInstall?: boolean;
  /** Cockpit: an update was found (`app_update_check`); `busy` is who is working, so the download ends at the ready step (the install says UPDATE_RUNNING). */
  appUpdate?: { version: string; busy?: { agents: string[]; chats: string[]; terminals: string[] } };
  /** Cockpit: run the quiet start-up check (off in the harness unless a scenario asks, so it does not show in every screen). */
  startupCheck?: boolean;
  /** Cockpit: pane id preselected through `?select=`. */
  select?: string;
  /** Settings > Agents > Preload: the stored idle timeout in seconds (default 1200). */
  standbyIdleSecs?: number;
  /** Settings > Agents > Preload: the "held back" rows the status reports. */
  standbyBlocked?: { key: string; reason: string; fails: number; retry_in_ms: number; cold: boolean }[];
  /** Version checks (`canary_status`): what the mocked backend reports. Default: no agents flagged. */
  canary?: CanaryStatus;
  /** Settings: tab id passed as `?tab=`. */
  settingsTab?: string;
  /** Workflows (Labs `workflows_enabled`, with Crews): one workflow exists, and the mocked crew and workflow commands answer. */
  workflows?: boolean;
  /** User accounts the mocked backend reports (Settings > Agents > Accounts, the "+" menu). */
  accounts?: Account[];
  /** Cockpit: add an agent that has no pane of its own (only other agents can run it) to the "+" menu. */
  headlessOnlyAgent?: boolean;
  /** Cockpit: start with the "While you were away" digest showing (as after a return). */
  awayDigest?: boolean;
  /** Cockpit: show one companion ("Mochi") in this state in the sidebar. Absent: no companion yet. */
  companion?: import('../lib/companion').CompanionState;
  /** With `companion`: also show Bit (sky) and Nib (mint, asleep) next to Mochi, the default. */
  moreCompanions?: boolean;
  /** With `companion`: Mochi has a body state (Labs: companion vault), and `companion_journal` answers. */
  companionBody?: boolean;
  /** With `companion`: the Discord bot card (Labs) is on, with a saved token (ends in ab12) and one allowed server. */
  companionDiscord?: boolean;
  /** Run info the mocked `pane_run_info` returns per pane id (default: only the example Claude pane has one). */
  runs?: Record<string, import('../lib/cockpit-api').PaneRunInfo>;
  /** Cockpit History: make `checkpoints_list` answer with this state instead of the example list. */
  checkpointsState?: 'too_big';
  /** Override the example panes. */
  panes?: PaneInfo[];
  /** Cockpit: browser-storage values set before the window opens (e.g. the sidebar's pins and projects). */
  storage?: Record<string, string>;
  /** Budget the mocked `budget_for_pane` returns per pane id (absent: no budget, the default). */
  budgets?: Record<string, import('../lib/budgets').BudgetView>;
  /** Pending `ask_user` questions the mocked `questions_list` returns. */
  questions?: Question[];
  /** Settings > Security: the two agent-authority switches the mocked backend reports. */
  authority?: { ask_before_agent_control: boolean; agents_may_merge: boolean; ask_before_helpers_start: boolean };
  /** Settings > Security: lines of the audit log the mocked backend returns (newest first). */
  audit?: { seq: number; ts_ms: number; kind: string; who: string; summary: string }[];
  /** Turn summaries the mocked `turn_summaries` returns per pane id (Inbox > Done today). Absent: the example ones. */
  turnSummaries?: Record<string, import('../lib/cockpit-api').TurnSummary[]>;
  /** The Today page (Labs): on, with a believable day (`dev/timeline-fixtures.ts`). `refused` makes the going-back question fail with that sentence. */
  timeline?: boolean | { refused?: string; empty?: boolean };
  /** Team (Inbox > Team, the toast, Settings > Labs): what the mocked `team_state` returns. */
  team?: import('../lib/team').TeamState;
  /** Team page > Tasks: what the mocked `team_tasks_state` returns (tasks passed to me and by me). Absent: none. */
  tasks?: import('../lib/team-tasks').TasksView;
  /** Team page > Shelf: what the mocked `shelf_state` returns (absent: an older backend, the command fails). */
  shelf?: import('../lib/shelf').ShelfState;
  /** Simple mode: turns the switch on and gives the panes, pages and answers it shows (see simple-fixtures.ts). */
  simple?: import('./simple-fixtures').SimpleScenario;
  /** First-run welcome: where it starts and what the mocked first task does. Absent = the welcome never shows. */
  firstRun?: import('./first-run-fixtures').FirstRunScenario;
  /** Settings > Agents > Add an agent: which mock run the box gets and what "Found on this computer" lists. */
  addAgent?: import('./add-agent-fixtures').AddAgentHarness;
  /** Worktrees that ship: what the mocked folder step, presets and GitHub commands answer. */
  ship?: import('./ship-fixtures').ShipScenario;
  /** Missions (Preview): the Labs switch and what the mocked `mission_*` commands answer. */
  missions?: import('./mission-fixtures').MissionScenario;
  /** Project budget, right-size line and Speed report: what the mocked commands answer (see project-budget-fixtures.ts). */
  projectBudget?: import('./project-budget-fixtures').ProjectBudgetScenario;
  /** Keep going: the picker rows, the hand-over lines per pane and the brief the mocked `keep_going_*` commands answer. */
  keepGoing?: import('./keep-going-fixtures').KeepGoingScenario;
  /** Try another way from here: what the mocked `branch_lineage` and `branch_brief` commands answer (see branch-fixtures.ts). */
  branch?: import('./branch-fixtures').BranchScenario;
  /** Collision Alert: the alerts and the switch the mocked `collision_*` commands answer (see collision-fixtures.ts). */
  collision?: import('./collision-fixtures').CollisionScenario;
  /** Night Shift: what the state, plans and checks the mocked `night_*` commands answer (see night-fixtures.ts). */
  night?: import('./night-fixtures').NightScenario;
  /** Routines and Chains: what the mocked `routines_*` commands answer (see routines-fixtures.ts). */
  routines?: import('./routines-fixtures').RoutinesScenario;
  /** The "Used" strip: what the mocked `usage_snapshot` answers (absent: no signed-in agent, so no strip). */
  usage?: import('../lib/usage').UsageSnapshot;
  /** Package check: the packages the mocked approval carries and what the mocked `package_check_*` commands answer. */
  packageCheck?: import('./package-check-fixtures').PackageCheckScenario;
  /** Settings > Phone > "Phone and remote activity": the lines the mocked `phone_activity_list` answers (absent: none). */
  phoneActivity?: { at: number; node: string; name: string; dir: 'in' | 'out'; kind: string }[];
  /** Leaving my desk: the state the mocked `get_desk_away` starts with (absent: one phone paired, the switch off). */
  desk?: import('../lib/desk-away-types').DeskAway;
  /** Review Desk: what the mocked `review_desk_*` commands answer (see review-desk-fixtures.ts). */
  reviewDesk?: import('./review-desk-fixtures').ReviewDeskScenario;
  /** Closed chats: the chats the mocked `acp_closed_list` starts with (see closed-chats-fixtures.ts). Absent = none, so the sidebar has no Closed chats row. */
  closedChats?: import('./closed-chats-fixtures').ClosedChatsScenario;
  /** Bring my chats: how the mocked `chat_import_*` commands behave (see bring-chats-fixtures.ts). Absent = they are not mocked. */
  bringChats?: import('./bring-chats-fixtures').BringChatsScenario;
  /** Linux Inside: what the mocked `wsl_*` commands answer (Settings > Agents > Run agents in Linux). Absent = the block stays hidden. */
  wsl?: import('./wsl-fixtures').WslScenario;
  /** Over SSH: the saved machines and what a check answers (`ssh_*` commands). */
  ssh?: import('./ssh-fixtures').SshScenario;
  /** What broke the tests?: what the mocked `wb_*` commands answer (see what-broke-it-fixtures.ts). */
  whatBroke?: import('./what-broke-it-fixtures').WhatBrokeItScenario;
  /** What broke it: the result card. What the mocked `wb_*` result commands answer (see what-broke-it-result-fixtures.ts). */
  whatBrokeItResult?: import('./what-broke-it-result-fixtures').WhatBrokeItResultScenario;
  /** Chat first: "Show terminals" is off and Claude and Codex can chat (Aider and the rest cannot). Absent: terminals are shown, as before. */
  chatFirst?: boolean;
  /** Share an agent (Labs `lend_enabled`): the state the mocked `lend_*` commands start from. Absent = the switch is off and nothing shows. */
  /** The "Mark up pages" Labs switch is on. */
  markup?: boolean;
  lend?: import('./lend-fixtures').LendScenario;
  /** Project guide (Labs `project_guide_enabled`): a finished guide, and what the video tour card shows. */
  guide?: import('./guide-fixtures').GuideScenario;
  /** A chat of THIS PC over ACP (same transcript and settings as a far chat), selected with `select`: the local side of the far-chat comparison. */
  localAcpChat?: import('./local-acp-chat-mock').LocalAcpChatScenario;
  /** Devices (Labs `devices_enabled`): the state the mocked `devices_*` commands start from. Absent = the switch is off and nothing shows. */
  devices?: import('./devices-fixtures').DevicesScenario;
  /** Connect > My phone: `none` = no phone is added yet (the giant code shows); `basic` = one phone that can watch, answer and send messages. Absent: one phone with full control. */
  phones?: 'none' | 'basic';
  /** Connect > My PCs from the account (Labs `account_enabled`): signed in, with these other PCs. Absent = no account on the page. */
  account?: import('./account-pcs-fixtures').AccountScenario;
  /** Settings > Labs > Team: overrides on top of the example config (on a team as admin) the mocked `team_config_get` returns. */
  teamConfig?: Partial<import('../lib/team').TeamConfigView>;
  /** Team: a verified own domain, as `team_my_domain` answers it. Absent = none. */
  myDomain?: { address: string; host: string };
  /** Potato Worker: what the mocked invite and worker commands answer (one-time invite link, what the Worker lists). */
  worker?: { inviteLink?: boolean; features?: string[]; inviteNote?: string };
  /** Set up agents > Install: what the mocked `agents_install_*` commands answer. */
  doctorInstall?: {
    /** The plan for the missing agent: winget (one step), prereq (Node.js first), script (vendor script), blocked (no winget). */
    plan: 'winget' | 'prereq' | 'script' | 'blocked';
    /** What the install window reports once Run was pressed. */
    after?: 'running' | 'done_ok' | 'cancelled' | 'restart';
  };
  /** Settings > Phone > Public address: `stable` answers with a linked Stable link, `stable-failed` with a refused secret. */
  tunnel?: 'quick' | 'quick-error' | 'stable' | 'stable-failed';
  /** Runs once after the first paint (and after the panes loaded); click things, press keys. */
  after?: (api: HarnessDom) => void | Promise<void>;
}

export interface HarnessDom {
  sleep: (ms: number) => Promise<void>;
  /** Wait until a selector matches (default 4s). */
  waitFor: (selector: string, timeoutMs?: number) => Promise<Element | null>;
  click: (selector: string) => Promise<boolean>;
  /** Click the first element matching `selector` whose text contains `text`. */
  clickText: (selector: string, text: string) => Promise<boolean>;
  key: (key: string, mods?: { ctrl?: boolean; shift?: boolean }) => void;
}
