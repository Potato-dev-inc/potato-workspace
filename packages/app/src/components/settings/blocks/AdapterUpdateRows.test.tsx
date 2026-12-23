// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { en } from '../../../i18n/en';
import { zhTW } from '../../../i18n/zh-TW';
import { parseView, type AdapterUpdateApi, type AdapterUpdateView } from '../../../lib/adapterUpdate';
import { AdapterUpdateRows } from './AdapterUpdateRows';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const view = (over: Partial<AdapterUpdateView['agents'][number]> = {}, top: Partial<AdapterUpdateView> = {}): AdapterUpdateView => ({
  check: true,
  mode: 'ask',
  last_check: 0,
  agents: [
    {
      agent: 'codex',
      label: 'Codex',
      current: '1.1.4',
      offer: { version: '1.2.0', adds: ['New models in the model list'], tested: '2026-12-10' },
      rollback_to: null,
      failure: null,
      failure_kind: null,
      program_newer: false,
      installing: false,
      ...over,
    },
  ],
  ...top,
});

function rig(initial: AdapterUpdateView | null) {
  const api: AdapterUpdateApi = {
    status: vi.fn(async () => initial),
    apply: vi.fn(async () => {}),
    rollBack: vi.fn(async () => {}),
    set: vi.fn(async () => {}),
    checkNow: vi.fn(async () => {}),
    watch: async () => () => {},
  };
  return api;
}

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

async function show(api: AdapterUpdateApi, agentId = 'codex') {
  await act(async () => {
    root.render(<AdapterUpdateRows agentId={agentId} api={api} />);
  });
}
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === name || b.getAttribute('aria-label')?.startsWith(name));

describe('AdapterUpdateRows', () => {
  it('shows the update card with what it adds, and Update sends only the agent id', async () => {
    const api = rig(view());
    await show(api);
    expect(host.textContent).toContain('Update available: Codex chat adapter 1.1.4 → 1.2.0');
    expect(host.textContent).toContain('New models in the model list');
    await act(async () => button('Update')!.click());
    expect(api.apply).toHaveBeenCalledWith('codex');
  });

  it('shows nothing for an agent without a tested adapter, and nothing outside the desktop app', async () => {
    await show(rig(view()), 'opencode');
    expect(host.textContent).toBe('');
    await show(rig(null));
    expect(host.textContent).toBe('');
  });

  it('offers Roll back only after an update, and sends only the agent id', async () => {
    const api = rig(view({ offer: null, current: '1.2.0', rollback_to: '1.1.4' }));
    await show(api);
    expect(host.textContent).toContain('Up to date. Version 1.2.0 is in use.');
    await act(async () => button('Roll back')!.click());
    expect(api.rollBack).toHaveBeenCalledWith('codex');
  });

  it('says plainly why an update did not go through, and that the old version stays', async () => {
    await show(rig(view({ offer: null, failure: 'raw english detail', failure_kind: 'start_test' })));
    expect(host.textContent).toContain(en['adapterUpdate.fail.start_test']);
    expect(host.textContent).not.toContain('raw english detail');
  });

  it('shows the soft note when the agent program is newer than tested, and still offers the update', async () => {
    await show(rig(view({ program_newer: true })));
    expect(host.textContent).toContain('Codex itself is newer than the versions this adapter was tested with');
    expect(button('Update')).toBeTruthy();
  });

  it('saves the two switches: ask first (default) or install automatically, and turning checks off', async () => {
    const api = rig(view());
    await show(api);
    expect(button('Ask me before installing')!.getAttribute('aria-pressed')).toBe('true');
    await act(async () => button('Install automatically')!.click());
    expect(api.set).toHaveBeenCalledWith(true, 'auto');
    await act(async () => (host.querySelector('[role="switch"], input[type="checkbox"]') as HTMLElement).click());
    expect(api.set).toHaveBeenLastCalledWith(false, 'ask');
  });

  it('hides Update while one is running', async () => {
    await show(rig(view({ installing: true })));
    expect(host.textContent).toContain('Updating and testing…');
    expect(button('Update')).toBeUndefined();
  });
});

describe('parseView and the words', () => {
  it('reads a wire view and drops what is not one', () => {
    expect(parseView(null)).toBeNull();
    expect(parseView({ check: 'yes' })).toBeNull();
    const parsed = parseView({ check: true, mode: 'weird', last_check: 5, agents: [{ agent: 'codex', current: '1.1.4', offer: { version: '1.2.0', adds: ['a', 3] } }, { nope: 1 }] });
    expect(parsed?.mode).toBe('ask');
    expect(parsed?.agents).toHaveLength(1);
    expect(parsed?.agents[0].offer?.adds).toEqual(['a']);
  });

  it('has every message in English and Traditional Chinese', () => {
    const keys = Object.keys(en).filter((k) => k.startsWith('adapterUpdate.'));
    expect(keys.length).toBeGreaterThan(15);
    for (const key of keys) expect((zhTW as Record<string, string>)[key], key).toBeTruthy();
  });
});
