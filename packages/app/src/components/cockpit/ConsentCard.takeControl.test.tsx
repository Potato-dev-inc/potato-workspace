// @vitest-environment jsdom
// "Allow ChatGPT to take control of this chat?": an outside app wants a chat the person started.
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useChinese, useEnglish, visibleEnglish } from '../../i18n/test-utils';
import { pickJumpOut, type JumpInput } from '../../lib/jump-out';
import type { Question } from '../../lib/questions';
import { ConsentCard } from './ConsentCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useEnglish();
});

const ask = (over: Partial<NonNullable<Question['consent']>> = {}, id = 'tc1'): Question => ({
  id,
  agent: 'ChatGPT',
  question: 'Allow ChatGPT to take control of this chat?',
  choices: [
    { id: 'allow_once', label: 'Allow once' },
    { id: 'always', label: 'Allow for this chat' },
    { id: 'deny', label: 'Deny' },
  ],
  allow_free_text: false,
  urgency: 'high',
  created_at_ms: 0,
  expires_at_ms: 600_000,
  state: 'pending',
  consent: { action: 'control_chat', requester: 'ChatGPT', target: 'Fix the login page', pane_id: 'p1', op: 'send', text: 'Please also add tests', folder: 'D:/work/site', ...over },
});

function render(q: Question, onAnswer = vi.fn(), style?: React.CSSProperties) {
  act(() => {
    root.render(
      <div style={style}>
        <ConsentCard q={q} paneName="OpenCode 3" now={90_000} onAnswer={onAnswer} />
      </div>,
    );
  });
  return onAnswer;
}
const buttons = () => [...host.querySelectorAll('button')].map((b) => b.textContent);

