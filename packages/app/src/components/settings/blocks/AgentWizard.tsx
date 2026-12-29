// Settings > Agents > Your own agents > Add with wizard (docs/specs/agent-wizard/SPEC.md sections 9 and 11.11).
// A dialog: which command, then the guided capture (the program runs in a pane and the person answers its
// questions), who writes the profile, the automatic phase (draft, check, fix, visible test) and the review.
// When the help shows a one-task mode it is offered as an optional extra after the visible part is done.
// The wizard only writes an UNAPPROVED definition; the person approves it in the normal approval dialog,
// which the parent opens from `onApprove`. Everything the program printed or drew is shown as React text,
// never as HTML.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  agentErrorMessage,
  chooseDefaultDrafter,
  factsFrom,
  MAX_ROUNDS,
  offersOneTaskMode,
  orderDrafters,
  promptBudget,
  provenanceOf,
  retryLiveTest,
  reviewCommandLine,
  runDraftLoop,
  splitError,
  tauriWizardApi,
  type CaptureStatus,
  type Drafter,
  type FinishResult,
  type LocalDrafter,
  type LoopResult,
  type PlannedRun,
  type PlannedVisible,
  type ProbeInfo,
  type ProgressEvent,
  type RetryResult,
  type StartInfo,
  type StepId,
  type VerifyResult,
  type VisibleTestStatus,
  type WizardApi,
} from '../../../lib/agentWizard';
import {
  NO_AUTO_DRAFTER_MESSAGE,
  pickAutoDrafter,
  runAutonomous,
  type AutonomousOutcome,
  type AutoTimings,
} from '../../../lib/agentWizardAuto';
import {
  acpTableText,
  appendAcpBlock,
  emptyFields,
  type AcpValue,
} from '../../../lib/agentWizardAcp';
import { customAiSupport, problemWithService, serviceForPreset, type CustomAiService, type CustomAiSupport } from '../../../lib/custom-ai';
import { getLanguage, t, useT, type MessageKey } from '../../../i18n';
import { wizardText } from '../../../lib/wizardWords';
import { CustomAiFields } from '../CustomAiFields';
import { buildPrompt, REMOTE_PROMPT_BUDGET, type CaptureFacts } from '../../../lib/agentWizardPrompt';
import { AcpStep, type AcpDraft } from './AcpStep';
import { AgentWizardCapture, AnsweredList, agentName, BTN, INPUT } from './AgentWizardCapture';

/** The person answers every setup question and approves the result. The wizard never answers or approves for them. */
const autoAnswer = false;
const finishWithoutMe = false;

/** What the person wants to make: a terminal agent (today's flow), a chat agent over ACP, or both. */
export type Kind = 'terminal' | 'chat' | 'both';

type Phase = 'command' | 'finding' | 'acp' | 'acpReview' | 'capture' | 'drafter' | 'running' | 'auto' | 'review' | 'stopped';

type Tested = Extract<LoopResult, { status: 'tested' }>;

interface Found {
  start: StartInfo;
  probe: ProbeInfo;
}

interface Choice {
  kind: 'local_agent' | 'custom_ai';
  /** The local agent's id. For the custom AI service it is just a name; the service itself is in state. */
  id: string;
}

const CUSTOM_CHOICE: Choice = { kind: 'custom_ai', id: 'custom' };

const KINDS: Kind[] = ['terminal', 'chat', 'both'];

const stepLabel = (step: StepId) => t(`wiz.step.${step}` as MessageKey);

/** The latest event of a step, for the progress list. */
function latest(events: ProgressEvent[], step: StepId): ProgressEvent | undefined {
  for (let i = events.length - 1; i >= 0; i--) if (events[i].step === step) return events[i];
  return undefined;
}

function statusWord(e: ProgressEvent | undefined, waiting = t('wiz.st.waiting')): string {
  if (!e) return waiting;
  return e.status === 'running' ? t('wiz.st.working') : e.status === 'done' ? t('wiz.st.done') : t('wiz.st.again');
}

/** "passed", "failed" or why a check was skipped. */
function resultWord(status: string, note?: string | null): string {
  return status === 'passed' ? t('wiz.passed') : status === 'skipped' ? t('wiz.skippedWhy', { why: wizardText(note ?? '') }) : t('wiz.failed');
}

