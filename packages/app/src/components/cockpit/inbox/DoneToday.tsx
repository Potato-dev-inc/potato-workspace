// Inbox › Done today: what finished since midnight, one quiet row per chat. Review (there are changes), Open, or
// Morning report (a night shift). Reads the turn summaries the cockpit already holds; "Clear" hides today's rows only.
import { useEffect, useState } from 'react';
import { useT } from '../../../i18n';
import { AgentLogo } from '../../common/AgentLogo';
import { clearDoneToday, clockTime, DONE_SHOWN, doneClearedToday, doneToday, startOfDay, type DoneRow } from '../../../lib/done-today';
import { cockpitApi, type TurnSummary } from '../../../lib/cockpit-api';
import { rowOpenProps } from './row-open';
import { tauriClosedChatsApi, useClosedChats } from '../../../lib/closedChats';
import { turnReviewApi, useReviewMarks } from '../../../lib/turn-review';

const num = (n: number) => n.toLocaleString('en-US');

/** The last name each chat had while it was open: a row of a closed chat keeps it instead of falling back to the bare agent name. */
const lastNames = new Map<string, string>();

export function DoneToday({
  summaries,
  names,
  now,
  onOpen,
  onMorning,
  hasPane,
  onClosed,
  onSignIn,
}: {
  summaries: ReadonlyMap<string, TurnSummary>;
  names: ReadonlyMap<string, string>;
  now: number;
  onOpen: (paneId: string) => void;
  /** The Morning report page; absent: a night-shift row opens its chat like any other. */
  onMorning?: () => void;
  /** Is this chat still open? Absent: every row is open. */
  hasPane?: (paneId: string) => boolean;
  /** A row of a closed chat was picked: the page says so in plain words. */
  onClosed?: (paneId: string) => void;
  /** Sign in for a chat that needs setup (absent: Open). */
  onSignIn?: () => void;
}) {
  const t = useT();
  const [cleared, setCleared] = useState(() => doneClearedToday(now));
  const [all, setAll] = useState(false);
  // A chat closed before this page showed it (a restart, another view) keeps its title from the closed-chats list.
  const closed = useClosedChats(tauriClosedChatsApi, [...names.keys()].join()).chats;
  // After a restart nothing has asked for a closed chat's turns: ask for those used today, so their rows stay.
  const [closedTurns, setClosedTurns] = useState<ReadonlyMap<string, TurnSummary>>(new Map());
  const unread = closed.filter((c) => c.updated_ms >= startOfDay(now) && !summaries.has(c.id)).map((c) => c.id).join();
  useEffect(() => {
    for (const id of unread ? unread.split(',') : []) {
      cockpitApi.turnSummaries(id).then(
        (items) => {
          const newest = items[items.length - 1];
          if (newest) setClosedTurns((old) => new Map(old).set(id, newest));
        },
        () => undefined,
      );
    }
  }, [unread]);
  const every = new Map(summaries);
  // Only chats still in the closed list: a chat deleted for good leaves the page.
  for (const c of closed) {
    const s = closedTurns.get(c.id);
    if (s && !every.has(c.id)) every.set(c.id, s);
  }
  const rows = cleared ? [] : doneToday(every.values(), now);
  const shown = all ? rows : rows.slice(0, DONE_SHOWN);
  // Rows whose turn was undone: nothing is left to review. Asked again after a restore from anywhere.
  const marks = useReviewMarks();
  const [undone, setUndone] = useState<ReadonlySet<string>>(new Set());
  const turnOf = (r: DoneRow) => `${r.paneId}@${r.endedAtMs}`;
  const asked = shown.filter((r) => r.kind === 'review').map(turnOf).join();
  useEffect(() => {
    let live = true;
    const ask = async (key: string) => {
      const [paneId, ended] = key.split('@');
      try {
        const at = (await turnReviewApi.review(paneId))?.undoneAtMs;
        // Only an undo made after this turn ended: until its end save point is written, the review still shows the turn before.
        return at !== undefined && at >= Number(ended) ? key : null;
      } catch {
        return null; // not known (a closed chat): the row stays as it was
      }
    };
    void Promise.all(asked.split(',').filter(Boolean).map(ask)).then((keys) => {
      if (live) setUndone(new Set(keys.filter((k): k is string => k !== null)));
    });
    return () => {
      live = false;
    };
  }, [asked, marks]);

  const go = (r: DoneRow) => () => {
    if (r.kind === 'night' && onMorning) onMorning();
    else if (hasPane && !hasPane(r.paneId)) onClosed?.(r.paneId);
    else onOpen(r.paneId);
  };

  const second = (r: DoneRow) =>
    undone.has(turnOf(r)) ? t('review.undone') : r.kind === 'setup' ? t('inbox.doneSetup') : r.files > 0 ? (
      <>
        {t('inbox.doneFiles', { count: r.files })} <span className="ib-add">+{num(r.added)}</span> <span className="ib-del">−{num(r.deleted)}</span>
        {r.checks ? ` · ${r.checks}` : ''}
      </>
    ) : (
      t('review.none')
    );

  return (
    <section className="ib-sec" aria-label={t('inbox.doneToday')} data-testid="done-today">
      <h2 className="ib-lab">
        <span>{t('inbox.doneToday')}</span>
        {rows.length > 0 && <span className="ib-lab-n">· {rows.length}</span>}
        <span className="ib-sp" />
        {rows.length > 0 && (
          <button
            type="button"
            className="ib-lab-btn"
            onClick={() => {
              clearDoneToday(now);
              setCleared(true);
            }}
          >
            {t('inbox.doneClear')}
          </button>
        )}
      </h2>
      {rows.length === 0 ? (
        <p className="ib-none">{t('inbox.doneNone')}</p>
      ) : (
        <ul className="ib-rows">
          {shown.map((r) => {
            const known = names.get(r.paneId);
            if (known) lastNames.set(r.paneId, known);
            const title = known ?? lastNames.get(r.paneId) ?? closed.find((c) => c.id === r.paneId)?.title ?? r.agent;
            const label = r.kind === 'setup' && onSignIn ? t('inbox.doneSignIn') : r.kind === 'night' ? t('inbox.doneMorning') : r.kind === 'review' && !undone.has(turnOf(r)) ? t('inbox.doneReview') : t('inbox.doneOpen');
            return (
              <li key={r.paneId} className="ib-row" data-done-row={r.paneId} data-kind={undone.has(turnOf(r)) ? 'open' : r.kind} {...rowOpenProps(go(r))}>
                <AgentLogo id={r.agent} size={16} decorative />
                <div className="ib-row-tx">
                  <span className="ib-row-tt">{title}</span>
                  <span className="ib-row-sb">
                    {r.stopped && `${t('state.stopped')} · `}
                    {second(r)}
                  </span>
                </div>
                <button type="button" className="ib-row-go ck-btn ck-btn--sm ck-btn--secondary" aria-label={`${label}: ${title}`} onClick={r.kind === 'setup' && onSignIn ? onSignIn : go(r)}>
                  {label}
                </button>
                <time className="ib-when" dateTime={new Date(r.endedAtMs).toISOString()}>
                  {clockTime(r.endedAtMs)}
                </time>
              </li>
            );
          })}
        </ul>
      )}
      {rows.length > DONE_SHOWN && (
        <button type="button" className="ib-more" onClick={() => setAll((v) => !v)}>
          {all ? t('inbox.doneShowFewer') : t('inbox.doneShowAll', { n: rows.length })}
        </button>
      )}
    </section>
  );
}
