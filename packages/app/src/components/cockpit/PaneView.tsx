import { errorSentence } from '../../lib/sayError';
import { riskText } from '../../lib/riskWords';
import { lazy, Suspense, useCallback, useMemo, useContext, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { PaneMoreMenu, type MoreAction } from './PaneMoreMenu';
import { bellMenuActions } from './bell-menu';
import { useBellLevel } from '../../lib/notify-store';
import { useHeadFold } from './usePaneHeadFold';
import { rememberSelectedTab } from './session-memory';
import type { CockpitApi } from '../../hooks/useCockpit';
import { confirmCloseEnabled, needsCloseConfirm } from '../../lib/close-policy';
import { hasUnsentWork } from '../../lib/composerDraft';
import { isFarKey } from '../../lib/host/placeKey';
import { projectOfCwd } from '../../lib/ship-model';
import { cockpitApi, type PaneRunInfo, type PaneTranscript, type TurnSummary } from '../../lib/cockpit-api';
import { projectLabel, projectWithCopy, realFolderPath } from './shell-labels';
import { useLoopGuard } from '../../lib/loop-guard';
import { activityText } from '../../lib/pane-activity';
import '../../styles/pane-activity.css';
import '../../styles/live-preview.css';
import '../../styles/pane-chrome.css';
import '../../styles/cockpit-helpers.css';
import { TerminalViewport } from '../TerminalViewport';
import { AgentLogo } from '../common/AgentLogo';
import { DotSpinner } from './DotSpinner';
import { mainPreview, previewLabel } from '../../lib/pane-preview';
import { openPreviewInBrowserOn, openPreviewOn, useHostPreviews } from '../../lib/host/previews';
import { pointApi } from '../../lib/point-api';
import { dockItems, headerStateLine, dockLabel } from './pane-chrome';
import { twoTypesWording, useT } from '../../i18n';
import { useStandbyHelpers } from '../../lib/standbyHelpers';
import { readyMinionCount } from './standby-rows';
import { IconFolder, IconGlobe, IconRail } from './Icons';
import { subscribePaneActions, type PaneAction } from '../../lib/pane-actions';
import { SessionRail } from './rail/SessionRail';
import { useRailLayout } from './rail/useRailLayout';
import { usePaneTourActions } from './usePaneTourActions';
import { commandOwners, helperRows } from './rail/helperRows';
import { chatHelpers } from '../../lib/chat-helpers';
import { crewMembers } from '../../lib/crew-chip';
import { CrewChip } from '../chat/CrewChip';
import { DockedCards } from './DockedCards';
import { useSettledStatus } from '../../hooks/useSettledStatus';
import { HelperQuestions, helperQuestionIds } from './HelperQuestions';
import { StallNotice } from './StallNotice';
import { useStall } from '../../lib/stalls';
import { formatElapsed, spinnerStatus, stateText, turnStoppedNow } from './model';
import { acpStatusWords } from './acp-pane';
import { ChatCopyBar } from './ChatCopyBar';
import { CheckCard } from './CheckCard';
import { useCheckIt } from './useCheckIt';
import { fixRequest, openBrowserWindow } from '../../lib/browser-check';
import { sendPaneMessage } from '../../lib/paneOutbox';
import { useChatCopy } from '../../lib/chatCopy';
import { NoTurnsYet, ReceiptTab } from './ReceiptTab';
import { TurnFiles } from './turnfiles/TurnFiles';
import { useRemotePane } from '../../lib/remotePanes';
import { useHost } from '../../lib/host/context';
import { RemoteFileView } from './RemoteFileView';
import { Changes } from './Changes';
import { usePaneWorktree } from './usePaneWorktree';
import { SecondOpinion } from './SecondOpinion';
import { History } from './History';
import { panesSharingFolder } from './history-model';
import { RenameTitle } from './RenameTitle';
import { useLastTurn } from './away-context';
import { SegTabs, type SegOption } from './SegTabs';
import { Sheet } from './Sheet';
import { paneHeading } from './titles';
import { helperOfLabel, isMinionPane, startedByLabel } from '../../lib/pane-helpers';
import { askHandOver } from '../../lib/task-handover';
import { isCompanionPaneId } from './companion/model';
import { openMinionView, openWorkflowPane, openWorkflowPaneOnce } from '../../lib/task-view';
import { useWorkflowModel, workflowMark } from '../../lib/workflow-model';
import { useNeedsYou } from '../../hooks/useNeedsYou';
import { needsYouPaneIds } from '../../lib/attention';
import { modeAskPanes } from '../../lib/questions';
import { WorkflowCard } from '../crews/WorkflowCard';
import { placeLabel, placeTooltip } from '../../lib/wsl-place';
import { isProseStream, transcriptSpeaker } from '../../lib/transcript-labels';
import { UntestedChip } from './UntestedChip';
import { AcpChatDock } from '../chat/AcpChatDock';
import { acpBadge, ACP_LANE, isTerminalChatLane, quietStrip, runStrip, acpChatApi, terminalChatCapable, terminalChatBadge, type AcpChatApi } from '../../lib/acpChat';
import { useAcpLanes } from '../../hooks/useAcpLanes';
import { useShowTerminals } from '../../lib/showTerminals';
import { AcpConfigChips } from '../chat/AcpConfigChips';
import { ForceYesChip } from '../chat/ForceYesChip';
import { HandedToTerminal, handedBlock } from '../chat/HandedToTerminal';
import { HandOverSheet } from '../chat/HandOverSheet';
import { useChatMove } from '../chat/ChatMove';
import { useAcpChatState } from '../../hooks/useAcpChatState';
import { useAcpStop } from '../../hooks/useAcpStop';
import { useHandOver } from '../../hooks/useHandOver';
import type { HandoffControl } from '../../hooks/useHandoff';
import { handoffLabel } from '../../lib/handoff';
import { useTerminalConversation } from '../../hooks/useTerminalConversation';
import '../../styles/cockpit-acp.css';
import { BudgetChip } from './BudgetChip';
import { BorrowedChip } from '../lend/Borrowed';
import { LentChip, lentGrantOf } from '../lend/LentChip';
import { useLend } from '../lend/useLend';
import { lentPaneOf } from '../lend/LentChip';
import { activeLendTo } from '../../lib/lend';
import { startOnLend } from '../../lib/startOnLend';
import { pushComposerInsert } from '../../lib/composer-insert';
import { MissionProgress } from './mission/MissionProgress';
import { missionOfPane, useMissions } from '../../lib/missions';
import { agentLabel, useAgentRegistry } from '../../lib/agentRegistry';
import { SaveCrewSheet } from './crews/SaveCrewSheet';
import { crewOf } from '../../lib/crew-members';
import { useWorkflowsEnabled } from '../../lib/workflow-live';

// The crew canvas (its Live tab) loads only when a workflow's chat opens it.
const CrewCanvas = lazy(() => import('../crews/CrewCanvas').then((m) => ({ default: m.CrewCanvas })));
import { SessionChatPanel, type ScreenAsk } from '../chat/SessionChatPanel';
import { useChatJump } from '../../lib/chatJump';
import { clearChatTabRequest, useChatTabRequest } from '../../lib/chatTab';
import { composerBlock } from '../../lib/paneOutbox';
import { onComposerInsert } from '../../lib/composer-insert';
import { LiveChip } from './live/LiveChip';
import { FileTab } from '../files/FileTab';
import { closeFileOnEsc } from '../files/FileDock';
import { closeDockPane, useTaskView } from '../../lib/task-view';
import { ArtifactTab } from '../artifacts/ArtifactTab';
import { ArtifactSide } from '../artifacts/ArtifactSide';
import { setActiveArtifactPane } from '../../lib/artifact-side';
import { artifactIdOfPath } from '../../lib/artifact-tabs';
import { isGuidePath, openGuideTab } from '../../lib/guide-tabs';
import { GuideTab } from '../guide/GuideTab';
import { useArtifactSync } from '../../lib/artifact-sync';
import { FileTabsBar } from '../files/FileTabsBar';
import { ChatOutNote } from './ChatOutNote';
import { openChatInWindow, useChatInWindow } from '../../lib/tab-windows';
import { clearContentSearchRequest, usePendingContentSearch } from '../../lib/files-search-request';
import { clearFileFocus, fileTabId, openFileTab, pathOfTab, usePaneFiles } from '../../lib/file-tabs';
import { LiveStatusContext } from './live/useLiveRoom';

type Tab = 'mission' | 'terminal' | 'chat' | 'changes' | 'transcript' | 'receipt' | 'history' | `file:${string}`;

/** The tab each pane was last on, kept for this app run only (not on disk). A remount opens the same view. */
const rememberedTabs = new Map<string, Tab>();

const TABS: readonly string[] = ['mission', 'terminal', 'chat', 'changes', 'transcript', 'receipt', 'history'];

/** The tab a pane was last on this run, if any. */
export function rememberedTabOf(paneId: string): string | undefined {
  return rememberedTabs.get(paneId);
}

/** Starts a pane on a tab from the last run (session-memory.ts). Unknown names and panes already on a tab are left alone. */
export function seedRememberedTab(paneId: string, tab: string | undefined): void {
  if (tab && TABS.includes(tab) && !rememberedTabs.has(paneId)) rememberedTabs.set(paneId, tab as Tab);
}

/** Forgets every remembered tab (tests start each case on the default view). */
export function forgetRememberedTabs(): void {
  rememberedTabs.clear();
}

/** Run info + transcript for the Transcript and Receipt tabs. `null` = the pane has no run. */
export function useRunData(paneId: string, active: boolean, status: string) {
  const [info, setInfo] = useState<PaneRunInfo | null | undefined>(undefined);
  const [transcript, setTranscript] = useState<PaneTranscript | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    setInfo(undefined);
    setTranscript(undefined);
    setError(null);
  }, [paneId]);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    Promise.all([cockpitApi.paneRunInfo(paneId), cockpitApi.paneTranscript(paneId)])
      .then(([i, t]) => {
        if (cancelled) return;
        setInfo(i);
        setTranscript(t);
        setError(null);
      })
      .catch((err) => !cancelled && setError(errorSentence(err)));
    return () => {
      cancelled = true;
    };
  }, [paneId, active, status, nonce]);

  // The tab has no Refresh button: it looks again when the window gets focus back.
  useEffect(() => {
    if (!active) return;
    const onFocus = () => setNonce((n) => n + 1);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [active]);

  // The pane reads idle a moment before its run settles (the turn end is confirmed after the screen
  // goes quiet), and the pane's status does not change again then: a fetch made at "idle" kept
  // showing "Result: Still working" for a finished turn (live r13, tour chapter 05). While the run is
  // still unsettled, look again.
  const unsettled = !!info && UNSETTLED_RUN.has(info.status);
  useEffect(() => {
    if (!active || !unsettled) return;
    const timer = setTimeout(() => setNonce((n) => n + 1), RUN_SETTLE_POLL_MS);
    return () => clearTimeout(timer);
  }, [active, unsettled, info]);

  return { info, transcript, error, refresh: () => setNonce((n) => n + 1) };
}

