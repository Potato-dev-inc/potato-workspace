// @vitest-environment jsdom
// Settings > Agents > <agent> > Yolo mode: off by default, one confirm to turn on, none to turn off.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEnglish } from '../../../i18n/test-utils';
import { EMPTY_OVERVIEW } from '../../../lib/agentRules';
import { makeEnv } from '../test-utils';
import { YoloRow } from './YoloRow';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  useEnglish();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function show(yoloAgents: string[], confirm: boolean) {
  const api = { overview: async () => ({ ...EMPTY_OVERVIEW, yoloAgents }), setYoloAgent: vi.fn(async (_a: string, on: boolean) => on) };
  const env = makeEnv();
  env.confirm.mockResolvedValue(confirm);
  await act(async () => root.render(<YoloRow agentId="claude" label="Claude" env={env} api={api} />));
  const flip = () => act(async () => host.querySelector<HTMLElement>('[role="switch"]')!.click());
  const on = () => host.querySelector('[role="switch"]')!.getAttribute('aria-checked');
  return { api, env, flip, on };
}

describe('Yolo mode for an agent', () => {
  it('is off, says what it does, and turns on only after the person confirms', async () => {
    const { api, env, flip, on } = await show([], true);
    expect(on()).toBe('false');
    expect(host.textContent).toContain('Yolo mode for Claude');
    expect(host.textContent).toContain('changes or deletes files without asking you');
    expect(host.textContent).toContain('Also applies when another agent starts it');
    await flip();
    expect(env.confirm).toHaveBeenCalledTimes(1);
    expect(api.setYoloAgent).toHaveBeenCalledWith('claude', true);
    expect(on()).toBe('true');
    expect(env.patches).toEqual([]);
  });

  it('stays off when the person does not confirm', async () => {
    const { api, flip, on } = await show([], false);
    await flip();
    expect(api.setYoloAgent).not.toHaveBeenCalled();
    expect(on()).toBe('false');
  });

  it('turns off with no question', async () => {
    const { api, env, flip, on } = await show(['claude'], true);
    expect(on()).toBe('true');
    await flip();
    expect(env.confirm).not.toHaveBeenCalled();
    expect(api.setYoloAgent).toHaveBeenCalledWith('claude', false);
  });
});
