// Files a chat made that are no longer on disk: a file tab that could not read its file says so here, and so does the check that runs with
// the Files card's re-read. The Outputs list then shows the file struck through with "Remove" (it still names it, the chat wrote it) and
// Changes marks it deleted. In memory for this run only. A file seen again clears the mark.
import { useEffect, useSyncExternalStore } from 'react';
import { pathKinds } from './dropFiles';

const gone = new Set<string>();
const hidden = new Set<string>();
const listeners = new Set<() => void>();
let snapshot = '';

const keyOf = (paneId: string, path: string) => `${paneId}\n${path}`;
const changed = () => {
  snapshot = [...gone, '|', ...hidden].join('\n');
  for (const l of [...listeners]) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function markGone(paneId: string, path: string, isGone: boolean): void {
  const k = keyOf(paneId, path);
  if (isGone === gone.has(k)) return;
  if (isGone) {
    gone.add(k);
    hidden.delete(k);
  } else {
    gone.delete(k);
    hidden.delete(k);
  }
  changed();
}

export function removeGone(paneId: string, path: string): void {
  hidden.add(keyOf(paneId, path));
  changed();
}

/** The files the panel lists, per chat and per list: the chat's folder and `[the name the marks use, the full path]`. */
const watched = new Map<string, Map<string, { cwd: string; files: [string, string][] }>>();

/** A list on screen names its files (relative to the chat's folder `cwd`) so `recheckGone` looks at them. This PC's files only.
 * `lookNow`: also look when the list changes and when the window gets the focus back (the Files card may not be drawn yet). */
export function useWatchedFiles(paneId: string, list: string, cwd: string, paths: readonly string[], lookNow = false): void {
  const key = paths.join('\n');
  useEffect(() => {
    const base = cwd.replace(/[\\/]+$/, '');
    const files = (key ? key.split('\n') : []).map((p): [string, string] => [p, /^([a-zA-Z]:|[\\/])/.test(p) ? p : `${base}/${p}`]);
    let lists = watched.get(paneId);
    if (!lists) watched.set(paneId, (lists = new Map()));
    lists.set(list, { cwd, files });
    const look = () => void recheckGone(paneId);
    if (lookNow) {
      look();
      window.addEventListener('focus', look);
    }
    return () => {
      window.removeEventListener('focus', look);
      lists.delete(list);
    };
  }, [paneId, list, cwd, key, lookNow]);
}

/** One call for every listed file of the chat. */
export async function recheckGone(paneId: string): Promise<void> {
  const lists = [...(watched.get(paneId)?.values() ?? [])];
  const files = [...new Map(lists.flatMap((l) => l.files))];
  const cwd = lists[0]?.cwd;
  if (!cwd || files.length === 0) return;
  const [folder, ...kinds] = await pathKinds([cwd, ...files.map(([, abs]) => abs)]).catch((): string[] => []);
  // A folder this PC cannot see (an unplugged drive, a Linux path) says nothing about its files.
  if (folder !== 'dir') return;
  kinds.forEach((kind, i) => markGone(paneId, files[i]![0], kind === 'missing'));
}

/** What the Outputs list asks of one file: `gone` (struck through, with Remove) or `hidden` (removed by the person). */
export function useGoneFiles(): (paneId: string, path: string) => 'gone' | 'hidden' | null {
  useSyncExternalStore(subscribe, () => snapshot);
  return (paneId, path) => (hidden.has(keyOf(paneId, path)) ? 'hidden' : gone.has(keyOf(paneId, path)) ? 'gone' : null);
}
