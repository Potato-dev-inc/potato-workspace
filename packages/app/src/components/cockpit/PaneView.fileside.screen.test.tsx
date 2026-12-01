// @vitest-environment jsdom
// A file from the right panel opens in the dock, right of the panel: changes first when there are any, Esc closes it,
// folding or filling the dock keeps edits, and an edited file that leaves the dock gets a tab.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CockpitApi } from '../../hooks/useCockpit';
import { PaneView, forgetRememberedTabs } from './PaneView';
import { openFileSide, resetFileTabs } from '../../lib/file-tabs';
import { openTasksPage, openTerminalView, resetTaskViews, setDockCollapsed, setTaskFull } from '../../lib/task-view';
import { resetFileDrafts, setDraft, getDraft } from '../../lib/file-drafts';
import { useEnglish } from '../../i18n/test-utils';

const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
  if (cmd === 'files_list') return { truncated: false, entries: args?.path === '' ? [{ name: 'notes.txt', path: 'notes.txt', isDir: false, size: 5 }] : [] };
  if (cmd === 'files_marks') return [];
  if (cmd === 'files_read') return { path: args?.path, name: String(args?.path), size: 5, kind: 'text', text: 'hello', dataUrl: null, version: 'v1' };
  if (cmd === 'files_diff') return args?.path === 'notes.txt' ? 'diff --git a/notes.txt b/notes.txt\n--- a/notes.txt\n+++ b/notes.txt\n@@ -0,0 +1 @@\n+hello' : '';
  if (cmd === 'session_chat_open') return { available: false, reason: 'No chat in this test', items: [] };
  if (cmd === 'checkpoints_list') return { state: 'ok', message: '', items: [] };
  return null;
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => (invoke as (...x: unknown[]) => unknown)(...(a as [string])) }));
vi.mock('../TerminalViewport', () => ({ TerminalViewport: () => <div data-testid="term" /> }));
vi.mock('../files/CodeEditor', () => ({ CodeEditor: ({ text }: { text: string }) => <pre data-testid="file-code">{text}</pre> }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Element.prototype.scrollIntoView = () => {};

const pane = { status: 'idle', info: { id: 'p', agent_type: 'claude', status: 'idle', pid: 1, created_at: 1, last_output_at: null, cwd: '/work/shop', cols: 80, rows: 24, title: 'p' } };
const cockpit = () =>
  ({
    registry: { paneList: [pane], panes: new Map([['p', pane]]), initialReady: true },
    names: new Map([['p', 'Claude']]),
    activities: {},
    previews: {},
    asked: { questions: [] },
    prompts: {},
    statusSince: new Map(),
    now: 12_000,
    selectedId: 'p',
    mode: 'orchestration',
    select: vi.fn(),
    notify: vi.fn(),
  }) as unknown as CockpitApi;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  useEnglish();
  window.localStorage.clear();
  window.localStorage.setItem('pm.sessionRail.open', '1');
  forgetRememberedTabs();
  resetFileTabs();
  resetFileDrafts();
  resetTaskViews();
  Object.defineProperty(window, 'innerWidth', { value: 1400, configurable: true });
  (window as unknown as { __TAURI_INTERNALS__: object }).__TAURI_INTERNALS__ = {};
  host = document.createElement('div');
  host.className = 'cockpit';
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  delete (window as unknown as { __TAURI_INTERNALS__?: object }).__TAURI_INTERNALS__;
});
const flush = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  });
const q = <T extends Element = HTMLElement>(s: string) => host.querySelector<T & HTMLElement>(s);
const open = async (path: string) => {
  await act(async () => openFileSide('p', path));
  await flush();
};

describe('a file in the dock', () => {
  it('a Files row opens it right of the panel, changes first; Esc closes it', async () => {
    await act(async () => root.render(<PaneView c={cockpit()} paneId="p" />));
    await flush();
    const row = q<HTMLButtonElement>('[data-path="notes.txt"]')!;
    await act(async () => row.click());
    await flush();
    expect(q('[data-testid="term"]')).not.toBeNull();
    expect(q('[data-testid="session-rail"] ~ [data-testid="task-column"] [data-slot="file"] [data-testid="file-diff"]')).not.toBeNull();
    expect(q('[data-testid="file-tabs"]')).toBeNull();
    await act(async () => {
      openTerminalView('p', { owner: 'p', pid: 0, startedAtMs: 1, name: 'dev', command: 'npm run dev' });
      openTasksPage('p');
    });
    expect([...host.querySelectorAll<HTMLElement>('.tk-pane')].map((e) => e.dataset.slot)).toEqual(['view', 'file', 'terminal']);
    await act(async () => void row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(q('[data-slot="file"]')).toBeNull();
    expect(q('[data-testid="term"]')).not.toBeNull();
  });

  it('a window with no room for the panel turns it into a tab', async () => {
    await act(async () => root.render(<PaneView c={cockpit()} paneId="p" />));
    await flush();
    await open('notes.txt');
    await act(async () => {
      Object.defineProperty(window, 'innerWidth', { value: 900, configurable: true });
      window.dispatchEvent(new Event('resize'));
    });
    await flush();
    expect(q('[data-slot="file"]')).toBeNull();
    expect(q('[data-testid="file-tabs"]')?.textContent).toContain('notes.txt');
  });

  it('shows an unchanged file itself, keeps unsaved edits in sight when replaced, and opens as a tab', async () => {
    await act(async () => root.render(<PaneView c={cockpit()} paneId="p" />));
    await flush();
    await open('same.txt');
    expect(q('[data-slot="file"] [data-testid="file-code"]')?.textContent).toBe('hello');
    setDraft('p', 'same.txt', { text: 'mine', baseText: 'hello', baseVersion: 'v1' });
    for (const step of [() => setDockCollapsed('p', true), () => setDockCollapsed('p', false), () => setTaskFull('p', true), () => setTaskFull('p', false)]) await act(async () => step());
    expect(getDraft('p', 'same.txt')?.text).toBe('mine');
    await open('notes.txt');
    expect(host.querySelectorAll('[data-slot="file"]')).toHaveLength(1);
    expect(q('[data-testid="file-tabs"]')?.textContent).toContain('same.txt');
    expect(getDraft('p', 'same.txt')?.text).toBe('mine');
    await act(async () => q<HTMLButtonElement>('[data-testid="file-side-tab"]')!.click());
    await flush();
    expect(q('[data-slot="file"]')).toBeNull();
    expect(q('[data-testid="term"]')).toBeNull();
    expect(q('[data-testid="file-tab"] .ck-file-name')?.textContent).toBe('notes.txt');
  });
});
