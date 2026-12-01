import { describe, expect, it } from 'vitest';
import type { TurnSummary } from '../../lib/cockpit-api';
import { acpResult, acpStatusWords } from './acp-pane';
import { railState } from './rail/RailTop';

const turn = (added: number, deleted: number): TurnSummary => ({ files: { count: 1, added, deleted, paths: ['a.txt'] } } as unknown as TurnSummary);

describe('the result strip files text', () => {
  it('counts lines for a real change', () => {
    expect(acpResult(turn(3, 1), null)?.files).toBe('1 file +3 −1');
  });
  it('says line endings only when no line changed (CRLF vs LF), never +N −N', () => {
    expect(acpResult(turn(0, 0), null)?.files).toBe('1 file · line endings only');
  });
});

describe('a stopped task', () => {
  it('says Stopped in the header and the side panel, never Done; a new turn says Working again', () => {
    expect(acpStatusWords('idle', true)).toBe('Stopped');
    expect(acpStatusWords('idle')).toBe('Done');
    expect(acpStatusWords('running', true)).toBe('Working');
    expect(railState('idle', false, true)).toBe('stopped');
    expect(railState('running', false, true)).toBe('working');
  });
});
