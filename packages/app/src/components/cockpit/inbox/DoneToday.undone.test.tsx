// @vitest-environment jsdom
// An undone turn: Done today and the Review header say so, and only for the turn that was really undone. A restore made elsewhere reads again.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useEnglish } from '../../../i18n/test-utils';
import type { CheckpointsApi, TurnSummary } from '../../../lib/cockpit-api';
import { resetReviewMarks } from '../../../lib/turn-review';
import { History } from '../History';
import { restoreWithUndo } from '../restore-flow';
import { UndoSheet } from '../UndoSheet';
import { TurnFiles } from '../turnfiles/TurnFiles';
import { DoneToday } from './DoneToday';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = new Date(2026, 11, 1, 12).getTime();
const ENDED = NOW - 60_000;
let review: unknown = null;
const heard: Array<(e: { payload: { paneId: string } }) => void> = [];
vi.mock('@tauri-apps/api/core', () => ({ invoke: async (cmd: string) => (cmd === 'checkpoint_turn_review' ? review : null) }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, cb: (e: { payload: { paneId: string } }) => void) => {
    if (name === 'checkpoints://restored') heard.push(cb);
    return () => {};
  },
}));

const undone = (undoneAtMs: number) => ({ turn: 1, beforeId: '1', afterId: '2', files: [], truncated: false, undoneAtMs });
const summaries = new Map([
  ['p1', { paneId: 'p1', agent: 'Claude', turn: 1, endedAtMs: ENDED, sentence: '', end: { kind: 'idle' }, files: { count: 1, added: 2, deleted: 0, paths: ['a.txt'] } } as unknown as TurnSummary],
]);

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  useEnglish();
  window.localStorage.clear();
  resetReviewMarks();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const show = async (node: React.ReactNode) => {
  await act(async () => root.render(node));
  await act(async () => {
    await new Promise((r) => setImmediate(r));
  });
};
const row = () => host.querySelector('[data-done-row="p1"]')!;
const inbox = <DoneToday summaries={summaries} names={new Map()} now={NOW} onOpen={() => {}} />;

it('Done today offers no Review for an undone turn', async () => {
  review = undone(ENDED + 1000);
  await show(inbox);
  expect(row().textContent).toContain('Undone');
  expect(row().textContent).not.toContain('Review');
  expect(row().textContent).not.toContain('1 file');
});

it('keeps Review when nothing is known, or the undo was before this turn ended', async () => {
  for (const answer of [null, undone(ENDED - 1000)]) {
    review = answer;
    resetReviewMarks();
    await show(inbox);
    expect(row().textContent).toContain('Review');
    expect(row().textContent).not.toContain('Undone');
  }
});

it('the Review header marks an undone turn', async () => {
  review = undone(ENDED + 1000);
  await show(<TurnFiles paneId="p1" status="idle" whenNone={<></>} />);
  expect(host.querySelector('[data-testid="turn-files-undone"]')?.textContent).toBe('Undone');
});

it('a restore made elsewhere makes History and Done today read again', async () => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  review = null;
  const api = { checkpointsList: vi.fn(async () => ({ state: 'ok', message: '', items: [] })) } as unknown as CheckpointsApi;
  await show(
    <>
      <History paneId="p1" status="idle" now={NOW} notify={() => {}} api={api} />
      {inbox}
    </>,
  );
  expect(api.checkpointsList).toHaveBeenCalledTimes(1);
  review = undone(ENDED + 1000);
  await act(async () => heard.forEach((cb) => cb({ payload: { paneId: 'p1' } })));
  await act(async () => {
    await new Promise((r) => setImmediate(r));
  });
  expect(heard).toHaveLength(1);
  expect(api.checkpointsList).toHaveBeenCalledTimes(2);
  expect(row().textContent).toContain('Undone');
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

const listing = { state: 'ok', message: '', items: [{ id: '1', turn: 1, kind: 'before', label: 'Before turn 1', note: '', atMs: ENDED - 5000, files: 1, added: 1, deleted: 0 }] };

it('History and "Undo last turn" offer nothing once the turn is undone', async () => {
  const api = { checkpointsList: vi.fn(async () => listing) } as unknown as CheckpointsApi;
  review = null;
  await show(<History paneId="p1" status="idle" now={NOW} notify={() => {}} api={api} />);
  expect(host.textContent).toContain('Undo last turn');
  review = undone(ENDED);
  await show(<History paneId="p2" status="idle" now={NOW} notify={() => {}} api={api} />);
  expect(host.textContent).not.toContain('Undo last turn');
  const notify = vi.fn();
  const close = vi.fn();
  await show(<UndoSheet paneId="p1" sharedWith={[]} notify={notify} onClose={close} api={api as never} />);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalled();
});

it('a restore that changed no file says so, with no Undo', async () => {
  const notify = vi.fn();
  const api = { checkpointRestore: vi.fn(async () => ({ safetyId: null, written: 0, removed: 0, failed: [], paths: [] })) };
  await restoreWithUndo(api, 'p1', { id: '1', label: 'Before turn 1' }, notify);
  expect(notify.mock.calls).toEqual([['Nothing to change: your files already match that point.']]);
});
