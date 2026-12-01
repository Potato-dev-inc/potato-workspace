// A plain `ask_user` question of this chat's agent (Claude over ACP has no question tool of its own), drawn with the very
// same QuestionCard as an agent's `question` tool call. The card's answer text is mapped back to the Inbox answer
// (a choice's id, or the typed words), so the question resolves and leaves the dock.
import { useCallback } from 'react';
import { useT } from '../../i18n';
import type { Question, QuestionAnswer } from '../../lib/questions';
import '../../styles/chat-agent-cards.css';
import { ChatAnswerContext } from './chatAnswer';
import { QuestionCard } from './QuestionCard';
import { pickedOfAnswerText } from './questionCall';

/** A question an agent asked on its own: not a permission, budget, consent, limit, CI, issue or helper-login card. */
export const isPlainAsk = (q: Question): boolean => q.state === 'pending' && !q.kind && !q.consent && !q.limit;

export function AskUserCard({ q, onAnswer, onDismiss }: { q: Question; onAnswer: (a: QuestionAnswer) => void; onDismiss: () => void }) {
  const t = useT();
  const send = useCallback(
    async (text: string) => {
      const picked = pickedOfAnswerText(text) ?? text;
      const choice = q.choices.find((c) => c.label === picked);
      onAnswer(choice ? { choice_id: choice.id } : { text: picked });
      return null;
    },
    [q, onAnswer],
  );
  return (
    <div data-testid="ask-user-card" onKeyDown={(e) => e.key === 'Escape' && onDismiss()}>
      <ChatAnswerContext.Provider value={send}>
        <QuestionCard questions={[{ header: null, question: q.question, options: q.choices.map((c) => ({ label: c.label, description: null })), multiple: false }]} allowOther={q.allow_free_text} />
      </ChatAnswerContext.Provider>
      <button type="button" className="ck-btn ck-btn--plain ck-qcard-send" data-testid="ask-user-dismiss" onClick={onDismiss}>
        {t('inboxCards.dismiss')}
      </button>
    </div>
  );
}
