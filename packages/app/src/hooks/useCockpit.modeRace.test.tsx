// @vitest-environment jsdom
// Fast Orchestration <-> Individual toggling: a late startup read or a late failure never undoes a newer switch.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCockpit, type CockpitApi } from './useCockpit';

const m = vi.hoisted(() => ({
  explained: false,
  fellBack: false,
  setUiMode: vi.fn(async (_mode: string) => {}),
  getUiMode: () => Promise.resolve('orchestration') as Promise<string>,
  onChanged: null as null | ((e: { mode: string }) => void),
  patch: vi.fn(async (_p: unknown) => {}),
}));

vi.mock('./usePaneRegistry', () => ({ usePaneRegistry: () => ({ panes: new Map(), paneList: [], initialReady: true }) }));
vi.mock('../lib/agentRegistry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/agentRegistry')>()),
  useAgentRegistry: () => ({ agents: [], dispatchable_ids: [] }),
}));
vi.mock('../lib/pane-preview', () => ({ usePanePreviews: () => ({}) }));
vi.mock('../lib/pane-activity', () => ({ usePaneActivity: () => ({}) }));
vi.mock('./useBridge', () => ({ useBridge: () => ({ isReady: false, error: null, client: null }) }));
vi.mock('./useQuestions', () => ({ useQuestions: () => ({ questions: [], pending: 0 }) }));
vi.mock('../lib/settings', () => ({
  applyTheme: () => {},
  loadSettings: () => Promise.resolve({ individual_explained: m.explained }),
  patchSettings: (p: unknown) => m.patch(p),
}));
vi.mock('../lib/settings-sync', () => ({ subscribeSettingsTheme: () => () => {} }));
vi.mock('../lib/tauri', () => ({ tauri: { standbyGetStatus: () => Promise.resolve(null) } }));
vi.mock('../lib/cockpit-api', () => ({
  cockpitApi: new Proxy(
    {},
    {
      get: (_t, name: string) => {
        if (name === 'setUiMode') return (mode: string) => m.setUiMode(mode);
        if (name === 'takeIndividualFallback') return () => Promise.resolve(m.fellBack);
        if (name === 'getUiMode') return () => m.getUiMode();
        if (name === 'onModeChanged') return (cb: (e: { mode: string }) => void) => ((m.onChanged = cb), Promise.resolve(() => {}));
        return name.startsWith('on') ? () => Promise.resolve(() => {}) : () => Promise.resolve(null);
      },
    },
  ),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let api: CockpitApi;
function Probe() {
  api = useCockpit();
  return null;
}
async function mount() {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(Probe)));
}

beforeEach(() => {
  m.explained = true;
  m.fellBack = false;
  m.onChanged = null;
  m.getUiMode = () => Promise.resolve('orchestration');
  m.setUiMode = vi.fn(async (_mode: string) => {});
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('rapid mode switching', () => {
  it('a startup read that lands after a mode event does not undo it', async () => {
    let late!: (m: string) => void;
    m.getUiMode = () => new Promise((r) => (late = r));
    await mount();
    await act(async () => m.onChanged!({ mode: 'individual' }));
    await act(async () => late('orchestration'));
    expect(api.mode).toBe('individual');
  });

  it('a request that fails late does not roll back over a newer mode event', async () => {
    let fail!: (e: Error) => void;
    m.getUiMode = () => Promise.resolve('individual');
    m.setUiMode = vi.fn(() => new Promise<void>((_, rej) => (fail = rej)));
    await mount();
    await act(async () => void api.setMode('orchestration'));
    expect(api.mode).toBe('orchestration');
    await act(async () => m.onChanged!({ mode: 'orchestration' }));
    await act(async () => fail(new Error('late')));
    expect(api.mode).toBe('orchestration');
  });

  it('a failed switch still rolls back when nothing newer happened', async () => {
    m.getUiMode = () => Promise.resolve('individual');
    m.setUiMode = vi.fn(async () => {
      throw new Error('no');
    });
    await mount();
    await act(async () => api.setMode('orchestration'));
    expect(api.mode).toBe('individual');
  });
});
