// @vitest-environment jsdom
// Run 25: unsent messages held after a restart, messages sent into a turn, an unfinished turn's words, and drafts.
import { act, useState as useStateHere } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguagePref } from '../../i18n';
import { useRemoteDraft } from '../../hooks/useRemoteDraft';
import { continueText, lastRequestText } from '../../lib/acpChat';
import type { RemoteDraft } from '../../lib/chatMore';
import type { OutboxMessage } from '../../lib/paneOutbox';
import { groupTurns, type ChatItem } from '../../lib/sessionChat';
import type { ToolStep } from '../../lib/sessionChatModel';
import { activitySummary } from './chatActivity';
import { liveLine } from '../cockpit/model';
import { railState } from '../cockpit/rail/RailTop';
import { endingText } from './chatFormat';
import { setChatViewDefault } from './chatViewMode';
import { PendingMessages } from './PendingMessages';
import { SessionChatView } from './SessionChatView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  setChatViewDefault('normal');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setLanguagePref('en', false);
});

const byId = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe('a message held since the app closed', () => {
  const held: OutboxMessage = { id: 'a', text: 'buy tea', createdAt: 1, state: 'failed', waitingFor: null, error: 'Not sent: the app closed first.' };

  it('says it was not sent, and goes only when the person presses Send', async () => {
    const onRetry = vi.fn(async (): Promise<string | null> => null);
    const onHide = vi.fn();
    act(() => root.render(<PendingMessages messages={[held]} onCancel={vi.fn()} onHide={onHide} onRetry={onRetry} />));
    expect(byId('chat-pending-error')!.textContent).toContain('Not sent');
    expect(onRetry).not.toHaveBeenCalled();
    await act(async () => byId('chat-pending-try-again')!.click());
    expect(onRetry).toHaveBeenCalledWith('buy tea', undefined);
    expect(onHide).toHaveBeenCalledWith('a');
  });

  it('is discarded on the PC too', async () => {
    const onCancel = vi.fn(async (): Promise<string | null> => null);
    act(() => root.render(<PendingMessages messages={[held]} onCancel={onCancel} onHide={vi.fn()} />));
    expect(byId('chat-pending-hide')!.textContent).toBe('Discard');
    await act(async () => byId('chat-pending-hide')!.click());
    expect(onCancel).toHaveBeenCalledWith('a');
  });
});

describe('a message sent while the agent was answering', () => {
  const started: ChatItem[] = [
    { kind: 'user', id: 'u1', at: '2026-01-01T00:00:00Z', text: 'long story' },
    { kind: 'toolCall', id: 't', at: '2026-01-01T00:00:01Z', callId: 'c', name: 'Read', summary: 'a.txt' },
    { kind: 'user', id: 'u1.s1', at: '2026-01-01T00:00:02Z', text: 'then say pear' },
  ];
  const ended = (outcome: 'completed' | 'interrupted'): ChatItem[] => [...started, { kind: 'turnEnd', id: 'end:1', at: null, outcome, durationMs: 1 }];
  const show = (items: ChatItem[]) => {
    act(() => root.render(<SessionChatView state="ready" reason={null} model={null} cliVersion={null} source="acp" turns={groupTurns(items).turns} />));
  };

  it('reads as queued while the turn runs', () => {
    show(started);
    expect(byId('chat-mid-queued')!.textContent).toContain('Queued');
  });

  it('after a stop says it is not known whether it was read, offers Copy only, and the earlier part stops counting time', () => {
    show(ended('interrupted'));
    expect(byId('chat-mid-queued')).toBeNull();
    expect(byId('activity-elapsed')).toBeNull();
    expect(byId('chat-mid-lost')!.textContent).toContain('may have read it');
    expect(byId('chat-mid-resend')).toBeNull();
    expect(byId('chat-mid-lost')!.querySelectorAll('button')).toHaveLength(1);
    expect(byId('chat-mid-copy')).not.toBeNull();
  });

  it('says the same after a refusal ended the turn', () => {
    show([...started, { kind: 'notice', id: 'ending', at: null, noticeKind: 'ending:said_no', text: 'You said no, so the agent stopped', url: null }, { kind: 'turnEnd', id: 'end:1', at: null, outcome: 'interrupted', durationMs: 1 }]);
    expect(byId('chat-mid-lost')).not.toBeNull();
    expect(byId('chat-mid-resend')).toBeNull();
  });

  it('shows the same note whatever the agent error was', () => {
    const note = (items: ChatItem[]) => {
      show(items);
      return byId('chat-mid-lost')!.textContent;
    };
    const stop = note(ended('interrupted'));
    const failed = note([...started, { kind: 'notice', id: 'e', at: null, noticeKind: 'error', text: 'Service problem', url: null }, { kind: 'turnEnd', id: 'end:1', at: null, outcome: 'failed', durationMs: 1 }]);
    expect(failed).toBe(stop);
  });

  describe('after the app was killed', () => {
    const killed: ChatItem[] = [
      ...started,
      { kind: 'user', id: 'u1.s2', at: '2026-01-01T00:00:03Z', text: 'and then fig' },
      { kind: 'turnEnd', id: 'end:1', at: null, outcome: 'interrupted', durationMs: null },
      { kind: 'notice', id: 'n:interrupted:1', at: null, noticeKind: 'interrupted', text: 'x', url: null },
    ];
    const open = (items: ChatItem[]) =>
      act(() => root.render(<SessionChatView state="ready" reason={null} model={null} cliVersion={null} source="acp" turns={groupTurns(items).turns} />));
    const all = (id: string) => [...host.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];

    it('says the same unsure note for each message, offers Copy only, and never claims it was or was not read', () => {
      open(killed);
      expect(all('chat-mid-lost')).toHaveLength(2);
      expect(all('chat-mid-lost')[0]!.textContent).toContain('may have read it');
      expect(host.textContent).not.toContain('Not read');
      expect(byId('chat-mid-queued')).toBeNull();
      expect(all('chat-mid-resend')).toHaveLength(0);
      expect(all('chat-mid-copy')).toHaveLength(2);
    });

    it('is in Chinese in Chinese', () => {
      setLanguagePref('zh-TW', false);
      open(killed);
      expect(all('chat-mid-lost')[0]!.textContent).toContain('可能已經讀到');
      expect(all('chat-mid-resend')).toHaveLength(0);
    });

    it('Continue repeats only the request, so it cannot send the lost messages too', () => {
      expect(lastRequestText(groupTurns(killed).turns)).toBe('long story');
    });
  });

  it('has no label after a finished turn', () => {
    show(ended('completed'));
    expect(byId('chat-mid-queued')).toBeNull();
    expect(byId('chat-mid-lost')).toBeNull();
  });
});

