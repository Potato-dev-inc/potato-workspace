// @vitest-environment jsdom
// Chat sessions in the "+" menu of the sidebar: the one Chat | Terminal switch shows only while Chat is on in Labs;
// Chat (the default) starts a chat session in the menu's folder (the person's pick, so `explicit`) and
// selects the new pane; a failed start says why.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PaneInfo } from '@potato-workspace/shared';
import type { CockpitApi } from '../../hooks/useCockpit';
import type { AcpLaneView } from '../../lib/acpChat';
import { fakeAcpApi } from '../../lib/acpChatFake';
import type { ShipApi } from '../../lib/ship-api';
import { Sidebar } from './Sidebar';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function cockpit() {
  const info = { id: 'p1', agent_type: 'codex', pid: 1, status: 'idle', created_at: 1, last_output_at: null, cwd: 'C:\\work\\shop', cols: 80, rows: 24, title: null } as unknown as PaneInfo;
  const panes = [{ info, status: 'idle' }];
  const select = vi.fn();
  const newAgent = vi.fn(async (_agent: string, ..._rest: unknown[]) => undefined);
  const beginChatStart = vi.fn();
  const endChatStart = vi.fn();
  const c = {
    chatStarting: null,
    beginChatStart,
    endChatStart,
    registry: { paneList: panes, panes: new Map([['p1', panes[0]]]), initialReady: true },
    names: new Map([['p1', 'Codex']]),
    asked: { questions: [] },
    launchEntries: [{ type: 'codex', label: 'Codex' }, { type: 'claude', label: 'Claude' }],
    readyAgents: new Set<string>(),
    mode: 'orchestration',
    theme: 'dark',
    selectedId: 'p1',
    select,
    newAgent,
    prompts: {},
    statusSince: new Map([['p1', 0]]),
    now: 60_000,
    spawn: null,
    toasts: [],
    notify: vi.fn(),
    openSettings: vi.fn(async () => {}),
    bridgeLine: '',
  } as unknown as CockpitApi;
  return { c, select, newAgent, beginChatStart, endChatStart };
}

const ship = { recent: vi.fn().mockResolvedValue([]), gitState: vi.fn().mockResolvedValue('repo') } as unknown as ShipApi;
const lanes = (over: Partial<AcpLaneView> = {}): AcpLaneView => ({
  labs_enabled: true,
  agents: [{ id: 'codex', label: 'Codex', lane: 'terminal', effective_lane: 'terminal', disabled: false, disabled_note: null }],
  ...over,
});

async function openMenu(c: CockpitApi, acp: ReturnType<typeof fakeAcpApi>) {
  await act(async () => root.render(<Sidebar c={c} onOpenPalette={() => {}} ship={ship} acp={acp} startModeApi={{ get: async () => 'chat', set: async () => undefined }} />));
  await act(async () => {});
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="New agent"]')!.click());
  await act(async () => {});
}
const seg = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.ck-lane-seg-btn')].find((b) => b.textContent === label)!;
const agentRow = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button.ck-menu-item')].find((b) => b.textContent?.startsWith(label))!;

