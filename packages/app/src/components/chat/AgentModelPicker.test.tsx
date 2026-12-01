// @vitest-environment jsdom
// The agent and model picker: what a pick reports, Ctrl+1..4 and Esc staying inside the card, and the other agents.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AcpChatState, AcpLaneView } from '../../lib/acpChat';
import type { Host } from '../../lib/host/host';
import { HostProvider } from '../../lib/host/context';
import { AcpConfigChips, type AcpConfigChipsProps } from './AcpConfigChips';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  host.className = 'cockpit';
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const select = (id: string, category: string, values: string[]) => ({ id, name: id, category, type: 'select', currentValue: values[0], options: values.map((v) => ({ value: v, name: v.toUpperCase() })) });
const STATE = { agent: 'alpha', label: 'Alpha', turnInFlight: false, closed: false, inTerminal: false, configOptions: [select('model', 'model', ['a', 'b', 'c', 'd', 'e']), select('effort', 'thought_level', ['low', 'high'])] } as unknown as AcpChatState;
const lane = (id: string, addon_installed = true) => ({ id, label: id.toUpperCase(), lane: 'acp', effective_lane: 'acp', disabled: false, disabled_note: null, addon_installed });
const VIEW = { labs_enabled: true, agents: [lane('alpha'), lane('beta'), lane('noaddon', false), lane('missing')] } as unknown as AcpLaneView;
// Another PC (not localHost): the agent list and the model lists come through its invoke.
const PC = {
  place: { kind: 'local' },
  live: true,
  caps: {},
  listen: async () => () => undefined,
  invoke: async (cmd: string) =>
    cmd === 'agents_list'
      ? { agents: ['alpha', 'beta', 'noaddon', 'missing'].map((id) => ({ id, installed: id !== 'missing' })), dispatchable_ids: [] }
      : { models: ['m1', 'm2'], default_model: null, terminal: true },
} as unknown as Host;

const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const q = (sel: string) => host.querySelector<HTMLElement>(sel)!;
const rows = () => [...host.querySelectorAll<HTMLElement>('[role="option"]')];
const agents = () => [...host.querySelectorAll<HTMLElement>('.amp-agent')].map((b) => b.dataset.agent);
const press = (el: Element, init: KeyboardEventInit) => {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  act(() => void el.dispatchEvent(event));
  return event;
};

async function open(props: Partial<AcpConfigChipsProps> = {}) {
  const setConfig = vi.fn(async () => STATE);
  const parentKeys = vi.fn();
  const api = { setConfig, laneGet: async () => VIEW };
  act(() =>
    root.render(
      <HostProvider host={PC}>
        <div onKeyDown={parentKeys}>
          <AcpConfigChips paneId="p" state={STATE} api={api} {...props} />
        </div>
      </HostProvider>,
    ),
  );
  act(() => q('.amp-pill').click());
  await flush();
  return { setConfig, parentKeys };
}

describe('AgentModelPicker', () => {
  it('reads "agent, model, effort" on the pill and lists only its own agent without onOtherProvider', async () => {
    await open();
    expect(q('.amp-pill').textContent).toBe('Alpha · A · LOW');
    expect(agents()).toEqual(['alpha']);
    expect(q('.amp-foot').textContent).toBe('Switching model here is instant.');
  });

  it('Ctrl+2 picks the second visible row through setConfig, and the pane behind does not hear the key', async () => {
    const { setConfig, parentKeys } = await open();
    const e = press(q('input.ck-pop-search'), { key: '2', ctrlKey: true });
    expect(e.defaultPrevented).toBe(true);
    expect(parentKeys).not.toHaveBeenCalled();
    expect(setConfig).toHaveBeenCalledWith('p', 'model', 'b');
    expect(q('.amp-pill').textContent).toContain('B');
    expect(host.querySelector('.amp')).toBeNull();
  });

  it('Esc closes the card, gives the pill the focus, and goes no further', async () => {
    const { parentKeys } = await open();
    press(q('input.ck-pop-search'), { key: 'Escape' });
    expect(host.querySelector('.amp')).toBeNull();
    expect(document.activeElement).toBe(q('.amp-pill'));
    expect(parentKeys).not.toHaveBeenCalled();
  });

  it('the effort radios change the effort through setConfig', async () => {
    const { setConfig } = await open();
    act(() => q('input[type="radio"][value="high"]').click());
    expect(setConfig).toHaveBeenCalledWith('p', 'effort', 'high');
    expect(q('.amp-pill').textContent).toContain('HIGH');
  });

  it('lists the other installed agents and reports a pick of theirs, without touching this chat', async () => {
    const onOtherProvider = vi.fn();
    const { setConfig } = await open({ onOtherProvider });
    expect(agents()).toEqual(['alpha', 'beta']);
    act(() => q('[data-agent="beta"]').click());
    await flush();
    expect(rows().map((r) => r.textContent)).toEqual(['Default', 'M1', 'M2']);
    expect(host.querySelector('input[type="radio"]')).toBeNull();
    expect(q('.amp-foot').textContent).toContain('Picking a model from BETA asks this agent for a summary, then opens a linked chat');
    act(() => rows()[2].click());
    expect(onOtherProvider).toHaveBeenCalledWith('beta', 'm2');
    expect(setConfig).not.toHaveBeenCalled();
  });

  it('otherOff turns their rows off and says why', async () => {
    const onOtherProvider = vi.fn();
    await open({ onOtherProvider, otherOff: 'Not now.' });
    act(() => q('[data-agent="beta"]').click());
    await flush();
    expect(q('.amp-foot').textContent).toBe('Not now.');
    expect(rows()[0].getAttribute('aria-disabled')).toBe('true');
    act(() => rows()[0].click());
    press(q('input.ck-pop-search'), { key: '1', ctrlKey: true });
    expect(onOtherProvider).not.toHaveBeenCalled();
  });
});
