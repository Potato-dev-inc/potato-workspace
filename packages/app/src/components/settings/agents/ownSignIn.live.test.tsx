// @vitest-environment jsdom
// R22-4: a screen that read the logins before the usage read found a refusal catches up, and again after a new sign-in.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { requestUsageRefresh, usageApi, type UsageSnapshot } from '../../../lib/usage';
import { ownLoginApi, useOwnLogins } from './ownSignIn';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('the login read on a screen', () => {
  it('flips when a later usage read finds the sign-in ran out, and back after signing in', async () => {
    let expired = false;
    let emit!: (s: UsageSnapshot) => void;
    const states = vi.spyOn(ownLoginApi, 'states').mockImplementation(async () => [{ agent_id: 'claude', state: 'signed_in', why: null, expired }]);
    vi.spyOn(usageApi, 'onChanged').mockImplementation(async (fn) => ((emit = fn), () => undefined));
    const host = { place: { kind: 'local' }, invoke: vi.fn() } as never;
    let seen: boolean | undefined;
    const Probe = () => ((seen = useOwnLogins(host)?.[0]?.expired), null);
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(<Probe />));
    expect(seen).toBe(false);
    expired = true;
    await act(async () => emit({ rows: [{ agent_id: 'claude', account_id: null, state: 'expired' }], refreshed_at_ms: 1 } as never));
    expect(seen).toBe(true);
    const reads = states.mock.calls.length;
    await act(async () => emit({ rows: [{ agent_id: 'claude', account_id: null, state: 'expired' }], refreshed_at_ms: 2 } as never));
    expect(states.mock.calls.length).toBe(reads); // new numbers alone read nothing
    expired = false;
    await act(async () => requestUsageRefresh());
    expect(seen).toBe(false);
    await act(async () => root.unmount());
  });
});

describe('a screen opened after the sign-in already ran out', () => {
  it('flips back on the first usage read that no longer says so', async () => {
    let expired = true;
    let emit!: (s: UsageSnapshot) => void;
    vi.spyOn(ownLoginApi, 'states').mockImplementation(async () => [{ agent_id: 'claude', state: 'signed_in', why: null, expired }]);
    vi.spyOn(usageApi, 'onChanged').mockImplementation(async (fn) => ((emit = fn), () => undefined));
    const host = { place: { kind: 'local' }, invoke: vi.fn() } as never;
    let seen: boolean | undefined;
    const Probe = () => ((seen = useOwnLogins(host)?.[0]?.expired), null);
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(<Probe />));
    expect(seen).toBe(true);
    expired = false;
    await act(async () => emit({ rows: [], refreshed_at_ms: 1 }));
    expect(seen).toBe(false);
    await act(async () => root.unmount());
  });
});
