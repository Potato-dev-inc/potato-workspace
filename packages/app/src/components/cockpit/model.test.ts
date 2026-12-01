import { beforeEach, describe, expect, it } from 'vitest';
import type { PaneData } from '../../hooks/usePaneRegistry';
import { formatElapsed, groupPanes, liveLine, matchesQuery, paneNames, receiptRows, turnStoppedNow, resetPaneOrdinals, spawnLogLine, spinnerStatus, stateText } from './model';

function pane(id: string, agent: string, status: string): PaneData {
  return {
    status,
    info: { id, agent_type: agent, status, pid: 1, created_at: 1, last_output_at: null, cwd: 'C:\\x', cols: 80, rows: 24 },
  } as unknown as PaneData;
}

describe('cockpit model', () => {
  it('groups by state', () => {
    const g = groupPanes([pane('a', 'claude', 'waiting_input'), pane('b', 'codex', 'error'), pane('c', 'x', 'running'), pane('d', 'y', 'idle')]);
    expect(g.needs.map((p) => p.info.id)).toEqual(['a', 'b']);
    expect(g.working.map((p) => p.info.id)).toEqual(['c']);
    expect(g.idle.map((p) => p.info.id)).toEqual(['d']);
  });
  it('puts a pane with an open agent question under Needs you', () => {
    const list = [pane('a', 'claude', 'running'), pane('b', 'codex', 'idle')];
    expect(groupPanes(list).needs).toEqual([]);
    const g = groupPanes(list, new Set(['a']));
    expect(g.needs.map((p) => p.info.id)).toEqual(['a']);
    expect(g.working).toEqual([]);
    expect(g.idle.map((p) => p.info.id)).toEqual(['b']);
  });
  it('formats elapsed', () => {
    expect(formatElapsed(4000)).toBe('4s');
    expect(formatElapsed(125_000)).toBe('2m');
    expect(formatElapsed(3_900_000)).toBe('1h 5m');
  });
  beforeEach(resetPaneOrdinals);
  it('keeps a chat number when an earlier same-agent chat closes', () => {
    const l = (ids: string[]) => ids.map((i) => pane(i, 'opencode', 'idle'));
    const first = paneNames(l(['a', 'b', 'c']), (id) => id);
    expect([first.get('a'), first.get('b'), first.get('c')]).toEqual(['opencode 1', 'opencode 2', 'opencode 3']);
    const after = paneNames(l(['a', 'c', 'd']), (id) => id);
    expect([after.get('a'), after.get('c'), after.get('d')]).toEqual(['opencode 1', 'opencode 3', 'opencode 4']);
  });
  it('numbers duplicate agents', () => {
    const names = paneNames(
      [pane('a', 'claude', 'idle'), pane('b', 'claude', 'idle'), pane('c', 'codex', 'idle')],
      (id) => id.toUpperCase(),
    );
    expect(names.get('a')).toBe('CLAUDE 1');
    expect(names.get('b')).toBe('CLAUDE 2');
    expect(names.get('c')).toBe('CODEX');
  });
  it('a standby seat own chat takes no number and gives none: the orchestrator stays "Claude" while its Claude standby works', () => {
    const seatChat = { ...pane('task', 'claude', 'running'), info: { ...pane('task', 'claude', 'running').info, standby_seat: 'sb-1' } };
    const names = paneNames([pane('orch', 'claude', 'idle'), seatChat, pane('c', 'codex', 'idle')], (id) => id.toUpperCase());
    expect(names.get('orch')).toBe('CLAUDE');
    expect(names.get('task')).toBe('CLAUDE');
    const two = paneNames([pane('a', 'opencode', 'idle'), pane('b', 'opencode', 'idle'), { ...seatChat, info: { ...seatChat.info, agent_type: 'opencode' } }], (id) => id);
    expect([two.get('a'), two.get('b'), two.get('task')]).toEqual(['opencode 1', 'opencode 2', 'opencode']);
  });
  it('maps unknown status to exited', () => {
    expect(spinnerStatus('running')).toBe('running');
    expect(spinnerStatus('weird')).toBe('exited');
  });
  it('matches words', () => {
    expect(matchesQuery('Switch to Claude', 'claude sw')).toBe(true);
    expect(matchesQuery('Interrupt', 'claude')).toBe(false);
  });
  it('names a pane state in plain words', () => {
    expect(stateText('running')).toBe('Working');
    expect(stateText('waiting_input')).toBe('Needs you');
    expect(stateText('idle')).toBe('Idle');
    expect(stateText('error')).toBe('Error');
    expect(stateText('exited')).toBe('Exited');
  });
  it('spawn log prefers backend message', () => {
    expect(spawnLogLine({ agent_id: 'a', pane_id: null, stage: 'claiming', warm: true, message: 'hi' })).toBe('hi');
    expect(spawnLogLine({ agent_id: 'a', pane_id: null, stage: 'ready', warm: false })).toBe('Ready');
  });
  it('spawn log uses plain words for all five stages, with and without an agent name', () => {
    const stage = (s: 'claiming' | 'spawning' | 'attached' | 'ready' | 'failed', warm = false) =>
      ({ agent_id: 'claude', pane_id: null, stage: s, warm }) as Parameters<typeof spawnLogLine>[0];
    expect(spawnLogLine(stage('claiming'), 'Claude')).toBe('Getting a ready agent');
    expect(spawnLogLine(stage('spawning'), 'Claude')).toBe('Starting Claude');
    expect(spawnLogLine(stage('spawning', true), 'Claude')).toBe('Starting Claude');
    expect(spawnLogLine(stage('spawning'))).toBe('Starting the agent');
    expect(spawnLogLine(stage('attached'))).toBe('Connected');
    expect(spawnLogLine(stage('ready'))).toBe('Ready');
    expect(spawnLogLine(stage('failed'))).toBe('Could not start');
    const all = [
      spawnLogLine(stage('claiming')),
      spawnLogLine(stage('spawning')),
      spawnLogLine(stage('spawning'), 'Codex'),
      spawnLogLine(stage('attached')),
      spawnLogLine(stage('ready')),
      spawnLogLine(stage('failed')),
    ];
    for (const line of all) {
      for (const jargon of ['warm', 'standby', 'PTY', 'process', 'attached']) {
        expect(line).not.toContain(jargon);
      }
    }
  });
  it('flattens receipts', () => {
    expect(receiptRows({ a: 1, b: { c: 'x' }, d: [1, 2] })).toEqual([
      { key: 'a', value: '1' },
      { key: 'b.c', value: 'x' },
      { key: 'd', value: '1, 2' },
    ]);
  });
});

