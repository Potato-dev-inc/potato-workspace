// The "Used" bar along the bottom edge of the cockpit window: one chip per signed-in agent (and per account) with the
// fullest limit window's percent used and the time until it resets, or Limit reached / Sign-in expired / Usage not shared.
// A chip warns at 80 % used. Clicking the strip opens the Usage popover: every sign-in, tightest limit first,
// a bar per window with its reset time, the agent's own usage page, and Refresh.
// Off with Settings > General > "Show usage bar". Nothing shows until there is a signed-in agent.
import { openSignInAgain } from '../../lib/agentSignIn';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  chipText,
  formatCost,
  formatLeftLong,
  groupParts,
  groupSentence,
  forecastOf,
  forecastText,
  formatLeft,
  headline,
  formatTokens,
  notePace,
  rowName,
  tightestFirst,
  tooltip,
  useUsage,
  useUsageBarOn,
  reasonText,
  windowName,
  usageApi,
  warns,
  type UsageApi,
  type UsageRow,
} from '../../lib/usage';
import { AgentLogo } from '../common/AgentLogo';
import { RoomMeters } from './RoomMeters';
import { devicesApi, type DevicesApi } from '../../lib/devices';
import { makeRemoteClient } from '../../lib/runtime/remote';
import { spacedUnits, useFarUsage } from '../../lib/runtime/farUsage';
import { useT } from '../../i18n';
import { isActiveOut, type Grant } from '../../lib/lend';
import { useLend } from '../lend/useLend';
import { problemsFromUsage, syncProblems } from '../../lib/problems-feed';
import type { ReactNode } from 'react';
import '../../styles/chips.css';
import '../../styles/usage-strip.css';
import '../../styles/cockpit-statusbar.css';
import { useDismissable } from '../../hooks/useDismissable';
import { useRegisterAction } from '../../whatsnew/registry';

function RefreshIcon() {
  return (
    <svg width={12} height={12} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9" />
      <path d="M13.5 2.5v3h-3" />
    </svg>
  );
}

/** The agent's mark: its logo in brand colour, or the monogram (first letter of its name) when it has none. */
export function AgentMark({ row }: { row: UsageRow }) {
  return (
    <span className="ck-usage-ic is-logo" aria-hidden="true">
      <AgentLogo id={row.agent_id} name={row.label} size={14} decorative />
    </span>
  );
}

/** A tiny tag that tells several sign-ins of one agent apart: the account label's first two letters. */
export function signInSuffix(row: UsageRow, agentHasSeveral: boolean): string | null {
  if (!agentHasSeveral || !row.account_label) return null;
  // The whole short name ("Work"), never a clipped piece of it. Long names end in "…"; the tooltip has the full one.
  const label = row.account_label.trim();
  return label.length > 12 ? `${label.slice(0, 11)}…` : label;
}

/** The key of one sign-in's row: its chip and its row in the card share it, so a chip can scroll the card to its row. */
const rowKey = (r: UsageRow) => `${r.agent_id}:${r.account_id ?? ''}`;

/** A chip is a picture inside the strip's one button, not a tab stop. A click on it still says which row it is. */
function Chip({ row, now, suffix, farName, lent }: { row: UsageRow; now: number; suffix: string | null; /** The PC this row belongs to, when it is not this one. */ farName?: string; /** Requests other PCs made on this sign-in while it is lent (the numbers above lag, so this says it is in use), and the lend's name. */ lent?: { n: number; name: string } }) {
  const t = useT();
  const warn = warns(row);
  const g = groupParts(row, now);
  const full = tooltip(row, now);
  const sentence = groupSentence(row, now);
  const lentTip = lent ? '\n' + t('status.lentTip', { name: lent.name, n: lent.n, count: lent.n }) : '';
  const localTip = (sentence ? `${sentence}\n${full.split('\n').slice(1).join('\n')}` : full).replace(t('state.usage.openPage'), t('status.clickForDetails')) + lentTip;
  // Another PC's chip says whose limit it is: "Claude on REN-LAPTOP: 42% of its limit, resets in 2 h".
  const top = headline(row);
  const tip = farName && row.state === 'ok' && top && !top.reset_since ? (top.resets_at_ms ? t('status.far.tipReset', { agent: row.label, name: farName, pct: Math.round(top.used_percent), time: spacedUnits(formatLeft(top.resets_at_ms - now)) }) : t('status.far.tip', { agent: row.label, name: farName, pct: Math.round(top.used_percent) })) : localTip;
  return (
    <span
      className={`ck-usage-chip is-${row.state}${warn ? ' is-warn' : ''} tone-${g.tone}`}
      title={tip}
      data-agent={row.agent_id}
      data-row={rowKey(row)}
      aria-hidden="true"
      data-tip={tip.replace(/\n/g, '. ')}
    >
      <AgentMark row={row} />
      {suffix && (
        <span className="ck-usage-suffix" aria-hidden="true">
          {suffix}
        </span>
      )}
      {g.pct === null ? (
        <span className="ck-usage-text" aria-hidden="true">
          {warn && row.state !== 'expired' && <span className="ck-usage-warn">⚠ </span>}
          {chipText(row, now)}
        </span>
      ) : (
        <>
          <span className="ck-usage-text ck-usage-pct" aria-hidden="true">
            {warn && <span className="ck-usage-warn">⚠ </span>}
            {g.pct}%
          </span>
          <span className="ck-usage-meter" aria-hidden="true">
            <span style={{ width: `${g.pct}%` }} />
          </span>
          {g.reset && (
            <span className="ck-usage-reset" aria-hidden="true">
              {g.reset}
            </span>
          )}
        </>
      )}
      {lent !== undefined && (
        <span className="ck-usage-lent" data-testid="usage-lent" aria-hidden="true">
          {t('status.lent', { n: lent.n, count: lent.n })}
        </span>
      )}
    </span>
  );
}

