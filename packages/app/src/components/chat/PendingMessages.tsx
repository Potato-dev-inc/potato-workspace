// Messages the person wrote that the agent has not shown in the conversation yet: waiting, being sent, just sent,
// or failed. They sit at the bottom of the chat as bubbles; the real message replaces the bubble once the agent's
// session (or the screen) shows it. On the desktop they read as a short stacked queue (one slim row each, in order);
// the phone keeps its bubbles (phone-chat.css).
import { useRef, useState } from 'react';
import { useT, type MessageKey } from '../../i18n';
import { pickedOfAnswerText } from './questionCall';
import type { OutboxMessage } from '../../lib/paneOutbox';
import type { ChatAttachment } from '../../lib/attachFiles';
import { backendText } from '../../lib/backendWords';
import { BUDGET_REACHED } from '../../lib/crewWords';
import '../../styles/chat-input-card.css';

export interface PendingMessagesProps {
  messages: readonly OutboxMessage[];
  /** Cancels a waiting message. Resolves to null, or to the reason it could not be cancelled. */
  onCancel: (messageId: string) => Promise<string | null>;
  /** Keeps a waiting message back while it is edited (`true`), or lets it go on (`false`). Resolves to null, or the reason. */
  onHold?: (messageId: string, hold: boolean) => Promise<string | null>;
  /** Saves the edited text in the same place of the queue. Resolves to null, or the reason. With `onHold`, a waiting message has Edit. */
  onEdit?: (messageId: string, text: string) => Promise<string | null>;
  /** Takes a failed message off the list. */
  onHide: (messageId: string) => void;
  /**
   * "Send now": stops the turn that runs so the waiting message goes at once. Given only where a turn can be
   * stopped from here (a chat session, a Chat (terminal) pane); without it a waiting message has Cancel only.
   */
  onSendNow?: () => void;
  /** "Try again" / "Send" under a message that got no answer or did not go: sends the same message again. Resolves to null, or to the reason it was refused. */
  onRetry?: (text: string, attachments?: readonly ChatAttachment[]) => Promise<string | null>;
  /** "Start fresh" under "No answer yet": stops the stuck turn so the person can begin again. Without it the button is not shown. */
  onStartFresh?: () => void;
  /** The project's limit allows a new turn again (after Raise): a message the budget held says it is ready to send. */
  budgetFree?: boolean;
}

/** A message the project budget held back (the backend's English refusal begins with BUDGET_REACHED). */
export const isBudgetHeld = (m: OutboxMessage) => m.state === 'failed' && (m.error ?? '').startsWith(BUDGET_REACHED);

/** The two sentences of a message that was still unsent when the app ended (pane_outbox `HELD_*`). */
const HELD: Record<string, MessageKey> = {
  'Not sent: the app closed first.': 'pending.heldRestart',
  'The app closed while sending this. Check the chat before you send it again.': 'pending.heldMaybe',
};

/** The backend's sentence for a message that waits for the turn to end (pane_outbox `WAIT_BUSY`). */
const WAITING_FOR_TURN = 'The agent is working.';
/** The other known sentences of the outbox (pane_outbox `WAIT_WAKING`, `WAIT_MENU`). */
const WAITING_FOR_WAKE = 'The agent is waking up. Sends when it is ready.';
const WAITING_FOR_MENU = 'Waiting for the agent. If it asks something, answer it first.';

/** The plain sentence for a waiting message. Unknown backend text never shows. */
function waitingLabel(waitingFor: string | null, canSendNow: boolean): MessageKey {
  if (waitingFor === WAITING_FOR_MENU) return 'pending.waitingMenu';
  if (waitingFor === WAITING_FOR_WAKE) return 'pending.waitingWake';
  if (canSendNow && waitingFor?.startsWith(WAITING_FOR_TURN)) return 'pending.waitingTurn';
  return 'pending.waitingAgent';
}

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

type BubbleProps = Pick<PendingMessagesProps, 'onCancel' | 'onHold' | 'onEdit' | 'onSendNow' | 'onRetry' | 'onStartFresh'> & { message: OutboxMessage; index: number; budgetFree?: boolean; onHide: (id: string) => void };

