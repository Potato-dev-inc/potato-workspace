// @vitest-environment jsdom
// The permission and effort chips of the New agent page: they show only what the chosen agent lists, start on the agent's
// own value, a warning colour marks a "never ask" mode, and what is picked goes out with Start (and only what was changed).
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentDescriptor } from '../../../lib/agentRegistry';
import { optionsFromWire, type ModelOptions, type ModelOptionsApi } from '../../../lib/modelOptions';
import type { NewAgentApi } from './api';
import type { StartRequest } from './model';
import { NewAgentPage } from './NewAgentPage';
import { runStart, setChatSettingOn, type StartDeps } from './start';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const agent = (id: string, label: string): AgentDescriptor => ({ id, label, kind: 'cli', installed: true, modes: { headless: true, visible: true } }) as unknown as AgentDescriptor;
const api: NewAgentApi = {
  recent: async () => [{ path: '/work/app', name: 'app', state: 'repo', last_used_ms: 5 }],
  pickFolder: async () => null,
  pickPaths: async () => [],
  defaultFolder: async () => null,
  gitState: async () => 'repo',
  lanes: async () => ({ labsEnabled: true, agents: [{ id: 'alpha', lane: 'acp', disabled: false }, { id: 'beta', lane: 'acp', disabled: false }] }),
  accounts: async () => [],
  loadHome: async () => ({ name: '', cards: [] }),
  saveCards: async () => undefined,
  onHomeChanged: async () => () => undefined,
};

const sel = (id: string, category: string, current: string, names: [string, string, string?][]) => ({ id, category, type: 'select', currentValue: current, options: names.map(([value, name, description]) => ({ value, name, ...(description ? { description } : {}) })) });
const MODE = sel('mode', 'mode', 'default', [['default', 'Default', 'Asks before it changes anything'], ['plan', 'Plan'], ['bypassPermissions', 'Bypass permissions', 'Never asks']]);
const EFFORT = sel('effort', 'thought_level', 'medium', [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']]);
const OPTIONS: Record<string, ModelOptions> = {
  alpha: optionsFromWire({ terminal: false, models: [], settings: [MODE, EFFORT] }),
  beta: optionsFromWire({ terminal: false, models: [], settings: [EFFORT] }),
};
const modelApi: ModelOptionsApi = { get: async (id: string) => OPTIONS[id] };

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function mount(agents = [agent('alpha', 'Alpha'), agent('beta', 'Beta')]) {
  const onStart = vi.fn(async (_r: StartRequest) => undefined);
  await act(async () => {
    root.render(<NewAgentPage agents={agents} panes={[]} needs={[]} api={api} modelApi={modelApi} defaultsApi={{ get: async () => ({}) }} onStart={onStart} onOpenPane={() => undefined} />);
  });
  await act(async () => {});
  return onStart;
}
const mode = () => document.querySelector<HTMLElement>('[data-chip-id="na-mode"]');
const effort = () => document.querySelector<HTMLElement>('[data-chip-id="na-effort"]');
const click = async (el: Element | null | undefined) => {
  if (!el) throw new Error('element not found');
  await act(async () => (el as HTMLElement).click());
};
const option = (text: string) => [...document.querySelectorAll<HTMLElement>('[role=option]')].find((o) => o.textContent?.startsWith(text));
async function send() {
  const area = document.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, 'fix it');
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click(document.querySelector('button[aria-label="Start"]'));
}

describe('New agent page: permission and effort chips', () => {
  it('start on the agent\'s own values, in the composer\'s words', async () => {
    await mount();
    expect(mode()?.textContent).toContain('Default');
    expect(effort()?.textContent).toContain('Medium');
    expect(mode()?.querySelector('button')?.getAttribute('title')).toContain('Asks before it changes anything');
  });

  it('each say what they are: a short caption, a name for screen readers, a tooltip', async () => {
    await mount();
    expect(mode()?.querySelector('.ck-pill-caption')?.textContent).toBe('Permissions');
    expect(effort()?.querySelector('.ck-pill-caption')?.textContent).toBe('Effort');
    expect(effort()?.querySelector('button')?.getAttribute('aria-label')).toBe('Effort for Alpha');
    expect(effort()?.querySelector('button')?.getAttribute('title')).toContain('Effort: Medium');
  });

  it('show only what the chosen agent offers: Beta has effort but no permissions', async () => {
    await mount([agent('beta', 'Beta')]);
    expect(mode()).toBeNull();
    expect(effort()).not.toBeNull();
  });

  it('with nothing picked, Start carries neither', async () => {
    const onStart = await mount();
    await send();
    const req = onStart.mock.calls[0][0];
    expect('mode' in req || 'effort' in req).toBe(false);
  });

  it('Start carries what was picked, as the agent\'s own ids', async () => {
    const onStart = await mount();
    await click(mode()?.querySelector('button'));
    await click(option('Plan'));
    await click(effort()?.querySelector('button'));
    await click(option('High'));
    await send();
    expect(onStart.mock.calls[0][0]).toMatchObject({ mode: 'plan', effort: 'high' });
  });

  it('a "never ask" mode is drawn as a risk, and picking the agent\'s own value back sends nothing', async () => {
    const onStart = await mount();
    await click(mode()?.querySelector('button'));
    await click(option('Bypass permissions'));
    expect(mode()?.getAttribute('data-tone')).toBe('risk');
    await click(mode()?.querySelector('button'));
    await click(option('Default'));
    expect(mode()?.getAttribute('data-tone')).toBeNull();
    await send();
    expect('mode' in onStart.mock.calls[0][0]).toBe(false);
  });
});

describe('Start applies the picks to the new chat', () => {
  const req = (extra: Partial<StartRequest>): StartRequest => ({ agentId: 'alpha', folder: '/work/app', isolated: false, runAs: 'chat', prompt: 'go', ...extra });
  const deps = (over: Partial<StartDeps> = {}): StartDeps => ({ newAgent: vi.fn(), startChat: vi.fn(async () => 'p1'), select: vi.fn(), send: vi.fn(async () => undefined), notify: vi.fn(), ...over });

  it('sets the mode, then the effort, before the first message, and says when one was not set', async () => {
    const calls: string[] = [];
    const d = deps({ setChatSetting: vi.fn(async (_p, cat, value) => (calls.push(`${cat}=${value}`), cat === 'mode' ? null : 'not set')), send: vi.fn(async () => (calls.push('send'), undefined)) });
    await runStart(req({ mode: 'plan', effort: 'high' }), d);
    expect(calls).toEqual(['mode=plan', 'thought_level=high', 'send']);
    expect(d.notify).toHaveBeenCalledWith('not set');
  });

  it('a start with neither never touches the settings', async () => {
    const d = deps({ setChatSetting: vi.fn(async () => null) });
    await runStart(req({}), d);
    expect(d.setChatSetting).not.toHaveBeenCalled();
  });

  it('setChatSettingOn picks the chip by kind and refuses a value the chat does not list', async () => {
    const state = { configOptions: [{ ...MODE }, { ...EFFORT }] } as never;
    const setConfig = vi.fn(async () => state);
    const a = { state: async () => state, setConfig } as never;
    expect(await setChatSettingOn('p', 'thought_level', 'high', a, async () => undefined)).toBeNull();
    expect(setConfig).toHaveBeenCalledWith('p', 'effort', 'high');
    expect(await setChatSettingOn('p', 'mode', 'nope', a, async () => undefined)).toContain('was not set');
  });
});
