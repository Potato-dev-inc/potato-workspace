// "What broke the tests?" from History and the palette. One sheet, three stages:
// set up (the test command, the save point to start from, the limits), running (one plain status line
// and Stop) and the result (`WhatBrokeItResult`, keyed by finding id; `renderResult` can replace it).
// The sheet only calls `lib/what-broke-it.ts`; it never writes to a pane or to the person's folder.
import { useEffect, useState, type ReactNode } from 'react';
import type { UnlistenFn } from '@tauri-apps/api/event';
import {
  onWhatBrokeItChanged,
  wbDeclare,
  wbDiff,
  wbFinding,
  wbErrorText,
  wbOverview,
  wbRecheck,
  wbStart,
  wbStatus,
  wbStop,
  wbUndo,
  wbUndoPlan,
  type FindingView,
  type JobView,
  type Limits,
  type Overview,
} from '../../lib/what-broke-it';
import '../../styles/cockpit-whatbrokeit.css';
import type { Notify } from './restore-flow';
import { Sheet } from './Sheet';
import { WhatBrokeItResult } from './WhatBrokeItResult';
import { t } from '../../i18n';
import { backendText } from '../../lib/backendWords';

/** The calls the sheet makes. The desktop window uses `whatBrokeItApi`; tests pass their own. */
export const whatBrokeItApi = {
  wbOverview,
  wbDeclare,
  wbStart,
  wbStatus,
  wbStop,
  wbFinding,
  wbDiff,
  wbUndoPlan,
  wbUndo,
  wbRecheck,
  onWhatBrokeItChanged,
};
export type WhatBrokeItApi = typeof whatBrokeItApi;

/** Timeout for a test command the person saves from here (minutes). */
const DEFAULT_TIMEOUT_MIN = 10;

/** Clamp to the backend range (`Limits`): runs 1..=30, minutes 1..=60. */
export function clampLimits(limits: Limits): Limits {
  return {
    max_runs: Math.min(30, Math.max(1, Math.round(limits.max_runs))),
    max_minutes: Math.min(60, Math.max(1, Math.round(limits.max_minutes))),
  };
}

const errText = wbErrorText;

