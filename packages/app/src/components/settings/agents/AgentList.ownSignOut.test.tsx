// @vitest-environment jsdom
// Sign out on an agent that uses its own login: on when the app can run the agent's sign-out, and only after a Yes.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CardApis } from './AgentCard';
import { AgentList } from './AgentList';
import type { AgentRow } from './useAgentRows';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const row = (id: string): AgentRow => ({ id, label: id, icon: null, installed: true, state: 'ready', version: '1.0.0', loginHint: null, canTest: false, caps: null });

let root: ReturnType<typeof createRoot> | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

describe("signing out an agent's own login", () => {
  it('asks first, then runs that agent only; an agent with no sign-out stays off', async () => {
    const signOutOwn = vi.fn(async () => undefined);
    const apis: CardApis = {
      accounts: { list: async () => ({ accounts: [], borrowed: [] }), signOut: async () => 0 } as unknown as CardApis['accounts'],
      usage: { snapshot: async () => ({ rows: [] }) as never, openPage: async () => undefined, onChanged: async () => () => undefined },
      logins: async () => [
        { agent_id: 'claude', state: 'signed_in', why: null, can_sign_out: true },
        { agent_id: 'opencode', state: 'signed_in', why: null, can_sign_out: false },
      ],
      signOutOwn,
    };
    const el = document.createElement('div');
    document.body.appendChild(el);
    root = createRoot(el);
    await act(async () => root!.render(<AgentList rows={[row('claude'), row('opencode')]} apis={apis} onOpen={() => undefined} />));
    await act(async () => undefined);
    const button = (id: string) => el.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;
    expect(button('card-signout-opencode').disabled).toBe(true);
    expect(el.querySelector('[data-testid="card-signin-claude"]')).toBeNull(); // signed in: Sign out only
    await act(async () => button('card-signout-claude').click());
    expect(signOutOwn).not.toHaveBeenCalled();
    await act(async () => button('card-signout-yes-claude').click());
    expect(signOutOwn).toHaveBeenCalledWith('claude');
    expect(el.textContent).toContain('Signed out of claude.');
  });
});
