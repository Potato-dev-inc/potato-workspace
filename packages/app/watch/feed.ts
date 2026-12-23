// The poll loop: one request at a time, about one a second, for the pane named in the page address.
// It reads the app's own PhoneChatReply (the same data the phone polls) plus the pane's status and what waits on the person.
import { useEffect, useState } from 'react';
import { mergeItems, type ChatItem, type PhoneChatReply } from '../src/lib/sessionChatModel';

export type PaneStatus = 'idle' | 'working' | 'waiting' | 'done';
export interface WatchReply extends PhoneChatReply {
  pane?: { id: string; agentType?: string; title?: string; status: PaneStatus };
  session?: { permissions?: { title: string }[] };
}
export interface Watching {
  /** Nothing read yet, or the pane cannot be read (see `reply.reason`). */
  state: 'loading' | 'ready' | 'unavailable';
  reason: string | null;
  waitingFor: string | null;
  items: ChatItem[];
  pane: WatchReply['pane'] | null;
  permissions: { title: string }[];
  /** The last request failed: the view keeps what it has and says so. */
  lost: boolean;
}

export const POLL_MS = 1000;
const TIMEOUT_MS = 8000;
// The newest items kept; a longer chat drops its oldest rows from the page (the app keeps 4000 too).
const MAX_KEPT = 4000;

const start: Watching = { state: 'loading', reason: null, waitingFor: null, items: [], pane: null, permissions: [], lost: false };

export function useWatch(pane: string): Watching {
  const [view, setView] = useState<Watching>(start);
  useEffect(() => {
    let live = true;
    let timer = 0;
    let rev: number | undefined;
    let held: ChatItem[] = [];
    const url = (since?: number) => `/watch/${encodeURIComponent(pane)}/feed${since === undefined ? '' : `?since=${since}`}`;

    const tick = async () => {
      let wait = POLL_MS;
      const abort = new AbortController();
      const cut = window.setTimeout(() => abort.abort(), TIMEOUT_MS);
      try {
        const res = await fetch(url(rev), { cache: 'no-store', signal: abort.signal });
        if (!res.ok) throw new Error('http ' + res.status);
        const reply = (await res.json()) as WatchReply;
        if (!live) return;
        if (!reply.available) {
          rev = undefined;
          held = [];
          setView({ ...start, state: 'unavailable', reason: reply.reason, pane: reply.pane ?? null, permissions: reply.session?.permissions ?? [] });
        } else if (rev !== undefined && reply.rev < rev && !reply.reset) {
          // The server started over (its counter went backwards): forget what is held and ask for everything again, at once.
          rev = undefined;
          held = [];
          wait = 0;
        } else {
          rev = reply.rev;
          if (reply.reset || reply.items.length > 0) held = mergeItems(held, reply.items, reply.reset).slice(-MAX_KEPT);
          setView({ state: 'ready', reason: null, waitingFor: reply.waitingFor ?? null, items: held, pane: reply.pane ?? null, permissions: reply.session?.permissions ?? [], lost: false });
        }
      } catch {
        if (live) setView((v) => (v.lost ? v : { ...v, lost: true }));
      } finally {
        window.clearTimeout(cut);
      }
      if (live) timer = window.setTimeout(() => void tick(), wait);
    };
    void tick();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [pane]);
  return view;
}
