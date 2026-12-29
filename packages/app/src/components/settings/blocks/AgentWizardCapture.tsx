// The guided capture of the Agent Wizard (docs/specs/agent-wizard/SPEC.md sections 11.4, 11.5 and 11.11).
// The program runs in a real pane, in an isolated temporary folder. This panel shows the exact command first
// (the person confirms it), then the steps: the program starts, the person answers its questions in the pane
// (the wizard presses nothing), a test message is typed, a permission question is shown and left to the
// person. Everything the pane shows is text from the program: it is rendered as React text, never as HTML.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  splitError,
  type CaptureAction,
  type CaptureDebug,
  type CapturePlan,
  type CaptureStatus,
  type CaptureStep,
  type CaptureStepId,
  type StartInfo,
  type WizardApi,
} from '../../../lib/agentWizard';
import { t, useT, type MessageKey } from '../../../i18n';
import { wizardText } from '../../../lib/wizardWords';
import { answeredSentence, type CaptureFacts } from '../../../lib/agentWizardPrompt';

export const BTN =
  'rounded-lg border border-pm-border px-3 py-1.5 text-xs font-medium hover:bg-pm-border/40 disabled:opacity-50';
export const INPUT = 'min-w-0 flex-1 rounded-lg border border-pm-border bg-transparent px-2 py-1 text-xs';

const POLL_MS = 700;

const STATUS_WORD: Record<CaptureStep['status'], MessageKey> = {
  pending: 'wiz.st.waiting',
  running: 'wiz.st.working',
  needs_you: 'wiz.st.needsYou',
  done: 'wiz.st.done',
  skipped: 'wiz.st.skipped',
  stuck: 'wiz.st.stuck',
  failed: 'wiz.st.failed',
};

/** The word for the program in sentences: "agy" becomes "Agy". */
export function agentName(command: string): string {
  return command ? command.charAt(0).toUpperCase() + command.slice(1) : t('wiz.theAgent');
}

/**
 * The setup questions the wizard answered for the person (SPEC 11.16), one line each, with the question as the
 * pane showed it (masked) one click away. Shown while the wizard works and again on the Review screen.
 */
