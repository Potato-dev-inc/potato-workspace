// One tool call as a card: an icon for its kind, its name and what it works on (mono), a status badge, and a chevron.
// Click the header to open the detail (ToolDetail). A card read off the screen has no status and no detail to show:
// only the note that its output is not read.
import { useState } from 'react';
import { t } from '../../i18n';
import type { ToolStep } from '../../lib/sessionChatModel';
import '../../styles/chat-agent-cards.css';
import '../../styles/cockpit-chat-activity.css';
import { Chevron, CheckIcon, CrossIcon, KindIcon, PendingMark, SpinMark } from './chatCardIcons';
import { kindOfCall } from './chatActivity';
import { useStepFindsOpen } from './chatFind';
import { diffLinesOf, failureText, ToolDetail } from './ToolDetail';
import { diffStats } from './chatDiff';
import { QuestionCard } from './QuestionCard';
import { questionsOfCall } from './questionCall';

// Getters, so the words follow the app's language at the moment they are drawn.
export const STATUS_LABEL: Record<ToolStep['status'], string> = {
  get running() {
    return t('r10.status.running');
  },
  get ok() {
    return t('r10.status.done');
  },
  get error() {
    return t('r10.status.failed');
  },
};

/** What a card shows: a call with no result in a turn that has ended never finished, so it is pending, not running. */
export type CardState = 'pending' | 'running' | 'done' | 'failed';

export function cardState(status: ToolStep['status'], live: boolean): CardState {
  if (status === 'error') return 'failed';
  if (status === 'ok') return 'done';
  return live ? 'running' : 'pending';
}

const BADGE_LABEL: Record<CardState, string> = {
  get pending() {
    return t('r10.status.pending');
  },
  get running() {
    return STATUS_LABEL.running;
  },
  get done() {
    return STATUS_LABEL.ok;
  },
  get failed() {
    return STATUS_LABEL.error;
  },
};

export function StatusBadge({ state, refused = false }: { state: CardState; refused?: boolean }) {
  return (
    <span className={`ck-agc-badge ck-agc-badge--${state} ck-chat-tool-status${state === 'failed' ? ' ck-chat-tool-status--error' : ''}`} data-state={state} aria-live="polite">
      {state === 'running' && <SpinMark />}
      {state === 'pending' && <PendingMark />}
      {state === 'done' && <CheckIcon />}
      {state === 'failed' && <CrossIcon />}
      <span className={state === 'running' ? 'ck-agc-shim' : undefined}>{refused ? t('pending.toolRefused') : BADGE_LABEL[state]}</span>
    </span>
  );
}

export interface ToolRowProps {
  step: ToolStep;
  /** The row is read off the terminal's screen: no name, no status, no detail. */
  fromScreen: boolean;
  /** Start open (Verbose). A click then closes or opens it. */
  defaultOpen?: boolean;
  /** The turn has no end yet. Off, a call with no result shows as pending. Default on. */
  live?: boolean;
}

export function ToolRow({ step, fromScreen, defaultOpen = false, live = true }: ToolRowProps) {
  const [toggled, setToggled] = useState<boolean | null>(null);
  // Find in this chat: a row whose detail holds the match opens by itself.
  const foundHere = useStepFindsOpen(step);
  const open = toggled ?? (defaultOpen || foundHere);
  const { call, status } = step;
  const state = cardState(status, live);
  // The agent asked the person something with options: a question card, not a tool card that says Failed.
  const asked = fromScreen ? null : questionsOfCall(call);
  if (asked) return <QuestionCard questions={asked} />;
  // A file change reads as one line: what was done to which file, and how many lines.
  const diff = fromScreen ? null : diffLinesOf(call);
  const stats = diff ? diffStats(diff) : null;
  return (
    <div className={`ck-chat-row ck-agc-card${fromScreen ? '' : ` ck-agc-card--${state}`}`}>
      <button type="button" aria-expanded={open} onClick={() => setToggled(!open)} className="ck-chat-tool ck-agc-head">
        <span className="ck-agc-ico">
          <KindIcon kind={kindOfCall(call)} />
        </span>
        <span className="ck-agc-title">
          {call.name && !stats && <b className="ck-agc-name ck-chat-tool-name">{call.name}</b>}
          <span className={`${stats ? 'ck-agc-name' : 'ck-agc-sub'} ck-chat-tool-summary`} title={call.summary}>
            {call.summary}
          </span>
        </span>
        {stats && (
          <span className="ck-agc-diff-count">
            <span className="is-add">+{stats.added}</span> {stats.removed > 0 && <span className="is-del">{'−'}{stats.removed}</span>}
          </span>
        )}
        {!fromScreen && <StatusBadge state={state} refused={step.refused} />}
        <Chevron />
      </button>
      {/* Why it failed, without a second click. */}
      {state === 'failed' && !step.refused && !open && !fromScreen && step.result && (
        <p className="ck-agc-note ck-agc-why" data-testid="tool-failed-why">
          {failureText(step.result.output).split('\n')[0]}
        </p>
      )}
      {open && (
        <div className="ck-agc-body">
          {fromScreen ? <p className="ck-agc-note">{t('r21.sw.toolOutputIsNot')}</p> : <ToolDetail step={step} failed={status === 'error'} />}
        </div>
      )}
    </div>
  );
}
