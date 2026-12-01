// @vitest-environment jsdom
// Run 23: a message the project budget held back can be sent from its card (once), and the cards speak the person's language.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguagePref } from '../../i18n';
import type { OutboxMessage } from '../../lib/paneOutbox';
import { PendingMessages } from './PendingMessages';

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
  setLanguagePref('en', false);
});

const files = [{ name: 'a.txt', path: 'C:\\p\\a.txt', size: 1, kind: 'text' as const }];
const held: OutboxMessage = {
  id: 'm2', text: 'second one', createdAt: 2, state: 'failed', waitingFor: null, attachments: files,
  error: 'Project budget reached: 1 turns for today. New turns in this project wait until tomorrow, unless you raise the limit.',
};
const render = (message: OutboxMessage, props: Partial<Parameters<typeof PendingMessages>[0]> = {}) =>
  act(() => root.render(<PendingMessages messages={[message]} onCancel={async () => null} onHide={() => undefined} {...props} />));
const send = () => host.querySelector('[data-testid="chat-pending-try-again"]') as HTMLButtonElement;

describe('a message the project budget held back', () => {
  it('has Send, which sends it with its files and takes the card away', async () => {
    const onRetry = vi.fn(async () => null);
    const onHide = vi.fn();
    render(held, { onRetry, onHide });
    expect(send().textContent).toBe('Send');
    expect(host.textContent).toContain('Raise the limit, then press Send');
    await act(async () => send().click());
    expect(onRetry).toHaveBeenCalledWith('second one', files);
    expect(onHide).toHaveBeenCalledWith('m2');
  });

  it('says it is ready to send once the limit allows it, in both languages', () => {
    render(held, { onRetry: async () => null, budgetFree: true });
    expect(host.textContent).toContain('Ready to send. Press Send.');
    expect(host.textContent).not.toContain('Raise the limit');
    act(() => setLanguagePref('zh-TW', false));
    expect(host.textContent).toContain('已可傳送');
  });

  it('sends once however often Send is pressed while the answer is on its way', async () => {
    const onRetry = vi.fn(() => new Promise<string | null>(() => undefined));
    render(held, { onRetry });
    await act(async () => {
      send().click();
      send().click();
    });
    await act(async () => send().click());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('can be pressed again after a refusal', async () => {
    const onRetry = vi.fn(async () => 'Too many waiting messages.');
    render(held, { onRetry });
    await act(async () => send().click());
    expect(host.textContent).toContain('Too many waiting messages.');
    await act(async () => send().click());
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  it('is in Traditional Chinese, with its buttons', () => {
    setLanguagePref('zh-TW', false);
    render(held, { onRetry: async () => null });
    expect(send().textContent).toBe('傳送');
    expect(host.textContent).toContain('已達專案額度');
    expect(host.textContent).toContain('複製文字');
    expect(host.textContent).toContain('隱藏');
  });
});

describe('a message waiting for an agent that is waking up', () => {
  const waiting: OutboxMessage = { id: 'm3', text: 'hello', createdAt: 3, state: 'queued', waitingFor: 'The agent is waking up. Sends when it is ready.', error: null };
  it('says so, and offers no Send now (no turn runs)', () => {
    render(waiting, { onSendNow: () => undefined });
    expect(host.textContent).toContain('Waiting for the agent to wake up');
    expect(host.textContent).not.toContain('turn to end');
    expect(host.querySelector('[data-testid="chat-pending-send-now"]')).toBeNull();
  });
});