function PopRow({ row, now, api, picked, far = false }: { row: UsageRow; now: number; api: UsageApi; picked?: boolean; /** The row is another PC's: its sign-in is fixed there, never from here. */ far?: boolean }) {
  const t = useT();
  const fc = forecastOf(row, now);
  return (
    <li className={`ck-usage-pop-row is-${row.state}${picked ? ' is-picked' : ''}`} data-agent={row.agent_id} data-row={rowKey(row)}>
      <div className="ck-usage-pop-head">
        <AgentMark row={row} />
        <span className="ck-usage-pop-name">{rowName(row)}</span>
        {row.plan && <span className="ck-usage-pop-plan">{row.plan}</span>}
        <span className="ck-usage-pop-state">{warns(row) ? `⚠ ${chipText(row, now)}` : row.state === 'unknown' ? t('status.notShared') : ''}</span>
      </div>
      {row.same_as_main && (
        <p className="ck-usage-same" data-testid="usage-same-account">
          {t('status.sameAccount', { name: row.label })}
        </p>
      )}
      {row.windows.map((w) => {
        const pct = Math.max(0, Math.min(100, Math.round(w.used_percent)));
        const reset = w.reset_since ? t('status.startedAgain') : w.resets_at_ms ? t('status.resetsIn', { time: formatLeftLong(w.resets_at_ms - now) }) : '';
        return (
          <div key={w.name} className="ck-usage-win">
            <span className="ck-usage-win-name">{windowName(w.name)}</span>
            <span
              className={`ck-usage-bar${pct >= 80 ? ' is-high' : ''}`}
              role="meter"
              aria-label={t('status.windowUsed', { name: windowName(w.name) })}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct}
            >
              <span style={{ width: `${pct}%` }} />
            </span>
            <span className="ck-usage-win-pct">{t('status.percentUsed', { pct })}</span>
            <span className="ck-usage-win-reset">{reset}</span>
          </div>
        );
      })}
      {fc && (
        <p className="ck-usage-forecast" data-testid="usage-forecast">
          {forecastText(fc, now)}
        </p>
      )}
      {row.totals && (
        <div className="ck-usage-totals" data-testid="usage-totals">
          <div className="ck-usage-win">
            <span className="ck-usage-win-name">{t('status.today')}</span>
            <span className="ck-usage-win-pct">
              {t('status.costTokens', { cost: formatCost(row.totals.today.cost), tokens: formatTokens(row.totals.today.tokens) })}
            </span>
          </div>
          <div className="ck-usage-win">
            <span className="ck-usage-win-name">{t('status.last7Days')}</span>
            <span className="ck-usage-win-pct">
              {t('status.costTokens', { cost: formatCost(row.totals.week.cost), tokens: formatTokens(row.totals.week.tokens) })}
            </span>
          </div>
          {row.totals.models.slice(0, 5).map((m) => (
            <div key={m.model} className="ck-usage-win ck-usage-model">
              <span className="ck-usage-win-name">{m.model}</span>
              <span className="ck-usage-win-pct">
                {t('status.costTokens', { cost: formatCost(m.cost), tokens: formatTokens(m.tokens) })}
              </span>
            </div>
          ))}
        </div>
      )}
      {row.reason && <p className="ck-usage-pop-reason">{reasonText(row.reason)}</p>}
      {row.state === 'expired' && row.link !== 'borrowed' && !far && (
        <div className="ck-usage-pop-foot">
          <button
            type="button"
            className="ck-btn ck-btn--secondary"
            data-testid="usage-sign-in-again"
            onClick={() => openSignInAgain({ agentId: row.agent_id, label: row.label, accountId: row.account_id })}
          >
            {t('signin.again.row')}
          </button>
        </div>
      )}
      <div className="ck-usage-pop-foot">
        <span>{row.observed_at_ms ? t('status.readAgo', { time: formatLeftLong(now - row.observed_at_ms) }) : ''}</span>
        {row.page && (
          <button type="button" className="ck-usage-link" onClick={() => void api.openPage(row.page as string).catch(() => {})}>
            {t('status.usagePage')}
          </button>
        )}
      </div>
    </li>
  );
}

