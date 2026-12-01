// A file named in the agent's text (inline code or a markdown link): a click, Enter or a right-click opens the file menu.
// Only in a chat of this PC. A drive path is always offered (the menu says when it is gone); a relative one only when
// the project has it.
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { fileRefApi, fileRefOf } from '../../lib/fileRef';
import { isFarKey } from '../../lib/host/placeKey';
import { useRemotePane } from '../../lib/remotePanes';
import { FloatingMenu } from '../cockpit/FloatingMenu';
import { EditorMenuItems } from '../files/OpenInEditor';
import { baseName } from './chatFormat';
import { useChatPane } from './ChatPane';

/** Set inside a link, so code in its words is not a second button. */
export const InLink = createContext(false);

/** How long "Path copied." or an error stays in the agent's sentence. */
const SAID_MS = 4000;

/** What the PC said about a path: null when it is not there, else whether it is inside the project. */
type Found = { inProject: boolean } | null;

/** Paths already found, so a redrawn message does not ask again. A miss is asked again: the file may be made later. */
// shortcut: a missing path is asked once per mount; keep misses for a while if long chats make that slow.
const found = new Map<string, Promise<Found>>();

function look(paneId: string, path: string): Promise<Found> {
  const key = `${paneId}\n${path}`;
  let answer = found.get(key);
  if (!answer) {
    answer = fileRefApi.find(paneId, path).then(
      (info) => (info ? { inProject: info.inProject } : null),
      () => null,
    );
    found.set(key, answer);
    void answer.then((yes) => yes || found.delete(key));
  }
  return answer;
}

/** `inside`: shown in place of `children` for a file inside the project (its name says enough there). */
export function FileRef({ written, link = false, inside, children }: { written: string; link?: boolean; inside?: ReactNode; children: ReactNode }) {
  const paneId = useChatPane();
  const remote = useRemotePane(paneId) !== null;
  const inLink = useContext(InLink);
  const ref = paneId && !isFarKey(paneId) && !remote && !inLink ? fileRefOf(written, link) : null;
  const path = ref?.path ?? null;
  const [seen, setSeen] = useState<{ path: string; inProject: boolean } | null>(null);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => {
    if (!paneId || !path) return;
    let cancelled = false;
    void look(paneId, path).then((is) => !cancelled && is && setSeen({ path, inProject: is.inProject }));
    return () => {
      cancelled = true;
    };
  }, [paneId, path]);
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(null), SAID_MS);
    return () => clearTimeout(timer);
  }, [said]);
  const here = ref && seen?.path === ref.path ? seen : null;
  if (!paneId || !ref || (!ref.absolute && !here)) return <>{children}</>;
  return (
    <>
      <button
        type="button"
        className="ck-file-ref"
        title={ref.path}
        aria-haspopup="menu"
        onClick={(e) => {
          setSaid(null);
          setAnchor(e.currentTarget);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setSaid(null);
          setAnchor(e.currentTarget);
        }}
      >
        <InLink.Provider value>{here?.inProject && inside ? inside : children}</InLink.Provider>
      </button>
      {anchor && (
        <FloatingMenu anchorRef={{ current: anchor }} align="start" label={baseName(ref.path)} onClose={() => setAnchor(null)}>
          <EditorMenuItems paneId={paneId} path={ref.path} onDone={() => setAnchor(null)} onFail={setSaid} />
        </FloatingMenu>
      )}
      {said && (
        <span className="ck-sub" role="status">
          {' '}
          {said}
        </span>
      )}
    </>
  );
}
