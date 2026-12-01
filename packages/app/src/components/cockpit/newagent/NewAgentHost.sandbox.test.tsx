// @vitest-environment jsdom
// The auto-detected sandbox ("pm-sbx-main", a Linux place on this PC) in New agent > Where, through the real NewAgentHost page:
// picking it names it in the pill, shows the small form in a column of its own (the Start button stays inside the page, not
// on the window edge), and Start opens an agent in that place. Only the command layers are fakes.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DevicesFake } from '../../../dev/devices-fixtures';
import { SshFake } from '../../../dev/ssh-fixtures';
import type { CockpitApi } from '../../../hooks/useCockpit';
import type { WslApi } from '../../../lib/wsl';
import { click, settle, type as typeInto } from '../../settings/test-utils';
import { NewAgentHost } from './NewAgentHost';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Element.prototype.scrollIntoView = () => {};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = '';
  window.localStorage.clear();
});

function fakeApi(): CockpitApi {
  return {
    registry: { paneList: [], panes: new Map(), initialReady: true },
    names: new Map(),
    asked: { questions: [] },
    launchEntries: [{ type: 'codex', label: 'Codex' }],
    readyAgents: new Set<string>(),
    mode: 'orchestration',
    theme: 'dark',
    selectedId: null,
    select: vi.fn(),
    prompts: {},
    statusSince: new Map(),
    now: 60_000,
    spawn: null,
    toasts: [],
    notify: vi.fn(),
    newAgent: vi.fn(),
    openSettings: vi.fn(async () => {}),
    bridgeLine: '',
  } as unknown as CockpitApi;
}

const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);

function fakeWsl(spawned: unknown[][]): WslApi {
  return {
    status: async () => ({
      state: 'ready' as const,
      distros: [
        { name: 'Ubuntu', default: true, version: 2, state: 'Running' },
        { name: 'pm-sbx-main', default: false, version: 2, state: 'Running' },
      ],
    }),
    check: async () => {
      throw new Error('never called');
    },
    placesGet: async () => [{ agentId: 'claude', label: 'Claude', distro: null, found: null, whyNot: null }],
    placeSet: async () => {
      throw new Error('never called');
    },
    spawnInLinux: async (args: unknown, distro: string) => {
      spawned.push([args, distro]);
      return 'wsl-pane-1';
    },
  } as unknown as WslApi;
}

/** Run in, Chat | Terminal, the copy switch, Workflow and the shortcut button sit behind "...": open it (once). */
const openMore = () => act(async () => document.querySelector<HTMLButtonElement>('[data-testid="na-more"][aria-expanded="false"]')?.click());

describe('New agent page: the sandbox on this PC', () => {
  it('names the sandbox in the pill, keeps the normal composer, and starts the agent in the sandbox', async () => {
    const spawned: unknown[][] = [];
    const started: string[] = [];
    const devices = new DevicesFake({ enabled: true, devices: [] });
    await act(async () =>
      root.render(<NewAgentHost c={fakeApi()} where={{ view: devices.view, api: devices, ssh: new SshFake(), wsl: fakeWsl(spawned), onAddDevice: () => {}, onStarted: () => {}, onStartedHere: (id) => started.push(id) }} />),
    );
    await settle(6);
    await openMore();
    await click(q('[data-testid="where-pill"]'));
    await settle(4);
    const rows = [...q('.dev-where-menu')!.querySelectorAll('.dev-where-row > span')].map((s) => s.textContent);
    expect(rows).toEqual(['Desk-PC · This PC', 'WSL · Ubuntu', 'WSL · Sandbox']);
    await click(q('[data-testid="where-wsl:pm-sbx-main"]'));
    await settle(6);

    // The device name is the one that was picked (not "Ubuntu", not "This PC").
    // Named on the page while the pill is behind "...".
    expect(q('[data-testid="na-on-place"]')!.textContent).toBe('on Sandbox');
    await openMore();
    const pill = q('[data-testid="where-pill"]')!;
    expect(pill.textContent).toContain('WSL · Sandbox');
    expect(pill.textContent).not.toContain('Ubuntu');
    // The normal composer stays (no old form); the project chip is the folder, and Start starts the agent in the sandbox.
    expect(q('[data-testid="wsl-panel"]')).toBeNull();
    expect(q('[data-testid="place-start"]')).toBeNull();
    expect(q('textarea.ck-na-input')).not.toBeNull();
    await typeInto(q<HTMLTextAreaElement>('textarea.ck-na-input')!, 'hello');
    await click(q('button.ck-na-send'));
    await settle(6);
    expect(spawned).toEqual([[{ agent_type: 'claude' }, 'pm-sbx-main']]);
    expect(started).toEqual(['wsl-pane-1']);
  });
});