export function WhatBrokeItSheet({
  paneId,
  notify,
  onClose,
  sharedWith = [],
  api = whatBrokeItApi,
  renderResult,
}: {
  paneId: string;
  notify: Notify;
  onClose: () => void;
  /** Labels of the other live panes working in this pane's folder. Their turns count too. */
  sharedWith?: string[];
  api?: WhatBrokeItApi;
  /** The result component for a finished search. Defaults to the plain title and subtitle. */
  renderResult?: (finding: FindingView) => ReactNode;
}) {
  const [overview, setOverview] = useState<Overview | null>(null);
  /** The declared test the person picked (its `index`); null means the first one. */
  const [picked, setPicked] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);
  const [typed, setTyped] = useState('');
  /** Save point to start from; '' means "Find it for me". */
  const [goodId, setGoodId] = useState('');
  const [limits, setLimits] = useState<Limits | null>(null);
  const [editingLimits, setEditingLimits] = useState(false);
  const [starting, setStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [job, setJob] = useState<JobView | null>(null);
  const [finding, setFinding] = useState<FindingView | null>(null);

  useEffect(() => {
    let alive = true;
    api.wbOverview(paneId).then(
      (view) => {
        if (alive) setOverview(view);
      },
      (e) => {
        if (!alive) return;
        notify(errText(e));
        onClose();
      },
    );
    return () => {
      alive = false;
    };
    // Load once per open: notify/onClose identities change every render of the parent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, paneId]);

  // While a search runs: follow its events, and read the status once so a missed event cannot hide the end.
  const jobId = job?.id ?? null;
  useEffect(() => {
    if (!jobId) return;
    let alive = true;
    let unlisten: UnlistenFn | null = null;
    const look = async () => {
      try {
        const now = await api.wbStatus(jobId);
        if (!alive) return;
        setJob(now);
        if (now.findingId) {
          const result = await api.wbFinding(now.findingId);
          if (alive) setFinding(result);
        }
      } catch (e) {
        if (alive) setError(errText(e));
      }
    };
    api.onWhatBrokeItChanged((event) => {
      if (event.jobId === jobId) void look();
    }).then(
      (stop) => {
        if (alive) unlisten = stop;
        else stop();
      },
      (e) => {
        if (alive) setError(errText(e));
      },
    );
    void look();
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [api, jobId]);

  // Keep looking: the same search again, with the answers already measured and a fresh budget.
  const keepLooking = (from: FindingView) => {
    const test = overview?.tests.find((t) => t.index === picked) ?? overview?.tests[0];
    const lim = limits ?? overview?.limits;
    if (!test || !lim) {
      notify(t('r25.wb.chooseFirst'));
      return;
    }
    api.wbStart(paneId, test.index, null, clampLimits(lim), from.id).then(
      (next) => {
        setFinding(null);
        setError(null);
        setStopping(false);
        setJob(next);
      },
      (e) => notify(errText(e)),
    );
  };

  if (finding) {
    return (
      <Sheet labelledBy="ck-wb-t" role="dialog" onClose={onClose} className="ck-sheet--wb">
        <h2 className="ck-section" id="ck-wb-t">
          {t('r25.wb.title')}
        </h2>
        {renderResult ? (
          renderResult(finding)
        ) : (
          <>
            {/* Keyed by finding id: the card's undo and check state start from the finding. */}
            <WhatBrokeItResult
              key={finding.id}
              finding={finding}
              api={api}
              sharedWith={sharedWith}
              notify={notify}
              onKeepLooking={() => keepLooking(finding)}
            />
            <div className="ck-sheet-actions">
              <button type="button" className="ck-btn ck-btn--secondary" onClick={onClose}>
                {t('r25.close')}
              </button>
            </div>
          </>
        )}
      </Sheet>
    );
  }

  // Running: no onClose, so Escape and a click on the scrim do nothing. Stop is the way out.
  if (job) {
    return (
      <Sheet labelledBy="ck-wb-t" role="dialog" className="ck-sheet--wb">
        <h2 className="ck-section" id="ck-wb-t">
          {t('r25.wb.title')}
        </h2>
        <p className="ck-sub ck-wb-line" role="status" aria-live="polite">
          {backendText(job.line) || t('r25.wb.gettingReady')}
        </p>
        <div className="ck-wb-bar" aria-hidden="true">
          <span />
        </div>
        <p className="ck-wb-muted">{t('r21.sw.yourAgentsCanKeep')}</p>
        {error && (
          <p className="ck-wb-error" role="alert">
            {error}
          </p>
        )}
        <div className="ck-sheet-actions">
          <button
            type="button"
            className="ck-btn ck-btn--secondary"
            disabled={stopping}
            onClick={() => {
              setStopping(true);
              setError(null);
              api.wbStop(job.id).catch((e) => {
                setStopping(false);
                setError(errText(e));
              });
            }}
          >
            {stopping ? t('r25.wb.stopping') : t('r25.wb.stop')}
          </button>
        </div>
      </Sheet>
    );
  }

  const o = overview;
  const shown = limits ?? o?.limits ?? null;
  const tests = o?.tests ?? [];
  const current = tests.find((t) => t.index === picked) ?? tests[0];
  const showPicker = tests.length === 0 || editing;
  const whyText = !o ? null : !o.can ? backendText(o.whyNot ?? o.busy) : !current ? t('r25.wb.chooseFirst') : null;
  const canFind = !!o && o.can && !!current && !starting;

  const declare = async (name: string, commandText: string) => {
    setError(null);
    try {
      const saved = await api.wbDeclare(paneId, name, commandText, DEFAULT_TIMEOUT_MIN);
      setPicked(saved.index);
      setEditing(false);
      setTyped('');
      setOverview(await api.wbOverview(paneId));
    } catch (e) {
      setError(errText(e));
    }
  };

  const find = async () => {
    if (!current || !shown) return;
    setStarting(true);
    setError(null);
    try {
      setJob(await api.wbStart(paneId, current.index, goodId || null, clampLimits(shown), null));
    } catch (e) {
      setError(errText(e));
    } finally {
      setStarting(false);
    }
  };

  const setLimit = (key: keyof Limits, raw: string) => {
    const n = Number(raw);
    if (!shown || raw.trim() === '' || !Number.isFinite(n)) return;
    setLimits(clampLimits({ ...shown, [key]: n }));
  };

  const limitText = shown
    ? t('r25.wb.limits', { runs: t('r25.wb.runs', { count: shown.max_runs }), minutes: t('r25.wb.minutes', { count: shown.max_minutes }) })
    : '';

  return (
    <Sheet labelledBy="ck-wb-t" role="dialog" onClose={onClose} className="ck-sheet--wb">
      <h2 className="ck-section" id="ck-wb-t">
        {t('r25.wb.title')}
      </h2>
      {!o || !shown ? (
        <p className="ck-sub">{t('r25.wb.loading')}</p>
      ) : (
        <>
          <p className="ck-sub">{t('r25.wb.intro')}</p>
          {sharedWith.length > 0 && (
            <p className="ck-wb-muted">
              {t('r24.share.turns', { count: sharedWith.length, names: sharedWith.join(t('r24.share.sep')) })}
            </p>
          )}
          <div className="ck-wb-rows">
            <div className="ck-wb-row">
              <span className="ck-wb-label" id="ck-wb-cmd-l">
                {t('r21.sw.testCommand')}
              </span>
              {!showPicker && current ? (
                <span className="ck-wb-value">
                  {tests.length > 1 ? (
                    <select
                      className="ck-wb-select"
                      aria-labelledby="ck-wb-cmd-l"
                      value={current.index}
                      onChange={(e) => setPicked(Number(e.target.value))}
                    >
                      {tests.map((t) => (
                        <option key={t.index} value={t.index}>
                          {t.command_text}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <code className="ck-wb-code">{current.command_text}</code>
                  )}
                  <button
                    type="button"
                    className="ck-btn ck-btn--secondary ck-btn--sm"
                    onClick={() => {
                      setTyped(current.command_text);
                      setEditing(true);
                    }}
                  >
                    {t('r25.wb.change')}
                  </button>
                </span>
              ) : (
                <span className="ck-wb-muted">{tests.length === 0 ? t('r25.wb.noneYet') : ''}</span>
              )}
            </div>
            {showPicker && (
              <div className="ck-wb-picker">
                {o.suggestions.map((s) => (
                  <div className="ck-wb-row" key={s.command_text}>
                    <span>
                      <code className="ck-wb-code">{s.command_text}</code>{' '}
                      <span className="ck-wb-muted">{s.source}</span>
                    </span>
                    <button
                      type="button"
                      className="ck-btn ck-btn--secondary ck-btn--sm"
                      onClick={() => void declare(s.name, s.command_text)}
                    >
                      {t('r25.wb.useThis')}
                    </button>
                  </div>
                ))}
                <form
                  className="ck-wb-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const text = typed.trim();
                    if (text) void declare(text, text);
                  }}
                >
                  <input
                    className="ck-wb-input"
                    aria-label={t('r21.sw.testCommand')}
                    placeholder={t('r25.wb.typeCommand')}
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                  />
                  <button type="submit" className="ck-btn ck-btn--secondary ck-btn--sm" disabled={!typed.trim()}>
                    {t('r25.wb.save')}
                  </button>
                  {tests.length > 0 && (
                    <button type="button" className="ck-btn ck-btn--secondary ck-btn--sm" onClick={() => setEditing(false)}>
                      {t('r25.cancel')}
                    </button>
                  )}
                </form>
              </div>
            )}
            {current && current.warnings.length > 0 && <p className="ck-wb-warn">{current.warnings.map(backendText).join(' ')}</p>}
            <div className="ck-wb-row">
              <label className="ck-wb-label" htmlFor="ck-wb-good">
                {t('r25.wb.lastPassed')}
              </label>
              <select id="ck-wb-good" className="ck-wb-select" value={goodId} onChange={(e) => setGoodId(e.target.value)}>
                <option value="">{t('r21.sw.findItForMe')}</option>
                {o.points.map((p) => (
                  <option key={p.checkpointId} value={p.checkpointId}>
                    {backendText(p.label)}
                  </option>
                ))}
              </select>
            </div>
            {editingLimits ? (
              <div className="ck-wb-limits">
                <label>
                  {t('r25.wb.runsLabel')}
                  <input
                    className="ck-wb-num"
                    type="number"
                    min={1}
                    max={30}
                    value={shown.max_runs}
                    onChange={(e) => setLimit('max_runs', e.target.value)}
                  />
                </label>
                <label>
                  {t('r25.wb.minutesLabel')}
                  <input
                    className="ck-wb-num"
                    type="number"
                    min={1}
                    max={60}
                    value={shown.max_minutes}
                    onChange={(e) => setLimit('max_minutes', e.target.value)}
                  />
                </label>
                <button type="button" className="ck-wb-link" onClick={() => setEditingLimits(false)}>
                  {t('r25.wb.done')}
                </button>
              </div>
            ) : (
              <p className="ck-wb-muted">
                {limitText}{' '}
                <button type="button" className="ck-wb-link" onClick={() => setEditingLimits(true)}>
                  {t('r25.wb.change')}
                </button>
              </p>
            )}
          </div>
          {error && (
            <p className="ck-wb-error" role="alert">
              {error}
            </p>
          )}
          {whyText && <p className="ck-wb-muted">{whyText}</p>}
          <div className="ck-sheet-actions">
            <button type="button" className="ck-btn ck-btn--secondary" autoFocus onClick={onClose}>
              {t('r25.cancel')}
            </button>
            <button type="button" className="ck-btn ck-btn--primary" disabled={!canFind} onClick={() => void find()}>
              {starting ? t('r25.starting') : t('r25.wb.findIt')}
            </button>
          </div>
        </>
      )}
    </Sheet>
  );
}
