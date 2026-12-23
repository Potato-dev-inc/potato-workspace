// @vitest-environment jsdom
// The New agent page's permission and effort chips: an answer without them (the agent was not ready) is not kept as final.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearModelOptionsCache, optionsFromWire, readCachedOptions, tauriModelOptionsApi, useModelOptions, type ModelListState, type ModelOptionsApi } from './modelOptions';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sel = (id: string, category: string) => ({ id, category, type: 'select', currentValue: 'a', options: [{ value: 'a', name: 'A' }, { value: 'b', name: 'B' }] });
const empty = optionsFromWire({ terminal: false, models: [], live: { options: sel('model', 'model').options } });
const full = optionsFromWire({ terminal: false, models: [], live: { options: sel('model', 'model').options }, settings: [sel('mode', 'mode'), sel('effort', 'thought_level')] });

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  clearModelOptionsCache();
});
afterEach(() => vi.useRealTimers());

describe('the model, permission and effort list', () => {
  it('asks once more when the first answer has no mode or effort, and shows the chips without a reload', async () => {
    const answers = [empty, full];
    const get = vi.fn(async () => answers.shift() ?? full);
    const api: ModelOptionsApi = { get };
    const seen: { state: ModelListState } = { state: { status: 'loading' } };
    const opts = () => (seen.state.status === 'ready' ? seen.state.options.settings : undefined);
    function Probe() {
      seen.state = useModelOptions('agy', api, false);
      return null;
    }
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(<Probe />));
    expect(opts()?.mode).toBeNull();
    await act(async () => void (await vi.advanceTimersByTimeAsync(6_500)));
    expect(get).toHaveBeenCalledTimes(2);
    expect(opts()?.mode?.choices.length).toBe(2);
    expect(opts()?.effort?.choices.length).toBe(2);
    await act(async () => root.unmount());
  });

  it('keeps the settings in the saved copy shown while the next answer loads, and does not keep an answer without them', async () => {
    invoke.mockResolvedValueOnce({ terminal: false, models: [], live: { options: sel('model', 'model').options }, settings: [sel('mode', 'mode')] });
    await tauriModelOptionsApi.get('agy');
    expect(readCachedOptions('agy')?.settings?.mode?.choices.length).toBe(2);
    clearModelOptionsCache();
    invoke.mockResolvedValue({ terminal: false, models: [] });
    await tauriModelOptionsApi.get('beta');
    await tauriModelOptionsApi.get('beta');
    expect(invoke).toHaveBeenCalledTimes(3);
  });
});
