// The chat (ACP) step shared by the agent wizard and the "Add chat" dialog: what was guessed from the help text (nothing is
// run), or "Enter it myself", and the fields that become the `[acp]` table. Everything the program printed is React text.
import { useEffect, useRef, useState } from 'react';
import { splitError } from '../../../lib/agentWizard';
import {
  candidateLine,
  confidenceNote,
  fieldsFromCandidate,
  initCheckLine,
  validateAcp,
  type AcpDetectResult,
  type AcpFields,
  type AcpValue,
} from '../../../lib/agentWizardAcp';
import { BTN, INPUT } from './AgentWizardCapture';
import { useT } from '../../../i18n';

/** What the chat step keeps while the person goes back and forth. */
export interface AcpDraft {
  fields: AcpFields;
  /** `mine` = "Enter it myself", else the index of the picked candidate. */
  pick: 'mine' | number;
  detected: AcpDetectResult | null;
  detectError: string | null;
  loaded: boolean;
}

/**
 * The chat (ACP) step: what the wizard guessed from the help text (nothing is run), or "Enter it myself", and the fields
 * that become the `[acp]` table. Everything the program printed (the help line) is shown as React text.
 */
export function AcpStep({
  detect,
  detectKey,
  draft,
  onDraft,
  nextLabel,
  onNext,
  onCancel,
  intro,
  hideNotes,
}: {
  /** Looks for candidates (help text only). `null`: this screen cannot look. */
  detect: (() => Promise<AcpDetectResult>) | null;
  /** The look-up runs once per key. */
  detectKey: string;
  /** The sentence under the title; the default fits the wizard. */
  intro?: string;
  /** The caller says why nothing was found; the two built-in notes stay hidden. */
  hideNotes?: boolean;
  draft: AcpDraft;
  onDraft: (d: AcpDraft) => void;
  nextLabel: string;
  onNext: (value: AcpValue) => void;
  onCancel: () => void;
}) {
  const t = useT();
  const [tried, setTried] = useState(false);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const check = validateAcp(draft.fields);
  const errors = tried ? check.errors : {};

  useEffect(() => {
    if (draftRef.current.loaded) return;
    let alive = true;
    const finish = (patch: Partial<AcpDraft>) => {
      if (alive) onDraft({ ...draftRef.current, loaded: true, ...patch });
    };
    if (!detect) {
      finish({ detectError: t('acpForm.cannotLook') });
      return () => {
        alive = false;
      };
    }
    void detect()
      .then((d) => {
        // The best guess first: a high-confidence one, else the first.
        const at = Math.max(0, d.candidates.findIndex((c) => c.confidence === 'high'));
        const first = d.candidates[at];
        finish(first ? { detected: d, pick: at, fields: fieldsFromCandidate(first) } : { detected: d });
      })
      .catch((e) => finish({ detectError: splitError(e).message }));
    return () => {
      alive = false;
    };
    // The look-up runs once per session; `onDraft` only stores state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detectKey]);

  const set = (patch: Partial<AcpFields>) => onDraft({ ...draft, fields: { ...draft.fields, ...patch } });
  const candidates = draft.detected?.candidates ?? [];
  const AREA = 'mt-1 block w-full rounded-lg border border-pm-border bg-transparent px-2 py-1 font-mono text-xs';
  const err = (text?: string) =>
    text ? (
      <span role="alert" className="mt-1 block text-xs text-pm-text">
        {text}
      </span>
    ) : null;

  return (
    <div className="mt-4" data-testid="acp-step">
      <p className="text-sm font-semibold">{t('r21.sw.howDoesTheChat')}</p>
      <p className="mt-1 text-xs text-pm-muted">
        {intro ?? t('acpForm.intro')}
      </p>
      {!draft.loaded ? (
        <p role="status" className="mt-2 text-xs text-pm-muted">
          {t('addChat.readingHelp')}
        </p>
      ) : (
        <fieldset className="mt-3">
          <legend className="text-xs font-medium">{t('r21.sw.whatTheWizardFound')}</legend>
          {!hideNotes && draft.detectError && (
            <p data-testid="acp-detect-error" className="mt-1 text-xs text-pm-muted">
              {t('acpForm.lookFailed', { reason: draft.detectError })}
            </p>
          )}
          {!hideNotes && !draft.detectError && candidates.length === 0 && (
            <p data-testid="acp-no-candidates" className="mt-1 text-xs text-pm-muted">
              {t('acpForm.nothing')}
            </p>
          )}
          {!hideNotes && candidates.length > 0 && (
            <p data-testid="acp-check-line" className="mt-1 text-xs text-pm-muted">
              {initCheckLine(draft.detected?.initialize_check)}
            </p>
          )}
          <div className="mt-2 space-y-2">
            {candidates.map((c, i) => (
              <label key={`${i}-${candidateLine(c)}`} className="flex cursor-pointer items-start gap-2 text-xs">
                <input
                  type="radio"
                  name="wizard-acp-pick"
                  checked={draft.pick === i}
                  onChange={() =>
                    onDraft({ ...draft, pick: i, fields: { ...fieldsFromCandidate(c), envAllow: draft.fields.envAllow, resume: draft.fields.resume } })
                  }
                />
                <span className="min-w-0">
                  <span className="break-all font-mono font-medium">{candidateLine(c)}</span>
                  <span className="block break-words text-pm-muted">{t('acpForm.fromHelp', { text: c.evidence })}</span>
                  <span className="block text-pm-muted">{confidenceNote(c)}</span>
                </span>
              </label>
            ))}
            <label className="flex cursor-pointer items-start gap-2 text-xs">
              <input type="radio" name="wizard-acp-pick" checked={draft.pick === 'mine'} onChange={() => onDraft({ ...draft, pick: 'mine' })} />
              <span className="font-medium">{t('r21.sw.enterItMyself')}</span>
            </label>
          </div>
        </fieldset>
      )}

      <div className="mt-3 space-y-3">
        <label className="block text-xs font-medium" htmlFor="acp-command">
          {t('acpForm.command')}
          <input
            id="acp-command"
            type="text"
            className={`${INPUT} mt-1 block w-full font-mono`}
            value={draft.fields.command}
            onChange={(e) => set({ command: e.target.value })}
          />
          {err(errors.command)}
        </label>
        <label className="block text-xs font-medium" htmlFor="acp-args">
          {t('acpForm.args')}
          <span className="block font-normal text-pm-muted">{t('acpForm.argsHint')}</span>
          <textarea id="acp-args" rows={3} className={AREA} value={draft.fields.args} onChange={(e) => set({ args: e.target.value })} />
          {err(errors.args)}
        </label>
        <label className="block text-xs font-medium" htmlFor="acp-env">
          {t('acpForm.env')}
          <span className="block font-normal text-pm-muted">
            {t('acpForm.envHint')}
          </span>
          <textarea id="acp-env" rows={3} className={AREA} value={draft.fields.envAllow} onChange={(e) => set({ envAllow: e.target.value })} />
          {err(errors.envAllow)}
        </label>
        <label className="block text-xs font-medium" htmlFor="acp-resume">
          {t('acpForm.resume')}
          <span className="block font-normal text-pm-muted">
            {t('acpForm.resumeHint', { session: '{session}' })}
          </span>
          <textarea id="acp-resume" rows={2} className={AREA} value={draft.fields.resume} onChange={(e) => set({ resume: e.target.value })} />
          {err(errors.resume)}
        </label>
      </div>

      <div className="mt-4 flex justify-end gap-2">
        <button type="button" className={BTN} onClick={onCancel}>
          {t('addChat.cancel')}
        </button>
        <button
          type="button"
          className={BTN}
          onClick={() => {
            setTried(true);
            if (check.ok) onNext(check.value);
          }}
        >
          {nextLabel}
        </button>
      </div>
    </div>
  );
}