describe('Retry after the app closed', () => {
  it('sends the request that was running, not the remark sent into it', () => {
    const turns = groupTurns([
      { kind: 'user', id: 'u1', at: null, text: 'write a long story' },
      { kind: 'user', id: 'u1.s1', at: null, text: 'reply with lime' },
      { kind: 'turnEnd', id: 'end:1', at: null, outcome: 'failed', durationMs: 1 },
    ]).turns;
    expect(lastRequestText(turns)).toBe('write a long story');
    expect(lastRequestText(groupTurns([{ kind: 'user', id: 'u2', at: null, text: 'newer' }]).turns)).toBe('newer');
  });
});

describe('a call the person refused', () => {
  const call: ChatItem = { kind: 'toolCall', id: 'c1', at: '2026-01-01T00:00:01Z', callId: 'k', name: 'Edit', summary: 'a.txt', writes: true, paths: ['a.txt'] };
  const items: ChatItem[] = [
    { kind: 'user', id: 'u1', at: null, text: 'change a' },
    call,
    { kind: 'toolResult', id: 'r1', at: '2026-01-01T00:00:02Z', callId: 'k', ok: false, output: 'rejected' },
    { kind: 'notice', id: 'e', at: null, noticeKind: 'ending:said_no', text: 'You said no, so the agent stopped', url: null },
    { kind: 'turnEnd', id: 'end:1', at: null, outcome: 'interrupted', durationMs: 1 },
  ];
  it('is not counted as a failure', () => {
    const steps = groupTurns(items).turns[0]!.steps.filter((s) => s.kind === 'tool') as ToolStep[];
    expect(steps[0]!.refused).toBe(true);
    expect(activitySummary(steps)).toBe('Not changed: you said no');
    expect(activitySummary(steps)).not.toContain('failed');
  });
  it('keeps a real failure a failure', () => {
    const real = groupTurns(items.map((i) => (i.kind === 'notice' ? { ...i, noticeKind: 'ending:failed' } : i))).turns[0]!.steps.filter((s) => s.kind === 'tool') as ToolStep[];
    expect(activitySummary(real)).toContain('failed');
  });
});

describe('words of an unfinished turn', () => {
  it('never reads Done', () => {
    expect(liveLine({ status: 'idle', chat: true, lastTurn: 'failed', doneAgoMs: 5 })).toBe('Not finished');
    expect(liveLine({ status: 'idle', chat: true, lastTurn: 'interrupted' })).toBe('Stopped');
    expect(liveLine({ status: 'idle', chat: true, lastTurn: 'completed' })).toBe('Done');
    expect(railState('idle', false, false, true)).toBe('unfinished');
  });

  it('is Chinese in Chinese', () => {
    setLanguagePref('zh-TW', false);
    expect(endingText("OpenCode's own service had a problem, so the answer did not finish. Try again.")).toBe('OpenCode 自己的服務出了問題，所以回答沒有完成。請再試一次。');
    expect(endingText('Something went wrong: disk full')).toBe('發生問題：disk full');
    expect(continueText()).toBe('請從中斷的地方繼續。');
  });

  it('Continue repeats the interrupted request and stays under the message limit', () => {
    expect(continueText('write about the ocean')).toContain('write about the ocean');
    expect(continueText('x'.repeat(9000)).length).toBeLessThanOrEqual(8000);
  });
});

describe('a draft after a forced kill', () => {
  function Box({ remote, saved, seen }: { remote: RemoteDraft; saved: string; seen: (text: string) => void }) {
    const [text, setText] = useStateHere(saved);
    useRemoteDraft(remote, text, setText);
    seen(text);
    return null;
  }
  const opened = async (saved: string, kept: string) => {
    let last = '';
    await act(async () => root.render(<Box key={saved + kept} remote={{ read: async () => kept, write: () => undefined }} saved={saved} seen={(t) => (last = t)} />));
    return last;
  };

  it("takes the PC's copy into an empty or stale box, and leaves other words alone", async () => {
    expect(await opened('', 'remember to buy tea')).toBe('remember to buy tea');
    expect(await opened('remember', 'remember to buy tea')).toBe('remember to buy tea');
    expect(await opened('something else', 'remember to buy tea')).toBe('something else');
  });
});
