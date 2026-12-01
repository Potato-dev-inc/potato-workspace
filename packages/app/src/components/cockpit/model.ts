// Pure helpers for the cockpit: grouping, labels, elapsed text, palette matching.
import type { PaneData } from '../../hooks/usePaneRegistry';
import type { SpawnStageEvent } from '../../lib/cockpit-api';
import { t } from '../../i18n';
import { unit } from '../../lib/unitWords';
import { formatAgo } from './history-model';

export type SpinnerStatus = 'running' | 'waiting_input' | 'idle' | 'error' | 'exited';

export function spinnerStatus(status: string): SpinnerStatus {
  switch (status) {
    case 'running':
    case 'waiting_input':
    case 'idle':
    case 'error':
      return status;
    default:
      return 'exited';
  }
}

export function stateText(status: string): string {
  switch (status) {
    case 'running':
      return t('state.working');
    case 'waiting_input':
      return t('state.needsYou');
    case 'idle':
      return t('state.idle');
    case 'error':
      return t('state.error');
    case 'away':
      return t('sidebar.away');
    default:
      return t('state.exited');
  }
}

/** Summaries seen while their chat was at work: they are about an earlier turn than the one it rests from next. */
const earlier = new WeakSet<object>();

/** Whether the turn a chat rests from was stopped. The status arrives before that turn's summary, so the previous one never speaks for it. */
export function turnStoppedNow(status: string, summary: { end?: { kind: string } } | undefined): boolean {
  if (!summary) return false;
  if (status === 'running' || status === 'waiting_input') {
    earlier.add(summary);
    return false;
  }
  return !earlier.has(summary) && summary.end?.kind === 'stopped';
}

/** The live second line of a chat row. `doneAgoMs` is set only when the last turn finished well. */
export function liveLine(o: { status: string; asking?: boolean; editing?: number; doing?: string | null; doneAgoMs?: number; stopped?: boolean; chat?: boolean; lastTurn?: string | null }): string {
  if (o.status !== 'error' && (o.asking || o.status === 'waiting_input')) return t('state.needsYou');
  if (o.status === 'running') {
    const what = o.editing ? t('state.live.editing', { count: o.editing }) : o.doing?.trim();
    return what ? t('state.live.working', { what }) : t('state.working');
  }
  if (o.status === 'idle' && (o.stopped || o.lastTurn === 'interrupted')) return t('state.stopped');
  if (o.status === 'idle' && o.lastTurn === 'failed') return t('pending.notFinished');
  if (o.status === 'idle' && o.doneAgoMs !== undefined) return t('state.live.done', { ago: formatAgo(o.doneAgoMs) });
  // A chat that rests says what its header and panel say, with or without a turn on record (a restored chat has none).
  if (o.status === 'idle' && o.chat) return t('state.done');
  return stateText(o.status);
}

export interface PaneGroups {
  needs: PaneData[];
  working: PaneData[];
  idle: PaneData[];
}

/** Needs you = waiting_input + error, Working = running, Idle = idle (and anything else). */
export function groupPanes(list: PaneData[], questionPanes?: ReadonlySet<string>): PaneGroups {
  const groups: PaneGroups = { needs: [], working: [], idle: [] };
  for (const pane of list) {
    if (pane.status === 'waiting_input' || pane.status === 'error' || questionPanes?.has(pane.info.id)) {
      groups.needs.push(pane);
    } else if (pane.status === 'running') groups.working.push(pane);
    else groups.idle.push(pane);
  }
  return groups;
}

/** "42s", "5m", "3h 12m". */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return unit('s', s);
  const m = Math.floor(s / 60);
  if (m < 60) return unit('m', m);
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem ? `${unit('h', h)} ${unit('m', rem)}` : unit('h', h);
}

// A chat's number is given once, the first time we see it, and never changes while the app runs: closing
// "OpenCode 9" must not relabel "OpenCode 19" (toasts and Inbox rows quote the old name).
// shortcut: kept in memory only; after a restart the numbers are handed out again oldest first.
const ordinals = new Map<string, number>();
const lastOrdinal = new Map<string, number>();

/** Test hook: forget every handed-out number. */
export function resetPaneOrdinals(): void {
  ordinals.clear();
  lastOrdinal.clear();
}