describe('liveLine', () => {
  it('says what a chat does now', () => {
    expect(liveLine({ status: 'running', asking: true, editing: 2 })).toBe('Needs you');
    expect(liveLine({ status: 'running', editing: 1, doing: 'Edit a.ts' })).toBe('Working · editing 1 file');
    expect(liveLine({ status: 'running', doing: '  ' })).toBe('Working');
    expect(liveLine({ status: 'idle', doneAgoMs: 120_000 })).toBe('Done · 2 min ago');
    expect(liveLine({ status: 'idle' })).toBe('Idle');
    expect(liveLine({ status: 'error', asking: true, doneAgoMs: 1 })).toBe('Error');
    expect(liveLine({ status: 'away' })).toBe('Away');
    expect(liveLine({ status: 'idle', stopped: true })).toBe('Stopped');
    expect(liveLine({ status: 'running', stopped: true })).toBe('Working');
  });
});

describe('turnStoppedNow: the summary arrives after the status', () => {
  const summary = (kind: string) => ({ end: { kind } });
  it('a finished turn after a stopped one never reads Stopped while its summary is on the way', () => {
    const old = summary('stopped');
    expect(turnStoppedNow('idle', old)).toBe(true);
    expect(turnStoppedNow('running', old)).toBe(false);
    expect(turnStoppedNow('idle', old)).toBe(false);
    expect(turnStoppedNow('idle', summary('idle'))).toBe(false);
  });
  it('a stopped turn reads Stopped as soon as its summary lands, and after a reload', () => {
    const old = summary('idle');
    expect(turnStoppedNow('running', old)).toBe(false);
    expect(turnStoppedNow('idle', old)).toBe(false);
    expect(turnStoppedNow('idle', summary('stopped'))).toBe(true);
    // After a reload nothing was seen at work: the stored summary speaks.
    expect(turnStoppedNow('idle', summary('stopped'))).toBe(true);
  });
});
