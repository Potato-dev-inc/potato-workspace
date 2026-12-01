// The Collision Alert cards in the Inbox (SPEC-n33 3.9 item 1).
// - A loud alert (`isLoud`: a clash, a shared folder, one file two chats wrote) is one card: title, place, detail, the file list when there is
//   more than one file, the advice, [Open <pane>] [Open <pane>] [Ignore], and the footer.
// - A quiet alert (different places in a file, in separate copies) sits under "No clash yet": title, detail, [Ignore], and the footer.
// The only actions are "open this pane" and "hide this alert". Nothing here can pause, stop or steer an agent.
import { useState, useEffect } from 'react';
import { useT } from '../../i18n';
import { isLoud, tauriCollisionApi, type CollisionApi, type CollisionView } from '../../lib/collision';
import { collisionText, collisionTitle, sideName } from '../../lib/collisionWords';
import '../../styles/cockpit-collision.css';

/** The rows to show for a read. An empty read over an empty list keeps the same array, so nothing re-draws. */
function readRows(prev: CollisionView[], next: unknown): CollisionView[] {
  const list = Array.isArray(next) ? (next as CollisionView[]) : [];
  return prev.length === 0 && list.length === 0 ? prev : list;
}

/** The glyph in front of a card: loud alerts get one, quiet rows get a dash. */
function glyph(view: CollisionView): string {
  if (view.level === 'clash') return '!';
  return isLoud(view) ? '~' : '-';
}

function Card({
  view,
  select,
  hasPane,
  onIgnore,
}: {
  view: CollisionView;
  select: (paneId: string) => void;
  hasPane: (paneId: string) => boolean;
  onIgnore: (id: string) => void;
}) {
  const t = useT();
  const loud = isLoud(view);
  const cls = loud ? 'ck-inbox-item ck-collision-card' : 'ck-inbox-item ck-collision-card ck-collision-quiet';
  return (
    <li className={cls} data-collision-id={view.id} data-level={view.level}>
      <div className="ck-collision-card-head">
        <span className="ck-collision-glyph" aria-hidden="true">
          {glyph(view)}
        </span>
        <p className="ck-collision-title">{collisionTitle(view)}</p>
      </div>
      {loud && <p className="ck-collision-place">{collisionText(view.place)}</p>}
      <p className="ck-collision-detail">{collisionText(view.detail)}</p>
      {loud && view.files.length > 1 && (
        <ul className="ck-collision-files" aria-label={t('r9.coll.files')}>
          {view.files.map((f) => (
            <li key={f.path}>{`${f.path} - ${collisionText(f.text)}`}</li>
          ))}
          {view.more > 0 && <li>{t('r23ui.coll.andMore', { n: view.more })}</li>}
        </ul>
      )}
      {loud && view.advice && <p className="ck-collision-advice">{collisionText(view.advice)}</p>}
      <div className="ck-collision-actions">
        {loud &&
          view.sides.map((side) =>
            hasPane(side.paneId) ? (
              <button key={side.paneId} type="button" className="ck-btn ck-btn--secondary" onClick={() => select(side.paneId)}>
                {t('r23ui.coll.open', { name: sideName(side.label) })}
              </button>
            ) : null,
          )}
        <button type="button" className="ck-btn ck-btn--plain" onClick={() => onIgnore(view.id)}>
          {t('r23ui.coll.ignore')}
        </button>
      </div>
      <p className="ck-collision-footer">{t('r23ui.coll.footer')}</p>
    </li>
  );
}

/**
 * The collision alerts in the Inbox. Renders nothing when there are none. The list is read on mount and
 * again whenever Rust says it changed. `select` opens a pane; `hasPane` says whether a pane still exists.
 */
export function CollisionSection({
  select,
  hasPane,
  api = tauriCollisionApi,
  onLoudCount,
}: {
  select: (paneId: string) => void;
  hasPane: (paneId: string) => boolean;
  api?: CollisionApi;
  /** How many cards ask the person to decide (the Inbox counts them, so "Nothing needs you" never sits above one). */
  onLoudCount?: (n: number) => void;
}) {
  const t = useT();
  const [rows, setRows] = useState<CollisionView[]>([]);
  const loudCount = rows.filter(isLoud).length;
  useEffect(() => onLoudCount?.(loudCount), [loudCount, onLoudCount]);

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    const reload = () => {
      api
        .list()
        .then((next) => {
          if (alive) setRows((prev) => readRows(prev, next));
        })
        .catch(() => {
          if (alive) setRows((prev) => readRows(prev, []));
        });
    };
    reload();
    api
      .onChanged(reload)
      .then((off) => {
        if (alive) unlisten = off;
        else off();
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [api]);

  if (rows.length === 0) return null;

  const onIgnore = (id: string) => {
    // The card leaves at once. If Rust refuses, the list is read again so the card comes back.
    setRows((prev) => prev.filter((r) => r.id !== id));
    api.ignore(id).catch(() => {
      api
        .list()
        .then((next) => setRows((prev) => readRows(prev, next)))
        .catch(() => undefined);
    });
  };

  const loud = rows.filter(isLoud);
  const quiet = rows.filter((r) => !isLoud(r));

  return (
    <section className="ck-collision" aria-label={t('r9.coll.section')}>
      {loud.length > 0 && (
        <ul className="ck-list ck-collision-list" aria-label={t('r9.coll.same')}>
          {loud.map((v) => (
            <Card key={v.id} view={v} select={select} hasPane={hasPane} onIgnore={onIgnore} />
          ))}
        </ul>
      )}
      {quiet.length > 0 && (
        <>
          <p className="ck-collision-place" role="heading" aria-level={3}>
            {t('r9.coll.noClash')}
          </p>
          <ul className="ck-list ck-collision-list" aria-label={t('r9.coll.different')}>
            {quiet.map((v) => (
              <Card key={v.id} view={v} select={select} hasPane={hasPane} onIgnore={onIgnore} />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
