// Helper panes nested under the pane of the agent that started them (Potato Workspace's run_agent,
// delegate_work, spawn_agent). The backend records `parent_pane_id` once, display-only; this file
// turns the flat pane list into the sidebar's tree. Pure, no React.
import { t } from '../i18n';

interface PaneLike {
  info: { id: string; parent_pane_id?: string | null };
  status: string;
}

export interface HelperNode<T extends PaneLike> {
  pane: T;
  /** Direct helpers, in list order. Empty for a row promoted into Needs you. */
  helpers: HelperNode<T>[];
  /** The parent's pane, set on a row shown away from its parent (a helper that needs you). */
  awayFrom?: T;
}

export interface HelperGroups<T extends PaneLike> {
  needs: HelperNode<T>[];
  working: HelperNode<T>[];
  idle: HelperNode<T>[];
}

type GroupKey = keyof HelperGroups<PaneLike>;

/** Needs you = waiting_input + error (or an open question), Working = running, Idle = the rest. */
function groupOf(pane: PaneLike, questionPanes?: ReadonlySet<string>): GroupKey {
  if (pane.status === 'waiting_input' || pane.status === 'error' || questionPanes?.has(pane.info.id)) return 'needs';
  return pane.status === 'running' ? 'working' : 'idle';
}

function parentIn<T extends PaneLike>(byId: ReadonlyMap<string, T>, id: string): string | null {
  const parent = byId.get(id)?.info.parent_pane_id;
  if (!parent || parent === id || !byId.has(parent)) return null;
  // A malformed loop (a is b's parent and b is a's): its panes stay at top level.
  const seen = new Set([id]);
  for (let at: string | null | undefined = parent; at && byId.has(at); at = byId.get(at)?.info.parent_pane_id) {
    if (seen.has(at)) return null;
    seen.add(at);
  }
  return parent;
}

/**
 * A minion: a pane an agent started as its own small worker (Two types). It is never a sidebar row: it shows under
 * its agent's Background tasks and opens in the details column. Only the recorded kind counts, so a helper from
 * before the kinds, or any helper in One type, stays what it was.
 */
export function isMinionPane(info: { started_as?: string | null }): boolean {
  return info.started_as === 'minion';
}

/**
 * A minion stays out of the sidebar only while the agent that started it has a row to find it from. With none (started by an app
 * outside this one, such as Codex desktop, or its agent is gone) it loses the minion mark and is an ordinary chat: no running
 * agent is ever out of reach.
 */
export function promoteOrphanMinions<T extends PaneLike & { info: { started_as?: string | null } }>(list: ReadonlyArray<T>): T[] {
  const byId = new Map(list.map((p) => [p.info.id, p] as const));
  const tucked = (id: string): boolean => {
    if (!isMinionPane(byId.get(id)!.info)) return false;
    const parent = parentIn(byId, id);
    return parent !== null && !tucked(parent);
  };
  return list.map((p) => (isMinionPane(p.info) && !tucked(p.info.id) ? { ...p, info: { ...p.info, started_as: null } } : p));
}

/**
 * Whether a chat is listed as an open agent in Search and the next/previous/jump keys. A minion's run is not (it lives under Background
 * tasks). A standby's own chat is not either, unless the person opened it (`openedIds`: the standbys' `open_pane`s).
 */
export function isListedAgentPane(info: { id: string; started_as?: string | null; standby_seat?: string | null }, openedIds: ReadonlySet<string>): boolean {
  return !isMinionPane(info) && (!info.standby_seat || openedIds.has(info.id));
}

