// Under the New agent box: the newest chats of the picked project, open ones and closed ones. A click opens the chat
// (a closed one is reopened first).
import { useMemo, useRef, useState } from 'react';
import { useT } from '../../../i18n';
import { useClosedChats, type ClosedChatsApi } from '../../../lib/closedChats';
import { errorSentence } from '../../../lib/sayError';
import { projectOfCwd } from '../../../lib/ship-model';
import { pathKey } from '../../../lib/sidebarProjects';
import { closedChatName } from '../ClosedChatsSheet';
import { formatAgo } from '../history-model';
import type { PaneBrief } from './NewAgentPage';

const SHOWN = 3;

export function RecentChats({
  project,
  panes,
  api: given,
  onOpenPane,
  onError,
}: {
  project: { path: string; name: string };
  panes: readonly PaneBrief[];
  api: ClosedChatsApi;
  onOpenPane: (paneId: string) => void;
  onError: (text: string) => void;
}) {
  const t = useT();
  // "No chats here yet" is only said once the closed ones have been read.
  const [read, setRead] = useState(false);
  const api = useMemo<ClosedChatsApi>(() => ({ ...given, list: () => given.list().finally(() => setRead(true)) }), [given]);
  const { chats: closed } = useClosedChats(api, panes.map((p) => p.id).join('|'));
  const opening = useRef(false);
  const inProject = (cwd: string | null | undefined) => {
    const of = projectOfCwd(cwd);
    return !!of && pathKey(of.path) === pathKey(project.path);
  };
  const reopen = async (id: string) => {
    if (opening.current) return;
    opening.current = true;
    try {
      onOpenPane(await api.reopen(id));
    } catch (e) {
      onError(errorSentence(e));
    } finally {
      opening.current = false;
    }
  };
  const rows = [
    ...panes.filter((p) => inProject(p.cwd)).map((p) => ({ key: p.id, title: p.title, at: p.activeMs ?? 0, open: () => onOpenPane(p.id) })),
    ...closed.filter((c) => inProject(c.cwd)).map((c) => ({ key: c.id, title: closedChatName(c), at: c.updated_ms, open: () => void reopen(c.id) })),
  ]
    .sort((a, b) => b.at - a.at)
    .slice(0, SHOWN);
  if (rows.length === 0 && !read) return null;
  const now = Date.now();
  return (
    <div className="ck-na-recent" data-testid="na-recent">
      <p className="ck-na-cap">{t('newAgent.recent', { name: project.name })}</p>
      {rows.length === 0 ? (
        <p className="ck-na-note">{t('newAgent.noRecent')}</p>
      ) : (
        <ul className="ck-na-list">
          {rows.map((r) => (
            <li key={r.key}>
              <button type="button" className="ck-na-line" onClick={r.open}>
                <span className="ck-na-line-main">{r.title}</span>
                {r.at > 0 && <span className="ck-na-line-side">{formatAgo(Math.max(0, now - r.at))}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
