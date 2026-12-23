import { describe, expect, it } from 'vitest';
import { isListedAgentPane, promoteOrphanMinions } from './pane-helpers';

// Which chats the keys (next, previous, jump 1-9, next needing you, split) and Search treat as open agents.
describe('isListedAgentPane', () => {
  const none = new Set<string>();
  it('lists a normal chat', () => expect(isListedAgentPane({ id: 'a' }, none)).toBe(true));
  it('never lists a minion run, even a running one', () => expect(isListedAgentPane({ id: 'm', started_as: 'minion' }, new Set(['m']))).toBe(false));
  it('hides a standby chat nobody opened and lists one the person opened', () => {
    expect(isListedAgentPane({ id: 's', standby_seat: 'x' }, none)).toBe(false);
    expect(isListedAgentPane({ id: 's', standby_seat: 'x' }, new Set(['s']))).toBe(true);
  });
});

describe('promoteOrphanMinions', () => {
  const pane = (id: string, parent: string | null, started_as: string | null = 'minion') => ({ info: { id, parent_pane_id: parent, started_as }, status: 'running' });
  const marks = (list: ReturnType<typeof pane>[]) => promoteOrphanMinions(list).map((p) => `${p.info.id}:${p.info.started_as ?? '-'}`);

  it('keeps a minion under an agent that is listed', () => {
    expect(marks([pane('a', null, null), pane('m', 'a')])).toEqual(['a:-', 'm:minion']);
  });

  it('makes a minion with no agent here an ordinary chat (started by an app outside this one, or its agent closed)', () => {
    expect(marks([pane('m', null), pane('n', 'gone')])).toEqual(['m:-', 'n:-']);
  });

  it("a minion's own minion is not left under a row that does not exist", () => {
    expect(marks([pane('a', null, null), pane('m', 'a'), pane('mm', 'm')])).toEqual(['a:-', 'm:minion', 'mm:-']);
  });
});