/** Run statuses that change without the pane's status changing. */
const UNSETTLED_RUN = new Set(['queued', 'starting', 'running', 'cancelling']);
/** How often an open Transcript or Receipt tab looks again while its run is unsettled. */
export const RUN_SETTLE_POLL_MS = 1500;

function Empty({ title, body }: { title: string; body: string }) {
  return (
    <div className="ck-empty">
      <h2 className="ck-section">{title}</h2>
      <p className="ck-sub">{body}</p>
    </div>
  );
}

export function PaneView({
  c,
  paneId,
  onWhatBroke,
  onSeeDay,
  acp: givenAcp,
  handoff,
  inWindow = false,
}: {
  c: CockpitApi;
  paneId: string;
  /** This view is the pane's own window ("Open in a new window"): it cannot be pulled out again. */
  inWindow?: boolean;
  /** The chat-session calls (state, settings, hand-over). Replaceable in tests. */
  acp?: AcpChatApi;
  /** Opens "What broke the tests?" for this pane (History tab). Absent: no button. */
  onWhatBroke?: (paneId: string) => void;
  /** Opens the Today page from the History tab (Labs). Absent: no link. */
  onSeeDay?: () => void;
  /** "Hand off": the cockpit's shared handoff starter (the one "Handoff from here" uses). Absent: no button. */
  handoff?: HandoffControl;
}) {
  const t = useT();
  // The chat-session calls go to the PC this screen shows: this one, or another through the PC link (`HostProvider`).
  const host = useHost();
  const hostPreviews = useHostPreviews();
  const ownAcp = useMemo(() => acpChatApi(host), [host]);
  const acp = givenAcp ?? ownAcp;
  // A control whose command the place cannot answer yet is drawn as it always is, disabled, with the place's one plain reason.
  const notYet = host.notYet ?? null;
  const handoffOff = host.can?.('handoff_quick_prepare') === false ? notYet : null;
  const terminalOff = host.can?.('acp_open_in_terminal') === false ? notYet : null;
  const { view: standbyView } = useStandbyHelpers();
  // The front of a running workflow (Labs "Workflows"): its crew chip also opens the live view of the crew.
  const workflowsOn = useWorkflowsEnabled();
  // The chats that need the person (questions, permission prompts, stalls): the one set the chip, the card, the pane and the sidebar row count by.
  const needsIds = needsYouPaneIds(useNeedsYou(c));
  // Read fresh each render (the mark is written when the chat starts, which can be after this screen opened).
  const liveSlug = workflowMark(paneId, workflowsOn)?.slug ?? null;
  const [liveOpen, setLiveOpen] = useState(false);
  // Its live view lives in this chat's details column (or, when that is hidden, in a card at the top of the chat).
  const wf = useWorkflowModel(
    paneId,
    c.registry.paneList,
    workflowsOn,
    (p) => c.names.get(p.info.id) ?? p.info.agent_type,
    needsIds,
  );
  const wfActive = !!wf && wf.helpers.length > 0;
  // The first time an agent starts, the pane opens by itself (once; closing it keeps it closed).
  useEffect(() => {
    if (wfActive) openWorkflowPaneOnce(paneId);
  }, [wfActive, paneId]);
  const pane = c.registry.panes.get(paneId);
  const [tabPicked, setTabRaw] = useState<Tab>(() => rememberedTabs.get(paneId) ?? 'terminal');
  // A chat session over ACP has no terminal behind it: its Chat view is the pane, so it never shows a Terminal view.
  const isAcp = pane?.info.lane === ACP_LANE;
  const home: Tab = isAcp ? 'chat' : 'terminal';
  const tab: Tab = isAcp && tabPicked === 'terminal' ? 'chat' : tabPicked;
  // Every choice the person makes is remembered for this pane. Automatic fallbacks use setTabRaw, so they do not overwrite it.
  const setTab = useCallback(
    (t: Tab) => {
      rememberedTabs.set(paneId, t);
      rememberSelectedTab(paneId, t);
      setTabRaw(t);
    },
    [paneId],
  );
  const [confirm, setConfirm] = useState<false | 'running' | 'draft'>(false);
  const [renaming, setRenaming] = useState(false);
  const [reflowKey, setReflowKey] = useState(0);
  const getSelectionRef = useRef<(() => string) | null>(null);
  // A chat session reads its run too (the result strip under the conversation); a terminal pane only for the tabs that show it.
  const run = useRunData(paneId, isAcp || (tab !== 'terminal' && tab !== 'chat'), pane?.status ?? '');
  // The cockpit window shares its turn summaries; a pane's own window has none, so a chat session asks for its own.
  const sharedTurn = useLastTurn(paneId);
  const [ownTurn, setOwnTurn] = useState<TurnSummary | undefined>(undefined);
  useEffect(() => {
    if (!isAcp || sharedTurn) return;
    let cancelled = false;
    cockpitApi
      .turnSummaries(paneId)
      .then((t) => !cancelled && setOwnTurn(Array.isArray(t) ? t[t.length - 1] : undefined))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [isAcp, sharedTurn, paneId, pane?.status]);
  const lastTurn = sharedTurn ?? ownTurn;
  // Pages the agent dropped into .potato/artifacts/ get a card once the chat settles.
  useArtifactSync(paneId, isAcp, pane?.status ?? '');
  // The right panel's Outputs rows call `openArtifactBeside(id)` without a pane: it opens beside this chat.
  useEffect(() => {
    setActiveArtifactPane(paneId);
    return () => setActiveArtifactPane(null);
  }, [paneId]);
  const worktree = usePaneWorktree(paneId, pane?.status ?? '');
  // A chat on another computer (SSH): its folder is not on this PC, so no file, change or branch view is built from it.
  const remote = useRemotePane(paneId);
  const { signals } = useLoopGuard();
  const rail = useRailLayout();
  usePaneTourActions(paneId, rail);
  const chatOut = useChatInWindow(paneId) && !inWindow;
  // The palette's "Search in files" needs the right panel: open it (the Files card does the rest).
  const askedSearch = usePendingContentSearch();
  useEffect(() => {
    if (askedSearch?.paneId !== paneId) return;
    if (!rail.fits) clearContentSearchRequest(askedSearch); // no room for the right panel: the request would only wait
    else if (!rail.open) rail.toggle();
  }, [askedSearch, paneId, rail]);
  // The header folds its lowest-priority actions into the ⋯ menu when the pane is narrow (see usePaneHeadFold).
  const headRef = useRef<HTMLElement>(null);
  const [chatSlot, setChatSlot] = useState<HTMLElement | null>(null);
  const fold = useHeadFold(headRef, `${tab}|${pane?.status}|${pane?.info.title}|${rail.fits}|${rail.open}|${paneId}`);
  const [dockIx, setDockIx] = useState(0);
  const [details, setDetails] = useState(false);
  // "Save this team" (crews): the sheet that turns this pane and its helpers into a saved crew.
  const [saveTeam, setSaveTeam] = useState(false);
  // A pane one of a mission's agents works in gets a Mission tab: the mission's Progress.
  const missions = useMissions();
  const mission = missionOfPane(missions.missions, paneId);
  // The Chat tab reads an agent's session file, or its screen when it writes none, so a plain shell gets none (the rule TerminalPane uses).
  const listing = useAgentRegistry();
  // The Live Room status the cockpit shares; the chip shows only for a pane that is in the room.
  const liveStatus = useContext(LiveStatusContext);
  const agentType = pane?.info.agent_type ?? '';
  // A Chat (terminal) pane is a normal terminal pane: it opens on its Chat tab, and the Terminal tab stays one click away.
  const isTerminalChat = isTerminalChatLane(pane?.info.lane);
  const chatAllowed = isAcp || listing.agents.find((a) => a.id === agentType)?.kind !== 'shell';
  // A chat session: its state (settings, commands, "open in a terminal"). An ordinary pane may hold a chat conversation
  // that was handed to it: then it can hand it back.
  const acpState = useAcpChatState(paneId, isAcp, acp);
  const acpStop = useAcpStop(paneId, !!acpState?.turnInFlight, acp);
  // "Move to…": this chat to another device (its lock, its note, its sheet).
  const move = useChatMove(paneId, {
    agentType,
    agentLabel: agentLabel(listing, agentType),
    running: isAcp ? !!acpState?.turnInFlight : pane?.info.status === 'running' || pane?.info.status === 'waiting_input',
    isChat: isAcp,
  });
  // A Chat (terminal) pane whose agent has a prompt parser answers its questions from the chat (AnswerableQuestionCard).
  const laneView = useAcpLanes(isTerminalChat, acp);
  const answersPrompts = isTerminalChat && terminalChatCapable(laneView).some((a) => a.id === agentType && a.can_answer_prompts);
  const heldConversation = useTerminalConversation(paneId, !!pane && !isAcp, acp);
  const handOver = useHandOver({ api: acp, select: c.select, notify: c.notify, resetOn: paneId });
  const inTerminal = isAcp ? (acpState?.inTerminal ?? null) : null;
  // The chat is a saved conversation unless the backend says it is not (an older backend says nothing: then it is).
  // "Open in terminal": a button while terminals are shown, else an entry in the … menu (some things only the agent's terminal can do).
  const showTerminals = useShowTerminals();
  const canHandOver = isAcp && !!acpState && !inTerminal && acpState.conversation !== null;
  // "Work on a copy": the chat sits in a copy of its project; Keep the changes / Throw away the copy are its two ways out.
  // While the chat's PC is away its state is not read: the last-known copy kind stays (never a made-up "Off").
  const lastCopy = useRef<{ id: string; kind: 'git' | 'plain' | null } | null>(null);
  if (acpState) lastCopy.current = { id: paneId, kind: acpState.copy?.kind ?? null };
  const copyKind = isAcp ? (acpState ? (acpState.copy?.kind ?? null) : lastCopy.current?.id === paneId ? lastCopy.current.kind : null) : null;
  const chatCopy = useChatCopy(paneId, copyKind !== null, pane?.status ?? '');
  // "Check it": the agent browser looks at this pane's dev server page (Labs). Its card sits in the Chat tab.
  const check = useCheckIt(paneId, mainPreview(c.previews, paneId)?.url ?? null, t('check.failed'));
  const [copyClose, setCopyClose] = useState(false);

  useEffect(() => {
    setTabRaw(rememberedTabs.get(paneId) ?? 'terminal');
    setConfirm(false);
    setRenaming(false);
    setDetails(false);
    setSaveTeam(false);
    setDockIx(0);
  }, [paneId]);

  // A chat session opens on its Chat tab (it has no terminal to show). A Chat (terminal) pane opens there too.
  useEffect(() => {
    if ((isAcp || isTerminalChat) && !rememberedTabs.has(paneId)) setTabRaw('chat');
  }, [paneId, isAcp, isTerminalChat]);

  // A search result opens this pane's Chat (the chat itself scrolls to the message).
  const jump = useChatJump(paneId);
  useEffect(() => {
    if (jump && chatAllowed) setTab('chat');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump?.nonce, paneId]);

  // Point and Fix put a message into this pane's Chat box (Edit in Chat): the Chat tab opens to show it.
  useEffect(
    () =>
      pointApi.onDraft((id) => {
        if (id === paneId && chatAllowed) setTab('chat');
      }),
    [paneId, chatAllowed],
  );

  // An old chat continued in this new pane asks for the Chat tab (lib/chatTab.ts).
  const chatTabAsk = useChatTabRequest(paneId);
  useEffect(() => {
    if (!chatTabAsk || !chatAllowed) return;
    setTab('chat');
    clearChatTabRequest(chatTabAsk);
  }, [chatTabAsk, chatAllowed]);

  // Files open beside the chat (lib/file-tabs.ts): opening one brings its tab to the front; closing the front one goes home.
  const openFiles = usePaneFiles(paneId);
  useEffect(() => {
    const ask = openFiles.focus;
    if (!ask) return;
    setTabRaw(fileTabId(ask.path));
    clearFileFocus(paneId, ask.nonce);
  }, [openFiles.focus, paneId]);
  // A file in the dock (a click in the right panel) sits beside the chat: a file tab in front steps back for it. Where the
  // window has no room for the right panel, and so for the dock, the file becomes a tab.
  const dockState = useTaskView(paneId);
  const dockFile = dockState?.panes.find((p) => p.kind === 'file');
  const dockPath = dockFile?.kind === 'file' ? dockFile.path : null;
  useEffect(() => {
    if (dockPath === null) return;
    if (!rail.fits) {
      openFileTab(paneId, dockPath);
      closeDockPane(paneId, 'file');
    } else setTabRaw((cur) => (pathOfTab(cur) === null ? cur : home));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new click or a change of room, not a change of tab
  }, [dockFile, rail.fits, paneId]);
  // One file is never in two places: bringing its tab to the front takes it out of the dock.
  useEffect(() => {
    if (dockPath !== null && pathOfTab(tab) === dockPath) closeDockPane(paneId, 'file');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a change of tab counts
  }, [tab]);
  useEffect(() => {
    const path = pathOfTab(tab);
    if (path !== null && !openFiles.files.includes(path) && !openFiles.focus) {
      const before = rememberedTabs.get(paneId);
      setTabRaw(before && pathOfTab(before) === null ? before : home);
    }
  }, [tab, openFiles, paneId, home]);
  // Text put into this pane's message box (Mention in chat, Tell the agent) opens the Chat tab to show it.
  useEffect(
    () =>
      onComposerInsert((id) => {
        if (id === paneId && chatAllowed) setTab('chat');
      }),
    [paneId, chatAllowed, setTab],
  );

  useEffect(() => {
    // A view that is no longer offered falls back to the Terminal for now; the remembered choice stays.
    if (tab === 'changes' && !worktree) setTabRaw(home);
    if (tab === 'mission' && !mission) setTabRaw(home);
    if (tab === 'chat' && !chatAllowed) setTabRaw('terminal');
  }, [tab, worktree, mission, chatAllowed, home]);

  const copySelection = useCallback(async () => {
    const text = tab === 'terminal' ? (getSelectionRef.current?.() ?? '') : (window.getSelection()?.toString() ?? '');
    if (!text) {
      c.notify(t('pane.nothingSelected'));
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      c.notify(t('pane.copied'));
    } catch {
      c.notify(t('pane.copyFailed'));
    }
  }, [c, tab, t]);

  // The pane's actions (Rename, Reflow, Copy selection, Details, Close) are asked for from the sidebar row's
  // right-click menu and the command palette (lib/pane-actions.ts); this view runs them for its own pane.
  const paneStatus = pane?.status ?? '';
  const runPaneAction = (action: PaneAction) => {
    if (action === 'rename') setRenaming(true);
    else if (action === 'reflow') {
      if (isAcp) return;
      setTab('terminal');
      setReflowKey((k) => k + 1);
    } else if (action === 'copy') void copySelection();
    else if (action === 'details') setDetails(true);
    else if (action === 'guide') openGuideTab(paneId);
    else if (action === 'close') {
      // A copy with changes: ask what to do with it first (keep, throw away, or decide later).
      if (copyKind !== null && (chatCopy.summary?.files ?? 0) > 0) {
        setCopyClose(true);
        return;
      }
      void confirmCloseEnabled().then((on) => {
        // A chat on another PC also asks when a message is written but not sent: that text is lost with the close.
        if (needsCloseConfirm(paneStatus, on)) setConfirm('running');
        else if (on && isFarKey(paneId) && hasUnsentWork(paneId)) setConfirm('draft');
        else void c.closePane(paneId);
      });
    }
  };
  const runPaneActionRef = useRef(runPaneAction);
  runPaneActionRef.current = runPaneAction;
  useEffect(() => subscribePaneActions(paneId, (action) => runPaneActionRef.current(action)), [paneId]);

  // The agent's bell (how much it may interrupt). Hooks must run on every render, before the "opening" return below,
  // or a pane that shows up a moment later crashes its window (React #310). A helper keeps its own, quieter bell.
  const bellIsHelper =
    !!pane && !!helperOfLabel(c.registry.paneList, paneId, (p) => paneHeading(p.info, c.names.get(p.info.id) ?? p.info.agent_type).primary);
  const bellAgent = pane?.info.agent_type ?? '';
  const [bell, setBell] = useBellLevel(bellIsHelper ? `helper:${bellAgent}` : bellAgent, bellIsHelper);
  // A helper with no progress for a few minutes (hook order: before the early return).
  const stalledMin = useStall(paneId);
  const shownStatus = useSettledStatus(pane?.status) ?? '';
  // A pane of another PC that runs on a lend of my own sign-in (Use my own agents): its chip says so instead of the far PC's account label.
  const lend = useLend();
  // What the review under the Receipt lists, so the one-line summary above it says the same.
  const [reviewFiles, setReviewFiles] = useState<number | null>(null);

  if (!pane) {
    return (
      <div className="ck-spawn">
        <h1 className="ck-title">{t('pane.opening')}</h1>
        <p className="ck-sub">{t('pane.openingBody')}</p>
      </div>
    );
  }

  const { info } = pane;
  const since = c.statusSince.get(paneId);
  const prompt = c.prompts[paneId];
  const name = c.names.get(paneId) ?? info.agent_type;
  // What the close question may promise: only a saved chat can be opened again; a copy's folder may go with the close.
  const project = projectOfCwd(info.cwd)?.name;
  const closeBody =
    !isAcp || !acpState || acpState.conversation === null
      ? t('pane.closeBody', { name })
      : copyKind !== null
        ? t('pane.closeBodyCopy', { name })
        : isFarKey(paneId) || !project
          ? t('pane.closeBodyReopenFar', { name })
          : t('pane.closeBodyReopen', { name, project });
  // A far chat that ended "Probably signed out" while this PC lends that PC the agent: "Switch to the borrowed sign-in" starts it again on the lend.
  const lendAgent = (acpState?.agent || info.agent_type).toLowerCase();
  const farLendNode = /^dev:([^:]+):/.exec(paneId)?.[1];
  const borrowedBy = isAcp && farLendNode && !lentPaneOf(lend, paneId) ? activeLendTo(lend.state?.grants ?? [], lend.now, farLendNode, lendAgent) : undefined;
  const onUseLend = borrowedBy
    ? async (kept: string): Promise<string | null> => {
        try {
          const id = await startOnLend({ start: acp.start, agent: lendAgent, info: c.registry.panes.get(paneId)?.info, pcName: borrowedBy.peer_device_name });
          c.select(id);
          if (kept.trim()) pushComposerInsert(id, kept);
        } catch (e) {
          return errorSentence(e);
        }
        return null;
      }
    : undefined;
  const heading = paneHeading(info, name);
  const projectLine = [heading.secondary, projectWithCopy(info.cwd)].filter(Boolean).join(' · ');
  // The narrow header's one compact chip: everything the wide chips say (project, account, device), as its tooltip.
  const where = [projectLine, info.account_label && !lentGrantOf(lend, paneId) ? info.account_label : '', placeTooltip(info.place) || placeLabel(info.place) || ''].filter(Boolean).join('\n');
  // A pane an agent started through Potato Workspace: names its parent and opens it.
  const startedBy = startedByLabel(info);
  const helperOf = helperOfLabel(c.registry.paneList, paneId, (p) => paneHeading(p.info, c.names.get(p.info.id) ?? p.info.agent_type).primary);
  // A spin-off whose agent closed keeps the line, marked closed (the person owns it, so it lives on at the top level).
  const spunOffClosed = info.started_as === 'spin_off' && !!info.parent_pane_id && !helperOf ? (info.origin?.host?.trim() ? t('state.spunOffClosed', { name: info.origin.host.trim() }) : t('state.spunOffClosedAnon')) : null;
  const waiting = pane.status === 'waiting_input';
  const elapsed = waiting && since ? formatElapsed(c.now - since) : null;
  // A far chat that ended while its PC was off is "Ended" in grey, never a red "Stopped".
  const farEnded = host.ended === true;
  const turnStopped = turnStoppedNow(shownStatus, lastTurn) || (isAcp && shownStatus === 'idle' && acpState?.lastTurn === 'interrupted');
  // Another agent asks to loosen this chat: its turn may be done, but it waits on the person.
  const modeAsked = modeAskPanes(c.asked?.questions ?? []).has(paneId);
  const stateLine = farEnded
    ? t('r21fn.ended.word')
    : modeAsked
    ? t('state.waitingForYou')
    : isAcp
    ? waiting && elapsed
      ? `${acpStatusWords(shownStatus)} · ${elapsed}`
      : acpStatusWords(shownStatus, turnStopped, acpState?.lastTurn === 'failed')
    : waiting && elapsed
      ? t('pane.needsYouElapsed', { elapsed })
      : stateText(shownStatus);
  const headLine = farEnded || modeAsked ? stateLine : headerStateLine({
    waiting,
    headline: prompt?.risk?.headline,
    elapsed,
    // A chat's header and its side panel say the same word: an idle chat is "Done" in both (the backend's bare "Idle" phrase is for terminals).
    doing: isAcp && shownStatus === 'idle' ? null : activityText(shownStatus, c.activities?.[paneId]),
    fallback: stateLine,
  });
  const preview = mainPreview(c.previews, paneId) ?? mainPreview(hostPreviews, paneId);

  // What waits on the person, one card at a time inside the Terminal tab; the tab strip never moves.
  const asking = waiting && !!prompt && prompt.choices.length > 0;
  const dock = dockItems(asking, !!signals[paneId]);
  const dockNow = dock.length > 0 ? dock[dockIx % dock.length] : null;
  const dockHeadline = asking ? riskText(prompt?.risk?.headline ?? t('pane.question')) : t('pane.looksStuck');
  const cycleDock = () => setDockIx((i) => i + 1);
  // A pane that waits with no card to answer on (a login or setup screen, a question no profile knows): Chat shows
  // "Agent is asking" with what the terminal asks, so the person never has to open the terminal.
  // The same card is the safety net for a pane that is only idle with a menu on its screen (see ScreenQuestionCard).
  const screenAsk: ScreenAsk = {
    waiting,
    idle: pane.status === 'idle',
    running: pane.status === 'running',
    // A chat session over ACP asks through its own cards (AcpChatDock): the screen has nothing to add.
    covered: asking || isAcp,
    fallbackText: prompt?.summary || riskText(prompt?.risk?.headline ?? ''),
    onOpenTerminal: () => setTab('terminal'),
    answerable: answersPrompts ? agentLabel(listing, agentType) : null,
  };
  // The Chat tab shows the same docked cards as the Terminal tab, under the conversation.
  // The questions of this pane's helpers (its direct helpers and, for the top pane, every helper under it) wait here too.
  const helperAsks = helperQuestionIds(c, paneId);
  // The helpers this pane's agent started: compact rows in its chat, in the turn they began in. A card waiting on the
  // person counts as "needs you" whatever the helper's status says.
  const askingPanes = needsIds;
  const startedHelpers = chatHelpers(c.registry.paneList, paneId, (p) => c.names.get(p.info.id) ?? p.info.agent_type, askingPanes);
  const crewList = crewMembers(c.registry.paneList, paneId, (p) => c.names.get(p.info.id) ?? p.info.agent_type, askingPanes);
  // A minion has no pane of its own on screen: its row opens the read-only view in the details column. Any other pane is selected.
  const openStarted = (id: string) => {
    const started = c.registry.paneList.find((p) => p.info.id === id);
    if (started && isMinionPane(started.info)) openMinionView(paneId, id);
    else c.select(id);
  };
  // The other agents a minion of this chat can be handed to ("Hand to ..."): the agents the person talks to, not minions or standbys.
  const handTargets = c.registry.paneList
    .filter((p) => p.info.id !== paneId && !isMinionPane(p.info) && !isCompanionPaneId(p.info.id) && !p.info.standby_seat)
    .map((p) => ({ id: p.info.id, name: c.names.get(p.info.id) ?? p.info.agent_type }));
  const chatDock =
    dockNow || helperAsks.length > 0 || isAcp || check.shown || stalledMin !== null ? (
      <>
        {stalledMin !== null && <StallNotice paneId={paneId} />}
        {inTerminal && (
          <HandedToTerminal
            terminalPaneId={inTerminal.paneId}
            busy={handOver.busy}
            onBack={() => handOver.start('toChat', acpState?.conversation ?? paneId)}
            onGoToTerminal={(id) => c.select(id)}
          />
        )}
        {isAcp && <AcpChatDock c={c} paneId={paneId} paneName={name} api={acp} stopper={acpStop} />}
        {check.shown && (
          <CheckCard
            report={check.report}
            busy={check.busy}
            error={check.error}
            onAgain={check.run}
            onClose={check.close}
            onFix={(r) =>
              void sendPaneMessage(paneId, fixRequest(r, t('check.fixLead')))
                .then(() => c.notify(t('check.sent')))
                .catch((e: unknown) => c.notify(typeof e === 'string' ? e : t('check.failed')))
            }
          />
        )}
        {copyKind !== null && <ChatCopyBar kind={copyKind} summary={chatCopy.summary} busy={chatCopy.busy} onKeep={() => void chatCopy.keep(c.notify)} onThrowAway={() => chatCopy.discard(c.notify)} />}
        <HelperQuestions c={c} ids={helperAsks} />
        {dockNow && <DockedCards c={c} paneId={paneId} dock={dock} dockNow={dockNow} onMore={cycleDock} />}
      </>
    ) : null;

  // The ⋯ menu carries the bell's four levels (the hook runs above the early return).
  const bellActions = bellMenuActions(bell, setBell, t);

  // With a file in front, Ctrl+1 (Cmd+1) and Esc go back to the agent's own view (the pinned first tab does the same by click).
  // Esc leaves alone what has its own Esc: a text box, the editor, a menu or a card.
  const moreView = tab === 'transcript' || tab === 'receipt' || tab === 'history';
  const backToAgent = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    // Esc closes the dock's file first.
    if (dockPath !== null && rail.visible && !dockState?.collapsed && closeFileOnEsc(e, paneId)) return;
    if ((pathOfTab(tab) === null && !moreView) || e.defaultPrevented) return;
    if (e.key === '1' && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      setTab(home);
      return;
    }
    if (e.key !== 'Escape') return;
    const target = e.target as HTMLElement | null;
    if (target?.closest?.('input, textarea, select, [contenteditable="true"], [role="menu"], [role="dialog"], [role="listbox"]')) return;
    e.preventDefault();
    setTab(home);
  };

  const copyTotals = worktree?.summary ?? null;
  // What the narrow header moved out: the same buttons, one menu row each (lowest priority first).
  const moreActions: MoreAction[] = [];
  if (copyKind !== null) {
    moreActions.push({ id: 'copy-keep', label: t('chatCopy.keep'), disabled: chatCopy.busy || (chatCopy.summary?.files ?? 0) === 0, onSelect: () => void chatCopy.keep(c.notify) });
    moreActions.push({ id: 'copy-discard', label: t('chatCopy.throwAway'), disabled: chatCopy.busy, onSelect: () => chatCopy.discard(c.notify) });
  }
  if (chatAllowed && !inWindow && !chatOut) {
    moreActions.push({ id: 'chat-window', label: t('tabwin.openChat'), onSelect: () => void openChatInWindow(paneId, name).catch(() => c.notify(t('tabwin.failed'))) });
  }
  if (fold >= 1 && handoff && handoff.allowed(paneId)) {
    moreActions.push({
      id: 'handoff',
      label: handoff.mode === 'file' ? handoffLabel(handoff.mode) : t('pane.handOff'),
      title: handoffOff ?? (handoff.mode === 'file' ? t('pane.handoffFileTip') : t('pane.handoffAgentTip')),
      disabled: handoff.busy || handoffOff !== null,
      onSelect: () => handoff.start(paneId),
    });
  }
  if (fold >= 1 && preview) {
    moreActions.push({ id: 'preview-browser', label: t('pane.previewBrowserTip'), onSelect: () => void openPreviewInBrowserOn(host, paneId, preview).catch(() => c.notify(t('pane.previewFailed'))) });
  }
  // The header's globe is the last thing to leave the row: when even that does not fit, it wraps to a second line, so it goes into the menu.
  if (fold >= 3) {
    moreActions.push({ id: 'open-browser', label: t('check.openBrowser'), title: t('check.openBrowserTip'), onSelect: () => void openBrowserWindow().catch((err: unknown) => c.notify(typeof err === 'string' ? err : t('check.openBrowserFailed'))) });
  }
  if (fold >= 2 && preview) {
    moreActions.push({ id: 'preview', label: t('pane.preview'), onSelect: () => void openPreviewOn(host, paneId, preview.port).catch((e: unknown) => c.notify(typeof e === 'string' ? e : t('pane.previewFailed'))) });
  }
  if ((fold >= 2 || !showTerminals) && canHandOver) {
    moreActions.push({ id: 'open-in-terminal', label: t('pane.openInTerminal'), title: terminalOff ?? t('pane.openInTerminalTip'), disabled: handOver.busy || terminalOff !== null, onSelect: () => handOver.start('toTerminal', acpState?.conversation ?? paneId) });
  }
  if (fold >= 2 && heldConversation) {
    moreActions.push({ id: 'back-to-chat', label: t('pane.backToChat'), title: t('pane.backToChatTip'), disabled: handOver.busy, onSelect: () => handOver.start('toChat', heldConversation.conversation) });
  }

  // The view tabs in the header. One option alone is not a choice, so the control is not drawn (see the render below).
  const viewOptions: SegOption<Tab>[] = [
    ...(mission ? [{ id: 'mission' as const, label: t('pane.tabMission') }] : []),
    ...(isAcp ? [] : [{ id: 'terminal' as const, label: t('pane.tabTerminal') }]),
    ...(chatAllowed ? [{ id: 'chat' as const, label: t('pane.tabChat') }] : []),
    ...(worktree ? [{ id: 'changes' as const, label: t('pane.tabChanges'), badge: worktree.summary?.files_changed || undefined }] : []),
  ];

  return (
    <div className="ck-pane" data-pane-tile={paneId} onKeyDown={backToAgent}>
      <header className="ck-pane-head" ref={headRef} data-fold={fold}>
        <div className="ck-pane-id">
          <RenameTitle
            text={heading.primary}
            current={info.title ?? ''}
            editing={renaming}
            onEditingChange={setRenaming}
            onSave={(title) => void c.rename(paneId, title)}
          />
          <span className="ck-sub-inline ck-pane-project" data-testid="pane-project" title={realFolderPath(info.cwd) ?? projectLine}>
            {projectLine}
          </span>
          {info.account_label && !lentGrantOf(lend, paneId) && <span className="ck-sub-inline" data-testid="pane-account" title={info.account_label}>{info.account_label}</span>}
          {placeLabel(info.place) && (
            <span className="ck-sub-inline" data-testid="pane-place" title={placeTooltip(info.place)}>
              {placeLabel(info.place)}
            </span>
          )}
          {where && (
            <span className="ck-pane-where" data-testid="pane-where" role="img" aria-label={where} title={where}>
              <IconFolder />
            </span>
          )}
          {spunOffClosed && (
            <span className="ck-started-by" data-testid="pane-spun-off-closed">
              {spunOffClosed}
            </span>
          )}
          {startedBy && !spunOffClosed && (
            <span className="ck-started-by" data-testid="pane-started-by" title={startedBy.title}>
              {startedBy.text}
            </span>
          )}
          {helperOf && (
            <button type="button" className="ck-helper-of" onClick={() => c.select(helperOf.parentId)} title={t('pane.openParent')}>
              {helperOf.text}
            </button>
          )}
        </div>
        {viewOptions.length > 1 && (
          <SegTabs label={t('pane.viewLabel')} value={tab} onChange={setTab} options={viewOptions} />
        )}
        <span className="ck-head-gap" aria-hidden="true" />
        {tab === 'chat' && chatAllowed && <span className="ck-head-chat" ref={setChatSlot} data-testid="pane-head-chat" />}
        <UntestedChip agent={info.agent_type} />
        {isAcp && fold < 2 && (
          <span className="ck-chip-label ck-lane-chip" data-testid="pane-lane" title={t('pane.laneChatTip')}>
            {acpBadge()}
          </span>
        )}
        {isTerminalChat && fold < 2 && (
          <span className="ck-chip-label ck-lane-chip" data-testid="pane-lane" title={t('pane.laneTerminalChatTip')}>
            {terminalChatBadge()}
          </span>
        )}
        {canHandOver && showTerminals && fold < 2 && (
          <button
            type="button"
            className="ck-handover-btn"
            data-testid="open-in-terminal"
            disabled={handOver.busy || terminalOff !== null}
            title={terminalOff ?? t('pane.openInTerminalTip')}
            onClick={() => handOver.start('toTerminal', acpState?.conversation ?? paneId)}
          >
            {t('pane.openInTerminal')}
          </button>
        )}
        {heldConversation && fold < 2 && (
          <button
            type="button"
            className="ck-handover-btn"
            data-testid="back-to-chat"
            disabled={handOver.busy}
            title={t('pane.backToChatTip')}
            onClick={() => handOver.start('toChat', heldConversation.conversation)}
          >
            {t('pane.backToChat')}
          </button>
        )}
        <LiveChip paneId={paneId} status={liveStatus} />
        <BudgetChip paneId={paneId} refreshKey={pane.status} onNotify={c.notify} />
        <BorrowedChip paneId={paneId} />
        <LentChip paneId={paneId} lend={lend} />
        {chatAllowed && <ForceYesChip paneId={paneId} isAcp={isAcp} state={acpState} agent={info.agent_type} cwd={info.cwd} chatApi={acp} />}
        <div className="ck-pane-state" data-compact={fold >= 2 ? 'true' : undefined}>
          <DotSpinner status={farEnded ? 'idle' : spinnerStatus(modeAsked ? 'waiting_input' : shownStatus)} />
          <span className="ck-pane-doing" title={stateLine}>
            {headLine}
          </span>
        </div>
        {preview && fold < 2 && (
          <button
            type="button"
            className="ck-preview-chip"
            title={t('pane.previewTip', { url: preview.url.replace(/^https?:\/\//, '').replace(/\/$/, '') })}
            onClick={() =>
              void openPreviewOn(host, paneId, preview.port).catch((e: unknown) => c.notify(typeof e === 'string' ? e : t('pane.previewFailed')))
            }
          >
            <IconGlobe />
            <span>{t('pane.preview')}</span>
          </button>
        )}
        {preview && check.available && fold < 2 && (
          <button type="button" className="ck-preview-chip" data-testid="pane-check-it" disabled={check.busy} title={t('check.chipTip')} onClick={check.run}>
            <span>{t('check.chip')}</span>
          </button>
        )}
        {preview && fold < 1 && (
          <button
            type="button"
            className="ck-icon-btn"
            aria-label={t('pane.previewBrowserAria')}
            title={t('pane.previewBrowserTip')}
            onClick={() => void openPreviewInBrowserOn(host, paneId, preview).catch(() => c.notify(t('pane.previewFailed')))}
          >
            <IconGlobe />
          </button>
        )}
        {handoff && handoff.allowed(paneId) && fold < 1 && (
          <button
            type="button"
            className="ck-handover-btn"
            data-testid="pane-handoff"
            disabled={handoff.busy || handoffOff !== null}
            title={handoffOff ?? (handoff.mode === 'file' ? t('pane.handoffFileTip') : t('pane.handoffAgentTip'))}
            onClick={() => handoff.start(paneId)}
          >
            {handoff.busy ? t('pane.handingOff') : handoff.mode === 'file' ? handoffLabel(handoff.mode) : t('pane.handOff')}
          </button>
        )}
        {moreView && chatAllowed && (
          <button type="button" className="ck-handover-btn" data-testid="review-back-to-chat" onClick={() => setTab('chat')}>
            ← {t('pane.backToChat')}
          </button>
        )}
        <PaneMoreMenu<'chat' | 'transcript' | 'receipt' | 'history'>
          label={t('pane.more')}
          value={tab}
          onPick={setTab}
          actions={[...moreActions, ...bellActions]}
          items={[
            // The way back: one of these views replaces the chat (and its message box) and has no tab of its own.
            ...(moreView && chatAllowed ? [{ id: 'chat' as const, label: t('pane.tabChat') }] : []),
            { id: 'transcript', label: t('pane.moreTranscript') },
            { id: 'receipt', label: t('pane.moreReceipt') },
            { id: 'history', label: t('pane.moreHistory') },
          ]}
        />
        {fold < 3 && (
        <button
          type="button"
          className="ck-icon-btn"
          data-testid="open-browser"
          aria-label={t('check.openBrowser')}
          title={t('check.openBrowserTip')}
          onClick={(e) => {
            // The window opens over the app and the button keeps its pressed look after it closes (no mouse-leave arrives): let go of the focus.
            e.currentTarget.blur();
            void openBrowserWindow().catch((err: unknown) => c.notify(typeof err === 'string' ? err : t('check.openBrowserFailed')));
          }}
        >
          <IconGlobe />
        </button>
        )}
        {rail.fits && (
          <button
            type="button"
            className="ck-icon-btn"
            aria-label={rail.open ? t('pane.railHide') : t('pane.railShow')}
            aria-pressed={rail.open}
            title={rail.open ? t('pane.railHideTip') : t('pane.railShowTip')}
            onClick={rail.toggle}
          >
            <IconRail />
          </button>
        )}
      </header>

      <FileTabsBar
        paneId={paneId}
        files={openFiles.files}
        active={tab}
        onPick={(id) => setTabRaw(id)}
        agent={{ agentId: info.agent_type, name, active: pathOfTab(tab) === null, onPick: () => setTab(home) }}
      />

      {dockNow && tab !== 'terminal' && tab !== 'chat' && (
        <button type="button" className="ck-dock-bar" onClick={() => setTab('terminal')} aria-label={t('pane.dockBarAria', { headline: dockHeadline })}>
          <span className="ck-dock-bar-dot" aria-hidden="true" />
          <span className="ck-dock-bar-text">{t('pane.dockBarText', { headline: dockHeadline })}</span>
          <span className="ck-dock-bar-go">{dockLabel(dockNow)} ›</span>
        </button>
      )}

      <div className="ck-pane-row">
        <div className="ck-pane-body">
          {tab === 'mission' && mission && (
            <div className="ck-scroll ck-fade-in" key="mission">
              <MissionProgress mission={mission} onChanged={missions.reload} onOpenPane={(id) => c.select(id)} onNotify={c.notify} />
            </div>
          )}
          {tab === 'terminal' && !isAcp && (
            <div className="ck-term-wrap" key={paneId}>
              {dockNow && <DockedCards c={c} paneId={paneId} dock={dock} dockNow={dockNow} onMore={cycleDock} />}
              <div className="ck-term-slot">
                <TerminalViewport pane={pane} registry={c.registry} chrome={false}
                  redrawKey={reflowKey}
                  getSelectionRef={getSelectionRef}
                />
              </div>
            </div>
          )}
          {tab === 'chat' && chatAllowed && chatOut && <ChatOutNote paneId={paneId} />}
          {tab === 'chat' && chatAllowed && !chatOut && (
            <div className="ck-scroll ck-fade-in" key="chat" data-pane-id={paneId}>
              <SessionChatPanel
                paneId={paneId}
                chatTitle={name}
                onUseLend={onUseLend}
                dock={chatDock}
                screenAsk={screenAsk}
                headerSlot={chatSlot ? { el: chatSlot, compact: fold >= 3 } : undefined}
                helpers={startedHelpers}
                crew={
                  crewList.length > 0 ? (
                    <>
                      <CrewChip members={crewList} now={c.now} onOpen={openStarted} onStop={(id) => c.interrupt(id)} onOpenLive={liveSlug ? () => (rail.visible ? openWorkflowPane(paneId) : setLiveOpen(true)) : undefined} />
                      {wf && wfActive && !rail.visible && <WorkflowCard model={wf} onOpenHelper={openStarted} onOpenBig={() => setLiveOpen(true)} />}
                    </>
                  ) : undefined
                }
                move={move}
                reply={{
                  blockedReason: move.blockedReason ?? host.denied?.('message') ?? (inTerminal ? handedBlock() : composerBlock(pane, !chatAllowed, isAcp)),
                  // A Chat (terminal) pane: while the agent works, the box shows Stop (the pane menu's Interrupt).
                  // A chat session over ACP: the same Stop the dock's quiet question uses; the words ride in the box footer.
                  running: isAcp ? !!acpState?.turnInFlight : isTerminalChat && pane.status === 'running',
                  onStop: isAcp ? acpStop.stop : isTerminalChat ? () => void c.interrupt(paneId) : undefined,
                  status: isAcp && !quietStrip(acpState, acpStop.asked) ? runStrip(acpState, acpStop.asked) : null,
                  // "Send now" on a waiting message: stop the turn, the message goes when it ends.
                  onInterrupt: isAcp ? () => void acp.cancel(paneId).catch(() => undefined) : isTerminalChat ? () => void c.interrupt(paneId) : undefined,
                }}
                onOpenPane={openStarted}
                slashCommands={isAcp ? acpState?.commands : undefined}
                slashAgent={isAcp ? (acpState?.agent || agentType) : undefined}
                slashAgentName={agentLabel(listing, agentType)}
                onNewChat={isAcp ? () => c.newAgent(agentType, pane?.info.account ?? undefined, false, pane?.info.cwd, undefined, 'chat') : undefined}
                onSwitchAgent={isAcp && handoff ? (agentId) => handoff.switchTo(paneId, { agentId, model: '' }) : undefined}
                slashWaiting={isAcp && !!acpState && ['starting', 'resuming', 'dormant'].includes(acpState.phase)}
                sessionReady={isAcp && acpState?.phase === 'idle'}
                taskNotSent={isAcp && !!acpState?.taskNotSent}
                onWarm={isAcp ? () => void acp.warm?.(paneId)?.catch(() => undefined) : undefined}
                composerTop={isAcp ? <AcpConfigChips paneId={paneId} state={acpState} api={acp} onOtherProvider={handoff ? (agentId, model) => handoff.switchTo(paneId, { agentId, model }) : undefined} otherOff={handoff?.otherOff(paneId, host)} /> : undefined}
              />
            </div>
          )}
          {tab === 'changes' && worktree && (
            <div className="ck-scroll ck-fade-in" key="changes">
              <Changes
                paneId={paneId}
                status={pane?.status ?? ''}
                turnReview={<TurnFiles paneId={paneId} status={pane?.status ?? ''} />}
                secondOpinion={<SecondOpinion paneId={paneId} status={pane?.status ?? ''} />}
              />
            </div>
          )}
          {pathOfTab(tab) !== null && remote && openFiles.files.includes(pathOfTab(tab)!) && (
            <RemoteFileView key={tab} paneId={paneId} path={pathOfTab(tab)!} name={remote.name} status={pane?.status ?? ''} />
          )}
          {pathOfTab(tab) !== null && remote && !openFiles.files.includes(pathOfTab(tab)!) && (
            <div className="ck-empty" data-testid="remote-no-file">
              <p className="ck-sub">{t('devices.ssh.remoteNoPanel', { name: remote.name })}</p>
            </div>
          )}
          {pathOfTab(tab) !== null && !remote && openFiles.files.includes(pathOfTab(tab)!) && artifactIdOfPath(pathOfTab(tab)!) === null && !isGuidePath(pathOfTab(tab)!) && (
            <FileTab key={tab} paneId={paneId} path={pathOfTab(tab)!} canTell={chatAllowed} refreshKey={pane?.status ?? ''} goTo={openFiles.lines[pathOfTab(tab)!]} />
          )}
          {pathOfTab(tab) !== null && !remote && openFiles.files.includes(pathOfTab(tab)!) && artifactIdOfPath(pathOfTab(tab)!) !== null && (
            <ArtifactTab key={tab} paneId={paneId} id={artifactIdOfPath(pathOfTab(tab)!)!} />
          )}
          {pathOfTab(tab) !== null && !remote && openFiles.files.includes(pathOfTab(tab)!) && isGuidePath(pathOfTab(tab)!) && (
            <GuideTab key={tab} paneId={paneId} project={projectWithCopy(info.cwd)} agentType={info.agent_type} agentName={name} />
          )}
          {tab === 'transcript' && (
            <div className="ck-scroll ck-fade-in" key="transcript">
              {run.error ? (
                <div className="ck-empty">
                  <h2 className="ck-section">{t('pane.transcriptUnavailable')}</h2>
                  <p className="ck-sub">{t('pane.transcriptLoadFailed')}</p>
                  <button type="button" className="ck-btn ck-btn--secondary" onClick={() => run.refresh()}>
                    {t('pane.tryAgain')}
                  </button>
                </div>
              ) : run.transcript === undefined ? (
                <p className="ck-sub ck-pad">{t('pane.loading')}</p>
              ) : run.transcript === null || run.transcript.chunks.length === 0 ? (
                <Empty
                  title={t('pane.noTranscript')}
                  body={
                    run.info === null
                      ? t('pane.noTranscriptHanded')
                      : t('pane.noTranscriptYet')
                  }
                />
              ) : (
                <div className="ck-transcript">
                  {run.transcript.chunks.map((chunk, i) => (
                    <div key={i} className={`ck-chunk${isProseStream(chunk.stream) ? ' ck-chunk--prose' : ''}`}>
                      <span className="ck-chunk-stream">{transcriptSpeaker(chunk.stream, name)}</span>
                      <pre>{chunk.text}</pre>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
          {tab === 'history' && (
            <History
              paneId={paneId}
              status={pane.status}
              now={c.now}
              notify={c.notify}
              agentName={name}
              chatTitle={heading.primary}
              sharedWith={panesSharingFolder(c.registry.paneList, c.names, paneId)}
              onWhatBroke={onWhatBroke}
              onSeeDay={onSeeDay}
            />
          )}
          {tab === 'receipt' && (
            <div className="ck-scroll ck-fade-in" key="receipt">
              <ReceiptTab
                info={run.info}
                error={run.error}
                lastTurn={lastTurn}
                now={c.now}
                copy={copyTotals}
                agentName={name}
                // An isolated pane has its own Changes tab, which holds the second opinion.
                secondOpinion={!worktree && !remote ? <SecondOpinion paneId={paneId} status={pane?.status ?? ''} /> : null}
                reviewFiles={reviewFiles}
                review={!worktree && !remote ? <TurnFiles paneId={paneId} status={pane?.status ?? ''} onCount={setReviewFiles} whenNone={lastTurn ? <></> : <NoTurnsYet agentName={name} />} /> : null}
              />
            </div>
          )}
        </div>
        <ArtifactSide paneId={paneId} railVisible={rail.visible} />
        {rail.visible && (
          <SessionRail
            paneId={paneId}
            status={pane.status}
            cwd={info.cwd}
            agentType={info.agent_type}
            agentName={name}
            title={info.title?.trim() || undefined}
            accountLabel={info.account_label}
            runsOn={placeLabel(info.place) || null}
            readsChat={chatAllowed}
            helperOf={helperOf}
            helpers={helperRows(c.registry.paneList, paneId, (p) => c.names.get(p.info.id) ?? p.info.agent_type)}
            readyMinions={readyMinionCount(standbyView.helpers, c.registry.paneList, paneId, twoTypesWording())}
            owners={commandOwners(c.registry.paneList, paneId, (p) => c.names.get(p.info.id) ?? p.info.agent_type)}
            copy={copyKind ? { kind: copyKind } : null}
            canCreatePr={!!worktree}
            worktree={worktree}
            turnStopped={turnStopped}
            turnFailed={isAcp && acpState?.lastTurn === 'failed'}
            ask={pane.status === 'waiting_input' ? (acpState?.permissions?.[0]?.title ?? (asking ? dockHeadline : t('pane.question'))) : null}
            onAnswer={() => {
              setTab('chat');
              window.setTimeout(() => {
                const dock = document.querySelector<HTMLElement>('[data-testid="acp-dock"]');
                dock?.scrollIntoView({ block: 'center' });
                dock?.querySelector<HTMLElement>('button')?.focus();
              }, 0);
            }}
            onOpenChanges={worktree ? () => setTab('changes') : () => setTab('receipt')}
            onOpenCopy={() => setDetails(true)}
            onOpenPane={openStarted}
            onStopHelper={(id) => c.interrupt(id)}
            handTargets={handTargets}
            onHandMinion={(minion, toId) => askHandOver({ taskPane: minion.id, taskName: minion.title, fromId: paneId, fromName: name, toId, toName: handTargets.find((x) => x.id === toId)?.name ?? toId })}
            onSaveTeam={() => setSaveTeam(true)}
            workflow={wfActive ? wf : null}
            onOpenWorkflowHelper={openStarted}
            onOpenWorkflowBig={() => setLiveOpen(true)}
            onClose={rail.close}
            onNotify={c.notify}
          />
        )}
      </div>

      {liveOpen && liveSlug && (
        <Suspense fallback={null}>
          <CrewCanvas
            slug={liveSlug}
            workflows
            startTab="live"
            liveSource={{ frontId: paneId, panes: c.registry.paneList, asking: askingPanes }}
            onClose={() => setLiveOpen(false)}
            onOpenHelper={(_front, id) => {
              setLiveOpen(false);
              openStarted(id);
            }}
          />
        </Suspense>
      )}

      {saveTeam && (
        <SaveCrewSheet
          paneId={paneId}
          agentName={(id) => agentLabel(listing, id)}
          onClose={() => setSaveTeam(false)}
          onSaved={(crewName) => {
            setSaveTeam(false);
            c.notify(t('pane.crewSaved', { name: crewName }));
          }}
        />
      )}

      {details && (
        <Sheet labelledBy="ck-details-t" onClose={() => setDetails(false)}>
          <h2 className="ck-section" id="ck-details-t">
            {t('pane.details')}
          </h2>
          <dl className="ck-facts ck-facts--details">
            <div className="ck-facts-row">
              <dt>{t('pane.detailFolder')}</dt>
              <dd className="ck-mono">{info.cwd}</dd>
            </div>
            {worktree && (
              <div className="ck-facts-row">
                <dt>{t('pane.detailCopy')}</dt>
                <dd>
                  <span className="ck-mono">{worktree.branch}</span> {t('pane.detailFrom')} <span className="ck-mono">{worktree.base}</span> {t('pane.detailIn')} {projectLabel(worktree.repo)}
                </dd>
              </div>
            )}
            <div className="ck-facts-row">
              <dt>{t('pane.detailScreen')}</dt>
              <dd className="ck-mono">
                {info.cols}×{info.rows}
              </dd>
            </div>
            <div className="ck-facts-row">
              <dt>{t('pane.detailPid')}</dt>
              <dd className="ck-mono">{info.pid}</dd>
            </div>
          </dl>
          <div className="ck-sheet-actions">
            <button type="button" className="ck-btn ck-btn--secondary" autoFocus onClick={() => setDetails(false)}>
              {t('pane.done')}
            </button>
          </div>
        </Sheet>
      )}

      {handOver.ask && <HandOverSheet ask={handOver.ask} busy={handOver.busy} onConfirm={handOver.confirm} onCancel={handOver.cancel} />}

      {copyClose && (
        <Sheet labelledBy="ck-copyclose-t" onClose={() => setCopyClose(false)}>
          <h2 className="ck-section" id="ck-copyclose-t">
            {t('chatCopy.closeAsk')}
          </h2>
          <p className="ck-sub">{t('chatCopy.closeBody', { name })}</p>
          <div className="ck-sheet-actions">
            <button type="button" className="ck-btn ck-btn--secondary" autoFocus onClick={() => setCopyClose(false)}>
              {t('pane.keepRunning')}
            </button>
            <button
              type="button"
              className="ck-btn ck-btn--secondary"
              onClick={() => {
                setCopyClose(false);
                void c.closePane(paneId);
              }}
            >
              {t('chatCopy.closeLater')}
            </button>
            <button
              type="button"
              className="ck-btn ck-btn--secondary"
              onClick={() => {
                setCopyClose(false);
                chatCopy.discard(c.notify);
              }}
            >
              {t('chatCopy.throwAway')}
            </button>
            <button
              type="button"
              className="ck-btn ck-btn--primary"
              onClick={() => {
                setCopyClose(false);
                void chatCopy.keep(c.notify);
              }}
            >
              {t('chatCopy.keep')}
            </button>
          </div>
        </Sheet>
      )}

      {confirm && (
        <Sheet labelledBy="ck-close-t" onClose={() => setConfirm(false)}>
            <h2 className="ck-section" id="ck-close-t">
              {t('pane.closeAsk', { name })}
            </h2>
            <p className="ck-sub">{confirm === 'draft' ? t('pane.closeDraftBody', { name }) : closeBody}</p>
            <div className="ck-sheet-actions">
              <button type="button" className="ck-btn ck-btn--secondary" autoFocus onClick={() => setConfirm(false)}>
                {confirm === 'draft' ? t('pane.keepOpen') : t('pane.keepRunning')}
              </button>
              <button
                type="button"
                className="ck-btn ck-btn--primary"
                onClick={() => {
                  setConfirm(false);
                  void c.closePane(paneId);
                }}
              >
                {confirm === 'draft' ? t('pane.closeAnyway') : t('pane.closeAgent')}
              </button>
            </div>
        </Sheet>
      )}
    </div>
  );
}
