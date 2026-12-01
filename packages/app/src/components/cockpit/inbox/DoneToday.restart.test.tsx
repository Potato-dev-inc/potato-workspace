// @vitest-environment jsdom
// After a restart a finished chat that was closed stays in "Done today"; the Review Desk's backend reasons are translated.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { setLanguagePref } from '../../../i18n';
import { backendText } from '../../../lib/backendWords';
import { cockpitApi, type TurnSummary } from '../../../lib/cockpit-api';
import { tauriClosedChatsApi } from '../../../lib/closedChats';
import type { ReviewItem } from '../../../lib/review-desk';
import { reviewItemName } from '../review/ReviewRow';
import { DoneToday } from './DoneToday';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('keeps a closed chat of today with its title after a restart', async () => {
  const now = new Date(2026, 11, 1, 12).getTime();
  const chat = (id: string, updated_ms: number) => ({ id, agent: 'opencode', label: 'OpenCode', cwd: 'D:/p', updated_ms, title: `title ${id}` });
  vi.spyOn(tauriClosedChatsApi, 'list').mockResolvedValue([chat('today', now - 1000), chat('old', now - 48 * 3_600_000)]);
  const read = vi.spyOn(cockpitApi, 'turnSummaries').mockResolvedValue([
    { paneId: 'today', agent: 'OpenCode', turn: 1, endedAtMs: now - 1000, sentence: '', end: { kind: 'idle' } } as TurnSummary,
  ]);
  const host = document.createElement('div');
  const root = createRoot(host);
  await act(async () => {
    root.render(<DoneToday summaries={new Map()} names={new Map()} now={now} onOpen={() => {}} />);
  });
  await act(async () => {});
  expect(read.mock.calls).toEqual([['today']]);
  expect(host.querySelector('[data-done-row="today"]')?.textContent).toContain('title today');
  act(() => root.unmount());
});

it('says why Throw away is off in zh-TW', () => {
  setLanguagePref('zh-TW', false);
  expect(backendText('Another agent changed this folder since this work started. Use History to undo.')).toBe('這項工作開始後，有另一個 AI 助理改過這個資料夾。請到「歷史」復原。');
  expect(backendText("The agent's pane is closed.")).not.toContain('pane');
  setLanguagePref('en', false);
});

it('names a Review Desk row of folder work by its open chat, else by the item title', () => {
  const item = { source: 'folder', paneId: 'p1', title: 'Fix it' } as ReviewItem;
  const say = (k: string) => k;
  expect(reviewItemName(say, item, () => 'My chat')).toBe('My chat');
  expect(reviewItemName(say, item, () => undefined)).toBe('Fix it');
  expect(reviewItemName(say, { ...item, source: 'night' } as ReviewItem, () => 'My chat')).toBe('Fix it');
});
