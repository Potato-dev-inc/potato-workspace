// The "Working…" / "Stopping…" words at the end of the chat, with seconds so far (they used to sit by the send button).
import { useEffect, useState } from 'react';
import { useT } from '../../i18n';
import { RUN_STRIP_KEYS } from '../../lib/acpChat';
import { DotSpinner } from '../cockpit/DotSpinner';
import { formatDuration } from './chatFormat';

export function LiveStatusLine({ status }: { status: { text: string; stopping: boolean } }) {
  const t = useT();
  const [since] = useState(() => Date.now());
  const [now, setNow] = useState(since);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const key = RUN_STRIP_KEYS[status.text];
  return (
    <div className="ck-livestatus" role="status" data-testid="chat-live-status" data-stopping={status.stopping ? '' : undefined}>
      <DotSpinner status="running" size={3} label={t('state.working')} />
      <span className="ck-chat-status">{key ? t(key) : status.text}</span>
      <span className="ck-livestatus-time">{formatDuration(now - since)}</span>
    </div>
  );
}
