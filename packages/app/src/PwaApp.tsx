// Mobile PWA root: watch and reply to the agents running on the PC, one tab per agent pane (like
// terminal tabs) plus an "All" overview. The older orchestrator-centric phone app is gone: `?pwa=legacy` opens this one.
import { errorSentence } from './lib/sayError';
import { NudgeScheduler } from './lib/nudge-scheduler';
import { newerSnapshot, type AttentionItem, type AttentionSnapshot } from './lib/attention';
import { COPY, isRiskyAsk } from './lib/attention-copy';
import { PROMPT_KINDS } from './lib/needs-you-queue';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AgentType, PaneInfo } from '@potato-workspace/shared';
import { useBridgePaneRegistry } from './hooks/useBridgePaneRegistry';
import type { TerminalTransport } from './hooks/useTerminalSession';
import { usePaneViewportLease, VIEWER_ID } from './hooks/usePaneViewportLease';
import { useVisualViewportSync } from './hooks/useVisualViewport';
import { useDirectBridge } from './hooks/useDirectBridge';
import { makeBridgeClient, type BridgeClient } from './lib/bridge';
import { subscribeBridgeEventsHandle, type BridgeEventsHandle, type BridgeLinkStats } from './lib/bridge-sse';
import { DEFAULT_PUBLIC_SETTINGS, type PublicSettings } from './lib/bridge-settings';
import { ngrokRequestHeaders } from './lib/bridge-ngrok';
import { mergeBridgeHeaders } from './lib/mobile-pairing-auth';
import { loadMobilePairingCredentials } from './lib/mobile-pairing';
import { LS_BRIDGE_URL, resolveBridgeBaseUrl } from './lib/bridge-url';
import { agentLabel, fallbackListing, listingFromBody, type AgentRegistryListing, type LaunchEntry } from './lib/agentRegistry';
import { ALL_TAB, companionTab, isCompanionPane, isCompanionTab, orderPanes, phoneLaunchEntries, tabLabels, tabOfPane } from './lib/mobile-agent-tabs';
import { bridgeCompanionTransport, type CompanionView } from './lib/companion';
import { bridgePlansApi } from './lib/plans-report';
import { PhonePlans } from './components/mobile/PhonePlans';
import { PhoneToday } from './components/mobile/PhoneToday';
import { defaultAgentName } from './components/timeline/agent-name';
import { bridgeTimelineApi } from './lib/timeline';
import { usePhoneTheme } from './lib/phone-theme';
import { useAppBadge } from './lib/phone-badge';
import { usePlansTurns } from './lib/phone-usage-line';
import { NightSummary, bridgeNightApi } from './components/mobile/NightSummary';
import { ReviewSummary } from './components/mobile/ReviewSummary';
import { bridgeReviewApi } from './lib/mobile-review';
import { useBridgeCompanions } from './hooks/useBridgeCompanions';
import { defaultFirst } from './components/cockpit/companion/model';
import { CompanionHome } from './components/mobile/CompanionHome';
import {
  PairInviteScreen,
  readPairingInviteCode,
  clearPairingInviteFromUrl,
} from './components/PairInviteScreen';
import { BridgePaneTerminal, useBridgePaneTransport } from './components/BridgePaneTerminal';
import { PhoneHeader } from './components/mobile/PhoneHeader';
import { PhoneDrawer, useEdgeSwipe } from './components/mobile/PhoneDrawer';
import { PhoneDeskSwitch, bridgeDeskApi } from './components/mobile/PhoneDeskSwitch';
import { needsPaneIds, pickLanding, rowState, waitingTotal } from './components/mobile/phoneNav';
import { PhoneQuiet } from './components/mobile/PhoneQuiet';
import { useT } from './i18n';
import { PreviewNote } from './components/mobile/PreviewNote';
import { StuckNote } from './components/mobile/StuckNote';
import type { LoopSignalInfo } from './lib/bridge-types';
import './styles/phone.css';
import type { PreviewUrl } from './lib/pane-preview';
import { AgentsOverview } from './components/mobile/AgentsOverview';
import { PhoneSearch } from './components/mobile/PhoneSearch';
import { DockedCard } from './components/mobile/DockedCard';
import { helpersAskingFor, isMinion } from './lib/helper-questions';
import { CardSheet } from './components/mobile/CardSheet';
import { usePushIntents } from './hooks/usePushIntents';
import { useSharedContent } from './hooks/useSharedContent';
import { usePhoneName } from './hooks/usePhoneName';
import { usePhoneSetupProgress } from './hooks/usePhoneSetupProgress';
import { usePhoneAbilities } from './hooks/usePhoneAbilities';
import { inputRefusalNote } from './lib/input-refusal';
import { InputRefusedNote } from './components/mobile/InputRefusedNote';
import { TypingNote } from './components/mobile/TypingNote';
import { PhoneChatView } from './components/mobile/PhoneChatView';
import { AcpPhoneDock } from './components/mobile/AcpPhoneDock';
import { PhoneNewChat } from './components/mobile/PhoneNewChat';
import type { PhoneClosedChat } from './lib/bridge-types';
import { ACP_LANE } from './lib/acpChat';
import { useAcpPhoneState } from './hooks/useAcpPhoneState';
import { composerBlock } from './lib/paneOutbox';
import { publishBridgeOutbox } from './lib/paneOutbox-bridge';
import { chatAllowedFor, keepViewsOf, readPaneViews, writePaneViews, type PaneView } from './lib/mobile-pane-view';
import { PhoneWhatsNewSheet, usePhoneWhatsNew } from './components/mobile/PhoneWhatsNew';
import { MenuSheet, NewAgentSheet, type TypingEchoStats } from './components/mobile/MobileSheet';
import { SetupScreen } from './components/pwa/SetupScreen';
import { usePhoneLink } from './hooks/usePhoneLink';
import { usePaneRules } from './hooks/usePaneRules';
import { PhoneLinkLine } from './components/mobile/PhoneLinkLine';
import { useNow } from './components/mobile/PhoneProgress';
import { useProgressNote } from './lib/phone-progress';
import { useChatLabels, useChatMeta } from './lib/phone-chatmeta';
import { usePhoneTextSize } from './lib/phone-text-size';
import { usePhoneMotion } from './lib/phone-motion';
import { useInertWhile } from './lib/phone-inert';
import { isAsking, phoneStatus } from './lib/phone-status';
import { PhoneNeedsPill } from './components/mobile/PhoneNeedsPill';
import { PhoneSetupSteps } from './components/mobile/PhoneSetupSteps';
import { limitOf } from './lib/pane-rule-view';
import { markSetupDone, markSetupPending, sendLocalTestNotification, SETUP_STEPS, setupPending } from './lib/phone-setup';

const LS_ACTIVE_TAB = 'pm.mobile.activeTab';
const RESIZES_CONTENT = 'interactive-widget=resizes-content';

/**
 * Android Chrome: let the software keyboard shrink the page (layout viewport) instead of panning
 * it up. Only while this UI is mounted, so the legacy PWA keeps its own keyboard behaviour.
 * Browsers that ignore the hint (iOS Safari) are covered by `.pwa-shell--fit-visual`.
 */