/** The small editor of a waiting message: the message is held back while it is open and nothing is sent early. */
function Editor({ message, onHold, onEdit, onDone }: { message: OutboxMessage; onHold: NonNullable<PendingMessagesProps['onHold']>; onEdit: NonNullable<PendingMessagesProps['onEdit']>; onDone: (note: string | null) => void }) {
  const t = useT();
  const [text, setText] = useState(message.text);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const empty = text.trim() === '';
  const save = () => {
    if (empty || busy) return;
    setBusy(true);
    void onEdit(message.id, text).then((refused) => {
      setBusy(false);
      if (refused) setError(refused);
      else onDone(null);
    });
  };
  const cancel = () => {
    void onHold(message.id, false).then(() => onDone(null));
  };
  return (
    <div className="ck-chat-pending-edit" data-testid="chat-pending-editor">
      <textarea
        className="ck-chat-pending-edit-box"
        aria-label={t('r10.pending.edit')}
        value={text}
        autoFocus
        rows={Math.min(6, Math.max(2, text.split('\n').length))}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') cancel();
          else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save();
        }}
      />
      <div className="ck-chat-pending-meta">
        <button type="button" className="ck-chat-link" data-testid="chat-pending-edit-save" disabled={empty || busy} onClick={save}>
          {t('pending.save')}
        </button>
        <span aria-hidden="true">·</span>
        <button type="button" className="ck-chat-link" data-testid="chat-pending-edit-cancel" disabled={busy} onClick={cancel}>
          {t('pending.cancel')}
        </button>
        {error && (
          <span role="alert" data-testid="chat-pending-edit-error">
            {error}
          </span>
        )}
      </div>
    </div>
  );
}

/** A message that went in but got no answer for a while: one line with two ways out. It only informs; nothing is stopped. */
function NoAnswer({ message, onRetry, onStartFresh, onHide }: Pick<BubbleProps, 'message' | 'onRetry' | 'onStartFresh' | 'onHide'>) {
  const t = useT();
  const [note, setNote] = useState<string | null>(null);
  return (
    <div className="flex justify-end ck-chat-pending" data-testid="chat-pending" data-state="no-answer">
      <div className="max-w-[85%] ck-chat-pending-body">
        <div className="ck-chat-pending-meta">
          <span role="status" data-testid="chat-pending-no-answer">
            {t('chat.noAnswer')}
          </span>
          {onRetry && (
            <>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                className="ck-chat-link"
                data-testid="chat-pending-retry"
                onClick={() => {
                  void onRetry(message.text, message.attachments).then((refused) => {
                    if (refused) setNote(refused);
                    else onHide(message.id);
                  });
                }}
              >
                {t('chat.noAnswer.retry')}
              </button>
            </>
          )}
          {onStartFresh && (
            <>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                className="ck-chat-link"
                data-testid="chat-pending-fresh"
                onClick={() => {
                  onStartFresh();
                  onHide(message.id);
                }}
              >
                {t('chat.noAnswer.fresh')}
              </button>
            </>
          )}
          {note && <span data-testid="chat-pending-note">{note}</span>}
        </div>
      </div>
    </div>
  );
}

