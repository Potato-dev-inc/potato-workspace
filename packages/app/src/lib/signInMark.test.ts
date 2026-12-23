// @vitest-environment jsdom
// "I'm signed in" rules: this computer only, never beats a detected state, cleared by a login problem.
import { beforeEach, describe, expect, it } from 'vitest';
import { useEnglish } from '../i18n/test-utils';
import { agentReadiness, type AgentReadiness, type ReadinessState } from './agentReadiness';
import { applyMark, canMark, clearMark, loadMarks, setMark, shouldClear } from './signInMark';

useEnglish();
beforeEach(() => window.localStorage.clear());

const standing = (state: ReadinessState): AgentReadiness => ({ state, label: state, detail: null });

describe('the sign-in mark', () => {
  it('fills in "cannot tell" and says whose word it is', () => {
    const r = applyMark(standing('not_checked'), true);
    expect(r.state).toBe('signed_in');
    expect(r.detail).toBe('Marked by you');
    expect(applyMark(standing('not_checked'), false).state).toBe('not_checked');
  });

  it('never overrides a detected state', () => {
    for (const s of ['signed_in', 'needs_sign_in', 'broken', 'not_installed'] as const) {
      expect(applyMark(standing(s), true)).toEqual(standing(s));
      expect(canMark(standing(s))).toBe(false);
    }
    // A Test that passed is a detected state; "ready" only because it cannot be tested is not.
    const tested = { ...standing('ready'), at: 1 };
    expect(applyMark(tested, true)).toEqual(tested);
    expect(applyMark(standing('ready'), true).state).toBe('signed_in');
  });

  it('is cleared by a detected login problem, and only by that', () => {
    expect(shouldClear(standing('needs_sign_in'))).toBe(true);
    expect(shouldClear(standing('not_checked'))).toBe(false);
    // The real OpenCode case: no login read at all means "cannot tell", so the mark applies; a login error then shows and clears it.
    const cantTell = agentReadiness('opencode', { logins: [], health: [{ id: 'opencode', label: 'OpenCode', installed: true, state: 'unchecked', reason: '', can_test: false }] });
    expect(canMark(cantTell)).toBe(true);
    expect(shouldClear(agentReadiness('opencode', { logins: [{ agent_id: 'opencode', state: 'signed_out', why: null }] }))).toBe(true);
  });

  it('is kept as a plain local record: set, read, clear', () => {
    setMark('opencode', 5);
    expect(loadMarks()).toEqual({ opencode: 5 });
    clearMark('opencode');
    expect(loadMarks()).toEqual({});
  });

  it('is written to nothing but this window\'s own storage', () => {
    setMark('opencode', 5);
    expect(Object.keys(window.localStorage)).toEqual(['pm.signedInMarks.v1']);
  });
});
