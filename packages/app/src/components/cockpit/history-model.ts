// Pure helpers for the History tab.
import { paneHeading } from './titles';
import type { Checkpoint } from '../../lib/cockpit-api';
import type { TurnReviewData } from '../../lib/turn-review';
import { t } from '../../i18n';

/** "just now", "5 min ago", "3 h ago", "2 d ago". */
export function formatAgo(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 45) return t('r21.ago.now');
  const m = Math.floor(s / 60);
  if (m < 60) return t('r21.ago.min', { n: Math.max(1, m) });
  const h = Math.floor(m / 60);
  if (h < 24) return t('r21.ago.h', { n: h });
  return t('r21.ago.d', { n: Math.floor(h / 24) });
}

/**
 * Row title. The backend label is plain English already ("Before turn 3"); the one that says
 * "a prompt" names who asked instead: "Before Claude's question (turn 3)". Said in the app's language.
 */
export function checkpointTitle(c: Pick<Checkpoint, 'label'> & Partial<Pick<Checkpoint, 'kind' | 'turn'>>, agentName?: string): string {
  if (c.kind === 'answer' && typeof c.turn === 'number') return t('r24.hist.question', { agent: agentName ?? t('r24.hist.theAgent'), n: c.turn });
  for (const [pattern, key] of BACKEND_LABELS) {
    const m = pattern.exec(c.label);
    if (m) return t(key, { n: m[1] ?? '' });
  }
  return c.label || t('r24.hist.checkpoint');
}

/** Rust `checkpoints::engine::label_for`: any other label shows as it is. */
const BACKEND_LABELS = [
  [/^Before turn (\d+)$/, 'r24.hist.before'],
  [/^After turn (\d+)$/, 'r24.hist.after'],
  [/^Before answering a prompt \(turn (\d+)\)$/, 'r24.hist.answer'],
  [/^Before stopping \(turn (\d+)\)$/, 'r24.hist.stop'],
  [/^Before undo$/, 'r24.hist.undo'],
] as const;

/** "3 files +12 −4", or "No file changes". */
export function formatDelta(c: Pick<Checkpoint, 'files' | 'added' | 'deleted'> & Partial<Pick<Checkpoint, 'kind'>>): string {
  // A "Before undo" row says what was saved before the files went back, not a line count of its own.
  if (c.kind === 'undo' && c.files > 0) return t('r15far.hist.undoSaved', { count: c.files });
  if (c.files === 0) return t('inbox.doneNoChanges');
  return `${t('r11.rd.files', { count: c.files })} +${c.added} −${c.deleted}`;
}

/**
 * One "After turn N" row per turn. An agent whose status flickers to idle mid-turn leaves several; the newest stands for the turn,
 * and carries what the earlier ones counted too. `items` are newest first. (Files are summed, so a file edited before and after
 * the flicker counts twice: the numbers are a little high, never low.)
 */
export function oneEndPerTurn<T extends Pick<Checkpoint, 'turn' | 'kind' | 'files' | 'added' | 'deleted'>>(items: T[]): T[] {
  const kept = new Map<number, T>();
  const out: T[] = [];
  for (const c of items) {
    if (c.kind !== 'after') {
      out.push(c);
      continue;
    }
    const newer = kept.get(c.turn);
    if (!newer) {
      const own = { ...c };
      kept.set(c.turn, own);
      out.push(own);
    } else {
      newer.files += c.files;
      newer.added += c.added;
      newer.deleted += c.deleted;
    }
  }
  return out;
}

/**
 * Folder key for comparing two pane working directories: forward slashes, no trailing separator,
 * and lower case for Windows paths (drive letter or UNC), which are case-insensitive.
 */
export function folderKey(cwd: string | null | undefined): string | null {
  if (!cwd || !cwd.trim()) return null;
  const slashed = cwd.trim().replace(/\\/g, "/");
  const trimmed = slashed.replace(/\/+$/, "") || "/";
  const windows = /^[a-zA-Z]:/.test(trimmed) || trimmed.startsWith("//");
  return windows ? trimmed.toLowerCase() : trimmed;
}

/** Display labels of the other panes whose folder is the same as this pane's folder. */
export function panesSharingFolder(
  panes: { info: { id: string; cwd: string | null; title?: string | null } }[],
  names: Map<string, string>,
  paneId: string,
): string[] {
  const self = panes.find((p) => p.info.id === paneId);
  const key = folderKey(self?.info.cwd);
  if (!key) return [];
  return panes
    .filter((p) => p.info.id !== paneId && folderKey(p.info.cwd) === key)
    .map((p) => paneHeading(p.info, names.get(p.info.id) ?? p.info.id).primary);
}

/**
 * The restore warning line, or null when no other pane shares the folder. Names up to two
 * labels, then "and N more".
 */
export function sharedFolderWarning(labels: string[]): string | null {
  if (labels.length === 0) return null;
  const shown = labels.slice(0, 2);
  const rest = labels.length - shown.length;
  let names: string;
  if (rest > 0) names = t('r24.share.more', { names: shown.join(t('r24.share.sep')), n: rest });
  else if (shown.length === 2) names = t('r24.share.two', { a: shown[0], b: shown[1] });
  else names = shown[0];
  return t('r24.share.undo', { count: labels.length, names });
}

/** The newest turn was undone (the turn review says when) and no turn has started since: "Undo last turn" has nothing left to do. */
export function alreadyUndone(items: Pick<Checkpoint, 'kind' | 'atMs'>[], undoneAtMs: number | undefined): boolean {
  return undoneAtMs !== undefined && !items.some((c) => c.kind !== 'undo' && c.atMs > undoneAtMs);
}

/** Where "Undo last turn" goes back to; undefined when there is nothing to undo. */
export function undoTarget<T extends Pick<Checkpoint, 'turn' | 'kind' | 'atMs'>>(
  items: T[],
  review: Pick<TurnReviewData, 'turn' | 'files' | 'undoneAtMs'> | null | undefined,
): T | undefined {
  if (alreadyUndone(items, review?.undoneAtMs)) return undefined;
  // The newest turn changed no file: going back to its start would only take away what happened since.
  const idle = review && !review.undoneAtMs && review.files.length === 0 && !items.some((c) => c.kind !== 'undo' && c.turn > review.turn);
  return idle ? undefined : lastTurnStart(items);
}

/**
 * The checkpoint that marks the start of the latest turn: the earliest "before" checkpoint of the
 * highest turn number. Mirrors Rust `checkpoints::runtime::last_turn_start` (items are newest first).
 */
export function lastTurnStart<T extends Pick<Checkpoint, 'turn' | 'kind'>>(items: T[]): T | undefined {
  const turns = items.filter((c) => c.kind !== 'undo').map((c) => c.turn);
  if (turns.length === 0) return undefined;
  const turn = Math.max(...turns);
  // The turn's earliest "before" (the list is newest first).
  const own = items.filter((c) => c.turn === turn && c.kind === 'before').pop();
  if (own) return own;
  // No "before" was written because nothing had changed since the turn before ended: it started there.
  const end = items.findIndex((c) => c.turn === turn && c.kind === 'after');
  if (end < 0) return undefined;
  const at = items.findIndex((c, i) => i > end && c.turn !== turn && (c.kind === 'before' || c.kind === 'after'));
  // An undo since that end moved the files, and what it left has no save point: nothing to go back to.
  return at < 0 || items.slice(end + 1, at).some((c) => c.kind === 'undo') ? undefined : items[at];
}