function useKeyboardResizesContent(): void {
  useEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
    if (!meta || meta.content.includes('interactive-widget')) return;
    const original = meta.content;
    meta.content = `${original}, ${RESIZES_CONTENT}`;
    return () => {
      meta.content = original;
    };
  }, []);
}
/** Health re-check and pane list refresh: the SSE stream can drop silently on a phone. */
const RESYNC_MS = 5000;
/** Typing-echo samples kept (median over these). */
const ECHO_WINDOW = 10;
/** A keystroke still waiting for its echo after this long is dropped (no output came back). */
const ECHO_PENDING_MAX_MS = 3000;
/** Echo stats are published to state at most this often. */
const ECHO_PUBLISH_MS = 1000;

function medianOf(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const LS_LAST_FIT_GRID = 'pm.mobile.lastFitGrid';
/** A touch that moves less than this and lifts within TAP_MAX_MS is a tap, not a swipe. */
const TAP_MAX_MOVE_PX = 10;
const TAP_MAX_MS = 500;

/** The last grid that fit this phone's terminal area, so a spawn right after a reload is phone-sized. */
function readLastFitGrid(): { cols: number; rows: number } | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(LS_LAST_FIT_GRID) ?? 'null') as { cols?: unknown; rows?: unknown } | null;
    if (parsed && typeof parsed.cols === 'number' && typeof parsed.rows === 'number' && parsed.cols > 0 && parsed.rows > 0) {
      return { cols: parsed.cols, rows: parsed.rows };
    }
  } catch {
    /* private mode or bad value */
  }
  return null;
}

function readActiveTab(): string {
  try {
    return localStorage.getItem(LS_ACTIVE_TAB) || ALL_TAB;
  } catch {
    return ALL_TAB;
  }
}

/** No pairing and no saved address on this phone: it was never paired. */
function neverPaired(): boolean {
  try {
    return loadMobilePairingCredentials() === null && !localStorage.getItem(LS_BRIDGE_URL);
  } catch {
    return false;
  }
}

