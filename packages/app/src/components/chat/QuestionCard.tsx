// The agent asked the person a multiple-choice question (a `question` tool call). Options are buttons, and every question
// also takes the person's own words ("Other"); the choice goes back to the agent as a message of this chat. Used by
// ToolRow, so the desktop chat and the phone draw the same card.
import { useState } from 'react';
import { useT } from '../../i18n';
import '../../styles/chat-agent-cards.css';
import { useChatAnswer } from './chatAnswer';
import { answersText, answerText, type AskQuestion } from './questionCall';

/** The "Other" line under the options: the person's own answer. Enter sends it where the card sends at once. */
export function OtherField({ question, value, onChange, disabled, onEnter }: { question: string; value: string; onChange: (v: string) => void; disabled: boolean; onEnter?: () => void }) {
  const t = useT();
  return (
    <input
      type="text"
      className="ck-qcard-other"
      data-testid="question-other"
      aria-label={`${question} — ${t('chatUx.ask.other')}`}
      placeholder={t('chatUx.ask.other')}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing && onEnter) onEnter();
      }}
    />
  );
}

function OneQuestion({ ask, allowOther = true }: { ask: AskQuestion; allowOther?: boolean }) {
  const t = useT();
  const send = useChatAnswer();
  const [picked, setPicked] = useState<string[]>([]);
  const [other, setOther] = useState('');
  const [sent, setSent] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const custom = other.trim();
  const chosen = ask.multiple ? [...picked, ...(custom ? [custom] : [])] : custom ? [custom] : [];

  const submit = async (choice: string[]) => {
    if (!send || choice.length === 0 || busy) return;
    setBusy(true);
    setError(null);
    const failed = await send(answerText(ask, choice)).catch(() => t('chatUx.ask.failed'));
    setBusy(false);
    if (failed) setError(failed);
    else setSent(choice);
  };
  const toggle = (label: string) => setPicked((cur) => (cur.includes(label) ? cur.filter((l) => l !== label) : [...cur, label]));

  return (
    <div className="ck-qcard" data-testid="question-card">
      {ask.header && <span className="ck-caption ck-qcard-head">{ask.header}</span>}
      <p className="ck-qcard-q">{ask.question}</p>
      {sent ? (
        <p className="ck-qcard-done" data-testid="question-answered">{t('chatUx.ask.answered', { answer: sent.join(', ') })}</p>
      ) : (
        <>
          <ul className="ck-qcard-options" aria-label={ask.question}>
            {ask.options.map((o) => (
              <li key={o.label}>
                <button
                  type="button"
                  className={`ck-btn ck-qcard-opt${picked.includes(o.label) ? ' is-picked' : ''}`}
                  aria-pressed={ask.multiple ? picked.includes(o.label) : undefined}
                  disabled={!send || busy}
                  onClick={() => (ask.multiple ? toggle(o.label) : void submit([o.label]))}
                >
                  <span className="ck-qcard-opt-label">{o.label}</span>
                  {o.description && <span className="ck-qcard-opt-desc">{o.description}</span>}
                </button>
              </li>
            ))}
          </ul>
          {allowOther && <OtherField question={ask.question} value={other} onChange={setOther} disabled={!send || busy} onEnter={() => void submit(chosen)} />}
          {(ask.multiple || custom !== '') && send && (
            <button type="button" className="ck-btn ck-btn--primary ck-qcard-send" disabled={chosen.length === 0 || busy} onClick={() => void submit(chosen)}>
              {t('chatUx.ask.send')}
            </button>
          )}
          {error && <p className="ck-qcard-error" role="alert">{error}</p>}
        </>
      )}
    </div>
  );
}

/** A call with several questions: the buttons only pick, and one "Send answers" sends them all together once each has an answer. */
function SeveralQuestions({ asks }: { asks: readonly AskQuestion[] }) {
  const t = useT();
  const send = useChatAnswer();
  const [picks, setPicks] = useState<Record<string, string[]>>({});
  const [others, setOthers] = useState<Record<string, string>>({});
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toggle = (ask: AskQuestion, label: string) =>
    setPicks((cur) => {
      const now = cur[ask.question] ?? [];
      const next = ask.multiple ? (now.includes(label) ? now.filter((l) => l !== label) : [...now, label]) : [label];
      return { ...cur, [ask.question]: next };
    });
  // What this question answers now: the typed words win over a button for one answer, and add to the buttons for several.
  const chosenOf = (ask: AskQuestion): string[] => {
    const custom = (others[ask.question] ?? '').trim();
    const buttons = picks[ask.question] ?? [];
    return custom ? (ask.multiple ? [...buttons, custom] : [custom]) : buttons;
  };
  const ready = asks.every((q) => chosenOf(q).length > 0);
  const submit = async () => {
    if (!send || !ready || busy) return;
    setBusy(true);
    setError(null);
    const failed = await send(answersText(asks, Object.fromEntries(asks.map((q) => [q.question, chosenOf(q)])))).catch(() => t('chatUx.ask.failed'));
    setBusy(false);
    if (failed) setError(failed);
    else setSent(true);
  };
  return (
    <div className="ck-chat-row ck-agc-card ck-qcard-card" data-testid="question-several">
      {asks.map((ask) => (
        <div key={ask.question} className="ck-qcard" data-testid="question-card">
          {ask.header && <span className="ck-caption ck-qcard-head">{ask.header}</span>}
          <p className="ck-qcard-q">{ask.question}</p>
          {sent ? (
            <p className="ck-qcard-done" data-testid="question-answered">{t('chatUx.ask.answered', { answer: chosenOf(ask).join(', ') })}</p>
          ) : (
            <>
              <ul className="ck-qcard-options" aria-label={ask.question}>
                {ask.options.map((o) => {
                  const on = (picks[ask.question] ?? []).includes(o.label) && ((others[ask.question] ?? '').trim() === '' || ask.multiple);
                  return (
                    <li key={o.label}>
                      <button type="button" className={`ck-btn ck-qcard-opt${on ? ' is-picked' : ''}`} aria-pressed={on} disabled={!send || busy} onClick={() => toggle(ask, o.label)}>
                        <span className="ck-qcard-opt-label">{o.label}</span>
                        {o.description && <span className="ck-qcard-opt-desc">{o.description}</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
              <OtherField question={ask.question} value={others[ask.question] ?? ''} onChange={(v) => setOthers((cur) => ({ ...cur, [ask.question]: v }))} disabled={!send || busy} />
            </>
          )}
        </div>
      ))}
      {!sent && send && (
        <button type="button" className="ck-btn ck-btn--primary ck-qcard-send" data-testid="question-send-all" disabled={!ready || busy} onClick={() => void submit()}>
          {t('chatUx.ask.sendAll')}
        </button>
      )}
      {error && <p className="ck-qcard-error" role="alert">{error}</p>}
    </div>
  );
}

export function QuestionCard({ questions, allowOther = true }: { questions: readonly AskQuestion[]; allowOther?: boolean }) {
  if (questions.length > 1) return <SeveralQuestions asks={questions} />;
  return (
    <div className="ck-chat-row ck-agc-card ck-qcard-card">
      {questions.map((q) => (
        <OneQuestion key={q.question} ask={q} allowOther={allowOther} />
      ))}
    </div>
  );
}