function Bubble({ message, index, budgetFree, onCancel, onHold, onEdit, onHide, onSendNow, onRetry, onStartFresh }: BubbleProps) {
  const t = useT();
  const [note, setNote] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const { state } = message;
  // The outbox's worker stopped for good (pane_outbox FAIL_SENDING_STOPPED, or FAIL_STOPPED for the one in flight).
  const stopped = state === 'failed' && (message.error ?? '').startsWith('Sending stopped');
  const overBudget = isBudgetHeld(message);
  const held = state === 'failed' ? HELD[message.error ?? ''] : undefined;
  const resending = useRef(false);
  const canEdit = state === 'queued' && !!onHold && !!onEdit;
  if (state === 'sent' && message.noAnswer) return <NoAnswer message={message} onRetry={onRetry} onStartFresh={onStartFresh} onHide={onHide} />;
  return (
    <div className="flex justify-end ck-chat-pending" data-testid="chat-pending" data-state={state}>
      <div className={`max-w-[85%] ck-chat-pending-body${state === 'failed' ? ' ck-chat-pending-body--failed' : ''}`}>
        <span className="ck-q-n" aria-hidden="true">
          {index + 1}
        </span>
        {editing && onHold && onEdit ? (
          <Editor
            message={message}
            onHold={onHold}
            onEdit={onEdit}
            onDone={(done) => {
              setEditing(false);
              setNote(done);
            }}
          />
        ) : (
          <div className="whitespace-pre-wrap break-words ck-chat-bubble ck-chat-bubble--pending" title={message.text}>
            {pickedOfAnswerText(message.text) !== null ? t('chatUx.ask.answered', { answer: pickedOfAnswerText(message.text)! }) : message.text}
          </div>
        )}
        <div className="ck-chat-pending-meta">
          {state === 'queued' && !editing && (
            <>
              <span data-testid="chat-pending-waiting">{t(waitingLabel(message.waitingFor, Boolean(onSendNow)))}</span>
              {onSendNow && message.waitingFor?.startsWith(WAITING_FOR_TURN) && (
                <>
                  <span aria-hidden="true">·</span>
                  <button type="button" className="ck-chat-link" data-testid="chat-pending-send-now" onClick={onSendNow}>
                    {t('pending.sendNow')}
                  </button>
                  <span aria-hidden="true">·</span>
                </>
              )}
              {canEdit && (
                <>
                  <button
                    type="button"
                    className="ck-chat-link"
                    data-testid="chat-pending-edit"
                    onClick={() => {
                      void onHold!(message.id, true).then((refused) => {
                        if (refused) setNote(refused);
                        else setEditing(true);
                      });
                    }}
                  >
                    {t('pending.editButton')}
                  </button>
                  <span aria-hidden="true">·</span>
                </>
              )}
              <button
                type="button"
                className="ck-chat-link"
                data-testid="chat-pending-remove"
                onClick={() => {
                  void onCancel(message.id).then(setNote);
                }}
              >
                {t('pending.remove')}
              </button>
            </>
          )}
          {state === 'sending' && <span>{t('pending.sending')}</span>}
          {state === 'sent' && <span>{t('pending.sent')}</span>}
          {state === 'failed' && (
            <>
              <span role="alert" data-testid="chat-pending-error">
                {held ? t(held) : stopped ? t('chat.sendingStopped') : overBudget ? t(budgetFree ? 'pending.budgetReady' : 'pending.budget') : (message.error ? backendText(message.error) : t('pending.failed'))}
              </span>
              {(stopped || overBudget || held) && onRetry && (
                <>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    className="ck-chat-link"
                    data-testid="chat-pending-try-again"
                    onClick={() => {
                      // A second click before the answer must not send a second copy.
                      if (resending.current) return;
                      resending.current = true;
                      void onRetry(message.text, message.attachments).then((refused) => {
                        if (refused) {
                          resending.current = false;
                          setNote(refused);
                        } else onHide(message.id);
                      });
                    }}
                  >
                    {t(overBudget || held ? 'pending.send' : 'chat.noAnswer.retry')}
                  </button>
                </>
              )}
              <button
                type="button"
                className="ck-chat-link"
                onClick={() => {
                  void copy(message.text).then((ok) => setNote(t(ok ? 'pending.copied' : 'pending.copyFailed')));
                }}
              >
                {t('pending.copy')}
              </button>
              <button
                type="button"
                className="ck-chat-link"
                data-testid="chat-pending-hide"
                onClick={() => {
                  // A held message is kept on disk: discarding it must reach the PC, not only this window.
                  if (!held) onHide(message.id);
                  else void onCancel(message.id).then((refused) => (refused ? setNote(refused) : onHide(message.id)));
                }}
              >
                {t(held ? 'pending.discard' : 'pending.hide')}
              </button>
            </>
          )}
          {note && <span data-testid="chat-pending-note">{note}</span>}
        </div>
      </div>
    </div>
  );
}

export function PendingMessages({ messages, onCancel, onHold, onEdit, onHide, onSendNow, onRetry, onStartFresh, budgetFree }: PendingMessagesProps) {
  if (messages.length === 0) return null;
  return (
    <div className="space-y-2 ck-chat-pending-list" aria-live="polite">
      {messages.map((message, index) => (
        <Bubble key={message.id} message={message} index={index} budgetFree={budgetFree} onCancel={onCancel} onHold={onHold} onEdit={onEdit} onHide={onHide} onSendNow={onSendNow} onRetry={onRetry} onStartFresh={onStartFresh} />
      ))}
    </div>
  );
}