export function AgentWizard({
  api = tauriWizardApi,
  customAi = customAiSupport,
  onClose,
  onApprove,
  autoTimings,
  initialKind = 'terminal',
}: {
  api?: WizardApi;
  /** What the wizard starts on: the manual chat command opens it on Chat. */
  initialKind?: Kind;
  customAi?: CustomAiSupport;
  /** Shorter waits for "Finish without me" (tests). */
  autoTimings?: Partial<AutoTimings>;
  onClose: () => void;
  /** The definition was written (unapproved). The parent opens the approval dialog for it. */
  onApprove: (done: FinishResult) => void;
}) {
  const t = useT();
  const [phase, setPhase] = useState<Phase>('command');
  const [command, setCommand] = useState('');
  // Each automatic decision, in plain short English, and the capture pane as the run goes (for the preview).
  const [decisions, setDecisions] = useState<string[]>([]);
  const [autoCapture, setAutoCapture] = useState<CaptureStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<Found | null>(null);
  const [captures, setCaptures] = useState<CaptureFacts | null>(null);
  const [locals, setLocals] = useState<LocalDrafter[]>([]);
  // The custom AI service: its address and model, a key being typed, and whether a key is already saved.
  const [service, setService] = useState<CustomAiService>(() => serviceForPreset('openrouter'));
  const [keyDraft, setKeyDraft] = useState('');
  const [keyState, setKeyState] = useState<{ set: boolean; last4: string | null }>({ set: false, last4: null });
  const [choice, setChoice] = useState<Choice | null>(null);
  const [optIn, setOptIn] = useState(false);
  const [events, setEvents] = useState<ProgressEvent[]>([]);
  const [confirming, setConfirming] = useState<PlannedRun | null>(null);
  const [confirmingVisible, setConfirmingVisible] = useState<PlannedVisible | null>(null);
  const [result, setResult] = useState<Tested | null>(null);
  const [stopped, setStopped] = useState<{
    title: string;
    text: string;
    agentError?: boolean;
    keepable?: boolean;
    auto?: boolean;
    /** The agent's pane is still open: "Show the pane" opens it. */
    paneOpen?: boolean;
    /** Retry goes on from that pane instead of starting a new one. */
    resumable?: boolean;
  } | null>(null);
  // The draft that passed the checks, kept when the program's own error stops the test: Retry runs only the tests.
  const [held, setHeld] = useState<{ toml: string; expects: Record<string, string>; verify: VerifyResult; rounds: number } | null>(null);
  // The finished visible profile while the optional one-task step runs (so a failure there loses nothing).
  const [visibleOnly, setVisibleOnly] = useState<Tested | null>(null);
  const [showToml, setShowToml] = useState(false);
  const [busy, setBusy] = useState(false);
  // Chat (ACP): what to make (default: terminal only, today's flow), what the chat step keeps, and the checked table.
  const [kind, setKind] = useState<Kind>(initialKind);
  const [acpDraft, setAcpDraft] = useState<AcpDraft | null>(null);
  const [acp, setAcp] = useState<AcpValue | null>(null);

  const sessionRef = useRef<string | null>(null);
  const finishedRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const autoRunRef = useRef<{ found: Found; drafter: Drafter } | null>(null);
  const confirmRef = useRef<((go: boolean) => void) | null>(null);
  const confirmVisibleRef = useRef<((go: boolean) => void) | null>(null);
  // The pane the person confirmed for the visible test: the optional one-task step does not ask about it again.
  const confirmedPaneRef = useRef<string | null>(null);

  // A wizard that is closed any other way than finishing leaves nothing behind.
  useEffect(
    () => () => {
      abortRef.current?.abort();
      confirmRef.current?.(false);
      confirmVisibleRef.current?.(false);
      const id = sessionRef.current;
      if (id && !finishedRef.current) void Promise.resolve(api.cancel(id)).catch(() => undefined);
    },
    [api],
  );

  const drafter: Drafter | null = useMemo(() => {
    if (!choice) return null;
    if (choice.kind === 'custom_ai') return { kind: 'custom_ai', model: service.model.trim(), label: 'Custom AI service' };
    const local = locals.find((d) => d.id === choice.id);
    return local ? { kind: 'local_agent', id: local.id, label: local.label } : null;
  }, [choice, locals, service.model]);

  const loadCustom = useCallback((saved: { service: CustomAiService; keySet: boolean; last4: string | null }) => {
    setService(saved.service);
    setKeyState({ set: saved.keySet, last4: saved.last4 });
    setKeyDraft('');
  }, []);

  const previewPrompt = useMemo(
    () => (found ? buildPrompt(factsFrom(found.start, found.probe, captures), { maxChars: REMOTE_PROMPT_BUDGET }) : null),
    [found, captures],
  );

  const oneTaskOffered = useMemo(() => (found ? offersOneTaskMode(found.probe) : false), [found]);

  const discardSession = useCallback(async () => {
    const id = sessionRef.current;
    sessionRef.current = null;
    if (id) await Promise.resolve(api.cancel(id)).catch(() => undefined);
  }, [api]);

/** "Finish without me": capture, draft, check, fix, test, finish and approve with no click. */
  const startAutonomous = useCallback(
    async (target: Found, picked: Drafter, resume = false) => {
      const abort = new AbortController();
      abortRef.current = abort;
      autoRunRef.current = { found: target, drafter: picked };
      setError(null);
      setStopped(null);
      setAutoCapture(null);
      setResult(null);
      if (!resume) {
        setDecisions([]);
        setEvents([{ step: 'help', status: 'done', round: 0 }]);
      }
      setPhase('auto');
      const session = target.start.session;
      let outcome: AutonomousOutcome;
      try {
        outcome = await runAutonomous({
          api,
          start: target.start,
          probe: target.probe,
          drafter: picked,
          ask: (prompt) => (picked.kind === 'local_agent' ? api.ask(session, picked.id, prompt) : Promise.reject(new Error('Only a local writer is used here.'))),
          onEvent: (e) => setEvents((list) => [...list, e]),
          onDecision: (text) => setDecisions((list) => [...list, text]),
          onCaptureStatus: setAutoCapture,
          signal: abort.signal,
          timings: autoTimings,
          resume,
        });
      } catch (e) {
        if (abort.signal.aborted) return;
        setStopped({ title: t('wiz.cannotGoOn'), text: splitError(e).message, auto: true });
        setPhase('stopped');
        return;
      }
      if (abort.signal.aborted || outcome.status === 'cancelled') return;
      if (outcome.status === 'finished') {
        finishedRef.current = true;
        sessionRef.current = null;
        onApprove(outcome.finish);
        return;
      }
      if (outcome.status === 'sign_in') {
        setStopped({ title: outcome.message, text: t('wiz.signInFirst'), auto: true, paneOpen: true });
      } else {
        setStopped({ title: outcome.title, text: outcome.text, agentError: outcome.agentError, auto: true, paneOpen: outcome.paneOpen, resumable: outcome.resumable });
      }
      setPhase('stopped');
    },
    [api, autoTimings, onApprove],
  );

  // Retry of a "Finish without me" run. After a question the person answers in the agent's own pane (the pane was kept open)
  // the capture goes on from there; when that pane is gone or the agent quit, or after any other stop, the capture pane is
  // closed and the whole run starts again in a fresh pane on the same session.
  const retryAuto = useCallback(async () => {
    const again = autoRunRef.current;
    if (!again) return;
    const id = again.found.start.session;
    if (stopped?.resumable) {
      const live = await Promise.resolve(api.captureStatus(id)).catch(() => null);
      if (live && live.state === 'running' && live.alive !== false) {
        void startAutonomous(again.found, again.drafter, true);
        return;
      }
    }
    await Promise.resolve(api.captureDiscard(id)).catch(() => undefined);
    void startAutonomous(again.found, again.drafter);
  }, [api, startAutonomous, stopped]);

  const findIt = useCallback(async () => {
    const name = command.trim();
    if (!name) return;
    setError(null);
    setPhase('finding');
    try {
      await discardSession();
      // With the switch off the call is exactly today's (two arguments). "Finish without me" makes terminal agents only.
      const auto = finishWithoutMe && kind === 'terminal';
      const start = auto ? await api.start(name, autoAnswer, true) : await api.start(name, kind === 'chat' ? false : autoAnswer);
      sessionRef.current = start.session;
      const probe = await api.probe(start.session);
      if (kind !== 'terminal') {
        // Chat: the ACP step comes first. With "both" the capture, the writer and the tests follow it.
        const chatList = kind === 'both' ? orderDrafters(await api.drafters().catch(() => [])) : [];
        const saved = kind === 'both' ? await customAi.load().catch(() => null) : null;
        setLocals(chatList);
        if (saved) loadCustom(saved);
        const firstChat = chooseDefaultDrafter(chatList);
        setChoice(firstChat ? { kind: 'local_agent', id: firstChat.id } : kind === 'both' ? CUSTOM_CHOICE : null);
        setOptIn(false);
        setCaptures(null);
        setAcp(null);
        setAcpDraft({ fields: emptyFields(name), pick: 'mine', detected: null, detectError: null, loaded: false });
        setFound({ start, probe });
        setEvents([{ step: 'help', status: 'done', round: 0 }]);
        setPhase('acp');
        return;
      }
      const list = orderDrafters(await api.drafters().catch(() => []));
      if (auto) {
        // The writer is picked for the person: Claude, else Codex, else the run stops with a plain message.
        const pick = pickAutoDrafter(list);
        if (!pick) {
          await discardSession();
          setError(NO_AUTO_DRAFTER_MESSAGE);
          setPhase('command');
          return;
        }
        setLocals(list);
        setChoice({ kind: 'local_agent', id: pick.id });
        setCaptures(null);
        setFound({ start, probe });
        void startAutonomous({ start, probe }, { kind: 'local_agent', id: pick.id, label: pick.label });
        return;
      }
      const saved = await customAi.load().catch(() => null);
      setLocals(list);
      if (saved) loadCustom(saved);
      const first = chooseDefaultDrafter(list);
      setChoice(first ? { kind: 'local_agent', id: first.id } : CUSTOM_CHOICE);
      setOptIn(false);
      setCaptures(null);
      setFound({ start, probe });
      setEvents([{ step: 'help', status: 'done', round: 0 }]);
      setPhase('capture');
    } catch (e) {
      await discardSession();
      setError(splitError(e).message);
      setPhase('command');
    }
  }, [api, command, discardSession, kind, customAi, loadCustom, startAutonomous]);

  /** Draft, check, fix and test. With \`oneTask\`, the visible file in \`result\` is kept and only the one-task mode is added. */
  const startDrafting = useCallback(
    async (oneTask?: Tested) => {
      if (!found || !drafter) return;
      const session = found.start.session;
      const abort = new AbortController();
      abortRef.current = abort;
      setError(null);
      setStopped(null);
      setHeld(null);
      setShowToml(false);
      if (oneTask) setVisibleOnly(oneTask);
      else setVisibleOnly(null);
      setResult(null);
      setEvents([
        { step: 'help', status: 'done', round: 0 },
        ...(captures ? [{ step: 'capture', status: 'done', round: 0 } as ProgressEvent] : []),
      ]);
      setPhase('running');
      if (drafter.kind === 'custom_ai') {
        // Remember the address and model, and keep a newly typed key in the credential store, before anything is sent.
        try {
          await customAi.save(service, keyDraft);
        } catch (e) {
          setError(splitError(e).message);
          setPhase('drafter');
          return;
        }
        if (keyDraft.trim()) {
          setKeyState({ set: true, last4: keyDraft.trim().length >= 12 ? keyDraft.trim().slice(-4) : null });
          setKeyDraft('');
        }
      }
      const ask = (prompt: string) =>
        drafter.kind === 'custom_ai' ? customAi.ask(prompt, abort.signal) : api.ask(session, drafter.id, prompt);
      try {
        const outcome = await runDraftLoop({
          api,
          session,
          facts: factsFrom(found.start, found.probe, captures),
          ask,
          maxChars: promptBudget(drafter),
          appendToml: kind === 'both' && acp ? (drafted) => appendAcpBlock(drafted, acp) : undefined,
          signal: abort.signal,
          promptOptions: oneTask ? { addOneTaskMode: { toml: oneTask.toml, expects: oneTask.expects } } : undefined,
          confirmedVisible: oneTask ? confirmedPaneRef.current : null,
          onEvent: (e) => setEvents((list) => [...list, e]),
          confirmLive: (planned) =>
            new Promise<boolean>((resolve) => {
              confirmRef.current = (go) => {
                confirmRef.current = null;
                setConfirming(null);
                resolve(go);
              };
              setConfirming(planned);
            }),
          confirmVisible: (planned) =>
            new Promise<boolean>((resolve) => {
              confirmVisibleRef.current = (go) => {
                confirmVisibleRef.current = null;
                setConfirmingVisible(null);
                if (go) confirmedPaneRef.current = planned.fingerprint;
                resolve(go);
              };
              setConfirmingVisible(planned);
            }),
        });
        if (abort.signal.aborted) return;
        const keepable = Boolean(oneTask);
        if (outcome.status === 'tested') {
          setResult(outcome);
          setPhase('review');
        } else if (outcome.status === 'declined') {
          setStopped({
            title: t(captures ? 'wiz.stop.beforeTest' : 'wiz.stop.beforeLive'),
            text: t('wiz.stop.untested'),
            keepable,
          });
          setPhase('stopped');
        } else if (outcome.status === 'agent_error') {
          setHeld({ toml: outcome.toml, expects: outcome.expects, verify: outcome.verify, rounds: outcome.rounds });
          setStopped({ ...agentErrorMessage(found.start.command, outcome.error.message), agentError: true, keepable });
          setPhase('stopped');
        } else if (outcome.status === 'gave_up') {
          setStopped({ title: t('wiz.stop.gaveUp', { max: MAX_ROUNDS }), text: outcome.lastText, keepable });
          setPhase('stopped');
        }
      } catch (e) {
        if (abort.signal.aborted) return;
        setStopped({ title: t('wiz.stop.writer'), text: splitError(e).message, keepable: Boolean(oneTask) });
        setPhase('stopped');
      }
    },
    [acp, api, captures, drafter, found, kind, customAi, service, keyDraft],
  );

  // Retry after the program's own error: only the tests run again, for the draft that is kept.
  const retryLive = useCallback(async () => {
    if (!found || !held) return;
    setError(null);
    setStopped(null);
    setPhase('running');
    setEvents((list) => [
      ...list.filter((e) => e.step !== 'live' && e.step !== 'visible'),
      { step: held.verify.planned_visible ? 'visible' : 'live', status: 'running', round: held.rounds },
    ]);
    try {
      const out: RetryResult = await retryLiveTest({
        api,
        session: found.start.session,
        toml: held.toml,
        expects: held.expects,
        rounds: held.rounds,
        verify: held.verify,
        onEvent: (e) => setEvents((list) => [...list.filter((x) => x.step !== e.step), e]),
      });
      if (out.status === 'tested') {
        setResult({ status: 'tested', toml: out.toml, expects: out.expects, rounds: out.rounds, verify: out.verify, live: out.live, visible: out.visible });
        setPhase('review');
      } else if (out.status === 'agent_error') {
        setStopped({ ...agentErrorMessage(found.start.command, out.error.message), agentError: true });
        setPhase('stopped');
      } else {
        setHeld(null);
        setStopped({ title: t('wiz.stop.failedAgain'), text: out.text });
        setPhase('stopped');
      }
    } catch (e) {
      setStopped({ title: t('wiz.stop.noRun'), text: splitError(e).message });
      setPhase('stopped');
    }
  }, [api, found, held]);

  const cancelAll = useCallback(async () => {
    abortRef.current?.abort();
    confirmRef.current?.(false);
    confirmVisibleRef.current?.(false);
    await discardSession();
    onClose();
  }, [discardSession, onClose]);

  const approve = useCallback(async () => {
    if (!result || !drafter || !found) return;
    setBusy(true);
    setError(null);
    try {
      const done = await api.finish(found.start.session, provenanceOf(drafter, result.rounds));
      finishedRef.current = true;
      sessionRef.current = null;
      onApprove(done);
    } catch (e) {
      setError(splitError(e).message);
    } finally {
      setBusy(false);
    }
  }, [api, drafter, found, onApprove, result]);

  // Chat only: writes the unapproved definition with just the [acp] table.
  const approveAcp = useCallback(async () => {
    if (!acp || !found) return;
    if (!api.acpFinish) {
      setError(t('wiz.noChatWrite'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const done = await api.acpFinish({ session: found.start.session, label: agentName(found.start.command), acp });
      finishedRef.current = true;
      sessionRef.current = null;
      onApprove(done);
    } catch (e) {
      setError(splitError(e).message);
    } finally {
      setBusy(false);
    }
  }, [acp, api, found, onApprove]);

  const customSelected = choice?.kind === 'custom_ai';
  const customProblem = problemWithService(service);
  const hasKey = keyState.set || keyDraft.trim() !== '';
  const canStart = Boolean(drafter) && (!customSelected || (customProblem === null && hasKey && optIn));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('wiz.title')}
        className="max-h-full w-full max-w-xl overflow-auto rounded-xl border border-pm-border bg-pm-panel p-5"
      >
        <h3 className="text-sm font-semibold">{t('wiz.title')}</h3>
        <p className="mt-1 text-xs text-pm-muted">
          {t('wiz.intro')}
        </p>

        {error && (
          <p role="alert" className="mt-3 text-sm text-pm-text">
            {wizardText(error)}
          </p>
        )}

        {(phase === 'command' || phase === 'finding') && (
          <div className="mt-4">
            <label className="block text-xs font-medium" htmlFor="wizard-command">
              {t('wiz.which')}
            </label>
            <div className="mt-1 flex items-center gap-2">
              <input
                id="wizard-command"
                type="text"
                value={command}
                disabled={phase === 'finding'}
                onChange={(e) => setCommand(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void findIt();
                }}
                placeholder={t('wiz.whichExample')}
                className={INPUT}
              />
              <button type="button" className={BTN} disabled={phase === 'finding' || !command.trim()} onClick={() => void findIt()}>
                {phase === 'finding' ? t('wiz.looking') : t('wiz.findIt')}
              </button>
            </div>
            <fieldset className="mt-3" disabled={phase === 'finding'}>
              <legend className="text-xs font-medium">{t('wiz.whatToMake')}</legend>
              <div className="mt-1 space-y-1.5">
                {KINDS.map((id) => (
                  <label key={id} className="flex cursor-pointer items-start gap-2 text-xs">
                    <input type="radio" name="wizard-kind" checked={kind === id} onChange={() => setKind(id)} />
                    <span>
                      <span className="font-medium">{t(`wiz.kind.${id}.label` as MessageKey)}</span>
                      <span className="block text-pm-muted">{t(`wiz.kind.${id}.note` as MessageKey)}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            {phase === 'finding' && (
              <p role="status" className="mt-2 text-xs text-pm-muted">
                {t('wiz.finding')}
              </p>
            )}
          </div>
        )}

        {found && phase !== 'command' && phase !== 'finding' && <FoundSummary found={found} />}

        {phase === 'acp' && found && acpDraft && (
          <AcpStep
            detect={api.acpDetect ? () => Promise.resolve(api.acpDetect!(found.start.session)) : null}
            detectKey={found.start.session}
            draft={acpDraft}
            onDraft={setAcpDraft}
            nextLabel={kind === 'both' ? t('wiz.next') : t('wiz.review')}
            onNext={(value) => {
              setAcp(value);
              setError(null);
              setPhase(kind === 'both' ? 'capture' : 'acpReview');
            }}
            onCancel={() => void cancelAll()}
          />
        )}

        {phase === 'acpReview' && found && acp && (
          <div className="mt-4" data-testid="acp-review">
            <p className="text-sm font-semibold">{t('wiz.ready')}</p>
            <div className="mt-2 text-xs font-medium text-pm-muted">{t('wiz.chatTable')}</div>
            <pre data-testid="acp-table" className="mt-1 overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-pm-bg p-2 text-xs">
              {acpTableText(acp)}
            </pre>
            <p className="mt-3 text-xs text-pm-muted">
              {t('wiz.chatUntestedNext')}
            </p>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button type="button" className={BTN} disabled={busy} onClick={() => setPhase('acp')}>
                {t('wiz.back')}
              </button>
              <button type="button" className={BTN} disabled={busy} onClick={() => void cancelAll()}>
                {t('wiz.discard')}
              </button>
              <button type="button" className={BTN} disabled={busy} onClick={() => void approveAcp()}>
                {t('wiz.approve')}
              </button>
            </div>
          </div>
        )}

        {phase === 'capture' && found && (
          <AgentWizardCapture
            api={api}
            start={found.start}
            canSkip={oneTaskOffered}
            onDone={(c) => {
              setCaptures(c);
              setEvents([
                { step: 'help', status: 'done', round: 0 },
                { step: 'capture', status: 'done', round: 0 },
              ]);
              setPhase('drafter');
            }}
            onSkip={() => {
              setCaptures(null);
              setPhase('drafter');
            }}
            onCancel={() => void cancelAll()}
          />
        )}

        {phase === 'drafter' && found && (
          <div className="mt-4">
            {captures ? (
              <p data-testid="captured-note" className="text-xs text-pm-muted">
                {t('wiz.captured', { count: captures.files.length, agent: found.start.command })}
              </p>
            ) : (
              <p data-testid="headless-only-note" className="text-xs text-pm-muted">
                {t('wiz.oneTaskOnly', { agent: found.start.command })}
              </p>
            )}
            <fieldset className="mt-3">
              <legend className="text-xs font-medium">{t('wiz.who')}</legend>
              <div className="mt-2 space-y-2">
                {locals.map((d) => (
                  <label key={d.id} className="flex cursor-pointer items-start gap-2 text-xs">
                    <input
                      type="radio"
                      name="wizard-drafter"
                      checked={choice?.kind === 'local_agent' && choice.id === d.id}
                      onChange={() => setChoice({ kind: 'local_agent', id: d.id })}
                    />
                    <span>
                      <span className="font-medium">{d.label}</span>
                      <span className="block text-pm-muted">{t('wiz.localNote')}</span>
                    </span>
                  </label>
                ))}
                <label className="flex cursor-pointer items-start gap-2 text-xs">
                  <input
                    type="radio"
                    name="wizard-drafter"
                    checked={customSelected}
                    onChange={() => setChoice(CUSTOM_CHOICE)}
                  />
                  <span>
                    <span className="font-medium">{t('wiz.custom')}</span>
                    <span className="block text-pm-muted">{t('wiz.customNote')}</span>
                  </span>
                </label>
                {locals.length === 0 && (
                  <p className="text-xs text-pm-muted">
                    {t('wiz.noLocal')}
                  </p>
                )}
              </div>
            </fieldset>

            {customSelected && (
              <div className="mt-3 space-y-2" data-testid="custom-ai-box">
                <CustomAiFields
                  value={service}
                  onChange={setService}
                  keyDraft={keyDraft}
                  onKeyDraft={setKeyDraft}
                  keySet={keyState.set}
                  last4={keyState.last4}
                />
                {customProblem && <p className="text-xs text-pm-text">{customProblem}</p>}
                {!hasKey && <p className="text-xs text-pm-text">{t('wiz.pasteKey')}</p>}
                <p className="text-xs text-pm-muted">
                  {t('wiz.willSend', { n: previewPrompt?.chars.toLocaleString() ?? '' })}
                </p>
                <pre
                  data-testid="custom-ai-preview"
                  className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-pm-bg p-2 text-[11px]"
                >
                  {previewPrompt?.text}
                </pre>
                <label className="flex items-start gap-2 text-xs">
                  <input type="checkbox" checked={optIn} onChange={(e) => setOptIn(e.target.checked)} />
                  <span>{t('wiz.agree', { model: service.model.trim() || t('wiz.noModel') })}</span>
                </label>
              </div>
            )}

            <div className="mt-4 flex justify-end gap-2">
              <button type="button" className={BTN} onClick={() => void cancelAll()}>
                {t('wiz.cancel')}
              </button>
              <button type="button" className={BTN} disabled={!canStart} onClick={() => void startDrafting()}>
                {t('wiz.start')}
              </button>
            </div>
          </div>
        )}

        {(phase === 'running' || phase === 'stopped' || phase === 'auto') && (
          <ProgressList events={events} phase={phase} withCapture={captures !== null || decisions.length > 0 || phase === 'auto'} />
        )}
        {(phase === 'auto' || (phase === 'stopped' && stopped?.auto)) && found && (
          <AutoPanel
            api={api}
            session={found.start.session}
            command={found.start.command}
            decisions={decisions}
            capture={autoCapture}
            running={phase === 'auto'}
            paneOpen={phase === 'auto' || stopped?.paneOpen === true}
            onCancel={() => void cancelAll()}
          />
        )}

        {phase === 'running' && found && confirmingVisible === null && latest(events, 'visible')?.status === 'running' && (
          <VisibleTestLive api={api} session={found.start.session} command={found.start.command} />
        )}

        {phase === 'running' && confirmingVisible !== null && found && (
          <div role="group" aria-label={t('wiz.visible.aria')} data-testid="visible-confirm" className="mt-3 rounded-lg border border-pm-border p-3">
            <p className="text-xs font-semibold">{t('wiz.visible.ready')}</p>
            <p className="mt-1 text-xs text-pm-muted">
              {t('wiz.visible.text', { agent: found.start.command, max: MAX_ROUNDS })}
            </p>
            <PlannedPane planned={confirmingVisible} />
            <div className="mt-3 flex justify-end gap-2">
              <button type="button" className={BTN} onClick={() => confirmVisibleRef.current?.(false)}>
                {t('wiz.notNow')}
              </button>
              <button type="button" className={BTN} onClick={() => confirmVisibleRef.current?.(true)}>
                {t('wiz.visible.run')}
              </button>
            </div>
          </div>
        )}

        {phase === 'running' && confirming !== null && found && (
          <div role="group" aria-label={t('wiz.live.aria')} data-testid="live-confirm" className="mt-3 rounded-lg border border-pm-border p-3">
            <p className="text-xs font-semibold">{t('wiz.live.ready')}</p>
            <p className="mt-1 text-xs text-pm-muted">
              {t('wiz.live.text', { cost: wizardText(found.start.cost_note), max: MAX_ROUNDS })}
            </p>
            <PlannedCommands planned={confirming} />
            <div className="mt-3 flex justify-end gap-2">
              <button type="button" className={BTN} onClick={() => confirmRef.current?.(false)}>
                {t('wiz.notNow')}
              </button>
              <button type="button" className={BTN} onClick={() => confirmRef.current?.(true)}>
                {t('wiz.live.run')}
              </button>
            </div>
          </div>
        )}

        {phase === 'running' && confirming === null && confirmingVisible === null && (
          <div className="mt-4 flex justify-end">
            <button type="button" className={BTN} onClick={() => void cancelAll()}>
              {t('wiz.cancel')}
            </button>
          </div>
        )}

        {phase === 'stopped' && stopped && (
          <div className="mt-3" data-testid="wizard-stopped">
            <p className="text-sm font-semibold">{stopped.title}</p>
            <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-pm-bg p-2 text-[11px]">{wizardText(stopped.text)}</pre>
            <div className="mt-3 flex justify-end gap-2">
              <button type="button" className={BTN} onClick={() => void cancelAll()}>
                {t('wiz.close')}
              </button>
              {stopped.keepable && visibleOnly && (
                <button
                  type="button"
                  className={BTN}
                  onClick={() => {
                    setResult(visibleOnly);
                    setStopped(null);
                    setPhase('review');
                  }}
                >
                  {t('wiz.keepWithout')}
                </button>
              )}
              {stopped.auto ? (
                <button type="button" className={BTN} onClick={() => void retryAuto()}>
                  {t('wiz.retry')}
                </button>
              ) : stopped.agentError && held ? (
                <button type="button" className={BTN} onClick={() => void retryLive()}>
                  {t('wiz.retry')}
                </button>
              ) : (
                <button type="button" className={BTN} onClick={() => setPhase('drafter')}>
                  {t('wiz.tryAgain')}
                </button>
              )}
            </div>
          </div>
        )}

        {phase === 'review' && result && found && (
          <Review
            found={found}
            result={result}
            busy={busy}
            showToml={showToml}
            oneTaskOffer={Boolean(captures) && oneTaskOffered && !result.live}
            acp={kind === 'both' ? acp : null}
            writesWithoutAsking={Boolean(captures?.facts.writes_without_asking)}
            answeredForYou={[...(captures?.facts.answered ?? []), ...(result.visible?.answered ?? [])]}
            onToggleToml={() => setShowToml((v) => !v)}
            onApprove={() => void approve()}
            onRetry={() => setPhase('drafter')}
            onDiscard={() => void cancelAll()}
            onAddOneTask={() => void startDrafting(result)}
          />
        )}
      </div>
    </div>
  );
}

/** The exact commands the live test will run, as Rust rendered them. Shown as text, in a monospace block. */
function PlannedCommands({ planned }: { planned: PlannedRun }) {
  const quote = (a: string) => (/^<[^<>]+>$/.test(a) ? a : /[\s"]/.test(a) || a === '' ? `"${a.replace(/"/g, '\\"')}"` : a);
  const lines = planned.stages.map((s) => `${wizardText(s.label)}
  ${[planned.program.path, ...s.args].map(quote).join(' ')}`);
  const extra: string[] = [];
  if (planned.stdin !== null) extra.push(t('wiz.stdin', { text: planned.stdin }));
  for (const e of planned.env) extra.push(t('wiz.sets', { name: e.name, value: e.value }));
  for (const name of planned.env_unset) extra.push(t('wiz.removes', { name }));
  return (
    <div className="mt-2" data-testid="planned-commands">
      <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-pm-bg p-2 font-mono text-[11px]">
        {[...lines, ...extra].join('\n')}
      </pre>
    </div>
  );
}

/** The exact start of the visible test's pane. */
function PlannedPane({ planned }: { planned: PlannedVisible }) {
  const quote = (a: string) => (/[\s"]/.test(a) || a === '' ? `"${a.replace(/"/g, '\\"')}"` : a);
  const extra: string[] = [];
  for (const e of planned.env) extra.push(t('wiz.sets', { name: e.name, value: e.value }));
  for (const name of planned.env_unset) extra.push(t('wiz.removes', { name }));
  return (
    <div className="mt-2" data-testid="planned-pane">
      <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-pm-bg p-2 font-mono text-[11px]">
        {[[planned.program.path, ...planned.args].map(quote).join(' '), t('wiz.paneSize', { cols: planned.grid.cols, rows: planned.grid.rows }), ...extra].join('\n')}
      </pre>
    </div>
  );
}

/**
 * What the visible test is doing right now: the checks so far, the question in the test pane when there is one
 * (and whose it is to answer), the questions the wizard already answered, "Show the pane" and "Stop the test".
 */
function VisibleTestLive({ api, session, command }: { api: WizardApi; session: string; command: string }) {
  const [status, setStatus] = useState<VisibleTestStatus | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    const poll = () => {
      void Promise.resolve(api.testStatus(session))
        .then((s) => {
          if (alive.current) setStatus(s);
        })
        .catch(() => undefined);
    };
    poll();
    const timer = setInterval(poll, 700);
    return () => {
      alive.current = false;
      clearInterval(timer);
    };
  }, [api, session]);
  const needs = status?.needs_you ?? null;
  return (
    <div className="mt-3 text-xs" data-testid="visible-live">
      {needs && (
        <div role="status" data-testid="visible-needs-you" className="rounded-lg border border-pm-border p-3">
          <p className="font-semibold">{t('wiz.yourTurn')}</p>
          <p className="mt-1">{wizardText(needs.message)}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {api.testShow && (
              <button type="button" className={BTN} onClick={() => void Promise.resolve(api.testShow?.(session)).catch(() => undefined)}>
                {t('wiz.showPane')}
              </button>
            )}
            {api.testAct && (
              <button type="button" className={BTN} onClick={() => void Promise.resolve(api.testAct?.(session, 'stop')).catch(() => undefined)}>
                {t('wiz.stopTest')}
              </button>
            )}
          </div>
        </div>
      )}
      <AnsweredList items={status?.answered ?? []} command={command} />
      {needs && status?.screen ? (
        <pre
          data-testid="visible-screen"
          aria-label={t('wiz.testScreen', { agent: agentName(command) })}
          className="mt-2 max-h-48 overflow-auto whitespace-pre rounded-lg bg-pm-bg p-2 font-mono text-[10px] leading-tight"
        >
          {status.screen}
        </pre>
      ) : null}
    </div>
  );
}

function FoundSummary({ found }: { found: Found }) {
  const { start } = found;
  return (
    <div data-testid="wizard-found" className="mt-4 rounded-lg border border-pm-border p-3 text-xs">
      <p>
        {t('wiz.found')} <span className="font-semibold">{start.command}</span>
        {start.version.ok && start.version.text ? <> - {start.version.text}</> : <> - {t('wiz.noVersion')}</>}
      </p>
      <p className="mt-1 break-all text-pm-muted">{start.program.display}</p>
      {start.program.kind === 'shim' && (
        <p className="mt-1 text-pm-muted">
          {t('wiz.shim')}
        </p>
      )}
    </div>
  );
}

/**
 * "Finish without me": what the wizard decides on its own, one plain short line each, the capture steps as they go
 * and the pane's masked screen. The wizard presses nothing the person is not told about here.
 */
function AutoPanel({
  api,
  session,
  command,
  decisions,
  capture,
  running,
  paneOpen,
  onCancel,
}: {
  api: WizardApi;
  session: string;
  command: string;
  decisions: string[];
  capture: CaptureStatus | null;
  running: boolean;
  /** The agent's pane is still open ("Show the pane" has something to open). */
  paneOpen: boolean;
  onCancel: () => void;
}) {
  const steps = capture?.steps ?? [];
  return (
    <div className="mt-3 text-xs" data-testid="wizard-auto">
      <p className="font-semibold">{t('wiz.auto.title')}</p>
      {steps.length > 0 && (
        <ul aria-label={t('wiz.steps')} data-testid="auto-capture-steps" className="mt-2 space-y-0.5 text-pm-muted">
          {steps.map((s) => (
            <li key={s.id} data-step={s.id} data-status={s.status}>
              <span className="font-medium text-pm-text">{wizardText(s.label)}</span> {s.status === 'running' ? t('wiz.st.working') : s.status === 'needs_you' ? t('wiz.st.looking') : s.status}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3" data-testid="auto-decisions">
        <p className="font-medium">{t('wiz.auto.decided')}</p>
        {decisions.length === 0 ? (
          <p className="mt-1 text-pm-muted">{t('wiz.auto.nothing')}</p>
        ) : (
          <ul className="mt-1 space-y-0.5" aria-label={t('wiz.auto.list')}>
            {decisions.map((d, i) => (
              <li key={`${i}-${d}`} className={d.startsWith('Will run') ? 'break-all font-mono text-[11px] text-pm-muted' : undefined}>
                {d}
              </li>
            ))}
          </ul>
        )}
      </div>
      {paneOpen && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={BTN} onClick={() => void Promise.resolve(api.captureShow(session)).catch(() => undefined)}>
            {t('wiz.showPane')}
          </button>
        </div>
      )}
      {running && (
        <div className="mt-4 flex justify-end">
          <button type="button" className={BTN} onClick={onCancel}>
            {t('wiz.cancel')}
          </button>
        </div>
      )}
    </div>
  );
}

function ProgressList({ events, phase, withCapture }: { events: ProgressEvent[]; phase: Phase; withCapture: boolean }) {
  const fix = latest(events, 'fix');
  const rows: Array<{ id: StepId; label: string; event: ProgressEvent | undefined; hide?: boolean }> = [
    { id: 'help', label: stepLabel('help'), event: latest(events, 'help') },
    { id: 'capture', label: stepLabel('capture'), event: latest(events, 'capture'), hide: !withCapture },
    { id: 'draft', label: stepLabel('draft'), event: latest(events, 'draft') },
    { id: 'check', label: stepLabel('check'), event: latest(events, 'check') },
    { id: 'fix', label: fix ? t('wiz.step.fixTry', { n: fix.round, max: MAX_ROUNDS }) : stepLabel('fix'), event: fix, hide: !fix },
    { id: 'visible', label: stepLabel('visible'), event: latest(events, 'visible'), hide: !withCapture },
    { id: 'live', label: stepLabel('live'), event: latest(events, 'live'), hide: withCapture && !latest(events, 'live') },
  ];
  return (
    <ul aria-label={t('wiz.progress')} data-testid="wizard-progress" className="mt-4 space-y-1">
      {rows
        .filter((r) => !r.hide)
        .map((r) => (
          <li key={r.id} data-step={r.id} data-status={r.event?.status ?? 'waiting'} className="flex items-baseline gap-2 text-xs">
            <span className="w-44 shrink-0 font-medium">{r.label}</span>
            <span className={r.event?.status === 'failed' ? 'text-pm-text' : 'text-pm-muted'}>
              {statusWord(r.event, phase === 'stopped' ? t('wiz.st.notReached') : t('wiz.st.waiting'))}
              {r.event?.detail && r.event.status === 'failed' ? ` - ${wizardText(r.event.detail)}` : ''}
            </span>
          </li>
        ))}
    </ul>
  );
}

function Review({
  found,
  result,
  busy,
  showToml,
  oneTaskOffer,
  acp,
  writesWithoutAsking,
  answeredForYou,
  onToggleToml,
  onApprove,
  onRetry,
  onDiscard,
  onAddOneTask,
}: {
  found: Found;
  result: Tested;
  busy: boolean;
  showToml: boolean;
  oneTaskOffer: boolean;
  /** "Both": the chat table that was added to the definition. */
  acp: AcpValue | null;
  writesWithoutAsking: boolean;
  answeredForYou: Array<{ flavour: string; label: string; keys?: string; screen?: string; denied?: string }>;
  onToggleToml: () => void;
  onApprove: () => void;
  onRetry: () => void;
  onDiscard: () => void;
  onAddOneTask: () => void;
}) {
  const verify: VerifyResult = result.verify;
  const { live, visible } = result;
  const line = visible
    ? reviewCommandLine(
        verify.planned_visible?.program.display ?? found.start.program.display,
        found.start.command,
        verify.planned_visible?.args ?? verify.rendered?.tui_argv ?? [],
      )
    : reviewCommandLine(found.start.program.display, found.start.command, verify.rendered?.headless_argv);
  const livePassed = live ? live.stages.filter((s) => s.status === 'passed').length : 0;
  const liveRan = live ? live.stages.filter((s) => s.status !== 'skipped').length : 0;
  const version = visible?.version ?? live?.tested_version ?? null;
  const tested = version ? `${found.start.command} ${version}` : found.start.command;
  return (
    <div className="mt-4" data-testid="wizard-review">
      <p className="text-sm font-semibold">{t('wiz.ready')}</p>
      <div className="mt-2">
        <div className="text-xs font-medium text-pm-muted">{t('wiz.willRun')}</div>
        <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-pm-bg p-2 text-xs">{line}</pre>
      </div>
      <div className="mt-3">
        <div className="text-xs font-medium text-pm-muted">{t('wiz.tested')}</div>
        {visible && (
          <div data-testid="review-visible" className="mt-1 text-xs">
            <p className="font-medium">
              {t('wiz.visiblePassed', { passed: visible.passed, total: visible.total })}
            </p>
            <AnsweredList items={answeredForYou} command={found.start.command} heading={t('wiz.answeredForYou')} />
            {writesWithoutAsking && (
              <p data-testid="review-writes-without-asking" className="mt-1 text-pm-muted">
                {t('wiz.writesFreely')}
              </p>
            )}
            <ul className="mt-1 space-y-1">
              {visible.checks.map((c) => (
                <li key={c.name} data-check={c.name} data-status={c.status}>
                  <span className="font-medium">{wizardText(c.label)}</span>{' '}
                  <span className="text-pm-muted">{resultWord(c.status, c.note)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {live && !visible ? (
          <ul className="mt-1 space-y-1 text-xs">
            {live.stages.map((s) => (
              <li key={s.name} data-stage={s.name} data-status={s.status}>
                <span className="font-medium">{wizardText(s.label)}</span>{' '}
                <span className="text-pm-muted">
                  {resultWord(s.status, s.note)}
                </span>
              </li>
            ))}
          </ul>
        ) : live ? (
          <div data-testid="review-live" className="mt-2 text-xs">
            <p className="font-medium">
              {t('wiz.oneTaskPassed', { passed: livePassed, ran: liveRan })}
            </p>
            <ul className="mt-1 space-y-1">
              {live.stages.map((s) => (
                <li key={s.name} data-stage={s.name} data-status={s.status}>
                  <span className="font-medium">{wizardText(s.label)}</span>{' '}
                  <span className="text-pm-muted">
                    {resultWord(s.status, s.note)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : visible ? (
          <p data-testid="review-live" className="mt-2 text-xs font-medium">
            {t('wiz.oneTaskNone')}
          </p>
        ) : null}
        {live && !visible ? (
          <p className="mt-2 text-xs text-pm-muted">
            {[t('wiz.liveOn', { agent: tested, passed: livePassed, ran: liveRan }), t('wiz.samples', { count: live.fixtures.length }), t('wiz.after', { count: result.rounds })].join(getLanguage() === 'en' ? ' ' : '')}
          </p>
        ) : (
          <p className="mt-2 text-xs text-pm-muted">
            {[t(live ? 'wiz.liveOnBoth' : 'wiz.liveOnScreens', { agent: tested }), t('wiz.after', { count: result.rounds })].join(getLanguage() === 'en' ? ' ' : '')}
          </p>
        )}
      </div>
      {acp && (
        <div data-testid="review-acp" className="mt-3">
          <div className="text-xs font-medium text-pm-muted">{t('wiz.chatAdded')}</div>
          <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-pm-bg p-2 text-xs">{acpTableText(acp)}</pre>
          <p className="mt-1 text-xs text-pm-muted">{t('wiz.chatUntested')}</p>
        </div>
      )}
      {verify.warnings.length > 0 && (
        <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-pm-muted">
          {verify.warnings.map((w) => (
            <li key={w}>{wizardText(w)}</li>
          ))}
        </ul>
      )}
      {oneTaskOffer && (
        <div data-testid="one-task-offer" className="mt-3 rounded-lg border border-pm-border p-3 text-xs">
          <p className="font-semibold">{t('wiz.offer.title')}</p>
          <p className="mt-1 text-pm-muted">
            {t('wiz.offer.text', { agent: found.start.command })}
          </p>
          <div className="mt-2 flex justify-end">
            <button type="button" className={BTN} disabled={busy} onClick={onAddOneTask}>
              {t('wiz.offer.add')}
            </button>
          </div>
        </div>
      )}
      <p className="mt-3 text-xs text-pm-muted">
        {t('wiz.nothingRuns')}
      </p>
      {showToml && (
        <pre
          data-testid="wizard-toml"
          className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-pm-bg p-2 text-[11px]"
        >
          {result.toml}
        </pre>
      )}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <button type="button" className={BTN} onClick={onToggleToml}>
          {showToml ? t('wiz.hideToml') : t('wiz.showToml')}
        </button>
        <button type="button" className={BTN} disabled={busy} onClick={onRetry}>
          {t('wiz.retry')}
        </button>
        <button type="button" className={BTN} disabled={busy} onClick={onDiscard}>
          {t('wiz.discard')}
        </button>
        <button type="button" className={BTN} disabled={busy} onClick={onApprove}>
          {t('wiz.approve')}
        </button>
      </div>
    </div>
  );
}
