// @vitest-environment jsdom
// "I'm signed in" on an Agents card: only for an agent whose sign-in cannot be read; never over a detected sign-in;
// a detected sign-in problem takes the mark away.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useEnglish } from '../../../i18n/test-utils';
import { loadMarks, setMark } from '../../../lib/signInMark';
import type { CardApis } from './AgentCard';
import { AgentList } from './AgentList';
import type { AgentRow } from './useAgentRows';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
useEnglish();

const row = (id: string): AgentRow => ({ id, label: id, icon: null, installed: true, state: 'ready', version: '1.0.0', loginHint: null, canTest: false, caps: null });
let root: ReturnType<typeof createRoot> | null = null;
beforeEach(() => window.localStorage.clear());
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

async function show(logins: Awaited<ReturnType<NonNullable<CardApis['logins']>>>) {
  const apis: CardApis = {
    accounts: { list: async () => ({ accounts: [], borrowed: [] }), signOut: async () => 0 } as unknown as CardApis['accounts'],
    usage: { snapshot: async () => ({ rows: [] }) as never, openPage: async () => undefined, onChanged: async () => () => undefined },
    logins: async () => logins,
  };
  const el = document.createElement('div');
  document.body.appendChild(el);
  root = createRoot(el);
  await act(async () => root!.render(<AgentList rows={[row('opencode')]} apis={apis} onOpen={() => undefined} />));
  for (let i = 0; i < 4; i++) await act(async () => undefined);
  return el;
}
const sw = (el: HTMLElement) => el.querySelector<HTMLButtonElement>('[data-testid="card-mark-opencode"] [role="switch"]');

describe('the sign-in mark on a card', () => {
  it('turns "Can\'t tell" into "Signed in", marked by you, and turns back off', async () => {
    const el = await show([{ agent_id: 'opencode', state: 'unknown', why: null }]);
    expect(el.querySelector('[data-testid="card-state-opencode"]')?.textContent).toContain("Can't tell");
    await act(async () => sw(el)!.click());
    expect(loadMarks().opencode).toBeTypeOf('number');
    expect(el.querySelector('[data-testid="card-state-opencode"]')?.textContent).toContain('Signed in');
    expect(el.querySelector('[data-testid="card-state-opencode"]')?.textContent).toContain('Marked by you');
    await act(async () => sw(el)!.click());
    expect(loadMarks()).toEqual({});
    expect(el.querySelector('[data-testid="card-state-opencode"]')?.textContent).toContain("Can't tell");
  });

  it('has no switch when the agent reports its own sign-in, and a detected sign-out beats and clears the mark', async () => {
    setMark('opencode');
    const el = await show([{ agent_id: 'opencode', state: 'signed_out', why: null }]);
    expect(sw(el)).toBeNull();
    expect(el.querySelector('[data-testid="card-state-opencode"]')?.textContent).toContain('Not signed in');
    expect(loadMarks()).toEqual({});
  });
});
