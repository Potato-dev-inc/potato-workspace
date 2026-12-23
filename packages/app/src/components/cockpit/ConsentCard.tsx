// A consent card in the Inbox: an agent wants to control a pane it did not start, or answer a risky
// prompt in one. It is a question Potato Workspace raised (see src-tauri/src/agent_authority), so it
// arrives through the same list as `ask_user` questions and is answered the same way. Deny comes
// first and is the primary button on purpose: the easy tap is the safe one. No number key answers it,
// and there is no lock-screen version.
import { useEffect, useRef } from 'react';
import { t, useT } from '../../i18n';
import type { Question, QuestionAnswer } from '../../lib/questions';
import { LEVEL_WORD } from '../../lib/approval-risk';
import { timeLeftText } from '../../lib/questions';
import { chipWord } from '../chat/chipWords';
import '../../styles/cockpit-questions.css';
import { CardButton, InboxCard, focusWithRing } from './InboxCard';

const UNKNOWN = 'Another agent';

/** "another agent" inside a sentence, a name as it is. */
const inSentence = (name: string): string => (name === UNKNOWN ? t('inboxCards.consent.anotherAgent') : name);

// Rust writes these sentences (agent_authority/consent.rs).
const CHANGE_SOURCE = /\s*(?:It asked from a command in its own window|[^.]+? asked through its tools)\.\s*$/;
// The noun has changed over time, so match any.
const NOT_STARTED = /\s*It did not start this (?:pane|window|agent|chat)\./;

/** An agent asks for Yolo in one chat (the app's own level, not a mode of the agent). */
const isYoloAsk = (q: Question): boolean => q.consent?.action === 'permission_mode' && q.consent.op === 'yolo';

/** Who is asking, for the line next to the title: the name, or one plain phrase when Potato cannot name it. */
export function askerName(q: Question): string {
  const name = q.consent?.requester?.trim();
  return !name || name === UNKNOWN ? t('inboxCards.consent.unknownAgent') : name;
}

/**
 * The reason line. Answering a prompt quotes what is being answered, so it cannot read like an order:
 * "It wants to answer: "Delete a folder outside this project"." then "It did not start this pane."
 */
export function consentReason(q: Question): string | undefined {
  if (isYoloAsk(q)) return t('inboxCards.consent.yoloReason');
  if (q.consent?.action === 'permission_mode') return t('inboxCards.consent.modeReason');
  if (q.consent?.action === 'config_change') {
    const detail = (q.context ?? '').replace(CHANGE_SOURCE, '').trim();
    const who = q.consent.requester?.trim();
    const source = q.consent.pane_id
      ? t('inboxCards.consent.askedFromCommand')
      : t('inboxCards.consent.askedThroughTools', { who: !who || who === UNKNOWN ? t('inboxCards.consent.unknownAgent') : who });
    return detail ? `${detail} ${source}` : source;
  }
  if (q.consent?.action !== 'answer_prompt') return q.context;
  const asked = (q.context ?? '').replace(NOT_STARTED, '').trim().replace(/[.:]+$/, '');
  return asked ? `${t('inboxCards.consent.wantsToAnswer', { asked })}
${t('inboxCards.consent.notStarted')}` : q.context;
}

/** The card's question in the pane's own name: "Allow Claude to control Codex 1?" */
export function consentTitle(q: Question, paneName?: string): string {
  const info = q.consent;
  if (!info) return q.question;
  const who = inSentence(info.requester || UNKNOWN);
  // For a title that begins with the name: "Another agent", not "another agent".
  const first = who.charAt(0).toUpperCase() + who.slice(1);
  // A change asked from an agent's command: the target is what changes ("your settings"), not a pane.
  // An outside app wants a chat the person started: "Allow ChatGPT to take control of this chat?"
  if (info.action === 'control_chat') return t('inboxCards.consent.controlChatTitle', { who });
  if (info.action === 'config_change') return t('inboxCards.consent.changeTitle', { who, target: info.target });
  // An agent wants to run a command that keeps running: "Claude 1 wants to run a command in the background: Dev server".
  if (info.action === 'background_command') return t('inboxCards.consent.commandTitle', { who: first, target: info.target });
  // A looser permission mode: `target` is the mode's own name, the pane is the agent it is for.
  if (isYoloAsk(q)) return t('inboxCards.consent.yoloTitle', { who: first, chat: info.text?.trim() || t('inboxCards.consent.thatChat') });
  if (info.action === 'permission_mode') return t('inboxCards.consent.modeTitle', { who: first, mode: chipWord(info.target), agent: paneName?.trim() || t('inboxCards.consent.thatAgent') });
  const target = paneName?.trim() || info.target || t('inboxCards.consent.thatWindow');
  return info.action === 'answer_prompt'
    ? t('inboxCards.consent.answerTitle', { who, target })
    : t('inboxCards.consent.controlTitle', { who, target });
}

