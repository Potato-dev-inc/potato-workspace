// The confirm sheet for "Install" in Set up agents. It never runs anything itself: it shows the exact
// command, where it comes from, and what to expect, then asks. The command shown is the command the app
// checks again when Run is pressed, so what you read is what runs.
import { useState } from 'react';
import { sourceLine, type InstallPlan } from '../../lib/agent-install';
import { Sheet } from './Sheet';
import { t } from '../../i18n';
import { backendText } from '../../lib/backendWords';
import { errorSentence } from '../../lib/sayError';

export function InstallSheet({
  plan,
  busy,
  error,
  onRun,
  onCancel,
  onCopy,
}: {
  plan: InstallPlan;
  busy: boolean;
  error: string | null;
  /** `acknowledgedRisk` is true only after the second confirmation of a downloaded script. */
  onRun: (acknowledgedRisk: boolean) => void;
  onCancel: () => void;
  onCopy: (text: string) => void;
}) {
  const [trusted, setTrusted] = useState(false);
  const step = plan.steps[0];

  if (!plan.available || !step) {
    return (
      <Sheet labelledBy="ck-install-t" onClose={onCancel}>
        <h2 className="ck-section" id="ck-install-t">
          {t('r25.in.title', { name: plan.label })}
        </h2>
        <p className="ck-sub">{backendText(plan.reason) || t('r25.in.cannot')}</p>
        {plan.hint && <code className="ck-doctor-cmd">{backendText(plan.hint)}</code>}
        <div className="ck-sheet-actions">
          {plan.hint && (
            <button type="button" className="ck-btn ck-btn--plain" onClick={() => onCopy(plan.hint!)}>
              {t('r25.in.copy')}
            </button>
          )}
          <button type="button" className="ck-btn ck-btn--secondary" autoFocus onClick={onCancel}>
            {t('r25.close')}
          </button>
        </div>
      </Sheet>
    );
  }

  const later = plan.steps.slice(1);
  const needsTrust = step.high_risk;
  const canRun = !busy && (!needsTrust || trusted);
  return (
    <Sheet labelledBy="ck-install-t" onClose={busy ? undefined : onCancel} className="ck-sheet--install">
      <h2 className="ck-section" id="ck-install-t">
        {t('r25.in.title', { name: step.label })}
      </h2>
      {later.length > 0 && (
        <p className="ck-sub">
          {t('r25.in.needs', { agent: plan.label, step: step.label, n: plan.steps.length })}
        </p>
      )}
      <p className="ck-sub">{t('r21.sw.potatoWorkspaceWillRun')}</p>
      <code className="ck-doctor-cmd" data-testid="install-command">
        {step.command}
      </code>
      <p className="ck-sub">{sourceLine(step)}</p>
      {step.method === 'winget' && (
        <p className="ck-sub">{t('r21.sw.windowsMayAskIf')}</p>
      )}
      {step.note && <p className="ck-sub">{backendText(step.note)}</p>}
      {later.length > 0 && (
        <p className="ck-sub">
          {t('r25.in.next')} <code className="ck-doctor-inline">{later.map((s) => s.command).join(`  ${t('r25.in.then')}  `)}</code>
        </p>
      )}
      {needsTrust && (
        <label className="ck-install-risk">
          <input type="checkbox" checked={trusted} onChange={(e) => setTrusted(e.target.checked)} />
          <span>
            {t('r25.in.trust', { host: step.source_host })}
          </span>
        </label>
      )}
      {error && <p className="ck-sub ck-doctor-error">{backendText(errorSentence(error))}</p>}
      <div className="ck-sheet-actions">
        <button type="button" className="ck-btn ck-btn--plain" onClick={() => onCopy(step.command)}>
          {t('r25.in.copy')}
        </button>
        <button type="button" className="ck-btn ck-btn--secondary" autoFocus disabled={busy} onClick={onCancel}>
          {t('r25.cancel')}
        </button>
        <button type="button" className="ck-btn ck-btn--primary" disabled={!canRun} onClick={() => onRun(trusted)}>
          {busy ? t('r25.starting') : t('r25.in.run')}
        </button>
      </div>
    </Sheet>
  );
}
