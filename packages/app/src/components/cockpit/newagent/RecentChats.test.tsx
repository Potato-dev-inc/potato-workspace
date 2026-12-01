// @vitest-environment jsdom
// "Recent in <project>": the newest three chats of the picked folder, open and closed ones together; a click opens one.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClosedChat, ClosedChatsApi } from '../../../lib/closedChats';
import { RecentChats } from './RecentChats';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOUR = 3_600_000;
const closed = (id: string, cwd: string, hoursAgo: number, title: string | null = id): ClosedChat => ({ id, agent: 'claude', label: 'Claude', cwd, updated_ms: Date.now() - hoursAgo * HOUR, title });
const apiOf = (list: ClosedChat[], reopen = vi.fn(async (id: string) => `pane-of-${id}`)): ClosedChatsApi => ({ list: async () => list, reopen, remove: async () => undefined, removeAll: async () => 0, watch: async () => () => undefined });

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function mount(api: ClosedChatsApi, panes: Parameters<typeof RecentChats>[0]['panes'] = []) {
  const onOpenPane = vi.fn();
  const onError = vi.fn();
  await act(async () => root.render(<RecentChats project={{ path: 'D:\\work\\shop', name: 'shop' }} panes={panes} api={api} onOpenPane={onOpenPane} onError={onError} />));
  await act(async () => {});
  return { onOpenPane, onError };
}
const rows = () => [...host.querySelectorAll<HTMLButtonElement>('.ck-na-line')];

describe('Recent in <project>', () => {
  it('lists the newest three of this folder (copies count), open and closed, with their age', async () => {
    const api = apiOf([closed('old', 'D:/work/shop', 30), closed('elsewhere', 'D:/work/other', 0), closed('copy', 'D:/work/shop/.potato-workspace/worktrees/a', 2), closed('older', 'D:/work/shop', 50)]);
    const { onOpenPane } = await mount(api, [
      { id: 'p1', title: 'Open one', status: 'idle', cwd: 'd:\\Work\\Shop', activeMs: Date.now() - HOUR },
      { id: 'p2', title: 'Not a chat', status: 'idle', cwd: null, activeMs: Date.now() },
    ]);
    expect(host.textContent).toContain('Recent in shop');
    expect(rows().map((r) => r.querySelector('.ck-na-line-main')!.textContent)).toEqual(['Open one', 'copy', 'old']);
    expect(rows()[0].querySelector('.ck-na-line-side')!.textContent).toContain('1');
    await act(async () => rows()[0].click());
    expect(onOpenPane).toHaveBeenLastCalledWith('p1');
    await act(async () => rows()[1].click());
    expect(api.reopen).toHaveBeenCalledWith('copy');
    expect(onOpenPane).toHaveBeenLastCalledWith('pane-of-copy');
  });

  it('says there are none, but only after the closed chats were read', async () => {
    await mount({ ...apiOf([]), list: () => new Promise<ClosedChat[]>(() => undefined) });
    expect(host.textContent).toBe('');
    await act(async () => root.unmount());
    root = createRoot(host);
    await mount(apiOf([]));
    expect(host.textContent).toContain('No chats here yet');
  });

  it('a chat that cannot be reopened says why', async () => {
    const api = apiOf([closed('gone', 'D:/work/shop', 1)], vi.fn(async () => Promise.reject('The chat file is gone.')));
    const { onOpenPane, onError } = await mount(api);
    await act(async () => rows()[0].click());
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('The chat file is gone'));
    expect(onOpenPane).not.toHaveBeenCalled();
  });
});
