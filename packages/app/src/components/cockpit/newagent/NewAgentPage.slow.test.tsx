// @vitest-environment jsdom
// Starting from the New agent page: after 5 s of waiting the page says the start can take a minute.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AcpAddonApi, AddonStatus } from '../../../lib/acpAddon';
import type { AgentDescriptor } from '../../../lib/agentRegistry';
import { forceShowTerminals } from '../../../lib/showTerminals';
import type { RecentProject } from '../../../lib/ship-api';
import type { NewAgentApi } from './api';
import type { LaneView, StartRequest } from './model';
import { NewAgentPage, type NewAgentPageProps } from './NewAgentPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const agent = (id: string, label: string): AgentDescriptor => ({ id, label, kind: 'cli', installed: true, modes: { headless: true, visible: true } }) as unknown as AgentDescriptor;
const project: RecentProject = { path: '/work/alpha-app', name: 'alpha-app', state: 'repo', last_used_ms: 5 };
// Claude and Codex can chat; Aider cannot (no chat definition); Kilo's chat is switched off.
const lanes: LaneView = {
  labsEnabled: true,
  agents: [
    { id: 'claude', lane: 'terminal', disabled: false },
    { id: 'codex', lane: 'terminal', disabled: false },
    { id: 'kilo', lane: 'terminal', disabled: true },
  ],
};
const agents = [agent('claude', 'Claude'), agent('codex', 'Codex'), agent('aider', 'Aider'), agent('kilo', 'Kilo')];

const installed = (id: string): AddonStatus => ({ agent: id, label: id, state: 'installed', version: '1', pinned_version: '1', detail: '', size_mb: 1, lines: [], signin_hint: '' });
const addonApi: AcpAddonApi = {
  list: async () => ({ labsEnabled: true, addons: [installed('claude'), installed('codex')] }),
  install: vi.fn(async (id: string) => installed(id)),
  remove: vi.fn(async (id: string) => installed(id)),
  watch: async () => () => undefined,
};

function pageApi(): NewAgentApi {
  return {
    recent: async () => [project],
    pickFolder: async () => null,
    pickPaths: async () => [],
    defaultFolder: async () => null,
    gitState: async () => 'repo',
    lanes: async () => lanes,
    accounts: async () => [],
    loadHome: async () => ({ name: '', cards: [] }),
    saveCards: async () => undefined,
    onHomeChanged: async () => () => undefined,
  };
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  host = document.createElement('div');
  host.className = 'cockpit';
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  forceShowTerminals(true);
  await act(async () => root.unmount());
  host.remove();
});

async function mount(props: Partial<NewAgentPageProps> = {}) {
  const onStart = vi.fn(async (_request: StartRequest): Promise<unknown> => undefined);
  await act(async () => {
    root.render(<NewAgentPage agents={agents} panes={[]} needs={[]} api={pageApi()} addonApi={addonApi} onStart={onStart} onSignIn={vi.fn()} onOpenPane={vi.fn()} {...props} />);
  });
  await act(async () => {});
  return { onStart };
}
describe('the New agent page while a start is on its way', () => {
  it('adds the slow-start line after 5 seconds, not before', async () => {
    forceShowTerminals(false);
    await mount({ onStart: () => new Promise(() => {}) });
    const box = document.querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'fix the tests');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    vi.useFakeTimers();
    try {
      await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Start"]')!.click());
      await act(async () => { vi.advanceTimersByTime(4900); });
      expect(host.textContent).not.toContain('This can take up to a minute.');
      await act(async () => { vi.advanceTimersByTime(200); });
      expect(host.textContent).toContain('Starting the agent. This can take up to a minute.');
    } finally {
      vi.useRealTimers();
    }
  });
});
