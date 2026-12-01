// @vitest-environment jsdom
// R23-11: the palette says what the sidebar says about a chat ("Done · 2 min ago", never "Idle" for a finished one).
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import type { CockpitApi } from '../../hooks/useCockpit';
import type { TurnSummary } from '../../lib/cockpit-api';
import { LastTurnContext } from './away-context';
import { Palette } from './Palette';

vi.mock('../../hooks/useAcpLanes', () => ({ useAcpLanes: () => null }));
vi.mock('../TerminalViewport', () => ({ TerminalViewport: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Element.prototype.scrollIntoView = () => {};

describe('the palette status of a chat', () => {
  it('uses the same line as the sidebar row', () => {
    const info = { id: 'p1', agent_type: 'claude', cwd: '/work/shop', created_at: 0 };
    const c = {
      registry: { paneList: [{ info, status: 'idle' }], panes: new Map(), initialReady: true },
      names: new Map(),
      activities: {},
      previews: {},
      asked: { questions: [] },
      prompts: {},
      statusSince: new Map(),
      now: 200_000,
      selectedId: null,
      spawn: null,
      mode: 'orchestration',
      theme: 'dark',
      launchEntries: [],
      readyAgents: new Set(),
      bridgeLine: '',
      select: vi.fn(),
      notify: vi.fn(),
    } as unknown as CockpitApi;
    const turns = new Map([['p1', { paneId: 'p1', endedAtMs: 80_000, end: { kind: 'idle' } } as TurnSummary]]);
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    act(() =>
      root.render(
        <LastTurnContext.Provider value={turns}>
          <Palette c={c} onClose={() => {}} />
        </LastTurnContext.Provider>,
      ),
    );
    expect(host.textContent).toContain('Done · 2 min ago');
    expect(host.textContent).not.toContain('Idle');
    act(() => root.unmount());
  });
});