/** Where the popover goes: above the strip, 360px wide (less in a narrow window), never past an edge. */
export function popoverPlace(anchor: { left: number; top: number }, winW: number, winH: number) {
  // The card is always at the left end of the bar: the x of the anchor (a click) is ignored.
  const margin = 8;
  const width = Math.max(240, Math.min(360, winW - margin * 2));
  const left = margin;
  const bottom = Math.max(margin, winH - anchor.top + 6);
  return { left, bottom, width };
}

/** How many chips fit in `available` px, keeping room for a "+N" chip when not all fit. Pure, for the tests. */
export function fitCount(widths: number[], available: number, gap: number, plusWidth: number): number {
  const total = widths.reduce((sum, w, i) => sum + w + (i > 0 ? gap : 0), 0);
  if (total <= available) return widths.length;
  let used = 0;
  for (let i = 0; i < widths.length; i++) {
    const next = used + (i > 0 ? gap : 0) + widths[i];
    if (next + gap + plusWidth > available) return i;
    used = next;
  }
  return widths.length;
}

const GAP = 10;
const PLUS_WIDTH = 34;

/**
 * The bottom status bar of the cockpit: "Used", one chip per sign-in, refresh at the right end. One line: chips
 * that do not fit become "+N". Clicking a chip or "+N" opens the Usage popover above the bar. The cockpit root
 * leaves room for it only while it is shown (cockpit-statusbar.css, `:has`).
 */
