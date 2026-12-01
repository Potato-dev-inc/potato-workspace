// The chat of one agent pane on the phone: the same view the desktop has (SessionChatView), fed by
// `GET /panes/{id}/chat?since=<rev>` every 1.5 s while this view and the page are visible. Each answer carries
// only what changed since the last one; `reset` drops the list held. It never touches the pane's size (the
// terminal under it keeps its own lease rules). The message box at the bottom sends through the PC's bridge
// (`paneOutbox-bridge.ts`) and needs the `type` cap; without it the box is replaced by one plain line.
// Phone part 2 adds: the last chat stays readable (greyed, "as of HH:MM") when the PC cannot be reached, messages typed then wait
// and ask before they are sent, Send turns into Stop while the agent works ("Stopped · Continue" for 10 s after), and an agent the
// PC's remote rule keeps this phone out of shows one sentence and "Ask the PC for control" instead of the box.
import { errorSentence } from '../../lib/sayError';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { t as translate, useT } from '../../i18n';
import type { BridgeClient } from '../../lib/bridge-types';
import { bridgeOutboxTransport } from '../../lib/paneOutbox-bridge';
import { sentFromLines, useDeviceNames } from '../../lib/deviceNames';
import { groupTurns, mergeItems, type GroupedChat, type ChatItem, type ChatSource, type SessionChatState } from '../../lib/sessionChatModel';
import { usePaneOutbox } from '../../hooks/usePaneOutbox';
import { usePendingBubbles } from '../../hooks/usePendingBubbles';
import { useOfflineQueue } from '../../hooks/useOfflineQueue';
import { canReach, type LinkKind } from '../../lib/phone-link';
import { readChatCache, writeChatCache } from '../../lib/phone-chat-cache';
import { writeDraft } from '../../lib/composerDraft';
import type { PictureSource, RemoteDraft } from '../../lib/chatMore';
import { useEarlier } from '../../hooks/useEarlier';
import type { RuleLimit } from '../../lib/pane-rule-view';
import { PendingMessages } from '../chat/PendingMessages';
import { MessageActionsSheet, type PressedMessage } from './MessageActions';
import { PhoneAnswerLines, PhoneDockContext, usePhoneDockState } from './PhoneBottomRegion';
import { PhoneComposer } from './PhoneComposer';
import { PhonePicker } from './PhonePicker';
import type { ChatAttachment } from '../../lib/attachFiles';
import { publishProgress, progressOf } from '../../lib/phone-progress';
import { labelFromMessage, publishChatMeta } from '../../lib/phone-chatmeta';
import { currentPlan } from '../chat/PlanCard';
import { quickRepliesFor } from '../../lib/phone-quick';
import { lastAnswer } from '../../lib/phone-result';
import { uploadFile } from '../../lib/phone-upload';
import { PhoneProgress } from './PhoneProgress';
import { ResultCard } from './PhoneResult';
import { PhoneConversation } from './PhoneConversation';
import { ChatAnswerContext } from '../chat/chatAnswer';
import { PhoneArtifactScreen } from './PhoneArtifact';
import type { ArtifactRef } from '../../lib/artifacts';
import { PhoneNoControl } from './PhoneNoControl';
import { PhoneRuleLine } from './PhoneRuleLine';
import { PhoneQueueBar } from './PhoneQueueBar';
import { PhoneStoppedBar } from './PhoneStoppedBar';
import '../../styles/phone-chat.css';

/** How often the PC is asked while the chat is on screen. */
export const POLL_MS = 1500;
/** Items kept in the list; the oldest go first. The PC sends at most 300 at once; "Show earlier" can bring more (the PC's own window is 4000). */
const MAX_KEPT = 4000;

// The notes are read when they are shown, so they follow the phone's language.
export const NO_WATCH_NOTE = 'This phone cannot read chats.';
export const NO_SEND_NOTE = "This phone cannot send messages. On your PC, open Connect > Paired phones and turn on 'Use the terminal'.";

interface Status {
  state: SessionChatState;
  reason: string | null;
  waitingFor: string | null;
  source: ChatSource | null;
}

const LOADING: Status = { state: 'loading', reason: null, waitingFor: null, source: null };

function sameStatus(a: Status, b: Status): boolean {
  return a.state === b.state && a.reason === b.reason && a.waitingFor === b.waitingFor && a.source === b.source;
}

