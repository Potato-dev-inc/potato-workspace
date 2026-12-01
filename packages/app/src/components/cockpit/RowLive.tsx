// The live second line of a sidebar chat row: "Working · editing 3 files", "Needs you", "Done · 2 min ago". A working chat
// reads its own state (the same for every agent that runs as a chat); another PC's row and a terminal agent say the state alone.
import { useAcpChatState } from '../../hooks/useAcpChatState';
import { useT } from '../../i18n';
import type { AcpChatApi } from '../../lib/acpChat';
import { liveLine } from './model';

export interface RowLiveProps {
  paneId: string;
  status: string;
  asking: boolean;
  /** Given for a chat of this PC: what it is doing is read from here. */
  api?: AcpChatApi;
  /** How long ago its last turn finished, when it finished well. */
  doneAgoMs?: number;
  /** Its last turn was stopped. */
  stopped?: boolean;
  /** It is a chat (not a terminal): a rested one reads "Done", as in its header and panel. */
  chat?: boolean;
}

export function RowLive({ paneId, status, asking, api, doneAgoMs, stopped, chat }: RowLiveProps) {
  useT();
  // Also while it rests: only the chat knows that its last turn did not finish (a restored chat has no summary).
  const state = useAcpChatState(paneId, !!api && (status === 'running' || status === 'idle') && !asking, api);
  const kind = status === 'error' ? ' ck-row-live--error' : asking || status === 'waiting_input' ? ' ck-row-live--needs' : '';
  return (
    <span className={`ck-row-live${kind}`} data-testid="row-live" aria-live="off">
      {liveLine({ status, asking, editing: state?.editing, doing: state?.doing, doneAgoMs, stopped, chat, lastTurn: state?.lastTurn })}
    </span>
  );
}
