// How an agent's OWN login reads (`agent_login_states`): file names or a status command's yes/no. What it MEANS for a screen is said by
// `lib/agentReadiness.ts`. Nothing here sees a credential.
import { invoke } from '@tauri-apps/api/core';
import { useEffect, useState } from 'react';
import type { Host } from '../../../lib/host/host';
import { usageApi, USAGE_REFRESH_EVENT } from '../../../lib/usage';

export interface OwnLogin {
  agent_id: string;
  state: 'signed_in' | 'signed_out' | 'unknown';
  why: string | null;
  /** The app can run this agent's own sign-out. */
  can_sign_out?: boolean;
  /** The login is there but no longer works (the Usage bar's "Sign-in expired"). */
  expired?: boolean;
}

/** The same read at one place (`agent_login_states` is a Watch row on a far PC). */
export const ownLoginApiFor = (host: Pick<Host, 'invoke' | 'place'>) =>
  host.place.kind === 'local' ? ownLoginApi : { states: (fresh = false) => host.invoke<OwnLogin[]>('agent_login_states', { fresh }) };

/** Signs the agent's own (main) login out on this PC. */
export const signOutOwnLogin = (agentId: string) => invoke<void>('agent_sign_out', { agent_id: agentId });

export const ownLoginApi = {
  /** `fresh`: ask again even if the agent's status was asked a few minutes ago (right after a sign-in). */
  states: (fresh = false) => invoke<OwnLogin[]>('agent_login_states', { fresh }),
};

/**
 * Calls `again` when this PC's login read may answer differently: a usage read found a sign-in that ran out (or that one
 * works again), or a sign-in was just made. A login read made before the first usage read does not know yet.
 */
export function watchOwnLogins(again: () => void): () => void {
  let live = true;
  let off: (() => void) | undefined;
  let ranOut: string | null = null; // unknown: the first event always reads again
  window.addEventListener(USAGE_REFRESH_EVENT, again);
  Promise.resolve()
    .then(() =>
      usageApi.onChanged((snap) => {
        const now = snap.rows.filter((r) => r.state === 'expired' && !r.account_id && !r.link).map((r) => r.agent_id).join();
        if (live && now !== ranOut) {
          ranOut = now;
          again();
        }
      }),
    )
    .then((fn) => (live ? (off = fn) : fn()), () => undefined);
  return () => {
    live = false;
    off?.();
    window.removeEventListener(USAGE_REFRESH_EVENT, again);
  };
}

/** The login read at one place, kept current; null until it answered. `key`: read again when it changes. */
export function useOwnLogins(host: Pick<Host, 'invoke' | 'place'>, key?: unknown): OwnLogin[] | null {
  const [logins, setLogins] = useState<OwnLogin[] | null>(null);
  useEffect(() => {
    let live = true;
    const read = () => {
      Promise.resolve()
        .then(() => ownLoginApiFor(host).states())
        .then((l) => live && setLogins(l), () => undefined);
    };
    read();
    // Another PC's page: this PC's usage events say nothing about it.
    const off = host.place.kind === 'local' ? watchOwnLogins(read) : undefined;
    return () => {
      live = false;
      off?.();
    };
  }, [host, key]);
  return logins;
}
