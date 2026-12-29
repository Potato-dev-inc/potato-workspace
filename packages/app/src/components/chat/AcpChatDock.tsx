// What a chat session over ACP adds under its conversation: the agent's permission questions as cards (the Inbox's own
// decision card, with the agent's real options), and the strips that carry a real action (stopped, interrupted,
// quiet). The plain "Working…" and its Stop live in the message box (ChatComposer). While a question is open it also holds the
// small switch that lets an agent answer these questions (off by default).
import { useEffect, useMemo, useState } from 'react';
import { useAcpStop, type AcpStop } from '../../hooks/useAcpStop';
import type { CockpitApi } from '../../hooks/useCockpit';
import { useAcpChatState } from '../../hooks/useAcpChatState';
import { driveStrip, errorSentence, interruptedStrip, agentOnlyCards, permissionCards, quietStrip, runStrip, stoppedStrip, tauriAcpChatApi, type AcpChatApi } from '../../lib/acpChat';
import { kindWords, permissionOf } from '../../lib/decisionCard';
import { DecisionCard, type DecisionAnswer } from './DecisionCard';
import { AskUserCard, isPlainAsk } from './AskUserCard';
import { ConsentCard } from '../cockpit/ConsentCard';
import { AgentAnsweringSwitch } from './AgentAnsweringSwitch';
import { ErrorCard } from '../common/ErrorCard';
import { useT } from '../../i18n';
import { SignInFixCard } from '../acp/SignInFixCard';
import { lentPaneOf, lentSignedOutText } from '../lend/LentChip';
import { activeLendTo } from '../../lib/lend';
import { startOnLend } from '../../lib/startOnLend';
import { useLend } from '../lend/useLend';
import { pushComposerInsert } from '../../lib/composer-insert';
import { clearMark } from '../../lib/signInMark';
import '../../styles/cockpit-acp.css';

