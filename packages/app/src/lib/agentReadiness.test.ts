import { describe, expect, it } from 'vitest';
import { useEnglish } from '../i18n/test-utils';
import { agentReadiness, type ReadinessSources, type ReadinessState } from './agentReadiness';

useEnglish();

const AT = new Date(2026, 10, 24, 14, 24).getTime();
const h = (over: Partial<NonNullable<ReadinessSources['health']>[number]> = {}) => ({ id: 'cursor', label: 'Cursor', installed: true, state: 'unchecked' as const, reason: '', can_test: true, ...over });
const login = (state: 'signed_in' | 'signed_out' | 'unknown') => [{ agent_id: 'cursor', state, why: null }];
const test = (state: 'ready' | 'needs_login' | 'error') => ({ cursor: { state, reason: state === 'error' ? 'Timed out.' : '', at: AT } });

// One row per combination of what is known: the one answer every screen shows.
const TABLE: Array<[string, ReadinessSources, ReadinessState]> = [
  ['not installed', { health: [h({ installed: false, state: 'not_installed' })], logins: [] }, 'not_installed'],
  ['nothing known', { logins: null }, 'not_checked'],
  ['quick check only', { health: [h({ state: 'ready' })], logins: null }, 'not_checked'],
  ['login read: signed in, never tested (Cursor row vs header)', { health: [h()], logins: login('signed_in') }, 'signed_in'],
  ['login read: signed out', { health: [h()], logins: login('signed_out') }, 'needs_sign_in'],
  ['login unknown, never tested', { health: [h()], logins: login('unknown') }, 'not_checked'],
  ['quick says needs login', { health: [h({ state: 'needs_login' })], logins: login('unknown') }, 'needs_sign_in'],
  ['tested ok (Claude: Overview says works)', { health: [h()], logins: null, tests: test('ready') }, 'ready'],
  ['tested ok and signed in', { health: [h()], logins: login('signed_in'), tests: test('ready') }, 'ready'],
  ['tested ok but no login was found (some people pay another way)', { health: [h()], logins: login('signed_out'), tests: test('ready') }, 'ready'],
  ['tested: needs login, login read says signed in (the Codex flip: the login read wins)', { health: [h()], logins: login('signed_in'), tests: test('needs_login') }, 'signed_in'],
  ['tested: needs login, login unknown', { health: [h()], logins: login('unknown'), tests: test('needs_login') }, 'needs_sign_in'],
  ['tested: failed', { health: [h()], logins: login('signed_in'), tests: test('error') }, 'broken'],
  ['did not start', { health: [h({ state: 'error', reason: 'exit code 1' })], logins: login('signed_in'), tests: test('ready') }, 'broken'],
  ['cannot be tested, starts', { health: [h({ state: 'ready', can_test: false })], logins: null }, 'ready'],
];

describe('agentReadiness', () => {
  it.each(TABLE)('%s', (_name, src, state) => {
    expect(agentReadiness('cursor', src).state).toBe(state);
  });

  it('says the same words for the same state, and the time of the Test', () => {
    expect(agentReadiness('cursor', { health: [h()], logins: login('signed_in') }).label).toBe('Signed in');
    expect(agentReadiness('cursor', { health: [h()], logins: login('signed_out') }).label).toBe('Not signed in');
    const ok = agentReadiness('cursor', { health: [h()], logins: null, tests: test('ready') });
    expect(ok.label).toBe('Ready');
    expect(ok.detail).toMatch(/^Tested /);
    expect(ok.at).toBe(AT);
    expect(agentReadiness('cursor', { health: [h()], logins: null }).label).toBe('Not checked yet');
  });

  it('a login that ran out is not signed in, with the reason', () => {
    const r = agentReadiness('cursor', { health: [h()], logins: [{ agent_id: 'cursor', state: 'signed_in', why: null, expired: true }] });
    expect(r).toMatchObject({ state: 'needs_sign_in', detail: 'The sign-in ran out. Sign in again.' });
  });

  it('an agent that works without a sign-in is not asked to sign in', () => {
    const r = agentReadiness('cursor', { health: [h()], logins: [{ agent_id: 'cursor', state: 'unknown', why: null, optional: true }] });
    expect(r).toMatchObject({ state: 'not_checked', optional: true });
    expect(r.detail).toContain('works with your own provider');
  });

  it('another agent login answer does not count', () => {
    expect(agentReadiness('cursor', { health: [h()], logins: [{ agent_id: 'codex', state: 'signed_in', why: null }] }).state).toBe('not_checked');
  });

  it('a login that could not be read says why it cannot tell', () => {
    expect(agentReadiness('cursor', { health: [h()], logins: null }).detail).toBe('Could not check yet.');
    expect(agentReadiness('cursor', { health: [h()], logins: [] }).detail).toBe('This app has no way to check Cursor.');
  });

  it('an agent on an API key or a provider of their own is never asked to sign in', () => {
    const on = (way: 'saved_key' | 'key' | 'provider', tests = {}) => agentReadiness('cursor', { health: [h()], logins: [{ agent_id: 'cursor', state: 'signed_in', why: null, way }], tests });
    expect(on('saved_key')).toMatchObject({ state: 'signed_in', label: 'Uses an API key', way: 'saved_key' });
    expect(on('provider')).toMatchObject({ state: 'signed_in', label: 'Uses your own provider' });
    expect(on('key', { cursor: { state: 'needs_login', reason: '', at: AT } }).state).toBe('signed_in');
  });

  it('a Test that got an answer beats a login file that was not found, but not one that ran out', () => {
    const tests = { cursor: { state: 'ready' as const, reason: '', at: AT } };
    expect(agentReadiness('cursor', { health: [h()], logins: [{ agent_id: 'cursor', state: 'signed_out', why: null }], tests }).state).toBe('ready');
    expect(agentReadiness('cursor', { health: [h()], logins: [{ agent_id: 'cursor', state: 'signed_in', why: null, expired: true }], tests }).state).toBe('needs_sign_in');
  });
});