/** Display name per pane: the agent label, numbered when several panes run the same agent. */
export function paneNames(list: PaneData[], label: (agentId: string) => string, stable = true): Map<string, string> {
  // A standby seat's own chat is not another agent: it never takes a number, and never makes the others take one
  // (an orchestrator "Claude" must not become "Claude 1" because its Claude standby started a task).
  const totals = new Map<string, number>();
  for (const p of list) if (!p.info.standby_seat) totals.set(p.info.agent_type, (totals.get(p.info.agent_type) ?? 0) + 1);
  const names = new Map<string, string>();
  const fresh = new Map<string, number>();
  for (const p of list) {
    const id = p.info.agent_type;
    if (p.info.standby_seat) {
      names.set(p.info.id, label(id));
      continue;
    }
    // Another PC's list is numbered fresh (its own numbers win in the sidebar anyway), so it keeps no memory here.
    let n = stable ? ordinals.get(p.info.id) : undefined;
    if (n === undefined) {
      n = stable ? (lastOrdinal.get(id) ?? 0) + 1 : (fresh.get(id) ?? 0) + 1;
      if (stable) {
        ordinals.set(p.info.id, n);
        lastOrdinal.set(id, n);
      } else fresh.set(id, n);
    }
    names.set(p.info.id, (totals.get(id) ?? 0) > 1 || n > 1 ? `${label(id)} ${n}` : label(id));
  }
  return names;
}

export function spawnLogLine(e: SpawnStageEvent, agentName?: string): string {
  if (e.message) return e.message;
  switch (e.stage) {
    case 'claiming':
      return t('state.spawn.claiming');
    case 'spawning':
      return agentName ? t('state.spawn.startingNamed', { name: agentName }) : t('state.spawn.starting');
    case 'attached':
      return t('state.spawn.attached');
    case 'ready':
      return t('state.spawn.ready');
    case 'failed':
      return t('state.spawn.failed');
  }
}

/** Every query word must appear in the haystack (case-insensitive). */
export function matchesQuery(haystack: string, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const text = haystack.toLowerCase();
  return words.every((w) => text.includes(w));
}

/** Typed words that all appear in a row's title list it before a row that only matches in its hint or extra words. Rows keep their group order; ties keep their place. */
export function rankByTitle<T extends { group: string; title: string; keywords?: string }>(rows: T[], query: string): T[] {
  if (!query.trim()) return rows;
  const order = new Map<string, number>();
  for (const r of rows) if (!order.has(r.group)) order.set(r.group, order.size);
  const tier = (r: T) => (matchesQuery(r.title, query) ? 0 : matchesQuery(`${r.title} ${r.keywords ?? ''}`, query) ? 1 : 2);
  return rows
    .map((r, i) => ({ r, i, g: order.get(r.group) ?? 0, k: tier(r) }))
    .sort((a, b) => a.g - b.g || a.k - b.k || a.i - b.i)
    .map((x) => x.r);
}

/** Short one-line summary of a prompt for rows. */
export function promptSummary(prompt: { summary?: string; text: string } | null | undefined): string {
  if (!prompt) return '';
  const raw = (prompt.summary || prompt.text || '').replace(/\s+/g, ' ').trim();
  return raw.length > 140 ? `${raw.slice(0, 139)}…` : raw;
}

/** Flatten a receipt JSON value into display rows (dot-joined keys, scalars stringified). */
export function receiptRows(value: unknown, prefix = ''): { key: string; value: string }[] {
  if (value === null || value === undefined) return prefix ? [{ key: prefix, value: '—' }] : [];
  if (Array.isArray(value)) {
    if (value.length === 0) return [{ key: prefix, value: '—' }];
    if (value.every((v) => typeof v !== 'object' || v === null)) {
      return [{ key: prefix, value: value.map(String).join(', ') }];
    }
    return value.flatMap((v, i) => receiptRows(v, `${prefix}[${i}]`));
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return prefix ? [{ key: prefix, value: '—' }] : [];
    return entries.flatMap(([k, v]) => receiptRows(v, prefix ? `${prefix}.${k}` : k));
  }
  return [{ key: prefix, value: String(value) }];
}
