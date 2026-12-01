// The starting view for a chat (ACP) while its agent starts. Drawn in the same slot as the terminal's
// starting view (SpawnView): a chat-shaped skeleton, quiet and grey, so the person sees the chat at once.
import { useEffect, useState } from 'react';
import { t } from '../../i18n';
import { agentLabel, useAgentRegistry } from '../../lib/agentRegistry';
import type { ChatStartState } from '../../hooks/useCockpit';
import { DotSpinner } from './DotSpinner';

/** The last part of a folder path, for a short label ("C:\\work\\shop" -> "shop"). */
function folderName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

export function ChatStartingView({ start }: { start: ChatStartState }) {
  const listing = useAgentRegistry();
  const label = agentLabel(listing, start.agentId);
  // A start can take 15-40 s: after 5 s say so, so the person does not think it is stuck.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setSlow(true), 5000);
    return () => clearTimeout(id);
  }, []);

  return (
    <div className="ck-spawn ck-chat-start" role="status" aria-live="polite" data-testid="chat-starting">
      <div className="ck-spawn-glyph">
        <DotSpinner status="running" size={5} />
      </div>
      <h1 className="ck-title">{t('state.spawn.startingNamed', { name: label })}</h1>
      <p className="ck-sub" title={start.folder}>
        {folderName(start.folder)}
      </p>
      {slow && <p className="ck-sub" data-testid="chat-starting-slow">{t('chat.starting.slow')}</p>}
      <div className="ck-chat-start-body" aria-hidden="true">
        <div className="ck-chat-start-row ck-chat-start-row--short" />
        <div className="ck-chat-start-row" />
        <div className="ck-chat-start-row ck-chat-start-row--mid" />
      </div>
      <div className="ck-chat-start-composer" aria-hidden="true">
        {t('hbar.starting')}
      </div>
    </div>
  );
}
