// @vitest-environment jsdom
// R22-7: fast chat/page switches with no gap. The real hooks these switches mount, over the real guard, with a slow desktop.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { useProjectPath } from '../hooks/useProjectPath';
import { useComposerDraft } from './composerDraft';
import { useCrewMarks } from './crew-members';
import { useDeviceNames } from './deviceNames';
import { loadDesktopDeviceNames } from './deviceNames.desktop';
import { guardInvoke, MAX_INFLIGHT, resetIpcGuard } from './ipc-guard';

const desktop = vi.hoisted(() => ({ invoke: null as null | ((cmd: string, args?: unknown) => Promise<unknown>) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: unknown) => desktop.invoke!(cmd, args), isTauri: () => true }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
vi.mock('./settings', () => ({ loadSettings: async () => ({ project_path: 'D:/p' }), patchSettings: async () => ({}) }));
vi.mock('./settings-sync', () => ({ subscribeSettingsRefresh: () => () => {} }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  vi.useRealTimers();
  resetIpcGuard();
});

function Chat({ pane }: { pane: string }) {
  useCrewMarks();
  useDeviceNames(loadDesktopDeviceNames);
  useComposerDraft(pane);
  return null;
}
function SettingsPage() {
  useProjectPath();
  return null;
}

it('keeps 180 switches with no gap under 30 waiting calls', async () => {
  vi.useFakeTimers();
  (window as unknown as { __TAURI_INTERNALS__: object }).__TAURI_INTERNALS__ = {};
  let pending = 0;
  let peak = 0;
  const sent: Record<string, number> = {};
  // Answers come 12 switches later, as in the live run (6 of each per-chat call waiting, a chat every other switch).
  const call = guardInvoke((cmd) => {
    sent[cmd] = (sent[cmd] ?? 0) + 1;
    peak = Math.max(peak, ++pending);
    return new Promise((r) => setTimeout(() => (pending--, r(cmd === 'get_project_path_cmd' ? 'D:/p' : null)), 48));
  });
  desktop.invoke = call;
  const root = createRoot(document.createElement('div'));
  const all: Promise<unknown>[] = [];
  for (let i = 0; i < 180; i++) {
    // The rest of each page's reads: enough to keep the read queue full, as it was live.
    for (let n = 0; n < 3; n++) all.push(call('pane_run_info', { paneId: `${i}-${n}` }));
    const k = i % 6;
    await act(async () => {
      root.render(k === 3 ? <SettingsPage key={i} /> : k % 2 ? <span key={i} /> : <Chat key={i} pane={`p${(i >> 1) % 3}`} />);
      await vi.advanceTimersByTimeAsync(4);
    });
  }
  await act(async () => {
    await vi.runAllTimersAsync();
  });
  await Promise.all(all);
  act(() => root.unmount());
  console.log(`peak ${peak} (reads capped at ${MAX_INFLIGHT})`, JSON.stringify(sent));
  expect(peak).toBeLessThan(30);
  // Each caller on its own: one of them re-asking again would still fit under 30.
  expect(sent.crew_marks_sync).toBe(1);
  expect(sent.set_project_path).toBeUndefined();
  expect(sent.point_take_draft).toBeLessThan(10);
  expect(sent.device_names).toBeLessThan(30);
});
