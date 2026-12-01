// @vitest-environment jsdom
import { lastTurnStart } from './history-model';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getState, resetGettingStarted } from '../../lib/getting-started';
import { restoreWithUndo } from './restore-flow';

// @vitest-environment jsdom
beforeEach(() => {
  localStorage.clear();
  resetGettingStarted();
});

describe('restoreWithUndo and the Getting started list', () => {
  it('a restored turn ticks "Undo a turn"', async () => {
    const api = { checkpointRestore: vi.fn(async () => ({ restored: ['a'], failed: [], safetyId: 's1' })) };
    await restoreWithUndo(api as never, 'p1', { id: 'c1', label: 'Before the cart fix' }, vi.fn());
    expect(getState().done).toContain('undo');
  });

  it('a restore that failed ticks nothing', async () => {
    const api = { checkpointRestore: vi.fn(async () => Promise.reject(new Error('no'))) };
    await restoreWithUndo(api as never, 'p1', { id: 'c1', label: 'x' }, vi.fn());
    expect(getState().done).not.toContain('undo');
  });
});

describe('restoreWithUndo with newer edits', () => {
  it('names the files, changes nothing, and forces only on the "Replace them" click', async () => {
    const api = {
      checkpointRestore: vi.fn(async (_p: string, _id: string, force?: boolean) => {
        if (!force) throw 'CHANGED_SINCE: Nothing was changed. Newer edits would be lost in: a.txt | b.txt';
        return { safetyId: '9', written: 2, removed: 0, failed: [] };
      }),
    };
    const notes: { text: string; run?: () => void; dismissLabel?: string }[] = [];
    const notify = (text: string, action?: { run: () => void; dismissLabel?: string }) => void notes.push({ text, run: action?.run, dismissLabel: action?.dismissLabel });
    expect(await restoreWithUndo(api, 'p1', { id: '1', label: 'Before turn 1' }, notify)).toBeNull();
    // A question waiting for an answer, not a failure notice.
    expect(notes[0].text).toBe('These files were edited after the agent finished: a.txt, b.txt. Replace them? Nothing changes until you choose.');
    // A question: it stays until answered.
    expect(notes[0].dismissLabel).toBe('Leave them');
    expect(api.checkpointRestore).toHaveBeenCalledTimes(1);
    notes[0].run!();
    await Promise.resolve();
    expect(api.checkpointRestore).toHaveBeenLastCalledWith('p1', '1', true);
  });
});

describe('lastTurnStart without a "before" of its own', () => {
  it('starts at the end of the turn before', () => {
    const items = [
      { id: '3', turn: 2, kind: 'after' },
      { id: '2', turn: 1, kind: 'after' },
      { id: '1', turn: 1, kind: 'before' },
    ];
    expect(lastTurnStart(items)?.id).toBe('2');
  });

  it('has none when an undo came after that end (the undone edit must not come back)', () => {
    const items = [
      { id: '5', turn: 2, kind: 'after' },
      { id: '4', turn: 1, kind: 'undo' },
      { id: '3', turn: 1, kind: 'after' },
      { id: '2', turn: 1, kind: 'before' },
    ];
    expect(lastTurnStart(items)).toBeUndefined();
  });
});
