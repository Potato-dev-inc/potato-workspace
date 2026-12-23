// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { checkpointTitle, lastTurnStart, undoTarget } from './history-model';

describe('checkpointTitle', () => {
  it('names who asked instead of "a prompt"', () => {
    const row = { kind: 'answer', turn: 3, label: 'Before answering a prompt (turn 3)' };
    expect(checkpointTitle(row, 'Claude')).toBe("Before Claude's question (turn 3)");
    expect(checkpointTitle(row)).toBe("Before the agent's question (turn 3)");
  });

  it('keeps the backend label for every other kind', () => {
    expect(checkpointTitle({ kind: 'before', turn: 3, label: 'Before turn 3' }, 'Claude')).toBe('Before turn 3');
    expect(checkpointTitle({ label: '' })).toBe('Checkpoint');
  });
});

describe('lastTurnStart', () => {
  it('finds the start of the newest turn', () => {
    const items = [
      { id: 'a', turn: 3, kind: 'answer' },
      { id: 'b', turn: 3, kind: 'before' },
      { id: 'c', turn: 2, kind: 'after' },
    ];
    expect(lastTurnStart(items)?.id).toBe('b');
  });
});

describe('undoTarget', () => {
  const at = (turn: number, kind: string) => ({ id: `${kind}${turn}`, turn, kind, atMs: turn });
  const changed = { turn: 2, files: [{} as never] };
  const nothing = { turn: 2, files: [] };

  it('offers nothing after a turn that changed no file, with or without its own "before"', () => {
    expect(undoTarget([at(2, 'after'), at(1, 'after'), at(1, 'before')], nothing)).toBeUndefined();
    expect(undoTarget([at(2, 'after'), at(2, 'before'), at(1, 'after')], nothing)).toBeUndefined();
    expect(undoTarget([at(2, 'after'), at(2, 'before')], changed)?.id).toBe('before2');
  });

  it('an older empty review says nothing about a newer turn, and an unknown one changes nothing', () => {
    const items = [at(3, 'before'), at(2, 'after')];
    expect(undoTarget(items, nothing)?.id).toBe('before3');
    expect(undoTarget(items, null)?.id).toBe('before3');
  });
});
