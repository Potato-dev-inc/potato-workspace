// The Review Desk (SPEC n33 section 3.8): one calm list of finished work, riskiest first, in the order the
// backend gave. Rows are read-only text. The keys (review-keys.ts) and the detail's buttons drive the actions.
//   - Keep: "Looks good" (in-folder rows) runs at once with a 10 s Undo. Other rows open the confirm sheet
//     (KeepSheet), so nothing is merged by a key press alone. A caller that passes `onKeep` shows its own sheet.
//   - Ask to fix: opens the Ask to fix sheet (FixSheet), or calls `onFix` when the caller passes one.
//   - Throw away: waits in a 10 s Undo window (review-desk-pending.ts) before the call is made.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useT } from '../../../i18n';
import { backendText } from '../../../lib/backendWords';
import { markStep } from '../../../lib/getting-started';
import {
  onReviewDeskRefresh,
  reviewDeskApi,
  reviewDeskError,
  reviewDeskErrorText,
  type ReviewDesk as ReviewList,
  type ReviewAct,
  type ReviewItem,
  type ReviewLevel,
} from '../../../lib/review-desk';
import {
  pending as currentThrow,
  startThrow,
  subscribe as subscribeThrow,
  undo as undoThrow,
  UNDO_MS,
  type PendingThrow,
} from '../../../lib/review-desk-pending';
import '../../../styles/review-desk.css';
import { FixSheet } from './FixSheet';
import { KeepSheet } from './KeepSheet';
import { reviewItemName, ReviewRow } from './ReviewRow';
import { handleReviewKey, REVIEW_ROW, type ReviewAction, type ReviewKeyHooks } from './review-keys';

/** The backend calls the desk makes. A test passes its own. */
export type ReviewDeskSlice = Pick<typeof reviewDeskApi, 'list' | 'keep' | 'throwAway' | 'unmark' | 'fix'> &
  Partial<Pick<typeof reviewDeskApi, 'detail'>>;

/** What the desk hands to the detail it renders, so the detail's buttons do what the keys do. */
export interface ReviewDetailControls {
  /** Keep on a row that needs the confirm sheet. */
  keep: (item: ReviewItem) => void;
  /** Throw away: starts the 10 s Undo window. */
  throwAway: (item: ReviewItem) => void;
  /** Keep or "Looks good" worked in the detail. */
  kept: (act: ReviewAct, item: ReviewItem) => void;
}

export interface ReviewDeskProps {
  api?: ReviewDeskSlice;
  /** P on a row, and the agent's pane for a detail. */
  onOpenPane?: (paneId: string) => void;
  /** Esc with no detail open. Absent: Esc does nothing. */
  onClose?: () => void;
  /** The detail of the selected row (ReviewDetail). Absent: no detail pane. */
  renderDetail?: (item: ReviewItem, controls: ReviewDetailControls) => ReactNode;
  /** Y on a row that needs the confirm sheet (Merge, Night Shift, Push as draft). Absent: the desk shows its own sheet. */
  onKeep?: (item: ReviewItem) => void;
  /** F on a row. Absent: the desk shows its own Ask to fix sheet. */
  onFix?: (item: ReviewItem) => void;
  /** Open on the first row (the riskiest item) as soon as the list is read. */
  openFirst?: boolean;
  /** The sidebar title of an open chat: a row of work in your folder is named by it. */
  paneTitle?: (paneId: string) => string | undefined;
}

/** "Looks good" on one pane, with the time its Undo ends. */
interface LookedMark {
  key: string;
  paneId: string;
  endsAt: number;
}

/** A long title in the Undo line: 40 characters at most. */
const short = (title: string): string => (title.length > 40 ? `${title.slice(0, 39)}…` : title);