export default function PwaApp() {
  const t = useT();
  const [inviteCode, setInviteCode] = useState(() => readPairingInviteCode());
  // The saved address is `<this page's origin>/bridge` (what the pairing is filed under). When the page comes from the
  // person's permanent address (a Worker that only points at the PC), calls go to the tunnel it names: `bridgeUrl`.
  const [savedBridgeUrl, setBridgeUrl] = useState<string | null>(() =>
    readPairingInviteCode()
      ? null
      : resolveBridgeBaseUrl(localStorage.getItem(LS_BRIDGE_URL), window.location),
  );
  const direct = useDirectBridge(savedBridgeUrl);
  const bridgeUrl = direct.url;
  const [bridge, setBridge] = useState<BridgeClient | null>(null);
  const [bridgeReady, setBridgeReady] = useState(false);
  /** The PC said "I do not know this phone" (401): the link changed or the pairing is gone. */
  const [authFailed, setAuthFailed] = useState(false);
  /** The three setup steps (Home Screen, notifications, a test): once after pairing, and again from Help. */
  const [setupOpen, setSetupOpen] = useState(setupPending);
  /** Bumped when the setup steps close, so the home's chip reads the permission and the test again. */
  const [setupRev, setSetupRev] = useState(0);
  /** How many of the three setup steps are done: the home shows one small chip, not a whole screen. */
  const setupDone = usePhoneSetupProgress(bridgeUrl, setupRev);
  /** After a jump from the "needs you" pill: the chat to go back to. */
  const [backTo, setBackTo] = useState<string | null>(null);
  const [panes, setPanes] = useState<PaneInfo[]>([]);
  const [panesLoaded, setPanesLoaded] = useState(false);
  const [previews, setPreviews] = useState<Record<string, PreviewUrl[]>>({});
  /** Panes the loop guard flagged as stuck (event `loop-signal`). */
  const [stuck, setStuck] = useState<Map<string, LoopSignalInfo>>(new Map());
  /** Short confirmation shown at the bottom (replaces browser alerts). */
  const [toast, setToast] = useState<string | null>(null);
  const [settings, setSettings] = useState<PublicSettings>(DEFAULT_PUBLIC_SETTINGS);
  const [active, setActive] = useState<string>(readActiveTab);
  /** Per agent tab: its terminal (the default) or its read-only chat. Only chats are remembered. */
  const [paneViews, setPaneViews] = useState<Record<string, PaneView>>(readPaneViews);
  const [editingUrl, setEditingUrl] = useState(false);
  const [sheet, setSheet] = useState<'menu' | 'new' | 'plans' | 'today' | null>(null);
  // What's new: opens once per version when the phone is connected and the first-run steps are done.
  const whatsNew = usePhoneWhatsNew(bridgeReady && !setupOpen);
  /** The list of chats (the drawer from the top-left) is open. */
  const [drawer, setDrawer] = useState(false);
  /** The app has chosen the chat it opens in (once per start), or the person chose first. */
  const [landed, setLanded] = useState(false);
  const [attentionWaited, setAttentionWaited] = useState(false);
  /** "Search all chats" is open (full screen, over the tabs; nothing under it unmounts). */
  const [searchOpen, setSearchOpen] = useState(false);
  const [spawning, setSpawning] = useState(false);
  const [spawnError, setSpawnError] = useState<string | null>(null);
  const [launchEntries, setLaunchEntries] = useState<LaunchEntry[] | null>(null);
  /** The agent registry from the PC: display names for tabs and rows (compiled agents until it answers). */
  const [agentListing, setAgentListing] = useState<AgentRegistryListing>(() => fallbackListing());
  /** Bumped when the event stream missed events: the open terminal is rebuilt from scrollback. */
  const [resyncKey, setResyncKey] = useState(0);
  /** Bumped on each `questions` event (and on resync) so the pending-questions list refetches. */
  const [questionsRev, setQuestionsRev] = useState(0);
  // Bumped by the bridge `focus` event: the Focus bar on the All view reads `GET /focus` again.
  /** The PC's one list of what needs you (event `attention`, `GET /attention`); null on an old PC. */
  const [attention, setAttention] = useState<AttentionSnapshot | null>(null);
  /** A tapped notification points at this card; it is looked up on the PC's list once the bridge is up. */
  const [intent, setIntent] = useState<{ itemId: string; paneId?: string | null } | null>(null);
  /** A card shown full screen (an item with no pane to open, or one that already left the list). */
  const [sheetItem, setSheetItem] = useState<AttentionItem | null>(null);
  /** Risky asks already opened as a full card by themselves: one that was put away ("Decide later") stays a row. */
  const autoOpened = useRef<Set<string>>(new Set());
  /** The card a push tap opened is docked: its focus choice takes the keyboard focus once. */
  const [deepLinked, setDeepLinked] = useState(false);
  /** The latest `companion` event's list (the bridge stream sets it); null until one comes. */
  const [companionPush, setCompanionPush] = useState<CompanionView[] | null>(null);
  // The companions: read from the PC every 5 s while visible, and put in at once by a `companion` event.
  const companionTransport = useMemo(() => (bridge ? bridgeCompanionTransport(bridge) : null), [bridge]);
  // Memoised: the plans sheet refetches when its api changes.
  const plansTransport = useMemo(() => (bridge ? bridgePlansApi(bridge) : null), [bridge]);
  // The Today page (Labs on the PC): its calls, memoised because the sheet loads again when they change.
  const timelineTransport = useMemo(() => (bridge ? bridgeTimelineApi(bridge) : null), [bridge]);
  // Night Shift on the phone: read and stop only (`GET /night`, `POST /night/stop`).
  const nightApi = useMemo(() => (bridge ? bridgeNightApi(bridge.baseUrl) : null), [bridge]);
  // Review Desk on the phone: read only (`GET /review-desk`), under the Night summary.
  const reviewApi = useMemo(() => (bridge ? bridgeReviewApi(bridge.baseUrl) : null), [bridge]);
  const deskApi = useMemo(() => (bridge ? bridgeDeskApi(bridge.baseUrl) : null), [bridge]);
  const companionList = useBridgeCompanions(companionTransport, resyncKey, companionPush);
  // The default companion's tab comes first (the phone opens on it); the others keep their order.
  const companions = useMemo(() => defaultFirst(companionList.companions), [companionList.companions]);
  /** The grid that fits the open agent's terminal on this phone; the pane is sized to it. */
  const [fitGrid, setFitGrid] = useState<{ cols: number; rows: number } | null>(null);
  /** Last grid measured on this phone: a pane spawned from here is created at this size. */
  const lastFitGridRef = useRef<{ cols: number; rows: number } | null>(readLastFitGrid());
  /** A pane this phone spawned: it takes the phone's size as soon as its fitting grid is measured. */
  const claimOnOpenRef = useRef<string | null>(null);
  /** Live event stream handle; input prefers its socket while it is open. */
  const streamRef = useRef<BridgeEventsHandle | null>(null);
  const socketInput = useCallback(
    (paneId: string, text: string, appendNewline: boolean) =>
      streamRef.current?.sendInput(paneId, text, appendNewline) ?? false,
    [],
  );
  // Offsets on the live stream show output that never arrived (see PaneStreamManager `onGap`): heal
  // it with the nudge, which redraws the open agent from the PC's current screen.
  const streamGapRef = useRef<() => void>(() => {});
  /** The PC refused what was typed: a plain line under the terminal (null = nothing refused lately). */
  const [inputRefused, setInputRefused] = useState<{ paneId: string; text: string } | null>(null);
  const noteInputRefused = useCallback((paneId: string, detail: unknown) => {
    setInputRefused({ paneId, text: inputRefusalNote(detail) });
  }, []);
  const registry = useBridgePaneRegistry(bridge, socketInput, () => streamGapRef.current(), noteInputRefused);
  const registryRef = useRef(registry);
  registryRef.current = registry;
  const [linkStats, setLinkStats] = useState<BridgeLinkStats | null>(null);
  const [echoStats, setEchoStats] = useState<TypingEchoStats | null>(null);
  /** Keystroke waiting for the pane's next output. Refs only; state is published at most once a second. */
  const echoPendingRef = useRef<{ paneId: string; at: number } | null>(null);
  const echoSamplesRef = useRef<number[]>([]);
  const echoLastRef = useRef<number | null>(null);
  const echoTimerRef = useRef<number | null>(null);
  const publishEcho = useCallback(() => {
    if (echoTimerRef.current !== null) return;
    echoTimerRef.current = window.setTimeout(() => {
      echoTimerRef.current = null;
      setEchoStats({ lastMs: echoLastRef.current, medianMs: medianOf(echoSamplesRef.current) });
    }, ECHO_PUBLISH_MS);
  }, []);
  useEffect(
    () => () => {
      if (echoTimerRef.current !== null) window.clearTimeout(echoTimerRef.current);
    },
    [],
  );

  const applyPanes = useCallback((list: PaneInfo[]) => {
    setPanes(orderPanes(list));
    setPanesLoaded(true);
    registryRef.current.setPanesFromList(list);
  }, []);

  useVisualViewportSync(!!bridge);
  useKeyboardResizesContent();

  const resyncRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    if (!bridgeUrl) return;
    const client = makeBridgeClient(bridgeUrl);
    setBridge(client);
    setBridgeReady(false);
    setPanesLoaded(false);
    let live = true;

    const refreshAttention = () => {
      void client.attention?.().then((s) => live && setAttention((cur) => newerSnapshot(cur, s))).catch(() => {});
    };
    const resync = () => {
      fetch(`${bridgeUrl}/health`, {
        signal: AbortSignal.timeout(3000),
        headers: mergeBridgeHeaders(ngrokRequestHeaders(bridgeUrl)),
      })
        .then((r) => {
          if (live) setBridgeReady(r.ok);
        })
        .catch(() => {
          if (live) setBridgeReady(false);
        });
      client
        .listPanes()
        .then((list) => {
          if (!live) return;
          setAuthFailed(false);
          applyPanes(list);
        })
        .catch((error: unknown) => {
          if (live && / -> 401/.test(errorSentence(error))) setAuthFailed(true);
        });
      void client.listPreviews?.().then((m) => live && setPreviews(m)).catch(() => {});
      refreshAttention();
    };
    resyncRef.current = resync;
    resync();
    void client.getSettings().then((next) => live && setSettings(next)).catch(() => {});
    void client
      .listAgentTypes()
      .then((body) => {
        const listing = listingFromBody(body);
        if (live && listing) setAgentListing(listing);
      })
      .catch(() => {});
    const timer = window.setInterval(resync, RESYNC_MS);

    const stream = subscribeBridgeEventsHandle(bridgeUrl, (ev) => {
      if (ev.type === 'panes') applyPanes(ev.panes);
      if (ev.type === 'terminal') {
        registryRef.current.ingestTerminalData(ev.pane_id, ev.data, ev.offset);
        const pending = echoPendingRef.current;
        if (pending && pending.paneId === ev.pane_id) {
          echoPendingRef.current = null;
          echoLastRef.current = performance.now() - pending.at;
          echoSamplesRef.current.push(echoLastRef.current);
          if (echoSamplesRef.current.length > ECHO_WINDOW) echoSamplesRef.current.shift();
          publishEcho();
        }
      }
      if (ev.type === 'pane-preview') {
        setPreviews((cur) => {
          if (ev.urls.length > 0) return { ...cur, [ev.pane_id]: ev.urls };
          const { [ev.pane_id]: _gone, ...rest } = cur;
          return rest;
        });
      }
      if (ev.type === 'loop-signal') {
        setStuck((cur) => {
          const next = new Map(cur);
          if (ev.signal) next.set(ev.pane_id, ev.signal);
          else next.delete(ev.pane_id);
          return next;
        });
      }
      if (ev.type === 'pane-status') {
        registryRef.current.updatePaneStatus(ev.pane_id, ev.status);
        setPanes((prev) => prev.map((p) => (p.id === ev.pane_id ? { ...p, status: ev.status } : p)));
      }
      // Panes are sized to this phone and resized in place: keep the live stream connected.
      if (ev.type === 'pane-resize') {
        // The terminal resizes at this point of the output stream; the state update is for the header.
        registryRef.current.ingestPaneResize(ev.pane_id, ev.cols, ev.rows, ev.offset);
        registryRef.current.updatePaneDimensions(ev.pane_id, ev.cols, ev.rows, true);
      }
      if (ev.type === 'input-refused') noteInputRefused(ev.pane_id, ev.error);
      if (ev.type === 'settings') setSettings(ev.settings);
      if (ev.type === 'questions') setQuestionsRev((n) => n + 1);
      if (ev.type === 'pane-outbox') publishBridgeOutbox(ev.paneId, ev.messages);
      if (ev.type === 'attention') setAttention((cur) => newerSnapshot(cur, ev.snapshot));
      if (ev.type === 'companion') setCompanionPush(ev.companions);
      if (ev.type === 'resync') {
        registryRef.current.resetStreams();
        client.listPanes().then((list) => live && applyPanes(list)).catch(() => {});
        setResyncKey((n) => n + 1);
        setQuestionsRev((n) => n + 1);
        refreshAttention();
      }
    });
    streamRef.current = stream;
    setLinkStats(stream.stats());
    const offStats = stream.onStats(setLinkStats);

    return () => {
      live = false;
      window.clearInterval(timer);
      offStats();
      if (streamRef.current === stream) streamRef.current = null;
      stream.unsubscribe();
    };
  }, [bridgeUrl, applyPanes, publishEcho, noteInputRefused]);

  // Something shared from another phone app (the Share menu): it opens "New chat with this", and nothing goes until Send.
  const { shared, clear: clearShared } = useSharedContent();
  useEffect(() => {
    if (shared) setSheet('new');
  }, [shared]);

  usePushIntents(bridgeUrl, {
    onOpenItem: (itemId, paneId) => {
      setLanded(true);
      setIntent({ itemId, paneId });
    },
    onOpenPane: (id) => {
      setLanded(true);
      setActive(id);
    },
    onOpenQuestions: () => {
      setLanded(true);
      setActive(ALL_TAB);
    },
  });

  const phoneLink = usePhoneLink(bridgeReady, authFailed);
  // The PC stopped answering: ask the Worker again where it is (a restart gives it a new quick address), slowly, until it answers.
  const linkDown = phoneLink.kind === 'reconnecting' || phoneLink.kind === 'asleep';
  useEffect(() => {
    direct.setStale(linkDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkDown, direct.setStale]);
  const paneRules = usePaneRules(bridge, bridgeReady);

  // The agent chats, in tab order: what the drawer lists and where the app opens.
  const agentPanes = useMemo(() => panes.filter((p) => !isCompanionPane(p.id)), [panes]);

  // The app opens in a conversation (D10): the chat that needs you, else the one read last, else the first. The PC's list
  // of what needs you is waited for a moment; an older PC that never sends it does not hold the app back.
  useEffect(() => {
    if (!panesLoaded) return;
    const timer = window.setTimeout(() => setAttentionWaited(true), 1500);
    return () => window.clearTimeout(timer);
  }, [panesLoaded]);
  useEffect(() => {
    if (landed || !panesLoaded || (attention === null && !attentionWaited)) return;
    setLanded(true);
    if (intent) return;
    const lastRead = agentPanes.some((p) => p.id === active) ? active : null;
    const pick = pickLanding(agentPanes, attention, lastRead);
    if (pick === null) return;
    const waiting = needsPaneIds(agentPanes, attention).size > 0;
    if (waiting || active === ALL_TAB) setActive(pick);
  }, [landed, panesLoaded, attention, attentionWaited, agentPanes, active, intent]);

  // A closed agent's tab falls back to the chat that needs you, else All (only once the real pane list has arrived).
  useEffect(() => {
    if (panesLoaded && active !== ALL_TAB && !isCompanionTab(active) && !panes.some((p) => p.id === active)) setActive(pickLanding(agentPanes, attention, null) ?? ALL_TAB);
    // The PC's list of what needs you must not move the person out of a chat they are in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, panes, panesLoaded]);
  // A companion that is gone (archived on the PC) falls back to All, once the list has been read.
  useEffect(() => {
    if (companionList.loaded && isCompanionTab(active) && !companions.some((c) => companionTab(c.id) === active)) setActive(ALL_TAB);
  }, [active, companions, companionList.loaded]);

  useEffect(() => {
    try {
      localStorage.setItem(LS_ACTIVE_TAB, active);
    } catch {
      /* private mode */
    }
  }, [active]);

  useEffect(() => writePaneViews(paneViews), [paneViews]);
  // A closed agent's view choice is forgotten (only once the real pane list has arrived).
  useEffect(() => {
    if (!panesLoaded) return;
    setPaneViews((cur) => {
      const kept = keepViewsOf(cur, panes.map((p) => p.id));
      return Object.keys(kept).length === Object.keys(cur).length ? cur : kept;
    });
  }, [panes, panesLoaded]);

  const abilities = usePhoneAbilities(bridge, resyncKey);
  usePhoneName(bridge);
  /** Read the PC's list now (an answer came back stale), instead of waiting for the next poll. */
  const refreshAttentionNow = useCallback(() => {
    void bridge?.attention?.().then((s) => setAttention((cur) => newerSnapshot(cur, s))).catch(() => {});
  }, [bridge]);
  // What the PC's list says this phone may do wins over the pairing read (it comes with every list read).
  const canAnswer = attention?.device?.can_answer ?? abilities.canAnswer;
  const canControl = attention?.device?.can_control ?? abilities.canControl;
  /** "Open card" on a companion: its card from the list, or the plain sentence when the card has left it. */
  const openCompanionCard = useCallback(
    (itemId: string) => {
      const item = attention?.items.find((i) => i.id === itemId);
      if (item) setSheetItem(item);
      else setToast(COPY.dealtWith);
    },
    [attention],
  );

  // A push tap on a card: read the list first (before the terminal stream is opened), then show it.
  useEffect(() => {
    if (!intent || !bridge) return;
    let live = true;
    void (async () => {
      let snapshot = attention;
      try {
        const fresh = await bridge.attention?.();
        if (fresh) {
          snapshot = newerSnapshot(attention, fresh);
          if (live) setAttention((cur) => newerSnapshot(cur, fresh));
        }
      } catch {
        /* the stream will bring the list; use what is held */
      }
      if (!live) return;
      const item = snapshot?.items.find((i) => i.id === intent.itemId);
      if (item) {
        if (item.pane && PROMPT_KINDS.includes(item.kind)) {
          setActive(item.pane.id);
          setDeepLinked(true);
          // A risky ask opens as its full card, at once (and is not opened a second time by the chat).
          if (isRiskyAsk(item)) {
            autoOpened.current.add(item.id);
            setSheetItem(item);
          }
        } else {
          setSheetItem(item);
        }
      } else {
        // Older than the 15 s the list keeps what just left: say so and still show the way.
        setActive(intent.paneId ?? ALL_TAB);
        setToast(COPY.dealtWith);
      }
      setIntent(null);
    })();
    return () => {
      live = false;
    };
    // The list at the time of the tap is read inside; it must not restart the lookup.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intent, bridge]);

  const firstMessages = useChatLabels();
  const labels = useMemo(() => tabLabels(panes, agentListing, firstMessages), [panes, agentListing, firstMessages]);
  // A companion has its own tab and home; its pane is not listed a second time under All.
  const overviewPanes = useMemo(() => panes.filter((p) => !isCompanionPane(p.id)), [panes]);
  const activeCompanion = isCompanionTab(active) ? companions.find((c) => companionTab(c.id) === active) : undefined;
  const activePane = active === ALL_TAB || isCompanionTab(active) ? undefined : registry.panes.get(active);
  const transport = useBridgePaneTransport(registry.makeTransport, activePane ? active : 'pane-placeholder');
  // The chat is for agents, not shells. In the chat the terminal stays mounted (hidden) and nothing there claims the
  // pane's size: no tap, return to the app or opening the tab does, only the terminal view does.
  const chatAllowed = !!activePane && chatAllowedFor(agentListing, activePane.info.agent_type);
  // A chat session over ACP has no terminal behind it: its tab is the chat, with no switch, no terminal and no size to claim.
  const isAcpPane = activePane?.info.lane === ACP_LANE;
  // The chat is the default; the terminal is a peek from the name in the header.
  const activeView: PaneView = isAcpPane || (chatAllowed && paneViews[active] !== 'terminal') ? 'chat' : 'terminal';
  // Only the open agent's terminal is streamed; the All overview reads previews by polling.
  const watchedPane = activePane && !isAcpPane ? active : null;
  useEffect(() => {
    streamRef.current?.setWatchedPanes(watchedPane ? [watchedPane] : []);
  }, [watchedPane, bridgeUrl]);
  useEffect(() => setFitGrid(null), [active]);
  const claimPaneSize = usePaneViewportLease(bridge, activePane && !isAcpPane ? active : null, fitGrid);
  useEffect(() => {
    if (!fitGrid) return;
    lastFitGridRef.current = fitGrid;
    try {
      localStorage.setItem(LS_LAST_FIT_GRID, JSON.stringify(fitGrid));
    } catch {
      /* private mode */
    }
  }, [fitGrid]);
  // Any phone action takes the size: opening the PWA, switching to a tab, bringing the app back
  // to the front (and spawning, typing, touching the terminal below). Claimed once the tab's
  // fitting grid is known; the PC window takes it back on a click or focus there.
  useEffect(() => {
    if (active !== ALL_TAB && !isCompanionTab(active)) claimOnOpenRef.current = active;
  }, [active]);
  // Nudge: after a phone action (not typing) redraw the open agent from the PC's current screen,
  // in place. Actions close together share one redraw; at most one per NUDGE_MIN_GAP_MS. A tap
  // while reading history above the screen does not jump back to the bottom.
  const [refreshSignal, setRefreshSignal] = useState({ n: 0, skipIfScrolledUp: false });
  const nudgeSchedulerRef = useRef<NudgeScheduler | null>(null);
  if (!nudgeSchedulerRef.current) {
    nudgeSchedulerRef.current = new NudgeScheduler((skip) =>
      setRefreshSignal((prev) => ({ n: prev.n + 1, skipIfScrolledUp: skip })),
    );
  }
  const requestNudge = useCallback((skipIfScrolledUp: boolean) => {
    nudgeSchedulerRef.current?.request(skipIfScrolledUp);
  }, []);
  streamGapRef.current = () => requestNudge(true);
  useEffect(() => () => nudgeSchedulerRef.current?.cancel(), []);
  const tapRef = useRef<{ x: number; y: number; t: number } | null>(null);
  const onAgentPointerDown = useCallback(
    (event: React.PointerEvent) => {
      claimPaneSize(true);
      tapRef.current = { x: event.clientX, y: event.clientY, t: Date.now() };
    },
    [claimPaneSize],
  );
  const onAgentPointerUp = useCallback(
    (event: React.PointerEvent) => {
      const start = tapRef.current;
      tapRef.current = null;
      if (!start || Date.now() - start.t > TAP_MAX_MS) return;
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > TAP_MAX_MOVE_PX) return;
      // The Keys panel, the input box and the jump-to-bottom button are typing / their own actions.
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('[data-mobile-terminal-arrows],[data-mobile-terminal-input-zone],[data-mobile-terminal-input],[data-terminal-scroll-bottom]')) return;
      requestNudge(true);
    },
    [requestNudge],
  );
  const selectTab = useCallback(
    (id: string) => {
      setLanded(true);
      setDrawer(false);
      setBackTo(null);
      setActive(id);
      if (id !== ALL_TAB && !isCompanionTab(id)) requestNudge(false);
    },
    [requestNudge],
  );
  /** A tap on the "needs you" pill: open that chat, with a back arrow to this one. */
  const jumpTo = useCallback(
    (paneId: string) => {
      const from = active;
      selectTab(paneId);
      if (from !== ALL_TAB && !isCompanionTab(from)) setBackTo(from);
    },
    [active, selectTab],
  );
  const selectView = useCallback(
    (view: PaneView) => {
      setPaneViews((cur) => ({ ...cur, [active]: view }));
      // Back to the terminal is like opening the tab: redraw it and take the size once it is fitted.
      if (view === 'terminal' && active !== ALL_TAB) {
        requestNudge(false);
        claimOnOpenRef.current = active;
      }
    },
    [active, requestNudge],
  );

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || active === ALL_TAB || isCompanionTab(active) || activeView === 'chat') return;
      requestNudge(false);
      claimOnOpenRef.current = active;
      if (fitGrid) {
        claimOnOpenRef.current = null;
        claimPaneSize(true);
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [active, activeView, fitGrid, claimPaneSize, requestNudge]);
  useEffect(() => {
    if (!fitGrid || !activePane || activeView === 'chat' || claimOnOpenRef.current !== active) return;
    claimOnOpenRef.current = null;
    claimPaneSize(true);
  }, [fitGrid, activePane, activeView, active, claimPaneSize]);
  const leasedTransport = useMemo<TerminalTransport>(
    () => ({
      ...transport,
      writeInput: (text, appendNewline) => {
        claimPaneSize();
        const now = performance.now();
        const pending = echoPendingRef.current;
        if (!pending || now - pending.at > ECHO_PENDING_MAX_MS) echoPendingRef.current = { paneId: active, at: now };
        return transport.writeInput(text, appendNewline);
      },
    }),
    [transport, claimPaneSize, active],
  );

  const patchSettings = useCallback(
    (patch: Partial<PublicSettings>) => {
      if (!bridge) return;
      void bridge.patchSettings(patch).then(setSettings).catch(() => {});
    },
    [bridge],
  );

  const spawnAgent = useCallback(
    async (agentType: AgentType) => {
      if (!bridge) return;
      setSpawning(true);
      setSpawnError(null);
      try {
        // Known phone grid (kept across reloads): spawn at it and hold it from the start.
        const grid = lastFitGridRef.current;
        const { pane_id } = await bridge.spawnPane(
          grid
            ? { agent_type: agentType, cols: grid.cols, rows: grid.rows, viewer: VIEWER_ID }
            : { agent_type: agentType, cols: 120, rows: 30 },
        );
        claimOnOpenRef.current = pane_id;
        applyPanes(await bridge.listPanes());
        setActive(pane_id);
        setSheet(null);
      } catch (e) {
        setSpawnError(errorSentence(e));
      } finally {
        setSpawning(false);
      }
    },
    [bridge, applyPanes],
  );

  const openNewAgentSheet = useCallback(() => {
    setSpawnError(null);
    setSheet('new');
    if (!bridge || bridge.phoneNewChat) return;
    bridge
      .listAgentTypes()
      .then((body) => {
        const listing = listingFromBody(body);
        if (listing) {
          setAgentListing(listing);
          setLaunchEntries(phoneLaunchEntries(listing));
        }
        else setSpawnError(t('phone.new.noList'));
      })
      .catch((e) => setSpawnError(errorSentence(e)));
  }, [bridge, t]);

  // The refusal line stays while the person is looking at it, then goes (typing again brings it back).
  useEffect(() => {
    if (!inputRefused) return;
    const t = window.setTimeout(() => setInputRefused(null), 12_000);
    return () => window.clearTimeout(t);
  }, [inputRefused]);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(t);
  }, [toast]);

  const closeActive = useCallback(async () => {
    if (!bridge || active === ALL_TAB) return;
    try {
      await bridge.killPane(active);
      setActive(ALL_TAB);
      setSheet(null);
      applyPanes(await bridge.listPanes());
    } catch (e) {
      setToast(errorSentence(e));
    }
  }, [bridge, active, applyPanes]);

  // Chats closed on the PC: listed in the drawer's "Closed" part, read each time the drawer opens.
  const [closedChats, setClosedChats] = useState<PhoneClosedChat[]>([]);
  const loadClosed = useCallback(() => {
    if (!bridge?.acpClosed) return;
    bridge.acpClosed().then(setClosedChats, () => undefined);
  }, [bridge]);
  useEffect(() => {
    if (drawer) loadClosed();
  }, [drawer, loadClosed]);
  const reopenClosed = useCallback(
    async (id: string): Promise<string | null> => {
      if (!bridge?.acpReopen) return t('phone.closed.failed');
      try {
        await bridge.acpReopen(id);
        applyPanes(await bridge.listPanes());
        loadClosed();
        selectTab(id);
        return null;
      } catch (e) {
        return / -> 403/.test(errorSentence(e)) ? t('phone.closed.needControl') : t('phone.closed.failed');
      }
    },
    [bridge, applyPanes, loadClosed, selectTab, t],
  );
  /** A chat started from the new-chat screen: open it (a terminal is claimed at the phone's size like any new pane). */
  const newChatStarted = useCallback(
    async (paneId: string, lane: 'chat' | 'terminal', sent: boolean) => {
      if (!bridge) return;
      if (lane === 'terminal') claimOnOpenRef.current = paneId;
      try {
        applyPanes(await bridge.listPanes());
      } catch {
        /* the next poll lists it */
      }
      setSheet(null);
      selectTab(paneId);
      if (!sent) setToast(t('phone.nc.firstFailed'));
    },
    [bridge, applyPanes, selectTab, t],
  );

  // A risky ask of the chat you are in opens as a full card by itself. An ask of another chat never pulls you out of what you are reading.
  useEffect(() => {
    if (!bridge || !attention || sheetItem || activeView !== 'chat' || !activePane || active === ALL_TAB) return;
    const risky = attention.items.find((i) => i.pane?.id === active && isRiskyAsk(i) && !autoOpened.current.has(i.id));
    if (!risky) return;
    autoOpened.current.add(risky.id);
    setSheetItem(risky);
  }, [bridge, attention, sheetItem, activeView, activePane, active]);

  // The open agent's own card: floats over its terminal, or sits under its chat. In the chat, the questions its helpers ask sit under it too.
  const helperAskers = useMemo(() => {
    if (!attention || active === ALL_TAB) return [];
    const open = new Set(attention.items.filter((i) => i.state === 'open' && PROMPT_KINDS.includes(i.kind)).map((i) => i.pane?.id));
    return helpersAskingFor(registry.paneList, active, (id) => open.has(id));
  }, [attention, active, registry.paneList]);
  const dockCard = (helperPaneIds: string[], inChat = false) =>
    bridge && activePane && attention ? (
      <DockedCard
        snapshot={attention}
        paneId={active}
        helperPaneIds={helperPaneIds}
        paneName={labels.get(active)}
        minionPaneIds={helperPaneIds.filter((id) => isMinion(registry.paneList.find((p) => p.info.id === id)?.info))}
        bridge={bridge}
        canAnswer={canAnswer}
        autoFocus={deepLinked}
        inChat={inChat}
        onRefresh={refreshAttentionNow}
        onOpenPane={setActive}
        onOpenItem={(id) => {
          const next = attention.items.find((i) => i.id === id);
          if (next) setSheetItem(next);
        }}
      />
    ) : null;
  const dockedCard = dockCard([]);

  // Stop one agent from the drawer (long press on its row), and close one.
  const stopPane = useCallback(
    async (id: string): Promise<string | null> => {
      if (!bridge?.interruptPane) return t('phone.stop.failed');
      try {
        await bridge.interruptPane(id);
        return null;
      } catch (error) {
        return / -> 403/.test(errorSentence(error)) ? t('phone.stop.refused') : t('phone.stop.failed');
      }
    },
    [bridge, t],
  );
  const closePaneById = useCallback(
    async (id: string) => {
      if (!bridge) return;
      try {
        await bridge.killPane(id);
        if (active === id) setActive(ALL_TAB);
        applyPanes(await bridge.listPanes());
      } catch (error) {
        setToast(errorSentence(error));
      }
    },
    [bridge, active, applyPanes],
  );
  const locks = useMemo(() => Object.fromEntries(agentPanes.map((p) => [p.id, limitOf(paneRules.rules[p.id])])), [agentPanes, paneRules.rules]);
  const testNotification = useCallback(async () => {
    const result = await sendLocalTestNotification(t('phone.setup.testNotifTitle'), t('phone.setup.testNotifBody'));
    return result === 'sent'
      ? t('phone.setup.testSent')
      : result === 'no-permission'
        ? t('phone.setup.testNoPermission')
        : result === 'unsupported'
          ? t('phone.setup.pushUnsupported')
          : t('phone.setup.testFailed');
  }, [t]);

  const needsNow = needsPaneIds(agentPanes, attention);
  usePhoneTheme();
  // The number on the app icon: chats that need you.
  useAppBadge(needsNow.size);
  const usageTurns = usePlansTurns(plansTransport, drawer);
  const edgeSwipe = useEdgeSwipe(() => setDrawer(true), !drawer && sheet === null && !searchOpen);
  const activePaneInfo = agentPanes.find((p) => p.id === active);
  const headerNote = useProgressNote(active);
  const headerMeta = useChatMeta(active);
  const headerChat = useAcpPhoneState(bridge, active, activePaneInfo?.lane === ACP_LANE);
  const shellRef = useRef<HTMLDivElement>(null);
  usePhoneTextSize(shellRef);
  usePhoneMotion(shellRef);
  const behindRef = useRef<HTMLDivElement>(null);
  useInertWhile(behindRef, drawer || sheet !== null || searchOpen || sheetItem !== null || setupOpen);
  const headerNow = useNow(headerNote !== null);
  const headerTitle =
    active === ALL_TAB ? t('phone.overview') : activeCompanion ? activeCompanion.name : (labels.get(active) ?? activePaneInfo?.agent_type ?? '…');
  const headerStatus = activePaneInfo
    ? phoneStatus(t, {
        state: rowState(activePaneInfo, needsNow, attention),
        note: headerNote,
        now: headerNow,
        offline: phoneLink.kind === 'offline' || phoneLink.kind === 'asleep',
        asking: isAsking(attention, activePaneInfo.id),
        sending: headerMeta.sending,
        waking: !!headerChat && !headerChat.closed && (headerChat.phase === 'starting' || headerChat.phase === 'resuming'),
        doneMs: headerMeta.doneMs,
        stopped: headerMeta.stopped,
        total: headerMeta.total,
      })
    : null;

  if (inviteCode) {
    return (
      <div className="pwa-shell ph bg-pm-bg text-zinc-100">
        <PairInviteScreen
          pairingCode={inviteCode}
          onConnected={(url) => {
            clearPairingInviteFromUrl();
            markSetupPending();
            setSetupOpen(setupPending());
            setInviteCode(null);
            setBridgeUrl(url);
            setEditingUrl(false);
          }}
          onGiveUp={() => {
            clearPairingInviteFromUrl();
            setInviteCode(null);
          }}
        />
      </div>
    );
  }

  if (savedBridgeUrl && !bridgeUrl && !editingUrl) {
    // The first ask to the Worker (a moment): the same quiet line the app shows while it reconnects.
    return (
      <div className="pwa-shell ph bg-pm-bg text-zinc-100" data-testid="where-pending">
        <PhoneLinkLine kind="reconnecting" recovered={false} onPairAgain={() => setEditingUrl(true)} onRetry={() => undefined} />
      </div>
    );
  }

  if (!bridgeUrl || editingUrl) {
    return (
      <div className="pwa-shell ph bg-pm-bg text-zinc-100">
        <SetupScreen
          onConnect={(url) => {
            setBridgeUrl(url);
            setEditingUrl(false);
          }}
        />
      </div>
    );
  }

  return (
    <div ref={shellRef} className="pwa-shell pwa-shell--fit-visual ph" {...edgeSwipe}>
      <div ref={behindRef} className="flex h-full min-h-0 min-w-0 flex-col">
        <PhoneHeader
          title={headerTitle}
          status={headerStatus}
          agent={activePaneInfo ? { id: activePaneInfo.agent_type, name: agentLabel(agentListing, activePaneInfo.agent_type) } : null}
          waiting={waitingTotal(agentPanes, attention)}
          bridgeReady={bridgeReady}
          onMenu={() => setDrawer(true)}
          onNew={openNewAgentSheet}
          onBack={backTo && backTo !== active && panes.some((p) => p.id === backTo) ? { label: labels.get(backTo) ?? '…', go: () => selectTab(backTo) } : undefined}
          peek={
            activePane
              ? { view: activeView, canSwitch: chatAllowed && !isAcpPane, onView: selectView, onClose: () => void closeActive() }
              : undefined
          }
        />
        <PhoneLinkLine kind={phoneLink.kind} recovered={phoneLink.recovered} unpaired={neverPaired()} onPairAgain={() => setEditingUrl(true)} onRetry={() => resyncRef.current()} />
        {active !== ALL_TAB && stuck.get(active) && <StuckNote signal={stuck.get(active)!} />}
        {active !== ALL_TAB && previews[active]?.[0] && <PreviewNote preview={previews[active][0]} />}
        <main
          className="ph-main relative flex min-h-0 flex-1 flex-col"
          aria-label="Agent"
          onPointerDownCapture={activePane && activeView === 'terminal' ? onAgentPointerDown : undefined}
          onPointerUpCapture={activePane && activeView === 'terminal' ? onAgentPointerUp : undefined}
        >
          {active === ALL_TAB && bridgeReady && !landed && <PhoneQuiet kind="loading" />}
          {bridge && active === ALL_TAB && (landed || !bridgeReady) && (
            <AgentsOverview
              bridge={bridge}
              bridgeReady={bridgeReady}
              panes={overviewPanes}
              labels={labels}
              onOpen={selectTab}
              onNew={openNewAgentSheet}
              stuck={stuck}
              questionsRevision={questionsRev}
              attention={attention}
              canAnswer={canAnswer}
              onRefreshAttention={refreshAttentionNow}
              onOpenCard={(item) => setSheetItem(item)}
              setup={{ done: setupDone, total: SETUP_STEPS, onOpen: () => setSetupOpen(true) }}
            />
          )}
          {activeView === 'terminal' && dockedCard}
          {bridge && companionTransport && activeCompanion && (
            <CompanionHome
              key={activeCompanion.id}
              companion={activeCompanion}
              bridge={bridge}
              transport={companionTransport}
              abilities={{ ...abilities, canAnswer }}
              chatAllowed={chatAllowedFor(agentListing, activeCompanion.agentType)}
              onOpenCard={openCompanionCard}
              onChanged={companionList.applyView}
            />
          )}
          {activePane && !isAcpPane && (
            // Hidden, never unmounted, in the chat: unmounting would break the terminal's grid. `invisible` keeps its size.
            <div className={`flex min-h-0 flex-1 flex-col${activeView === 'chat' ? ' invisible' : ''}`} aria-hidden={activeView === 'chat'}>
            <BridgePaneTerminal
              key={`${active}:${resyncKey}`}
              pane={activePane.info}
              status={activePane.status}
              subscribePaneData={registry.subscribePaneData}
              transport={leasedTransport}
              title={`${labels.get(active) ?? activePane.info.agent_type}`}
              mobileInputDelayMs={settings.mobile_input_delay_ms}
              mobileInputVisible={settings.mobile_input_visible}
              disableMobileInput={!abilities.canType}
              onFitGrid={setFitGrid}
              refreshSignal={refreshSignal}
              keyboardResizesAgent={settings.mobile_keyboard_resizes_agent ?? false}
            />
            </div>
          )}
          {activePane && activeView === 'chat' && (
            <PhoneChatView
              key={active}
              bridge={bridge}
              paneId={active}
              canWatch={abilities.canWatch}
              canType={abilities.canType}
              sendBlock={composerBlock(activePane, activePane?.info.agent_type === 'shell', isAcpPane)}
              link={phoneLink.kind}
              working={activePane.status === 'running'}
              ruleLimit={limitOf(paneRules.rules[active])}
              acp={isAcpPane}
              canControl={canControl}
              canAnswer={canAnswer}
              above={
                <PhoneNeedsPill
                  snapshot={attention}
                  activePaneId={active}
                  bridge={bridge}
                  canAnswer={canAnswer}
                  onJump={jumpTo}
                  onRefresh={refreshAttentionNow}
                />
              }
              dock={
                isAcpPane ? (
                  <>
                    {bridge && <AcpPhoneDock bridge={bridge} paneId={active} canAnswer={canAnswer} canType={abilities.canType} labels={labels} questionsRevision={questionsRev} />}
                    {dockCard(helperAskers, true)}
                  </>
                ) : (
                  dockCard(helperAskers, true)
                )
              }
            />
          )}
          {active !== ALL_TAB && !isCompanionTab(active) && !activePane && (
            <PhoneQuiet kind="loading" compact text={t('phone.loadingAgent')} />
          )}
          {activePane && activeView === 'terminal' && abilities.typingNote && <TypingNote text={abilities.typingNote} />}
          {activePane && activeView === 'terminal' && inputRefused && inputRefused.paneId === active && (
            <InputRefusedNote text={inputRefused.text} />
          )}
        </main>
      </div>
      <PhoneDrawer
        open={drawer}
        onClose={() => setDrawer(false)}
        panes={agentPanes}
        labels={labels}
        agentName={(id) => agentLabel(agentListing, id)}
        attention={attention}
        active={active}
        bridgeReady={bridgeReady}
        companions={companions}
        onSelect={selectTab}
        locks={locks}
        onStopPane={stopPane}
        onClosePane={(id) => void closePaneById(id)}
        closed={closedChats}
        canReopen={canControl}
        onReopen={reopenClosed}
        bridge={bridge ?? undefined}
        usage={plansTransport ? { turns: usageTurns, onOpen: () => { setDrawer(false); setSheet('plans'); } } : undefined}
        onSearch={() => {
          setDrawer(false);
          setSearchOpen(true);
        }}
        onOverview={() => selectTab(ALL_TAB)}
        footExtra={deskApi ? <PhoneDeskSwitch api={deskApi} canControl={canControl} refreshKey={resyncKey} /> : undefined}
        onSettings={() => {
          setDrawer(false);
          setSheet('menu');
        }}
      >
        {nightApi && <NightSummary api={nightApi} canControl={canControl} refreshKey={resyncKey} />}
        {reviewApi && <ReviewSummary api={reviewApi} refreshKey={resyncKey} />}
      </PhoneDrawer>
      {searchOpen && bridge && (
        <PhoneSearch
          bridge={bridge}
          panes={panes}
          agentName={(id) => agentLabel(agentListing, id)}
          onOpenChat={(paneId) => {
            setSearchOpen(false);
            setPaneViews((cur) => ({ ...cur, [paneId]: 'chat' }));
            selectTab(tabOfPane(paneId));
          }}
          onClose={() => setSearchOpen(false)}
        />
      )}
      {sheet === 'new' && bridge && bridge.phoneNewChat && (
        <PhoneNewChat
          bridge={bridge}
          canControl={canControl}
          grid={lastFitGridRef.current ? { ...lastFitGridRef.current, viewer: VIEWER_ID } : null}
          shared={shared}
          onClose={() => {
            setSheet(null);
            clearShared();
          }}
          onStarted={(paneId, lane, sent) => {
            clearShared();
            void newChatStarted(paneId, lane, sent);
          }}
        />
      )}
      {sheet === 'new' && !(bridge && bridge.phoneNewChat) && (
        <NewAgentSheet
          entries={launchEntries}
          onClose={() => setSheet(null)}
          onSpawn={(type) => void spawnAgent(type)}
          spawning={spawning}
          error={spawnError}
        />
      )}
      {sheet === 'menu' && (
        <MenuSheet
          onClose={() => setSheet(null)}
          bridgeUrl={bridgeUrl}
          bridgeReady={bridgeReady}
          settings={settings}
          onPatchSettings={patchSettings}
          link={linkStats}
          echo={echoStats}
          activeLabel={activePane ? labels.get(active) ?? activePane.info.agent_type : null}
          onCloseActive={() => void closeActive()}
          onStopAll={() => {
            if (!bridge) return;
            bridge
              .stopAllPanes()
              .then((r) => setToast(r.stopped.length === 0 ? 'Nothing was running.' : `Stopped ${r.stopped.length} agent${r.stopped.length === 1 ? '' : 's'}.`))
              .catch((e) => setToast(errorSentence(e)));
          }}
          onEditConnection={() => {
            setEditingUrl(true);
            setSheet(null);
          }}
          onOpenPlans={() => setSheet('plans')}
          onOpenToday={settings.timeline_day_enabled && timelineTransport ? () => setSheet('today') : undefined}
          linkEvents={phoneLink.events}
          onOpenSetup={() => {
            setSheet(null);
            setSetupOpen(true);
          }}
          onTestNotification={testNotification}
          onOpenWhatsNew={() => {
            setSheet(null);
            whatsNew.open();
          }}
        />
      )}
      {setupOpen && bridgeUrl && (
        <PhoneSetupSteps
          baseUrl={bridgeUrl}
          onDone={() => {
            markSetupDone();
            setSetupRev((v) => v + 1);
            setSetupOpen(false);
          }}
        />
      )}
      {whatsNew.shown && (
        <PhoneWhatsNewSheet
          version={whatsNew.version}
          onClose={whatsNew.close}
          onTry={() => {
            // The only thing a phone can try is the look: the menu has the Display rows.
            whatsNew.close();
            setSheet('menu');
          }}
        />
      )}
      {sheet === 'plans' && plansTransport && <PhonePlans api={plansTransport} onClose={() => setSheet(null)} />}
      {sheet === 'today' && timelineTransport && (
        <PhoneToday
          api={timelineTransport}
          panes={panes.map((p) => ({ id: p.id, cwd: p.cwd ?? null, name: labels.get(p.id) ?? p.agent_type, status: p.status }))}
          agentName={defaultAgentName}
          onClose={() => setSheet(null)}
        />
      )}
      {bridge && sheetItem && (
        <CardSheet
          item={sheetItem}
          snapshot={attention ?? { v: 1, rev: 0, counts: { blocking: 0, ready: 0 }, items: [sheetItem] }}
          bridge={bridge}
          canAnswer={canAnswer}
          labels={labels}
          onRefresh={refreshAttentionNow}
          onClose={() => setSheetItem(null)}
          onOpenPane={(id) => {
            setSheetItem(null);
            setActive(id);
          }}
        />
      )}
      {toast && (
        <div className="ph-toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}