describe('the take-control card', () => {
  it('names the chat, the folder, the app (as reported), the request and the exact message', () => {
    render(ask());
    expect(host.querySelector('.ib-title')?.textContent).toBe('Allow ChatGPT to take control of this chat?');
    const text = host.textContent ?? '';
    expect(text).toContain('Chat: Fix the login page');
    expect(text).toContain('Folder: D:/work/site');
    expect(text).toContain('ChatGPT, name as reported by the program (not proof)');
    expect(text).toContain('send it a message');
    expect(host.querySelector('[data-testid="consent-message"]')?.textContent).toBe('Please also add tests');
  });

  it('says how long a long message is when only its start is shown', () => {
    render(ask({ text: 'Start of it', text_total: 200000 }));
    expect(host.querySelector('[data-testid="consent-message-more"]')?.textContent).toContain('200000 characters in total');
    render(ask());
    expect(host.querySelector('[data-testid="consent-message-more"]')).toBeNull();
  });

  it('has Deny, Allow once and Allow for this chat, and no button that allows for good', () => {
    render(ask());
    expect(buttons()).toEqual(['Deny', 'Allow once', 'Allow for this chat']);
    expect(host.querySelector('[data-choice="deny"]')?.className).toContain('ck-btn--primary');
  });

  it('answers with the buttons, and Escape is a no', () => {
    const answered = render(ask());
    act(() => host.querySelector<HTMLElement>('[data-choice="always"]')!.click());
    expect(answered).toHaveBeenLastCalledWith({ choice_id: 'always' });
    act(() => {
      host.querySelector('.ib-approval')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(answered).toHaveBeenLastCalledWith({ choice_id: 'deny' });
  });

  it('says what a stop, a close and a mode change are, and shows no message box without a message', () => {
    render(ask({ op: 'close', text: undefined }));
    expect(host.textContent).toContain('close it');
    expect(host.querySelector('[data-testid="consent-message"]')).toBeNull();
  });

  it('is in Traditional Chinese', () => {
    useChinese();
    render(ask());
    expect(host.querySelector('.ib-title')?.textContent).toBe('要允許ChatGPT接管這個對話嗎？');
    expect(buttons()).toEqual(['拒絕', '允許一次', '這個對話一律允許']);
    expect(host.textContent).toContain('不保證真實');
    expect(host.textContent).toContain('傳一則訊息給它');
    expect(visibleEnglish(host, ['ChatGPT', 'Needs', 'you', 'Claude', 'waiting', 'in', 'min', 'stops', 'Fix', 'the', 'login', 'page', 'Please', 'also', 'add', 'tests', 'D', 'work', 'site'])).toEqual([]);
  });

  it('keeps long words and a long message inside a 375 px card at 140% text (the rules that wrap and scroll)', () => {
    const long = 'x'.repeat(400) + ' ' + 'line\n'.repeat(60);
    render(ask({ text: long }), vi.fn(), { width: 375, fontSize: '140%' });
    expect(host.querySelector('[data-testid="consent-message"]')?.textContent).toBe(long);
    const css = readFileSync('src/styles/inbox-card.css', 'utf8');
    const rule = /\.cockpit \.ib-message \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rule).toContain('overflow-wrap: anywhere');
    expect(rule).toContain('max-height');
    expect(rule).toContain('overflow-y: auto');
    expect(rule).not.toMatch(/#[0-9a-f]{3,6}|rgb/i);
    // The buttons come after the message in the card, so a long message never pushes them out of reach.
    const card = host.querySelector('.ib-card')!;
    const order = [...card.children].map((el) => el.className);
    expect(order.findIndex((c) => c.includes('ib-actions'))).toBeGreaterThan(order.findIndex((c) => c.includes('ib-body')));
  });
});

describe('where the card shows', () => {
  const base = (q: Question, shown: string[]): JumpInput => {
    const needs = [{ id: `consent:${q.id}`, kind: 'consent' as const, paneId: shown.length ? 'p1' : undefined, since: 100 }];
    return {
      needs, questions: [q], far: [], panes: [{ info: { id: 'p1' }, status: 'idle' }], promptIds: {}, view: 'pane', mode: 'orchestration', enabled: true, shown, farOpen: null,
      hidden: new Set(), isSnoozed: () => false, firstSeen: new Map(needs.map((n) => [n.id, 0])), now: 100_000,
    };
  };

  it('pops up over the work area, but not over the open chat that shows the card itself', () => {
    const q = ask();
    expect(pickJumpOut(base(q, [])).entry?.question?.id).toBe('tc1');
    expect(pickJumpOut(base(q, ['p1'])).entry).toBeNull();
  });

  it('two apps asking about two chats are two cards, each with its own app name', () => {
    const a = ask({ requester: 'ChatGPT', pane_id: 'p1' }, 'a');
    const b = ask({ requester: 'Codex', pane_id: 'p2' }, 'b');
    render(a);
    expect(host.textContent).toContain('ChatGPT, name as reported');
    render(b);
    expect(host.textContent).toContain('Codex, name as reported');
    expect(host.querySelector('.ib-title')?.textContent).toBe('Allow Codex to take control of this chat?');
  });
});

describe('plain wording and a compact layout', () => {
  it('says plainly what happens when nobody answers, and shows the connection label as reported', () => {
    render(ask({ requester: 'ChatGPT (connection 2)' }));
    expect(host.querySelector('[data-testid="consent-wait"]')?.textContent).toBe('It will be refused automatically in 9 min if you do not answer.');
    expect(host.querySelector('.ib-meta')?.textContent).toContain('ChatGPT (connection 2), name as reported');
  });
  it('has a Chinese expiry line', () => {
    useChinese();
    render(ask());
    expect(host.querySelector('[data-testid="consent-wait"]')?.textContent).toContain('自動拒絕');
  });
  it('keeps the title and answers outside a scrolling body, with compact narrow rules', () => {
    render(ask());
    const css = readFileSync('src/styles/inbox-card.css', 'utf8');
    expect(css).toMatch(/\[data-kind='consent'\] \.ib-body \{[^}]*max-height[^}]*overflow-y: auto/);
    expect(css).toMatch(/@container \(max-width: 420px\) \{\s*\.ib-card\[data-kind='consent'\] \{\s*padding: 8px/);
    expect(css).toMatch(/\[data-kind='consent'\] \.ib-meta \{[^}]*white-space: normal/);
    const kids = [...host.querySelector('.ib-card')!.children].map((el) => el.className);
    expect(kids.indexOf('ib-body')).toBeLessThan(kids.indexOf('ib-actions'));
    const chat = readFileSync('src/styles/cockpit-chat.css', 'utf8');
    expect(chat).toMatch(/\.ck-chat-dock \{[^}]*flex: 0 1 auto/);
  });
});

describe('the Yolo card', () => {
  const yolo = (): Question => ({ ...ask({ action: 'permission_mode', target: 'Yolo', op: 'yolo', text: 'Fix the login page (Claude)', risk: 'high' }, 'y1'), choices: [{ id: 'allow_once', label: 'Allow' }, { id: 'deny', label: 'Deny' }] });

  it('names who asks (as reported), the chat and agent, and what Yolo means, with no always', () => {
    const onAnswer = render(yolo());
    expect(host.querySelector('.ib-title')?.textContent).toBe('ChatGPT wants to turn on Yolo in the chat "Fix the login page (Claude)"');
    expect(host.textContent).toContain('name as reported by the program (not proof)');
    expect(host.textContent).toContain('changes or deletes files without asking you');
    expect(host.textContent).toContain('this chat only');
    expect(buttons()).toEqual(['Deny', 'Allow']);
    act(() => host.querySelector<HTMLButtonElement>('[data-choice="allow_once"]')!.click());
    expect(onAnswer).toHaveBeenCalledWith({ choice_id: 'allow_once' });
  });

  it('is in Chinese too', () => {
    useChinese();
    render(yolo());
    expect(host.textContent).toContain('只對這個對話有效');
  });
});