export function AcpChatDock({ c, paneId, paneName, api = tauriAcpChatApi, stopper }: { c: CockpitApi; paneId: string; paneName: string; api?: AcpChatApi; /** The Stop the message box shares (PaneView); without it the dock keeps its own. */ stopper?: AcpStop }) {
  const t = useT();
  const state = useAcpChatState(paneId, true, api);
  const running = !!state?.turnInFlight;
  // The person pressed Stop: the box reads "Stopping…" at once, before the backend's state event comes back.
  const own = useAcpStop(paneId, running, api);
  const { asked, stop } = stopper ?? own;
  // The sign-in without a terminal (a hidden pane); an api that has none keeps the card's older "open the terminal" route.
  const signInDriver = useMemo(() => api.signIn?.(paneId), [api, paneId]);

  // The adapter stopped by itself: one line with the reason and one button. Restart is the person's call.
  const [restarting, setRestarting] = useState(false);
  const [restartError, setRestartError] = useState<string | null>(null);
  const stopped = stoppedStrip(state);
  useEffect(() => {
    if (!stopped) {
      setRestarting(false);
      setRestartError(null);
    }
  }, [stopped]);
  const restart = () => {
    if (!api.restart || restarting) return;
    setRestarting(true);
    setRestartError(null);
    api
      .restart(paneId)
      .catch((e) => setRestartError(errorSentence(e)))
      .finally(() => setRestarting(false));
  };

  // The app closed in the middle of a turn: the words are all there; Continue is the person's click.
  const [continuing, setContinuing] = useState(false);
  const [continueError, setContinueError] = useState<string | null>(null);
  const interrupted = interruptedStrip(state);
  useEffect(() => {
    if (!interrupted) {
      setContinuing(false);
      setContinueError(null);
    }
  }, [interrupted]);
  const continueTurn = () => {
    if (!api.continueTurn || continuing) return;
    setContinuing(true);
    setContinueError(null);
    api
      .continueTurn(paneId, state?.interruptedRequest)
      .catch((e) => setContinueError(errorSentence(e)))
      .finally(() => setContinuing(false));
  };

  // A chat that runs on a sign-in lent by my other PC ("Use my own agents"): when that PC does not answer, the chat is paused, not broken.
  // Seen from the PC that runs the agent (the lend is its borrowed one); Continue is the same ordinary message as after a closed app.
  const lendHandle = useLend();
  const lent = lentPaneOf(lendHandle, paneId);
  const paused = lent?.active && !lent.mine && lent.grant.problem_kind === 'unreachable' ? lent.grant : null;
  const pausedText = paused ? (paused.peer_device_name ? t('myAgents.paused', { name: paused.peer_device_name }) : t('myAgents.pausedBack')) : null;
  const [pausedBusy, setPausedBusy] = useState(false);
  const [pausedError, setPausedError] = useState<string | null>(null);
  const continuePaused = () => {
    if (!api.continueTurn || pausedBusy) return;
    setPausedBusy(true);
    setPausedError(null);
    api
      .continueTurn(paneId)
      .catch((e) => setPausedError(errorSentence(e)))
      .finally(() => setPausedBusy(false));
  };

  // Another device (a phone, another PC) sends or types here: say so, with "Take back" (this PC drives again).
  const stateAt = useMemo(() => Date.now(), [state]);
  const [now, setNow] = useState(() => Date.now());
  const drive = driveStrip(state, now, stateAt);
  const typingUntil = drive?.until ?? null;
  useEffect(() => {
    if (typingUntil === null) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, typingUntil - Date.now()) + 50);
    return () => window.clearTimeout(timer);
  }, [typingUntil]);
  const [takingBack, setTakingBack] = useState(false);
  const [takeBackError, setTakeBackError] = useState<string | null>(null);
  const takeBack = () => {
    if (!api.takeBack || takingBack) return;
    setTakingBack(true);
    setTakeBackError(null);
    api
      .takeBack(paneId)
      .catch(() => setTakeBackError(t('drive.takeBackFailed')))
      .finally(() => setTakingBack(false));
  };

  const listed = permissionCards(c.asked.questions, paneId, state && !state.closed ? (state.permissions ?? []).map((p) => p.questionId) : []);
  // A minion's ask kept for its agent is in no question list, but whoever opens this chat must be able to answer it.
  const cards = listed.length > 0 || !state || state.closed ? listed : agentOnlyCards(state, paneId);
  const asks = c.asked.questions.filter((q) => q.pane_id === paneId && isPlainAsk(q));
  // Another agent asks to loosen this one's permissions, or an outside app asks to take control of it: asked here, in the chat it is about.
  const modeAsks = c.asked.questions.filter((q) => (q.consent?.action === 'permission_mode' || q.consent?.action === 'control_chat') && q.consent.pane_id === paneId && q.state === 'pending');
  const autoAllow = state && !state.closed ? (state.autoAllow ?? []) : [];
  // "Don't ask again" first tells the chat to remember the kind, then answers; a refusal still lets the answer go.
  const answerCard = (id: string, { choiceId, remember }: DecisionAnswer, kind: string | null) => {
    const send = () => void c.asked.answerQuestion(id, { choice_id: choiceId });
    if (remember && kind && api.setAutoAllow) api.setAutoAllow(paneId, kind, true).then(send, send);
    else send();
  };
  const turnBackOn = (kind: string) => {
    api.setAutoAllow?.(paneId, kind, false).catch(() => undefined);
  };
  // A waiting state with no card to answer is a bug state: after a short grace (the card is on its way) say so and
  // give the person a way out, instead of a chat that waits for nothing.
  const waitingNoCard = !!state && !state.closed && state.phase === 'needs_input' && cards.length === 0;
  const [orphan, setOrphan] = useState(false);
  useEffect(() => {
    if (!waitingNoCard) {
      setOrphan(false);
      return;
    }
    const timer = window.setTimeout(() => {
      console.warn('acp chat: waiting for an answer with no card on screen', paneId);
      setOrphan(true);
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [waitingNoCard, paneId]);
  const quiet = quietStrip(state, asked);
  const strip = quiet ? null : runStrip(state, asked);
  // On a lent sign-in the far PC has no sign-in of its own to fix: its card would sign in THAT PC's agent. The strip below says whose sign-in ended.
  const signIn = state && !state.closed && state.signIn?.needed && !lent ? state : null;
  // A far chat that runs on that PC's own login, signed out, while this PC has an active lend of the agent to that PC: offer the lend.
  const farNode = /^dev:([^:]+):/.exec(paneId)?.[1];
  const farLend = signIn && farNode && !lent ? activeLendTo(lendHandle.state?.grants ?? [], lendHandle.now, farNode, signIn.agent) : undefined;
  const lentSignedOut = lent && state && !state.closed && state.signIn?.needed ? lentSignedOutText(lent, t) : null;
  // The first other agent that can open a visible chat or terminal; none: the card offers only "Sign in again".
  const otherAgent = signIn ? (c.launchEntries ?? []).find((e) => e.type !== signIn.agent && !e.disabled && !e.shell) : undefined;
  // The agent itself asked for a sign-in: an "I'm signed in" mark the person set (this computer only) is wrong now.
  const signInAgent = signIn?.agent;
  useEffect(() => {
    if (signInAgent) clearMark(signInAgent);
  }, [signInAgent]);
  const waking = !quiet && strip?.waking ? strip : null;
  if (cards.length === 0 && asks.length === 0 && modeAsks.length === 0 && !waking && !quiet && !signIn && !lentSignedOut && !stopped && !interrupted && autoAllow.length === 0 && !orphan && !drive && !paused) return null;
  const keepWaiting = () => {
    api.keepWaiting?.(paneId).catch(() => undefined);
  };
  return (
    <div className="ck-dock ck-acp-dock" data-testid="acp-dock">
      {drive && (
        <div className="ck-acp-strip" data-testid="acp-drive" data-drive={drive.typing ? 'typing' : 'driving'}>
          <span className="ck-acp-strip-text" role="status">
            {takeBackError ?? drive.text}
          </span>
          {api.takeBack && (
            <button type="button" className="ck-btn ck-btn--secondary ck-acp-stop" onClick={takeBack} disabled={takingBack}>
              {takingBack ? t('drive.takingBack') : t('drive.takeBack')}
            </button>
          )}
        </div>
      )}
      {cards.slice(0, 1).map((q) => {
        const permission = permissionOf(q, state?.permissions);
        return (
          <DecisionCard
            key={q.id}
            q={q}
            permission={permission}
            label={state?.label ?? paneName}
            waiting={cards.length - 1}
            canRememberHere={!!api.setAutoAllow}
            onAnswer={(answer) => answerCard(q.id, answer, permission?.toolKind ?? null)}
            onDismiss={() => void c.asked.dismissQuestion(q.id)}
          />
        );
      })}
      {modeAsks.slice(0, 1).map((q) => (
        <ConsentCard key={q.id} q={q} paneName={paneName} now={c.now} onAnswer={(a) => void c.asked.answerQuestion(q.id, a)} />
      ))}
      {asks.slice(0, 1).map((q) => (
        <AskUserCard key={q.id} q={q} onAnswer={(a) => void c.asked.answerQuestion(q.id, a)} onDismiss={() => void c.asked.dismissQuestion(q.id)} />
      ))}
      {cards.length > 0 && <AgentAnsweringSwitch paneId={paneId} state={state} api={api} />}
      {signIn && (
        <SignInFixCard
          label={signIn.label}
          agentId={signIn.agent}
          way={signIn.signIn?.way ?? null}
          hint={signIn.signIn?.hint ?? ''}
          kept={signIn.signIn?.text ?? null}
          other={otherAgent ? { id: otherAgent.type, label: otherAgent.label } : null}
          // The agent's own terminal, in a normal pane (the same sign-in the terminal uses).
          onOpen={() => c.newAgent(signIn.agent, undefined, false, c.registry.panes.get(paneId)?.info.cwd, undefined, 'terminal')}
          // Without a terminal: the same sign-in in a hidden pane, folded under Details (the older route above stays for an api with none).
          signIn={signInDriver}
          onUseLend={
            farLend
              ? async () => {
                  // A new chat in the same project: that PC runs it on the lend while its own login is out. The kept words wait in its message box.
                  const id = await startOnLend({ start: api.start, agent: signIn.agent, info: c.registry.panes.get(paneId)?.info, pcName: farLend.peer_device_name });
                  c.select(id);
                  if (signIn.signIn?.text) pushComposerInsert(id, signIn.signIn.text);
                }
              : undefined
          }
          onRetry={() => api.retrySignIn?.(paneId)}
          onUseOther={async (id, kept) => {
            const opened = await c.newAgent(id, undefined, false, c.registry.panes.get(paneId)?.info.cwd);
            // Nothing is sent: the kept words wait in the new chat's message box for the person to read and send.
            if (opened && kept) pushComposerInsert(opened, kept);
          }}
        />
      )}
      {lentSignedOut && (
        <div className="ck-acp-strip" data-testid="acp-lent-signin">
          <span className="ck-acp-strip-text" role="status">
            {lentSignedOut}
          </span>
        </div>
      )}
      {paused && (
        <div className="ck-acp-strip" data-testid="acp-paused">
          <span className="ck-acp-strip-text" role="status">
            {pausedError ? `${pausedText} ${pausedError}` : pausedText}
          </span>
          {api.continueTurn && !running && (
            <button type="button" className="ck-btn ck-btn--secondary ck-acp-stop" onClick={continuePaused} disabled={pausedBusy}>
              {pausedBusy ? t('myAgents.continuing') : t('myAgents.continue')}
            </button>
          )}
        </div>
      )}
      {waking && (
        <div className="ck-acp-strip" data-testid="acp-waking">
          <span className="ck-acp-strip-text" role="status">
            {t('chat.waking')}
          </span>
        </div>
      )}
      {interrupted && !strip && (
        <div className="ck-acp-strip" data-testid="acp-interrupted">
          <span className="ck-acp-strip-text" role="status">
            {continueError ? `${t('pending.appClosed')} ${continueError}` : t('pending.appClosed')}
          </span>
          {api.continueTurn && (
            <button type="button" className="ck-btn ck-btn--secondary ck-acp-stop" onClick={continueTurn} disabled={continuing}>
              {continuing ? t('pending.sending') : t('pending.continue')}
            </button>
          )}
        </div>
      )}
      {stopped && !strip && (
        <ErrorCard
          testId="acp-stopped"
          compact
          who={state?.label ?? paneName}
          what={restartError ? `${stopped.text}. ${restartError}` : stopped.text}
          can={t('flow.error.chatStopped.can')}
          details={state?.exit?.reason ?? null}
          action={api.restart ? { label: restarting ? t('flow.error.chatStopped.restarting') : restartError ? t('flow.error.chatStopped.retry') : t('flow.error.chatStopped.restart'), onClick: restart, disabled: restarting } : undefined}
        />
      )}
      {orphan && waitingNoCard && (
        <div className="ck-acp-strip" data-testid="acp-orphan-wait">
          <span className="ck-acp-strip-text" role="status">
            {t('r9.orphan.waiting')}
          </span>
          <button type="button" className="ck-btn ck-btn--secondary ck-acp-stop" onClick={stop}>
            {t('r9.orphan.deny')}
          </button>
        </div>
      )}
      {quiet && (
        <div className="ck-acp-strip" data-testid="acp-quiet">
          <span className="ck-acp-strip-text" role="status">
            {quiet.text}
          </span>
          <button type="button" className="ck-btn ck-btn--secondary ck-acp-stop" onClick={stop}>
            Stop
          </button>
          {api.keepWaiting && (
            <button type="button" className="ck-btn ck-btn--secondary ck-acp-stop" onClick={keepWaiting}>
              Keep waiting
            </button>
          )}
        </div>
      )}
      {autoAllow.length > 0 && (
        <div className="ck-dc-auto" data-testid="auto-allow-line">
          <span>Not asking for: {autoAllow.map((k) => kindWords(k) ?? k).join(', ')}</span>
          <span aria-hidden="true"> · </span>
          {autoAllow.map((k) => (
            <button key={k} type="button" className="ck-dc-more" onClick={() => turnBackOn(k)}>
              {autoAllow.length > 1 ? `Turn back on (${kindWords(k) ?? k})` : 'Turn back on'}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
