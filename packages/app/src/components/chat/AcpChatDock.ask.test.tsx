// @vitest-environment jsdom
// A plain ask_user question of this chat's agent is drawn in the dock as a question card and answered like the Inbox does.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CockpitApi } from '../../hooks/useCockpit';
import { fakeAcpApi } from '../../lib/acpChatFake';
import type { Question } from '../../lib/questions';
import { AcpChatDock } from './AcpChatDock';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ask = (over: Partial<Question> = {}): Question => ({
  id: 'a1',
  question: 'Which database?',
  choices: [
    { id: 'pg', label: 'Postgres' },
    { id: 'lite', label: 'SQLite' },
  ],
  allow_free_text: true,
  urgency: 'normal',
  created_at_ms: 1,
  expires_at_ms: 99,
  state: 'pending',
  pane_id: 'p1',
  ...over,
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  host.className = 'cockpit';
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function mount(questions: Question[]) {
  const answerQuestion = vi.fn(async () => undefined);
  const dismissQuestion = vi.fn(async () => undefined);
  const c = { now: 5, asked: { questions, answerQuestion, dismissQuestion } } as unknown as CockpitApi;
  const api = fakeAcpApi({ state: async () => null, watch: async () => () => undefined });
  const render = (qs: Question[]) => {
    (c.asked as { questions: Question[] }).questions = qs;
    return act(async () => root.render(<AcpChatDock c={c} paneId="p1" paneName="Claude" api={api} />));
  };
  await render(questions);
  return { answerQuestion, dismissQuestion, render };
}
const button = (text: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === text);

describe('AcpChatDock ask_user card', () => {
  it('a choice sends its id', async () => {
    const { answerQuestion } = await mount([ask()]);
    expect(host.querySelector('[data-testid="ask-user-card"]')?.textContent).toContain('Which database?');
    await act(async () => button('SQLite')!.click());
    expect(answerQuestion).toHaveBeenCalledWith('a1', { choice_id: 'lite' });
  });

  it('free text sends the words', async () => {
    const { answerQuestion } = await mount([ask()]);
    const input = host.querySelector<HTMLInputElement>('[data-testid="question-other"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, ' DuckDB ');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => button('Send answer')!.click());
    expect(answerQuestion).toHaveBeenCalledWith('a1', { text: 'DuckDB' });
  });

  it('no free text field when the agent did not allow it; Dismiss cancels', async () => {
    const { dismissQuestion } = await mount([ask({ allow_free_text: false })]);
    expect(host.querySelector('[data-testid="question-other"]')).toBeNull();
    await act(async () => button('Dismiss')!.click());
    expect(dismissQuestion).toHaveBeenCalledWith('a1');
  });

  it('a resolved question leaves the dock', async () => {
    const { render } = await mount([ask()]);
    await render([ask({ state: 'answered' })]);
    expect(host.querySelector('[data-testid="ask-user-card"]')).toBeNull();
  });

  it('other panes and other kinds draw no card', async () => {
    await mount([ask({ pane_id: 'p2' }), ask({ id: 'b', kind: 'budget' }), ask({ id: 'c', kind: 'acp_permission' })]);
    expect(host.querySelector('[data-testid="ask-user-card"]')).toBeNull();
  });
});