export function UsageBar({ api = usageApi, devices, working = 0, needsYou = 0, trailing = null, far = null }: { api?: UsageApi; /** The device link (tests give a fake). */ devices?: DevicesApi; working?: number; needsYou?: number; /** The Problems chip: sits with the counts, or floats alone when the bar itself is not shown. */ trailing?: ReactNode; /** The open session runs on this other PC: the bar shows that PC's numbers, tagged with its name, and none of this PC's. */ far?: { node: string; name: string } | null }) {
  const t = useT();
  const { on, loginReads } = useUsageBarOn();
  const farClient = useMemo(() => (far ? makeRemoteClient(far.node, devices ?? devicesApi) : null), [far?.node, devices]); // eslint-disable-line react-hooks/exhaustive-deps
  const own = useUsage(api, on === true && !far, loginReads);
  const theirs = useFarUsage(farClient, on === true && !!far);
  const { snap, busy, refresh } = far ? theirs : own;
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState(false);
  /** The row the card scrolls to (a chip was clicked), or null. */
  const [focusRow, setFocusRow] = useState<string | null>(null);
  const strip = useRef<HTMLButtonElement>(null);
  const viaKeyboard = useRef(false);
  const [flash, setFlash] = useState<string | null>(null);
  const [place, setPlace] = useState<{ left: number; bottom: number; width: number } | null>(null);
  const [shown, setShown] = useState<number | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const measureRow = useRef<HTMLDivElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const rows = Array.isArray(snap?.rows) ? snap.rows : [];
  // While this PC's own (main) sign-in is lent out, its chip says how many requests the borrowers made on it: the plan numbers read from the
  // provider are minutes old, so the chip alone would look unused.
  const lend = useLend();
  const lentOf = (r: UsageRow): { n: number; name: string } | undefined => {
    if (far || !lend.state) return undefined;
    const agentLive = lend.state.grants.filter((g) => isActiveOut(g, lend.now) && g.agent_id.toLowerCase() === r.agent_id.toLowerCase());
    if (agentLive.length === 0) return undefined;
    const profileOf = (g: Grant) => lend.state!.profiles.find((p) => p.id === g.profile_id);
    // The row of the main sign-in matches the profiles that lend it; a lend sign-in's own row (named by its profile) matches the profiles that lend that account.
    const own = (g: Grant, row: UsageRow) => {
      const p = profileOf(g);
      if (!p) return false;
      return row.account_id ? p.account.kind === 'account' && p.account.id === row.account_id : p.account.kind === 'main';
    };
    const claimed = (g: Grant) => rows.some((x) => x.agent_id.toLowerCase() === r.agent_id.toLowerCase() && own(g, x));
    // A grant with no profile was made from the main sign-in; one that no row of the agent claims (its profile is gone or lends an account with no row) counts on the agent's first row, so a lend in use is never silent.
    const mine = agentLive.filter((g) => own(g, r) || (!profileOf(g) && !r.account_id) || (!claimed(g) && rows.find((x) => x.agent_id.toLowerCase() === r.agent_id.toLowerCase()) === r));
    if (mine.length === 0) return undefined;
    const name = [...new Set(mine.map((g) => g.profile_name || profileOf(g)?.name || r.account_label || r.label))].join(', ');
    return { n: mine.reduce((n, g) => n + (g.requests ?? 0), 0), name };
  };

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(t);
  }, []);

  // Each new snapshot is a sample for the usage forecast (pace over the last 30 minutes); show it at once.
  useEffect(() => {
    if (!snap) return;
    const at = Date.now();
    for (const r of Array.isArray(snap.rows) ? snap.rows : []) notePace(r, at);
    setNow(at);
  }, [snap]);

  // Fit the chips on one line: measure each chip in a hidden copy, then show as many as fit.
  useLayoutEffect(() => {
    const fit = () => {
      const avail = row.current?.clientWidth ?? 0;
      const widths = [...(measureRow.current?.children ?? [])].map((c) => (c as HTMLElement).offsetWidth);
      setShown(avail > 0 ? fitCount(widths, avail, GAP, PLUS_WIDTH) : null);
    };
    fit();
    if (typeof ResizeObserver === 'undefined' || !row.current) return;
    const ro = new ResizeObserver(fit);
    ro.observe(row.current);
    return () => ro.disconnect();
  }, [rows.length, snap, now]);

  // The card is always anchored at the left end of the status bar, wherever the click was.
  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const box = bar.current?.getBoundingClientRect();
      setPlace(popoverPlace({ left: box?.left ?? 0, top: box?.top ?? window.innerHeight }, window.innerWidth, window.innerHeight));
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open]);

  // A chip was clicked: the card scrolls to that sign-in's row.
  useEffect(() => {
    if (!open || !focusRow || !place) return;
    const el = [...(pop.current?.querySelectorAll<HTMLElement>('[data-row]') ?? [])].find((n) => n.dataset.row === focusRow);
    el?.scrollIntoView?.({ block: 'nearest' });
    setFlash(focusRow);
    const off = window.setTimeout(() => setFlash(null), 900);
    return () => window.clearTimeout(off);
  }, [open, focusRow, place]);

  useEffect(() => {
    if (open && place && viaKeyboard.current) {
      viaKeyboard.current = false;
      pop.current?.focus();
    }
  }, [open, place]);

  useDismissable(open, {
    inside: [bar, pop],
    anchor: bar,
    onDismiss: (why) => {
      setOpen(false);
      if (why === 'escape') strip.current?.focus();
    },
  });

  // A sign-in that ended is a problem to list (and it is fixed when the row is fine again). Only a real answer counts.
  useEffect(() => {
    // Another PC's problems are not this PC's: only this PC's own bar feeds the Problems list.
    if (!far && snap && Array.isArray(snap.rows)) syncProblems('signin:', problemsFromUsage(snap.rows));
  }, [snap, far]);

  // What's new "Try it": open the card, as a click on the strip does. Not shown at all: nothing to open.
  const shownAtAll = on === true && rows.length > 0;
  useRegisterAction('usage.open', () => {
    if (!shownAtAll) return false;
    setFocusRow(null);
    setOpen(true);
  });

  // Off, or no signed-in agent, or a malformed answer (an older desktop): no bar and no space.
  const counts = (
    <>
      {working > 0 && (
        <span className="ck-sb-count is-working">
          <span className="ck-sb-live" aria-hidden="true" />
          {t('status.working', { n: working })}
        </span>
      )}
      {needsYou > 0 && <span className="ck-sb-count is-needs">{t('status.needsYou', { count: needsYou })}</span>}
      {trailing}
    </>
  );
  if (on !== true) return trailing ? <div className="ck-problems-float">{trailing}</div> : null;
  // No usage to show, but agents may still work or wait for the person.
  if (rows.length === 0 && !(far && theirs.none)) return trailing || working > 0 || needsYou > 0 ? <div className="ck-problems-float">{counts}</div> : null;
  // The strip is one button. A click on a chip says which row to show; a click anywhere else on it opens or closes the card.
  const toggle = (e: { target: EventTarget; detail?: number }) => {
    // Enter or Space (a click with no pointer): the focus goes into the card.
    viaKeyboard.current = e.detail === 0 && !open;
    const row = (e.target as HTMLElement | null)?.closest?.<HTMLElement>('[data-row]')?.dataset.row ?? null;
    if (open && row && row !== focusRow) {
      setFocusRow(row);
      return;
    }
    setFocusRow(open ? null : row);
    setOpen(!open);
  };
  const refreshBtn = (
    <button
      type="button"
      className={`ck-usage-refresh${busy ? ' is-busy' : ''}`}
      aria-label={t('status.refreshUsage')}
      title={t('status.refreshUsage')}
      onClick={() => void refresh()}
      disabled={busy}
    >
      <RefreshIcon />
    </button>
  );
  const count = shown ?? rows.length;
  const hidden = rows.length - count;
  const key = rowKey;
  const perAgent = new Map<string, number>();
  for (const r of rows) perAgent.set(r.agent_id, (perAgent.get(r.agent_id) ?? 0) + 1);
  const suffixOf = (r: UsageRow) => signInSuffix(r, (perAgent.get(r.agent_id) ?? 0) > 1);
  return (
    <div className={`ck-statusbar${far ? ' is-far' : ''}`} ref={bar} role="group" aria-label={far ? t('status.far.title', { name: far.name }) : t('status.planUsage')} data-far={far?.node}>
      {/* One button, one tab stop: the label, every chip and "+N" are pictures inside it. */}
      <button
        ref={strip}
        type="button"
        className="ck-sb-usage"
        data-testid="usage-strip"
        aria-label={`${far ? t('status.far.title', { name: far.name }) : t('status.usage')}. ${rows.map((r) => tooltip(r, now).split('\n')[0]).join('. ')}.`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={toggle}
      >
        <span className="ck-usage-cap">{t('status.usage')}</span>
        {far && (
          <span className="ck-usage-dev" data-testid="usage-far-tag" title={t('status.far.its', { name: far.name })}>
            {far.name}
            {theirs.staleSince !== null && <span className="ck-usage-stale" data-testid="usage-far-stale"> · {t('status.far.lastKnown', { time: formatLeftLong(now - theirs.staleSince) })}</span>}
          </span>
        )}
        <span className="ck-sb-chips" ref={row}>
          {rows.slice(0, count).map((r) => (
            <Chip key={key(r)} row={r} now={now} suffix={suffixOf(r)} farName={far?.name} lent={lentOf(r)} />
          ))}
          {far && rows.length === 0 && (
            <span className="ck-usage-text" data-testid="usage-far-none">
              {t('status.far.none', { name: far.name })}
            </span>
          )}
          {hidden > 0 && (
            <span className="ck-sb-more" data-row={rowKey(rows[count])} title={rows.slice(count).map(rowName).join(', ')}>
              +{hidden}
            </span>
          )}
        </span>
      </button>
      <div className="ck-sb-counts">{counts}</div>
      {/* The same chips, unseen, so their natural widths can be measured. */}
      <div className="ck-sb-measure" ref={measureRow} aria-hidden="true">
        {rows.map((r) => (
          <Chip key={key(r)} row={r} now={now} suffix={suffixOf(r)} lent={lentOf(r)} />
        ))}
      </div>
      {refreshBtn}
      {open &&
        createPortal(
          <div
            ref={pop}
            className="ck-usage-pop"
            tabIndex={-1}
            role="dialog"
            aria-label={t('status.usage')}
            style={place ? { left: place.left, bottom: place.bottom, width: place.width } : { visibility: 'hidden' }}
          >
            <div className="ck-usage-pop-top">
              <span className="ck-usage-pop-title">{far ? t('status.far.title', { name: far.name }) : t('status.usage')}</span>
              {refreshBtn}
            </div>
            <ul className="ck-usage-pop-list">
              {tightestFirst(rows).map((r) => (
                <PopRow key={key(r)} row={r} now={now} api={api} picked={flash === key(r)} far={!!far} />
              ))}
            </ul>
            {!far && <RoomMeters rows={rows} now={now} api={devices} />}
          </div>,
          document.querySelector('.cockpit') ?? document.body,
        )}
    </div>
  );
}