describe('Sidebar "+" menu with chat sessions', () => {
  it('has no Terminal | Chat switch while Labs is off', async () => {
    const { c } = cockpit();
    await openMenu(c, fakeAcpApi({ laneGet: async () => lanes({ labs_enabled: false }) }));
    expect(document.querySelector('.ck-lane-seg')).toBeNull();
  });

  it('has one switch at the top, on Chat, and none on a row', async () => {
    const { c } = cockpit();
    await openMenu(c, fakeAcpApi({ laneGet: async () => lanes() }));
    expect(document.querySelectorAll('.ck-lane-seg')).toHaveLength(1);
    expect(seg('Chat').getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('[data-testid^="lane-row-"]')).toBeNull();
  });

  it('Terminal starts the agent as before', async () => {
    const { c, newAgent } = cockpit();
    const start = vi.fn();
    await openMenu(c, fakeAcpApi({ laneGet: async () => lanes(), start }));
    await act(async () => seg('Terminal').click());
    await act(async () => agentRow('Codex').click());
    expect(newAgent).toHaveBeenCalledTimes(1);
    expect(newAgent.mock.calls[0][0]).toBe('codex');
    expect(start).not.toHaveBeenCalled();
  });

  it('Chat starts a chat session in the project folder as the person\'s own pick, and selects the new pane', async () => {
    const { c, select, newAgent } = cockpit();
    const start = vi.fn(async () => ({ pane_id: 'chat-9', agent: 'codex', lane: 'acp' as const }));
    await openMenu(c, fakeAcpApi({ laneGet: async () => lanes(), start }));
    await act(async () => agentRow('Codex').click());
    await act(async () => {});
    expect(start).toHaveBeenCalledWith('codex', 'C:\\work\\shop', true);
    expect(select).toHaveBeenCalledWith('chat-9');
    expect(newAgent).not.toHaveBeenCalled();
    // The menu is closed.
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it('a chat that cannot start says why and offers the terminal', async () => {
    const { c, newAgent } = cockpit();
    const start = vi.fn(async () => {
      throw 'ACP_ADAPTER_MISSING: The chat could not start. The terminal can run this agent instead.';
    });
    await openMenu(c, fakeAcpApi({ laneGet: async () => lanes({ agents: [{ id: 'codex', label: 'Codex', lane: 'acp', effective_lane: 'acp', disabled: false, disabled_note: null }] }), start }));
    await act(async () => agentRow('Codex').click());
    await act(async () => {});
    expect(document.querySelector('[data-testid="chat-start-failed"]')?.textContent).toContain('The terminal can run this agent instead.');
    const fallback = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="chat-start-failed"] button')].find((b) => b.textContent === 'Start in terminal')!;
    await act(async () => fallback.click());
    expect(newAgent.mock.calls[0][0]).toBe('codex');
  });
});

describe('Sidebar chat start: the starting skeleton is announced at once', () => {
  it('begins the skeleton before the start resolves, then ends it and selects the chat on success', async () => {
    const { c, select, beginChatStart, endChatStart } = cockpit();
    let finish: (v: { pane_id: string; agent: string; lane: 'acp' }) => void = () => {};
    const start = vi.fn(() => new Promise<{ pane_id: string; agent: string; lane: 'acp' }>((resolve) => (finish = resolve)));
    await openMenu(c, fakeAcpApi({ laneGet: async () => lanes(), start }));
    await act(async () => agentRow('Codex').click());
    // The start has not answered yet: the skeleton is asked for, and nothing is selected or ended.
    expect(beginChatStart).toHaveBeenCalledWith('codex', 'C:\\work\\shop');
    expect(endChatStart).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
    await act(async () => finish({ pane_id: 'chat-9', agent: 'codex', lane: 'acp' }));
    await act(async () => {});
    expect(endChatStart).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenCalledWith('chat-9');
  });

  it('ends the skeleton on failure, and the menu still says why', async () => {
    const { c, select, beginChatStart, endChatStart } = cockpit();
    const start = vi.fn(async () => {
      throw 'ACP_ADAPTER_MISSING: The chat could not start. The terminal can run this agent instead.';
    });
    await openMenu(c, fakeAcpApi({ laneGet: async () => lanes({ agents: [{ id: 'codex', label: 'Codex', lane: 'acp', effective_lane: 'acp', disabled: false, disabled_note: null }] }), start }));
    await act(async () => agentRow('Codex').click());
    await act(async () => {});
    expect(beginChatStart).toHaveBeenCalledTimes(1);
    expect(endChatStart).toHaveBeenCalledTimes(1);
    expect(select).not.toHaveBeenCalled();
    expect(document.querySelector('[role="menu"]')?.classList.contains('is-starting')).toBe(false);
    expect(document.querySelector('[data-testid="chat-start-failed"]')?.textContent).toContain('The terminal can run this agent instead.');
  });

  it('a start that fails after the menu was closed still says why', async () => {
    const { c } = cockpit();
    let fail: (e: unknown) => void = () => {};
    const start = vi.fn(() => new Promise<{ pane_id: string; agent: string; lane: 'acp' }>((_, reject) => (fail = reject)));
    await openMenu(c, fakeAcpApi({ laneGet: async () => lanes(), start }));
    await act(async () => agentRow('Codex').click());
    await act(async () => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(document.querySelector('[role="menu"]')).toBeNull();
    await act(async () => fail('The agent did not start.'));
    await act(async () => {});
    expect(c.notify).toHaveBeenCalledWith(expect.stringContaining('did not start'));
  });
});
