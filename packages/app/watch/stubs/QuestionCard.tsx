// The agent's multiple-choice question, read-only: the app's own card look, but the options are plain lines (nothing to press,
// no "Other" box). The answer is given in Potato Workspace.
export interface AskQuestion {
  header?: string;
  question: string;
  multiple?: boolean;
  options: readonly { label: string; description?: string }[];
}

export function QuestionCard({ questions }: { questions: readonly AskQuestion[] }) {
  return (
    <div className="ck-chat-row ck-agc-card ck-qcard-card">
      {questions.map((ask) => (
        <div key={ask.question} className="ck-qcard" data-testid="question-card">
          {ask.header && <span className="ck-caption ck-qcard-head">{ask.header}</span>}
          <p className="ck-qcard-q">{ask.question}</p>
          <ul className="ck-qcard-options" aria-label={ask.question}>
            {ask.options.map((o) => (
              <li key={o.label} className="ck-qcard-opt ck-qcard-opt--plain">
                <span className="ck-qcard-opt-label">{o.label}</span>
                {o.description && <span className="ck-qcard-opt-desc">{o.description}</span>}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