function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || document.visibilityState !== 'hidden');
  useEffect(() => {
    const onChange = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  return visible;
}

/** The PC refused this phone (no `watch`) or the pane is gone: asking again changes nothing. */
function refusalOf(error: unknown): string | null {
  const text = errorSentence(error);
  if (/ -> 403/.test(text)) return translate('phone.conv.noWatch');
  if (/ -> 404/.test(text)) return translate('phone.conv.gone');
  return null;
}

export function PhoneChatView({
  bridge,
  paneId,
  canWatch,
  canType,
  sendBlock = null,
  dock,
  above,
  link = 'connected',
  working = false,
  ruleLimit = null,
  acp = false,
  canControl = false,
  canAnswer = true,
  companion = false,
}: {
  bridge: BridgeClient | null;
  paneId: string;
  /** This phone may read pane text (`watch`). Without it nothing is asked. */
  canWatch: boolean;
  /** This phone may send messages to the agent (`type`). Without it the box is replaced by one line. */
  canType: boolean;
  /** Why the message box is switched off (shown instead of a hint), or null. */
  sendBlock?: string | null;
  /** What waits on the person (the docked card), under the conversation. */
  dock?: ReactNode;
  /** Between the dock and the message box: the "needs you" pill. */
  above?: ReactNode;
  /** How the phone is connected. Anything but `connected` greys the chat and keeps new messages on the phone. */
  link?: LinkKind;
  /** The agent is working now (Send is Stop while nothing is typed). */
  working?: boolean;
  /** The PC's remote rule for this agent keeps this phone from typing (`off` and `watch` and `answer`), or null. */
  ruleLimit?: RuleLimit | null;
  /** This pane is a chat session over ACP: the box gets the settings picker (model, mode, effort). */
  acp?: boolean;
  /** This phone may change the agent's settings (`control`). */
  canControl?: boolean;
  /** This phone may answer the agent's questions (`answer`). Without it a line above the box says so. */
  canAnswer?: boolean;
  /** A companion's chat: no model pill (it has no model to pick) and no "read from the screen" line. */
  companion?: boolean;
}) {
  const cached = useMemo(() => readChatCache(paneId), [paneId]);
  const [items, setItems] = useState<ChatItem[]>(cached?.items ?? []);
  const [status, setStatus] = useState<Status>(LOADING);
  /** The page the person opened from a card (full screen), if any. */
  const [openPage, setOpenPage] = useState<{ ref: ArtifactRef; title: string } | null>(null);
  /** When the list on screen was last read from the PC. */
  const [readAt, setReadAt] = useState<number | null>(cached?.at ?? null);
  const visible = usePageVisible();
  const reach = canReach(link);
  /** The newest revision seen: the next question is "what changed since this". */
  const revRef = useRef<number | undefined>(undefined);
  const heldRef = useRef(items.length);
  heldRef.current = items.length;
  const paneRef = useRef(paneId);
  if (paneRef.current !== paneId) {
    paneRef.current = paneId;
    revRef.current = undefined;
  }

  // A different pane starts from nothing (or from what the phone kept of it).
  useEffect(() => {
    const kept = readChatCache(paneId);
    setItems(kept?.items ?? []);
    setReadAt(kept?.at ?? null);
    setStatus(LOADING);
  }, [paneId]);

  useEffect(() => {
    if (!bridge?.paneChat || !canWatch || !visible) return;
    let live = true;
    let timer = 0;
    const ask = bridge.paneChat.bind(bridge);

    const show = (next: Status) => setStatus((prev) => (sameStatus(prev, next) ? prev : next));

    const tick = async () => {
      let again = true;
      try {
        const reply = await ask(paneId, revRef.current);
        if (!live) return;
        setReadAt(Date.now());
        if (!reply.available) {
          revRef.current = undefined;
          setItems((prev) => (prev.length === 0 ? prev : []));
          show({ state: 'unavailable', reason: reply.reason, waitingFor: null, source: null });
        } else {
          revRef.current = reply.rev;
          if (reply.reset || reply.items.length > 0) {
            setItems((prev) => mergeItems(prev, reply.items, reply.reset).slice(-MAX_KEPT));
          }
          show({ state: 'ready', reason: null, waitingFor: reply.waitingFor ?? null, source: reply.source ?? 'file' });
        }
      } catch (error) {
        if (!live) return;
        const refused = refusalOf(error);
        if (refused) {
          again = false;
          show({ state: 'unavailable', reason: refused, waitingFor: null, source: null });
        } else if (revRef.current === undefined) {
          // Never loaded this visit: the chat the phone kept is shown, else one plain sentence.
          if (heldRef.current > 0) show({ state: 'ready', reason: null, waitingFor: null, source: 'file' });
          else show({ state: 'unavailable', reason: translate('phone.conv.unreachable'), waitingFor: null, source: null });
        }
      }
      if (live && again) timer = window.setTimeout(() => void tick(), POLL_MS);
    };
    void tick();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [bridge, paneId, canWatch, visible]);

  // What was read is kept on the phone, so the last chat is still there when the PC is not.
  useEffect(() => {
    if (!reach || items.length === 0) return;
    const timer = window.setTimeout(() => writeChatCache(paneId, items, readAt ?? Date.now()), 2000);
    return () => window.clearTimeout(timer);
  }, [paneId, items, readAt, reach]);

  // "Show earlier messages": older items from the chat's journal on the PC (a chat session; the PC refuses a locked agent).
  const fetchEarlier = useMemo(() => (bridge?.paneChatEarlier && canWatch ? (before: string, limit: number) => bridge.paneChatEarlier!(paneId, before, limit) : null), [bridge, paneId, canWatch]);
  const earlier = useEarlier({ key: paneId, ready: status.state === 'ready', supported: status.source === 'acp', items, setItems, fetchPage: fetchEarlier });
  // Pictures the agent names come through the same checks on the PC.
  const pictures = useMemo<PictureSource | null>(
    () => (bridge?.panePicture && canWatch ? { key: `phone:${paneId}`, load: (path) => bridge.panePicture!(paneId, path) } : null),
    [bridge, paneId, canWatch],
  );

  const lastGrouped = useRef<GroupedChat | null>(null);
  const grouped = useMemo(() => (lastGrouped.current = groupTurns(items, lastGrouped.current)), [items]);
  // "from Ren's PC" under a message another device sent; the names are the PC's own record of its devices.
  const namesLoader = useMemo(() => (bridge?.deviceNames ? () => bridge.deviceNames!() : null), [bridge]);
  const deviceNames = useDeviceNames(namesLoader);
  const sentFrom = useMemo(() => sentFromLines(grouped.turns, deviceNames), [grouped.turns, deviceNames]);

  // The message box: its messages come over the bridge, and it needs to read the list (`watch`) as well as send.
  const canSend = canWatch && canType && ruleLimit === null;
  const outboxTransport = useMemo(() => (bridge ? bridgeOutboxTransport(bridge) : null), [bridge]);
  const outbox = usePaneOutbox(outboxTransport, paneId, canSend, true);
  const userTexts = useMemo(() => grouped.turns.flatMap((turn) => (turn.user ? [turn.user.text] : [])), [grouped.turns]);
  const { bubbles, hide } = usePendingBubbles(outbox.messages, userTexts);
  const pending = canSend ? <PendingMessages messages={bubbles} onCancel={outbox.cancel} onHold={outbox.hold} onEdit={outbox.edit} onHide={hide} onRetry={outbox.send} onStartFresh={canType && bridge?.acpCancel ? () => void bridge.acpCancel?.(paneId).catch(() => undefined) : undefined} /> : undefined;
  const t = useT();
  const dockState = usePhoneDockState(paneId);

  // Typed while the PC cannot be reached: kept on the phone, asked about when the PC is back.
  const queue = useOfflineQueue(paneId, t('phone.queue.full'));
  const sendOrKeep = useCallback(
    (text: string, attachments?: ChatAttachment[]) => {
      // Files went to the PC when they were added, so a message with files needs the PC now; plain text can wait on the phone.
      if (attachments && attachments.length > 0) return reach ? outbox.send(text, attachments) : Promise.resolve(t('phone.attach.offline'));
      return reach ? outbox.send(text) : Promise.resolve(queue.add(text));
    },
    [reach, outbox, queue, t],
  );

  // Photos and files (the "+" menu) go to the PC first; the PC needs to be reachable and to take files.
  const upload = useMemo(
    () => (bridge?.uploadPaneFile && reach ? (file: File) => uploadFile(bridge, paneId, file, t('phone.attach.failed')) : null),
    [bridge, paneId, reach, t],
  );
  // Quick replies and "Ask to fix" fill the box; the person presses Send.
  const [fill, setFill] = useState<{ text: string; nonce: number } | null>(null);
  const fillBox = useCallback((text: string) => setFill((prev) => ({ text, nonce: (prev?.nonce ?? 0) + 1 })), []);
  const lastTurn = grouped.turns[grouped.turns.length - 1] ?? null;
  const idle = !working && lastTurn !== null && lastTurn.end !== null;
  const quick = useMemo(() => (idle && lastTurn ? quickRepliesFor(status.waitingFor ?? lastAnswer(lastTurn)) : []), [idle, lastTurn, status.waitingFor]);

  // The progress line: what the agent does now. The drawer row shows the same note.
  const progress = useMemo(() => (working && status.state === 'ready' ? progressOf(grouped.turns, status.source, Date.now()) : null), [working, status.state, status.source, grouped.turns]);
  useEffect(() => {
    publishProgress(paneId, progress);
  }, [paneId, progress]);
  useEffect(() => () => publishProgress(paneId, null), [paneId]);
  // What the header and drawer say about this chat: a message on its way, how long the last turn took, the plan size, a label.
  const sending = outbox.messages.some((m) => m.state === 'sending');
  const lastEnded = lastTurn?.end ? lastTurn : null;
  const stopped = !working && (lastEnded?.ending?.reason === 'stopped' || lastEnded?.outcome === 'interrupted');
  const planTotal = useMemo(() => currentPlan(grouped.turns).length || null, [grouped.turns]);
  const firstText = grouped.turns.find((turn) => turn.user)?.user?.text ?? null;
  useEffect(() => {
    publishChatMeta(paneId, { sending, doneMs: working ? null : (lastEnded?.durationMs ?? null), stopped, total: planTotal, label: labelFromMessage(firstText) });
  }, [paneId, sending, working, lastEnded?.durationMs, stopped, planTotal, firstText]);
  const readAll = useCallback((turnId: string) => {
    const node = document.querySelector(`[data-turn-id="${turnId.replace(/["\\]/g, '')}"]`);
    node?.scrollIntoView?.({ block: 'start' });
  }, []);
  const result =
    idle && lastTurn && status.state === 'ready' ? (
      <ResultCard key={paneId} bridge={bridge} paneId={paneId} turn={lastTurn} onAskFix={fillBox} onReadAll={readAll} />
    ) : null;

  // Stop: the turn is interrupted on the PC. "Stopped · Continue" stays 10 seconds.
  const [stoppedBar, setStoppedBar] = useState(false);
  useEffect(() => setStoppedBar(false), [paneId]);
  const onStop = useMemo(() => {
    if (!bridge?.interruptPane || !reach) return undefined;
    return async () => {
      try {
        await bridge.interruptPane!(paneId);
        setStoppedBar(true);
        return null;
      } catch (error) {
        return / -> 403/.test(errorSentence(error)) ? t('phone.stop.refused') : errorSentence(error, t('phone.stop.failed'));
      }
    };
  }, [bridge, paneId, reach, t]);
  const goneBar = useCallback(() => setStoppedBar(false), []);

  const askControl = useCallback(() => (bridge?.askControl ? bridge.askControl(paneId) : Promise.reject(new Error('no route -> 404'))), [bridge, paneId]);

  // A long press on a message: Copy, Select text, Share; on yours also Edit and send again, and Retry (a new message).
  const [pressed, setPressed] = useState<PressedMessage | null>(null);
  const [editSeed, setEditSeed] = useState(0);
  const onEdit = useCallback(
    (text: string) => {
      writeDraft(paneId, text);
      setEditSeed((n) => n + 1);
    },
    [paneId],
  );
  const onRetry = useCallback(
    async (text: string): Promise<string | null> => {
      try {
        const refused = await sendOrKeep(text);
        return refused ?? null;
      } catch (error) {
        return errorSentence(error, t('phone.msg.retryFailed'));
      }
    },
    [sendOrKeep, t],
  );
  const actions = canSend ? { onEdit, onRetry } : {};

  const pill =
    acp && bridge?.acpSession ? (
      <PhonePicker bridge={bridge} paneId={paneId} canControl={canControl} fallbackLabel={grouped.model ? t('phone.composer.model', { name: grouped.model }) : t('phone.composer.modelUnknown')} />
    ) : companion ? null : undefined;

  // Tells the PC this phone is typing in a chat (only a chat session over ACP has the route; a refusal is not shown here).
  const isAcpChat = status.source === 'acp';
  const onTyping = useMemo(() => (isAcpChat && bridge?.acpTyping ? () => void bridge.acpTyping!(paneId).catch(() => undefined) : undefined), [isAcpChat, bridge, paneId]);
  // The half-written message follows the person between this phone and the PC (kept by the PC; the PC refuses a locked agent).
  const remoteDraft = useMemo<RemoteDraft | null>(
    () =>
      bridge?.paneDraft && bridge.setPaneDraft && reach && canSend
        ? {
            read: async () => (await bridge.paneDraft!(paneId)).text ?? '',
            write: (text) => void bridge.setPaneDraft!(paneId, text).catch(() => undefined),
          }
        : null,
    [bridge, paneId, reach, canSend],
  );

  const composer = ruleLimit !== null ? (
    <PhoneNoControl limit={ruleLimit} onAsk={askControl} />
  ) : canSend ? (
    <PhoneComposer key={`${paneId}:${editSeed}`} onSend={sendOrKeep} blockedReason={sendBlock} draftKey={paneId} model={grouped.model} working={working} onStop={onStop} pill={pill} upload={upload} quick={quick} fill={fill} asking={!!status.waitingFor} offline={!reach} remoteDraft={remoteDraft} onTyping={onTyping} />
  ) : (
    <p className="ph-chat-send-off" data-testid="phone-chat-no-send">{t('phone.conv.noSend')}</p>
  );
  const bars = (
    <>
      {stoppedBar && <PhoneStoppedBar onContinue={() => outbox.send(t('phone.stopped.continueText'))} onGone={goneBar} />}
      <PhoneQueueBar waiting={queue.waiting} reachable={reach} onSend={() => queue.sendAll((text) => outbox.send(text))} onDiscard={queue.discard} onRemove={queue.remove} onEdit={queue.edit} />
      {above}
      {/* A rule from the PC is said by the box itself (PhoneNoControl); this line is for what this phone may not do while it can type. */}
      {canSend && <PhoneRuleLine limit={null} canControl={canControl} canAnswer={canAnswer} />}
    </>
  );

  if (!canWatch) {
    return (
      <div className="ph-chat" data-testid="phone-chat">
        <p className="ph-chat-plain">{t('phone.conv.noWatch')}</p>
        {dock}
        {ruleLimit !== null ? composer : !canType && <p className="ph-chat-send-off" data-testid="phone-chat-no-send">{t('phone.conv.noSend')}</p>}
      </div>
    );
  }
  return (
    <div className="ph-chat" data-testid="phone-chat">
      <PhoneDockContext.Provider value={dockState.state}>
      <ChatAnswerContext.Provider value={canSend ? sendOrKeep : null}>
      <PhoneConversation
        state={status.state}
        reason={status.reason}
        waitingFor={status.waitingFor}
        source={status.source}
        turns={grouped.turns}
        dock={dock}
        pending={pending}
        progress={<PhoneProgress note={progress} />}
        after={<><PhoneAnswerLines lines={dockState.lines} />{result}</>}
        above={bars}
        composer={composer}
        staleAt={!reach && readAt !== null && grouped.turns.length > 0 ? readAt : null}
        onPressMessage={setPressed}
        sentFrom={sentFrom}
        chatId={paneId}
        hideScreenNote={companion}
        onOpenArtifact={bridge?.paneArtifact ? (ref, title) => setOpenPage({ ref, title }) : undefined}
        earlier={earlier}
        pictures={pictures}
      />
      </ChatAnswerContext.Provider>
      </PhoneDockContext.Provider>
      {openPage && <PhoneArtifactScreen bridge={bridge} paneId={paneId} id={openPage.ref.id} version={openPage.ref.version} title={openPage.title} onClose={() => setOpenPage(null)} />}
      {pressed && <MessageActionsSheet message={pressed} handlers={actions} onClose={() => setPressed(null)} />}
    </div>
  );
}