/** What a connector wants to do to the person's chat, in the card's own words: the chat (its title as the sidebar shows it, set by Potato when the card was raised), the folder, the request, its message. */
function ChatRequestBody({ q }: { q: Question }) {
  const t = useT();
  const info = q.consent!;
  const what = t(`inboxCards.consent.op.${info.op ?? 'other'}` as 'inboxCards.consent.op.other');
  return (
    <>
      <p className="ib-reason">{t('inboxCards.consent.chatLine', { name: info.target?.trim() || t('inboxCards.consent.thatChat') })}</p>
      {info.folder ? <p className="ib-reason" title={info.folder}>{t('inboxCards.consent.folderLine', { folder: info.folder })}</p> : null}
      <p className="ib-caution">{t('inboxCards.consent.chatWants', { what })}</p>
      {info.text ? (
        <>
          <p className="ib-note">{t('inboxCards.consent.messageLabel')}</p>
          <p className="ib-message" data-testid="consent-message">{info.text}</p>
          {info.text_total ? <p className="ib-note" data-testid="consent-message-more">{t('inboxCards.consent.messageMore', { n: info.text_total })}</p> : null}
        </>
      ) : null}
    </>
  );
}

export function ConsentCard({
  q,
  paneName,
  now,
  onAnswer,
  onOpenPane,
  autoFocus = false,
}: {
  q: Question;
  /** The target pane's name in the sidebar, when it is open. */
  paneName?: string;
  now: number;
  onAnswer: (answer: QuestionAnswer) => void;
  onOpenPane?: () => void;
  /** The first card in the Inbox: the keyboard starts on Deny. */
  autoFocus?: boolean;
}) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const has =(id: string) => q.choices.some((c) => c.id === id);
  useEffect(() => {
    if (!autoFocus) return;
    const active = document.activeElement;
    if (active && active !== document.body && /^(INPUT|TEXTAREA)$/.test(active.tagName)) return;
    focusWithRing(root.current?.querySelector<HTMLElement>('[data-choice="deny"]'));
  }, [autoFocus, q.id]);

  const chatAsk = q.consent?.action === 'control_chat';
  const left = q.expires_at_ms - now;
  return (
    // Escape on a take-control card is a no: the safe key.
    <div
      ref={root}
      className="ib-approval"
      onKeyDown={chatAsk && has('deny') ? (e) => { if (e.key === 'Escape') { e.stopPropagation(); onAnswer({ choice_id: 'deny' }); } } : undefined}
    >
      <InboxCard
        kind="consent"
        agent={q.agent}
        glyph="needs"
        guard
        title={consentTitle(q, paneName)}
        age={now - q.created_at_ms}
        meta={(chatAsk || isYoloAsk(q)) && q.consent?.requester?.trim() && q.consent.requester !== UNKNOWN ? t('inboxCards.consent.asReported', { who: askerName(q) }) : askerName(q)}
        status={q.consent?.risk ? LEVEL_WORD[q.consent.risk] : null}
        risk={q.consent?.risk === 'high' ? 'high' : undefined}
        reason={chatAsk ? undefined : consentReason(q)}
        body={chatAsk ? <ChatRequestBody q={q} /> : undefined}
        note={<span data-testid="consent-wait">{left > 0 ? t('inboxCards.consent.autoRefuse', { time: timeLeftText(left) }) : t('inboxCards.consent.autoRefused')}</span>}
        data={{ 'data-consent-id': q.id }}
        actions={
          <>
            {has('deny') && (
              <CardButton tone="primary" role="answer" data-choice="deny" onClick={() => onAnswer({ choice_id: 'deny' })}>
                {q.consent?.action === 'background_command' ? t('inboxCards.consent.no') : t('inboxCards.consent.deny')}
              </CardButton>
            )}
            {has('allow_once') && (
              <CardButton tone="secondary" role="answer" data-choice="allow_once" onClick={() => onAnswer({ choice_id: 'allow_once' })}>
                {q.consent?.action === 'permission_mode' ? t('inboxCards.consent.allow') : t('inboxCards.consent.allowOnce')}
              </CardButton>
            )}
            {has('always') && (
              <CardButton tone="plain" role="answer" data-choice="always" onClick={() => onAnswer({ choice_id: 'always' })}>
                {q.consent?.action === 'background_command' || chatAsk ? t('inboxCards.consent.allowChat') : t('inboxCards.consent.alwaysHere')}
              </CardButton>
            )}
          </>
        }
        more={
          onOpenPane ? (
            <CardButton tone="plain" role="open" onClick={onOpenPane}>
              {t('inboxCards.open')}
            </CardButton>
          ) : null
        }
      />
    </div>
  );
}
