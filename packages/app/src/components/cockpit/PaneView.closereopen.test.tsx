// @vitest-environment jsdom
// The "still running" question says what really happens to the chat: a saved chat can be opened again, a copy or an unsaved one is not promised.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CockpitApi } from '../../hooks/useCockpit';
import type { AcpChatState } from '../../lib/acpChat';
import { fakeAcpApi } from '../../lib/acpChatFake';
import { requestPaneAction } from '../../lib/pane-actions';
import { useEnglish } from '../../i18n/test-utils';
import { PaneView } from './PaneView';

const invoke = vi.fn(async (cmd: string) => (cmd === 'checkpoints_list' ? { state: 'ok', message: '', items: [] } : null));
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => (invoke as (...x: unknown[]) => unknown)(...(a as [string])) }));
vi.mock('../TerminalViewport', () => ({ TerminalViewport: () => <div data-testid="term" /> }));
vi.mock('../../lib/sessionChat', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/sessionChat')>()),
  openSessionChat: vi.fn(async () => ({ available: true, reason: null, source: 'acp', items: [] })),
  closeSessionChat: vi.fn(async () => undefined),
  onSessionChatItems: vi.fn(async () => () => undefined),
  onSessionChatStatus: vi.fn(async () => () => undefined),
  onSessionChatSource: vi.fn(async () => () => undefined),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
Element.prototype.scrollIntoView = () => {};

function cockpit(id: string) {
  const info = { id, agent_type: 'claude', status: 'running', pid: 0, created_at: 1, last_output_at: null, cwd: 'C:\\work\\shop', cols: 100, rows: 30, lane: 'acp' };
  const p = { status: 'running', info };
  return { registry: { paneList: [p], panes: new Map([[id, p]]), initialReady: true }, names: new Map([[id, 'Claude']]), activities: {}, previews: {}, asked: { questions: [], answerQuestion: vi.fn(), dismissQuestion: vi.fn() }, prompts: {}, statusSince: new Map(), now: 12_000, selectedId: id, mode: 'orchestration', select: vi.fn(), notify: vi.fn(), answer: vi.fn(), closePane: vi.fn() } as unknown as CockpitApi;
}
const state = (id: string, over: Partial<AcpChatState>): AcpChatState => ({ lane: 'acp', agent: 'claude', label: 'Claude', phase: 'running', status: 'running', turnInFlight: true, stopping: false, canSteer: false, turn: 1, title: null, usage: null, permissions: [], closed: false, conversation: id, inTerminal: null, ...over }) as AcpChatState;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  useEnglish();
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
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });

/** The words of the close question; the chat's state answers a little after the pane opens, as it does in the app. */
async function ask(id: string, over: Partial<AcpChatState> = {}) {
  const acp = { ...fakeAcpApi(), state: () => new Promise<AcpChatState>((r) => setTimeout(() => r(state(id, over)), 1)) };
  await act(async () => root.render(<PaneView c={cockpit(id)} paneId={id} acp={acp} />));
  await flush();
  await act(async () => requestPaneAction(id, 'close'));
  await flush();
  return document.querySelector('[aria-labelledby="ck-close-t"] .ck-sub')?.textContent;
}

describe('closing a working chat', () => {
  it('says where to open a saved chat again', async () => {
    expect(await ask('p1')).toBe('It is still running. Claude stops. You can open this chat again from “Recent in shop” on New agent, or from Closed chats in the sidebar.');
  });
  it('names only Closed chats for a chat of another PC', async () => {
    expect(await ask('dev:n1:p2')).toBe('It is still running. Claude stops. You can open this chat again from Closed chats in the sidebar.');
  });
  it('promises nothing for a chat on a copy', async () => {
    expect(await ask('p3', { copy: { kind: 'git' } as AcpChatState['copy'] })).toBe('It is still running. Claude stops.');
  });
  it('keeps the old words for a chat that is not saved', async () => {
    expect(await ask('p4', { conversation: null })).toBe('It is still running. Claude stops, and its conversation ends.');
  });
});
