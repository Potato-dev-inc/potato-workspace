// "I'm signed in": a mark a person sets on an agent whose login the app cannot read (OpenCode). Kept in this window's own
// storage on this computer only: it is never sent anywhere (no sync, lend, teammate message or team pack reads it).
// Rules, all in `applyMark`: it only fills in "cannot tell"; a detected state (signed in, signed out, ran out, broken, not
// installed) always wins; and a detected sign-in problem (`shouldClear`) removes the mark.
import { useEffect, useState } from 'react';
import type { AgentReadiness } from './agentReadiness';
import { t } from '../i18n';

const KEY = 'pm.signedInMarks.v1';
export const SIGNIN_MARK_EVENT = 'pm:signin-mark';
const changed = () => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(SIGNIN_MARK_EVENT));
};

/** agent id -> when the person marked it (epoch ms). */
export type SignInMarks = Record<string, number>;

export function loadMarks(): SignInMarks {
  try {
    const raw = JSON.parse(window.localStorage.getItem(KEY) ?? '{}') as unknown;
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as SignInMarks) : {};
  } catch {
    return {};
  }
}

function save(marks: SignInMarks): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(marks));
  } catch {
    /* blocked storage: the mark just is not kept */
  }
  changed();
}

export function setMark(agentId: string, at = Date.now()): void {
  save({ ...loadMarks(), [agentId]: at });
}

export function clearMark(agentId: string): void {
  const { [agentId]: gone, ...rest } = loadMarks();
  if (gone !== undefined) save(rest);
}

/** The login cannot be read (not checked, or "ready" only because it cannot be tested, with no Test time), so the person may say it for the agent. */
export const canMark = (standing: AgentReadiness): boolean => (standing.state === 'not_checked' && !standing.optional) || (standing.state === 'ready' && !standing.at);

/** A detected sign-in problem: the agent (or a login read) says it needs a sign-in, so an old mark is wrong. */
export const shouldClear = (standing: AgentReadiness): boolean => standing.state === 'needs_sign_in';

/** The standing with the mark applied. Only "cannot tell" can become "Signed in", and then it says whose word it is. */
export function applyMark(standing: AgentReadiness, marked: boolean): AgentReadiness {
  if (!marked || !canMark(standing)) return standing;
  return { state: 'signed_in', label: t('agentCard.signedIn'), detail: t('inst.markedBy') };
}

/** The marks, current: they change when this window or another one sets or clears one. */
export function useSignInMarks(): SignInMarks {
  const [marks, setMarks] = useState<SignInMarks>(loadMarks);
  useEffect(() => {
    const read = () => setMarks(loadMarks());
    window.addEventListener(SIGNIN_MARK_EVENT, read);
    window.addEventListener('storage', read);
    return () => {
      window.removeEventListener(SIGNIN_MARK_EVENT, read);
      window.removeEventListener('storage', read);
    };
  }, []);
  return marks;
}