export function ReviewDesk({ api = reviewDeskApi, onOpenPane, onClose, renderDetail, onKeep, onFix, openFirst = false, paneTitle }: ReviewDeskProps) {
  const t = useT();
  const [list, setList] = useState<ReviewList | null>(null);
  const [loadError, setLoadError] = useState('');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [keysShown, setKeysShown] = useState(false);
  const [notice, setNotice] = useState('');
  // Rows whose throw has started: hidden until the list is read again.
  const [going, setGoing] = useState<ReadonlySet<string>>(() => new Set());
  const [throwing, setThrowing] = useState<PendingThrow | null>(() => currentThrow());
  const [looked, setLooked] = useState<LookedMark | null>(null);
  // A throw refused because newer edits would be lost: what they are, until the person decides.
  const [ask, setAsk] = useState<{ item: ReviewItem; files: string } | null>(null);
  // The sheet that is open, if any, and (for a push) the push-check reasons it lists.
  const [sheet, setSheet] = useState<{ kind: 'keep' | 'fix'; item: ReviewItem } | null>(null);
  const [sheetExtra, setSheetExtra] = useState<string[] | null>(null);
  const openedFirst = useRef(false);
  const [, setTick] = useState(0);
  const rootRef = useRef<HTMLElement>(null);
  const apiRef = useRef(api);
  apiRef.current = api;
  const requestNo = useRef(0);

  const load = useCallback(async (): Promise<void> => {
    const mine = ++requestNo.current;
    try {
      const next = await apiRef.current.list();
      if (mine === requestNo.current) {
        setList(next);
        setLoadError('');
      }
    } catch (err) {
      if (mine === requestNo.current) setLoadError(reviewDeskErrorText(err));
    }
  }, []);

  useEffect(() => {
    void load();
    return onReviewDeskRefresh(() => void load());
  }, [load]);

  useEffect(() => subscribeThrow(setThrowing), []);

  // "Review the riskiest item": the first row opens once, when the list first has one.
  useEffect(() => {
    if (!openFirst || openedFirst.current || !list || list.items.length === 0) return;
    openedFirst.current = true;
    setSelectedKey(list.items[0].key);
    setDetailOpen(true);
  }, [openFirst, list]);

  // A push sheet lists the push-check reasons, which come with the item's detail.
  useEffect(() => {
    setSheetExtra(null);
    if (sheet?.kind !== 'keep' || sheet.item.keep.kind !== 'issue_push') return;
    const read = apiRef.current.detail;
    if (!read) {
      setSheetExtra([]);
      return;
    }
    let live = true;
    read(sheet.item.key).then(
      (view) => live && setSheetExtra(view.extra),
      () => live && setSheetExtra([]),
    );
    return () => {
      live = false;
    };
  }, [sheet]);

  // The Undo countdown ticks while a throw waits.
  useEffect(() => {
    if (!throwing) return;
    const timer = setInterval(() => setTick((n) => n + 1), 500);
    return () => clearInterval(timer);
  }, [throwing]);

  // "Marked as looked at" goes away when its Undo window ends.
  useEffect(() => {
    if (!looked) return;
    const timer = setTimeout(() => setLooked(null), Math.max(0, looked.endsAt - Date.now()));
    return () => clearTimeout(timer);
  }, [looked]);

  const items = (list?.items ?? []).filter((item) => item.key !== throwing?.key && !going.has(item.key));
  const selected = items.find((item) => item.key === selectedKey) ?? null;
  const countOf = (level: ReviewLevel): number => items.filter((item) => item.level === level).length;
  const left = throwing ? Math.max(0, Math.ceil((throwing.endsAt - Date.now()) / 1000)) : 0;

  const nameOf = (item: ReviewItem): string => reviewItemName(t, item, paneTitle);

  const runThrow = async (item: ReviewItem, force?: boolean): Promise<void> => {
    setGoing((s) => new Set(s).add(item.key));
    setNotice('');
    setAsk(null);
    try {
      await (force ? apiRef.current.throwAway(item.key, item.fingerprint, true) : apiRef.current.throwAway(item.key, item.fingerprint));
    } catch (err) {
      const { code, message } = reviewDeskError(err);
      if (code === 'CHANGED_SINCE') {
        // Nothing was changed. Name the files (a few; the rest are counted) and replace them only on a click.
        const all = (message.split('lost in: ')[1] ?? '').split(' | ').filter(Boolean).map((p) => p.split('/').pop()!);
        const named = all.slice(0, 3).join(', ');
        setAsk({ item, files: all.length > 3 ? t('risk.restore.more', { files: named, n: all.length - 3 }) : named });
      } else setNotice(message);
    } finally {
      await load();
      setGoing((s) => {
        const next = new Set(s);
        next.delete(item.key);
        return next;
      });
    }
  };

  const throwItem = (item: ReviewItem): void => {
    if (item.throw.kind === 'no') {
      setNotice(item.throw.why ?? t('r11.rd.throwOff'));
      return;
    }
    const start = startThrow({ key: item.key, title: nameOf(item), fingerprint: item.fingerprint }, () => runThrow(item), setNotice);
    if (start.started) markStep('review');
    setNotice(start.started ? '' : start.sentence);
  };

  const keepItem = async (item: ReviewItem): Promise<void> => {
    if (item.keep.kind === 'no') {
      setNotice(item.keep.why ?? t('r11.rd.keepOff'));
      return;
    }
    // Deciding on a finished item is a review: the Getting started list ticks it.
    markStep('review');
    if (item.keep.kind !== 'mark') {
      if (onKeep) onKeep(item);
      else setSheet({ kind: 'keep', item });
      return;
    }
    setNotice('');
    try {
      await apiRef.current.keep(item.key, item.fingerprint);
      if (item.paneId) setLooked({ key: item.key, paneId: item.paneId, endsAt: Date.now() + UNDO_MS });
    } catch (err) {
      setNotice(reviewDeskErrorText(err));
    }
    await load();
  };

  // The detail's Keep or "Looks good" worked: a mark gets its Undo here, and the list is read again.
  const kept = (act: ReviewAct, item: ReviewItem): void => {
    setNotice(item.keep.kind === 'mark' ? '' : act.sentence);
    if (item.keep.kind === 'mark' && item.paneId) setLooked({ key: item.key, paneId: item.paneId, endsAt: Date.now() + UNDO_MS });
    void load();
  };

  // Z: the pending throw first, then the last "Looks good".
  const undo = (): boolean => {
    if (undoThrow()) return true;
    if (!looked || looked.endsAt <= Date.now()) return false;
    const mark = looked;
    setLooked(null);
    apiRef.current
      .unmark(mark.paneId)
      .then(load)
      .catch((err: unknown) => setNotice(reviewDeskErrorText(err)));
    return true;
  };

  const openRow = (key: string): void => {
    if (detailOpen && key === selectedKey) {
      rootRef.current?.querySelector<HTMLElement>('[data-rd-detail]')?.focus();
      return;
    }
    setSelectedKey(key);
    setDetailOpen(true);
  };

  const act = (action: ReviewAction, key: string): void => {
    const item = items.find((i) => i.key === key);
    if (!item) return;
    if (action === 'keep') void keepItem(item);
    else if (action === 'throw') throwItem(item);
    else if (action === 'fix') {
      if (!item.fixPaneId) setNotice(item.fixWhyNot ?? t('r11.rd.paneClosed'));
      else if (onFix) onFix(item);
      else setSheet({ kind: 'fix', item });
    } else if (item.paneId) onOpenPane?.(item.paneId);
    else setNotice(t('r11.rd.paneClosed'));
  };

  const hooks: ReviewKeyHooks = {
    act,
    open: openRow,
    undo,
    back: () => {
      if (!detailOpen) return false;
      setDetailOpen(false);
      rootRef.current?.querySelector<HTMLElement>(`${REVIEW_ROW}[aria-current="true"]`)?.focus();
      return true;
    },
    close: () => onClose?.(),
  };
  // The window listener reads the latest hooks, so a key always sees this render's state.
  const hooksRef = useRef(hooks);
  hooksRef.current = hooks;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const root = rootRef.current;
      if (root) handleReviewKey(event, root, hooksRef.current);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Group header rows: one per group, above the first of its rows. Rows keep the backend's order.
  const rows: ReactNode[] = [];
  const headed = new Set<string>();
  for (const item of items) {
    if (item.group && !headed.has(item.group.rootPaneId)) {
      headed.add(item.group.rootPaneId);
      rows.push(
        <li key={`group-${item.group.rootPaneId}`} className="ck-rd-group" data-rd="group" role="presentation">
          {backendText(item.group.label)}
        </li>,
      );
    }
    rows.push(
      <ReviewRow
        key={item.key}
        item={item}
        name={nameOf(item)}
        selected={item.key === selectedKey}
        grouped={item.group !== null}
        onFocus={() => setSelectedKey(item.key)}
        onOpen={() => {
          setSelectedKey(item.key);
          setDetailOpen(true);
        }}
      />,
    );
  }

  const showDetail = detailOpen && selected !== null && renderDetail !== undefined;
  const loaded = list !== null;

  return (
    <section className="ck-rd" ref={rootRef} aria-label={t('r11.rd.region')}>
      <header className="ck-rd-head">
        <h2 className="ck-rd-heading">{t('r11.rd.heading', { n: items.length })}</h2>
        <span className="ck-rd-counts">
          {t('r11.rd.counts', { high: countOf('high'), check: countOf('check'), low: countOf('low') })}
        </span>
        {onClose && (
          <>
            <button type="button" className="ck-rd-btn ck-rd-back" onClick={onClose}>
              {t('state.chat.backToChat')}
            </button>
            <button type="button" className="ck-rd-btn ck-rd-close" onClick={onClose}>
              {t('r11.rd.close')}
            </button>
          </>
        )}
      </header>
      {list?.notes.map((note) => (
        <p key={note} className="ck-rd-note">
          {backendText(note)}
        </p>
      ))}
      <div className={`ck-rd-body${showDetail ? ' is-open' : ''}`}>
        <div className="ck-rd-list-wrap">
          <ul className="ck-rd-list" aria-label={t('r11.rd.listLabel')}>
            {rows}
          </ul>
          {!loaded && !loadError && <p className="ck-rd-empty">{t('r11.rd.loading')}</p>}
          {loadError && <p className="ck-rd-notice" role="alert">{backendText(loadError)}</p>}
          {loaded && items.length === 0 && !throwing && !loadError && <p className="ck-rd-empty">{t('r11.rd.empty')}</p>}
          {throwing && (
            <div className="ck-rd-toast" role="status">
              {t('r11.rd.throwing', { title: short(throwing.title), s: left })}
              <button type="button" className="ck-rd-link" onClick={() => undoThrow()}>
                {t('r11.rd.undoZ')}
              </button>
            </div>
          )}
          {looked && (
            <div className="ck-rd-toast" role="status">
              {t('r11.rd.looked')}
              <button type="button" className="ck-rd-link" onClick={() => undo()}>
                {t('r11.rd.undoZ')}
              </button>
            </div>
          )}
          {ask && (
            <div className="ck-rd-toast" role="alert" data-testid="review-throw-ask">
              {t('r24.rd.askChanged', { files: ask.files || short(nameOf(ask.item)) })}
              <button type="button" className="ck-rd-link" autoFocus onClick={() => setAsk(null)}>
                {t('review.askKeep')}
              </button>
              <button type="button" className="ck-rd-link" onClick={() => void runThrow(ask.item, true)}>
                {t('review.askReplace')}
              </button>
            </div>
          )}
          {notice && (
            <p className="ck-rd-notice" role="status">
              {backendText(notice)}
            </p>
          )}
        </div>
        {showDetail && selected && renderDetail && (
          <section className="ck-rd-detail" data-rd-detail tabIndex={-1} aria-label={t('r11.rd.detail')}>
            {renderDetail(selected, { keep: (i) => void keepItem(i), throwAway: throwItem, kept })}
          </section>
        )}
      </div>
      {sheet?.kind === 'keep' && (
        <KeepSheet
          item={sheet.item}
          extra={sheet.item.keep.kind === 'issue_push' ? sheetExtra : []}
          api={apiRef.current}
          onCancel={() => setSheet(null)}
          onDone={(act) => {
            setSheet(null);
            setNotice(act.sentence);
            void load();
          }}
        />
      )}
      {sheet?.kind === 'fix' && (
        <FixSheet
          item={sheet.item}
          api={apiRef.current}
          onCancel={() => setSheet(null)}
          onDone={(paneId) => {
            setSheet(null);
            onOpenPane?.(paneId);
          }}
        />
      )}
      <button type="button" className="ck-btn ck-btn--plain ck-btn--sm ck-rd-keys-btn" aria-expanded={keysShown} title={t('inbox.keyboardShortcuts')} onClick={() => setKeysShown((k) => !k)}>
        {t('inbox.keys')}
      </button>
      {keysShown && <p className="ck-rd-keys">{t('r11.rd.keys')}</p>}
    </section>
  );
}