/** The first words of a task, for a row's name when the pane has no title yet (null when there is no task). */
export function taskTitle(task: string | null | undefined, max = 40): string | null {
  const text = task?.replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** The live pane a helper belongs under: its recorded parent when that pane is still listed. */
export function liveParentId(list: ReadonlyArray<PaneLike>, id: string): string | null {
  return parentIn(new Map(list.map((p) => [p.info.id, p] as const)), id);
}

/**
 * The sidebar tree. A pane with a live parent is nested under it (whatever its own status), so a
 * parent's row is followed by its helpers. A pane whose parent is gone is top level. Status groups
 * hold top-level panes by their own status; a helper that needs you is also listed in Needs you,
 * away from its parent, unless its parent's tree already sits in that group.
 */
export function groupHelperTree<T extends PaneLike>(list: ReadonlyArray<T>, questionPanes?: ReadonlySet<string>): HelperGroups<T> {
  const byId = new Map(list.map((p) => [p.info.id, p] as const));
  const children = new Map<string, T[]>();
  const roots: T[] = [];
  for (const pane of list) {
    const parent = parentIn(byId, pane.info.id);
    if (parent) children.set(parent, [...(children.get(parent) ?? []), pane]);
    else roots.push(pane);
  }
  const nodeOf = (pane: T, trail: ReadonlySet<string>): HelperNode<T> => ({
    pane,
    helpers: (children.get(pane.info.id) ?? []).filter((c) => !trail.has(c.info.id)).map((c) => nodeOf(c, new Set([...trail, pane.info.id]))),
  });
  const groups: HelperGroups<T> = { needs: [], working: [], idle: [] };
  for (const root of roots) {
    const node = nodeOf(root, new Set());
    const home = groupOf(root, questionPanes);
    groups[home].push(node);
    if (home === 'needs') continue;
    // Somewhere under a row in Working or Idle: attention must not hide behind a parent or a fold.
    for (const helper of descendants(node)) {
      if (groupOf(helper.pane, questionPanes) !== 'needs') continue;
      const parentId = parentIn(byId, helper.pane.info.id);
      groups.needs.push({ pane: helper.pane, helpers: [], awayFrom: parentId ? byId.get(parentId) : undefined });
    }
  }
  return groups;
}

/** Every helper under `node`, nearest first. */
export function descendants<T extends PaneLike>(node: HelperNode<T>): HelperNode<T>[] {
  const out: HelperNode<T>[] = [];
  const queue = [...node.helpers];
  while (queue.length) {
    const next = queue.shift()!;
    out.push(next);
    queue.push(...next.helpers);
  }
  return out;
}

/** "1 helper", "2 helpers": every pane under this row. */
export function helperChipText(node: HelperNode<PaneLike>): string {
  const n = descendants(node).length;
  return t('state.helpers', { count: n });
}

/** The pane header's line for a helper: "Helper of <title>", or null when it has no live parent. */
export function helperOfLabel<T extends PaneLike>(
  list: ReadonlyArray<T>,
  id: string,
  titleOf: (parent: T) => string,
): { parentId: string; text: string } | null {
  const parentId = liveParentId(list, id);
  const parent = parentId ? list.find((p) => p.info.id === parentId) : undefined;
  return parent && parentId ? { parentId, text: t('state.helperOf', { title: titleOf(parent) }) } : null;
}

/** The pane header's "Started by Claude Code" and the first line of its task, or null when the app does not know who asked. */
export function startedByLabel(info: { origin?: { host?: string | null; task?: string | null } | null }): { text: string; title: string } | null {
  const host = info.origin?.host?.trim();
  const task = info.origin?.task?.trim();
  if (!host && !task) return null;
  const who = host ? t('state.startedBy', { host }) : t('state.startedByAgent');
  return { text: task ? t('state.startedByTask', { who, task }) : who, title: task ? t('state.startedByTitle', { who, task }) : who };
}

/** localStorage key: the ids of parents whose helpers the person folded away. */
export const LS_HELPERS_FOLDED = 'pm.sidebar.helpersFolded';
const MAX_FOLDED = 200;

/** The parents folded last time (empty when nothing was kept or storage is unavailable). */
export function readFoldedParents(): Set<string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(LS_HELPERS_FOLDED) ?? 'null');
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string').slice(-MAX_FOLDED) : []);
  } catch {
    return new Set();
  }
}

/** Remember the folded parents (the newest ones when there are many). Never throws. */
export function writeFoldedParents(folded: ReadonlySet<string>): void {
  try {
    localStorage.setItem(LS_HELPERS_FOLDED, JSON.stringify([...folded].slice(-MAX_FOLDED)));
  } catch {
    /* the fold is a convenience; it works without storage */
  }
}