export function AnsweredList({
  items,
  command,
  heading,
}: {
  items: Array<{ flavour: string; label: string; keys?: string; screen?: string; denied?: string }>;
  command: string;
  heading?: string;
}) {
  if (items.length === 0) return null;
  return (
    <div className="mt-2 text-xs" data-testid="answered-list">
      {heading && <p className="font-medium">{heading}</p>}
      <ul className="mt-1 space-y-1">
        {items.map((a, i) => (
          <li key={`${a.flavour}-${i}`} data-flavour={a.flavour} data-denied={a.denied ? 'true' : undefined}>
            <span>{answeredSentence(agentName(command), a)}</span>
            {a.screen ? (
              <details className="mt-0.5 text-pm-muted">
                <summary className="cursor-pointer">{t('wiz.question')}</summary>
                <pre className="mt-1 max-h-32 overflow-auto whitespace-pre rounded-lg bg-pm-bg p-2 font-mono text-[10px] leading-tight">{a.screen}</pre>
              </details>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** "What the wizard saw": the last looks of the capture and how each was read. Loaded when the person asks. */
function SawPanel({ api, session }: { api: WizardApi; session: string }) {
  const [debug, setDebug] = useState<CaptureDebug | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const load = async () => {
    setError(null);
    try {
      setDebug((await api.captureDebug?.(session)) ?? null);
    } catch (e) {
      setError(splitError(e).message);
    }
  };
  const frames = debug?.frames ?? [];
  const last = frames[frames.length - 1];
  return (
    <div className="mt-3 text-xs" data-testid="capture-saw">
      <button type="button" className={BTN} onClick={() => void load()}>
        {t('wiz.saw')}
      </button>
      {error && <p className="mt-1 text-pm-text">{wizardText(error)}</p>}
      {debug === null && <p className="mt-1 text-pm-muted">{t('wiz.sawNone')}</p>}
      {last && (
        <div className="mt-2">
          <ul aria-label={t('wiz.sawLooks')} className="space-y-0.5 text-pm-muted">
            {frames.slice(-6).map((f) => (
              <li key={f.ms} data-ms={f.ms}>
                {t(f.reading !== f.classifier ? 'wiz.sawRowThen' : 'wiz.sawRow', {
                  at: Math.round(f.ms / 1000),
                  step: f.step,
                  as: f.classifier,
                  then: f.reading,
                  still: Math.round(f.stable_ms / 1000),
                  quiet: Math.round(f.quiet_ms / 1000),
                })}
              </li>
            ))}
          </ul>
          <pre
            data-testid="capture-saw-screen"
            className="mt-2 max-h-40 overflow-auto whitespace-pre rounded-lg bg-pm-bg p-2 font-mono text-[10px] leading-tight"
          >
            {last.screen}
          </pre>
        </div>
      )}
    </div>
  );
}

/** Split what the person typed into arguments (spaces separate them; double quotes keep words together). */
export function splitArgs(text: string): string[] {
  const args: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  for (let m = re.exec(text); m; m = re.exec(text)) args.push(m[1] ?? m[2]);
  return args;
}

/** The command as one line the person can read. */
export function commandText(plan: CapturePlan): string {
  const quote = (a: string) => (/[\s"]/.test(a) || a === '' ? `"${a.replace(/"/g, '\\"')}"` : a);
  return [plan.program.path, ...plan.args].map(quote).join(' ');
}

export function AgentWizardCapture({
  api,
  start,
  canSkip,
  onDone,
  onSkip,
  onCancel,
}: {
  api: WizardApi;
  start: StartInfo;
  /** The help shows a one-task mode, so the visible part may be skipped. */
  canSkip: boolean;
  /** The capture is finished: the screens, masked, as the drafter will see them. */
  onDone: (captures: CaptureFacts) => void;
  onSkip: () => void;
  onCancel: () => void;
}) {
  const t = useT();
  const session = start.session;
  const [argsText, setArgsText] = useState('');
  const [plan, setPlan] = useState<CapturePlan | null>(null);
  const [status, setStatus] = useState<CaptureStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // The plan (the exact command) for the arguments typed so far.
  const refreshPlan = useCallback(
    async (text: string) => {
      try {
        const next = await api.capturePlan(session, splitArgs(text));
        if (alive.current) {
          setPlan(next);
          setError(null);
        }
      } catch (e) {
        if (alive.current) setError(splitError(e).message);
      }
    },
    [api, session],
  );

  useEffect(() => {
    void refreshPlan('');
  }, [refreshPlan]);

  const running = status !== null && status.state === 'running';

  // Poll while the capture runs.
  useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(() => {
      void api
        .captureStatus(session)
        .then((s) => {
          if (alive.current) setStatus(s);
        })
        .catch((e) => {
          if (alive.current) setError(splitError(e).message);
        });
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [api, running, session]);

  const begin = useCallback(async () => {
    if (!plan) return;
    setBusy(true);
    setError(null);
    try {
      const s = await api.captureStart(session, plan.args, plan.fingerprint);
      if (alive.current) setStatus(s);
    } catch (e) {
      if (alive.current) setError(splitError(e).message);
    } finally {
      if (alive.current) setBusy(false);
    }
  }, [api, plan, session]);

  const act = useCallback(
    async (action: CaptureAction, step?: CaptureStepId) => {
      setError(null);
      try {
        const s = await api.captureAct(session, action, step);
        if (alive.current) setStatus(s);
      } catch (e) {
        if (alive.current) setError(splitError(e).message);
      }
    },
    [api, session],
  );

  const finish = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const captures = await api.captureFinish(session);
      if (!alive.current) return;
      if (!captures || captures.files.length === 0) {
        setStatus(null);
        setError(t('wiz.cap.nothing'));
      } else {
        onDone(captures);
      }
    } catch (e) {
      if (alive.current) setError(splitError(e).message);
    } finally {
      if (alive.current) setBusy(false);
    }
  }, [api, onDone, session, t]);

  const cancel = useCallback(async () => {
    await Promise.resolve(api.captureDiscard(session)).catch(() => undefined);
    onCancel();
  }, [api, onCancel, session]);

  if (!running) {
    return (
      <div className="mt-4" data-testid="capture-plan">
        <p className="text-xs font-semibold">{t('wiz.cap.title')}</p>
        <p className="mt-1 text-xs text-pm-muted">
          {t('wiz.cap.text', { agent: start.command })}
        </p>
        <div className="mt-3 text-xs font-medium text-pm-muted">{t('wiz.cap.exact')}</div>
        <pre data-testid="capture-command" className="mt-1 overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-pm-bg p-2 font-mono text-[11px]">
          {plan ? commandText(plan) : t('wiz.cap.reading')}
        </pre>
        {plan && (
          <p className="mt-1 text-xs text-pm-muted">
            {t('wiz.paneSize', { cols: plan.grid.cols, rows: plan.grid.rows })}
          </p>
        )}
        <div className="mt-3 flex items-center gap-2">
          <label className="text-xs text-pm-muted" htmlFor="capture-args">
            {t('wiz.cap.args')}
          </label>
          <input
            id="capture-args"
            type="text"
            className={INPUT}
            value={argsText}
            placeholder={t('wiz.cap.argsExample')}
            onChange={(e) => {
              setArgsText(e.target.value);
              void refreshPlan(e.target.value);
            }}
          />
        </div>
        {error && (
          <p role="alert" className="mt-3 text-sm text-pm-text">
            {wizardText(error)}
          </p>
        )}
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <button type="button" className={BTN} onClick={() => void cancel()}>
            {t('wiz.cancel')}
          </button>
          {canSkip ? (
            <button type="button" className={BTN} onClick={onSkip}>
              {t('wiz.cap.skipVisible')}
            </button>
          ) : (
            <span className="self-center text-xs text-pm-muted">{t('wiz.cap.noOneTask')}</span>
          )}
          <button type="button" className={BTN} disabled={!plan || busy} onClick={() => void begin()}>
            {t('wiz.start')}
          </button>
        </div>
      </div>
    );
  }

  const steps = status?.steps ?? [];
  const current = steps.find((s) => s.id === status?.step);
  const can = new Set(status?.can ?? []);
  const needs = status?.needs_you ?? null;
  return (
    <div className="mt-4" data-testid="capture-running">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold">{t('wiz.cap.watching', { agent: start.command })}</p>
        <button type="button" className={BTN} onClick={() => void api.captureShow(session).catch(() => undefined)}>
          {t('wiz.showPane')}
        </button>
      </div>
      <ul aria-label={t('wiz.steps')} data-testid="capture-steps" className="mt-3 space-y-2">
        {steps.map((s) => (
          <li key={s.id} data-step={s.id} data-status={s.status} className="text-xs">
            <div className="flex items-baseline gap-2">
              <span className="w-28 shrink-0 font-medium">{wizardText(s.label)}</span>
              <span className={s.status === 'needs_you' || s.status === 'failed' ? 'text-pm-text' : 'text-pm-muted'}>{t(STATUS_WORD[s.status])}</span>
            </div>
            {s.note && s.id === status?.step && s.status !== 'needs_you' && <p className="mt-0.5 pl-[7.5rem] text-pm-muted">{wizardText(s.note)}</p>}
          </li>
        ))}
      </ul>
      {needs && (
        <div role="status" data-testid="capture-needs-you" className="mt-3 rounded-lg border border-pm-border p-3 text-xs">
          <p className="font-semibold">{t('wiz.yourTurn')}</p>
          <p className="mt-1">{wizardText(needs.message)}</p>
        </div>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {can.has('ready') && (
          <button type="button" className={BTN} onClick={() => void act('ready')}>
            {t('wiz.cap.isReady')}
          </button>
        )}
        {can.has('try_exit') && (
          <button type="button" className={BTN} onClick={() => void act('try_exit')}>
            {t('wiz.cap.tryExit')}
          </button>
        )}
        {can.has('closed') && (
          <button type="button" className={BTN} onClick={() => void act('closed')}>
            {t('wiz.cap.closed')}
          </button>
        )}
        {can.has('done') && (
          <button type="button" className={BTN} onClick={() => void act('done')}>
            {t('wiz.cap.isDone')}
          </button>
        )}
        {can.has('question') && (
          <button type="button" className={BTN} onClick={() => void act('question')}>
            {t('wiz.cap.isQuestion')}
          </button>
        )}
        {can.has('retry') && current && (
          <button type="button" className={BTN} onClick={() => void act('retry')}>
            {t('wiz.retry')}
          </button>
        )}
        {can.has('stuck') && (
          <button type="button" className={BTN} onClick={() => void act('stuck')}>
            {t('wiz.cap.isStuck')}
          </button>
        )}
        {can.has('skip') && (
          <button type="button" className={BTN} onClick={() => void act('skip')}>
            {t('wiz.skip')}
          </button>
        )}
      </div>
      <AnsweredList items={status?.answered ?? []} command={start.command} />
      {(needs || status?.frozen) && api.captureDebug ? <SawPanel api={api} session={session} /> : null}
      {status?.screen ? (
        <pre
          data-testid="capture-screen"
          aria-label={t('wiz.cap.screen')}
          className="mt-3 max-h-56 overflow-auto whitespace-pre rounded-lg bg-pm-bg p-2 font-mono text-[10px] leading-tight"
        >
          {status.screen}
        </pre>
      ) : null}
      {error && (
        <p role="alert" className="mt-3 text-sm text-pm-text">
          {wizardText(error)}
        </p>
      )}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <button type="button" className={BTN} disabled={busy} onClick={() => void cancel()}>
          {t('wiz.cancel')}
        </button>
        <button type="button" className={BTN} disabled={busy} onClick={() => void finish()}>
          {status?.settled ? t('wiz.cap.use') : t('wiz.cap.useSoFar')}
        </button>
      </div>
    </div>
  );
}
