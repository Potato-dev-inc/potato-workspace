import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

describe('answering a consent card', () => {
  it('toasts "Denied" for a deny and "Answer sent" for anything else', () => {
    const src = readFileSync('src/hooks/useQuestions.ts', 'utf8');
    expect(src).toContain("answer.choice_id === 'deny' ? 'inboxCards.denied' : 'inboxCards.answerSent'");
  });
});
