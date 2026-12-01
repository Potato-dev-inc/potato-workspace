// What the palette shows in its "Search all chats" mode: one row per hit (who said it, the words with the match
// marked, which agent and folder, when), and a read-only card for a hit whose pane is gone.
import { snippetParts, kindText, whenText, type ChatHit } from '../../lib/chatSearch';
import { t } from '../../i18n';

export const SEARCH_CHATS_TITLE = 'Search all chats';
/** Marks a hit in an old chat the person brought in (see "Bring my chats"). */
export const OLD_CHAT_TAG = 'Old chat';

function Snippet({ hit }: { hit: ChatHit }) {
  return (
    <>
      {snippetParts(hit.snippet, hit.marks).map((part, i) =>
        part.hit ? (
          <mark key={i} className="ck-hit-mark">
            {part.text}
          </mark>
        ) : (
          <span key={i}>{part.text}</span>
        ),
      )}
    </>
  );
}

/** The meta line: "Old chat" first for an imported hit, then the agent, the folder and when. */
function metaText(hit: ChatHit, agentName: string, now: number): string {
  return [hit.imported ? OLD_CHAT_TAG : '', agentName, hit.folder, hit.where ?? '', whenText(hit.atMs, now)].filter(Boolean).join(' · ');
}

export function ChatHitRows({
  hits,
  index,
  agentName,
  onHover,
  onChoose,
  now,
}: {
  hits: ChatHit[];
  index: number;
  agentName: (agentId: string) => string;
  onHover: (i: number) => void;
  onChoose: (hit: ChatHit) => void;
  now: number;
}) {
  return (
    <>
      {hits.map((hit, i) => (
        <div
          key={`${hit.paneId}:${hit.session}:${hit.itemId}`}
          role="option"
          aria-selected={i === index}
          data-active={i === index}
          className={`ck-palette-row ck-palette-row--hit${i === index ? ' is-active' : ''}`}
          onMouseMove={() => onHover(i)}
          onClick={() => onChoose(hit)}
        >
          <span className="ck-hit-who">{kindText(hit.kind)}</span>
          <span className="ck-hit-body">
            <span className="ck-hit-text">
              <Snippet hit={hit} />
            </span>
            <span className="ck-hit-meta">{metaText(hit, agentName(hit.agent), now)}</span>
          </span>
        </div>
      ))}
    </>
  );
}

/** A hit whose pane is not open any more: the snippet, where it came from, and "Open chat" when the closed chat can be reopened. */
export function ChatHitDetail({ hit, agentName, onBack, onOpen, now }: { hit: ChatHit; agentName: string; onBack: () => void; onOpen?: () => void; now: number }) {
  return (
    <div className="ck-hit-detail">
      <p className="ck-hit-detail-meta">
        {kindText(hit.kind)} · {metaText(hit, agentName, now)}
      </p>
      <p className="ck-hit-detail-text">
        <Snippet hit={hit} />
      </p>
      <p className="ck-sub">{t(onOpen ? 'r22.search.closedOpen' : 'r21.sw.thisChatIsClosed')}</p>
      {onOpen && (
        <button type="button" className="ck-btn ck-btn--primary" onClick={onOpen}>
          {t('r22.search.openChat')}
        </button>
      )}
      <button type="button" className="ck-btn" onClick={onBack}>
        Back to results
      </button>
    </div>
  );
}
