// The phone's list of chats, a drawer from the top-left: search, "Needs you", chats grouped by project, the PC's state and
// Settings at the foot. It replaces the tab strip and the Agents home. A swipe from the left edge or the menu button opens
// it; a swipe back, the scrim or Escape closes it. Each row has the agent's brand icon, a state dot and the state in words.
import { useEffect, useRef, useState, type ReactNode, type TouchEvent as ReactTouchEvent } from 'react';
import type { PaneInfo } from '@potato-workspace/shared';
import { useT, type MessageKey } from '../../i18n';
import type { AttentionSnapshot } from '../../lib/attention';
import { companionTab } from '../../lib/mobile-agent-tabs';
import type { CompanionView } from '../../lib/companion';
import { stateWord } from '../../lib/companion';
import { Menu } from '../common/Floating';
import { PhoneAgentTile } from './PhoneAgentTile';
import { PhoneQuiet } from './PhoneQuiet';
import { PhoneReadyHelpers } from './PhoneReadyHelpers';
import { PhoneSidebarTasks } from './PhoneSidebarTasks';
import { PhoneInboxHome } from './PhoneInboxHome';
import type { BridgeClient } from '../../lib/bridge-types';
import { Avatar } from '../companion/Avatar';
import { groupByProject, needsPaneIds, nestHelpers, rowState, type RowState } from './phoneNav';
import type { RuleLimit } from '../../lib/pane-rule-view';
import type { PhoneClosedChat } from '../../lib/bridge-types';
import { useProgressNote } from '../../lib/phone-progress';
import { useChatMeta } from '../../lib/phone-chatmeta';
import { useNow } from './PhoneProgress';
import { isAsking, phoneStatus } from '../../lib/phone-status';
import '../../styles/phone-shell.css';
import '../../styles/phone-link.css';
import '../../styles/phone-newchat.css';

/** A press this long on a row opens its small menu (Stop, Close). */
export const LONG_PRESS_MS = 500;

/** A swipe must start this close to the left edge to open the drawer. */
export const EDGE_PX = 24;
/** ...and travel this far across. */
export const SWIPE_OPEN_PX = 56;

/** Opens the drawer on a swipe that starts at the left edge. Attach the returned handlers to the page's root. */
export function useEdgeSwipe(onOpen: () => void, enabled: boolean) {
  const start = useRef<{ x: number; y: number } | null>(null);
  return {
    onTouchStart: (event: ReactTouchEvent) => {
      const touch = event.touches[0];
      start.current = enabled && touch && touch.clientX <= EDGE_PX ? { x: touch.clientX, y: touch.clientY } : null;
    },
    onTouchMove: (event: ReactTouchEvent) => {
      const from = start.current;
      const touch = event.touches[0];
      if (!from || !touch) return;
      const dx = touch.clientX - from.x;
      const dy = Math.abs(touch.clientY - from.y);
      if (dx >= SWIPE_OPEN_PX && dx > dy * 1.5) {
        start.current = null;
        onOpen();
      }
    },
    onTouchEnd: () => {
      start.current = null;
    },
  };
}

function ageWords(t: ReturnType<typeof useT>, at: number | null, now: number): string | null {
  if (at === null) return null;
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return t('phone.agoShort.now');
  if (seconds < 3600) return t('phone.agoShort.min', { n: Math.floor(seconds / 60) });
  return t('phone.agoShort.hour', { n: Math.floor(seconds / 3600) });
}

function Row({
  pane,
  title,
  state,
  active,
  agentName,
  onOpen,
  onMenu,
  lock,
  now,
  asking,
  helper = false,
}: {
  pane: PaneInfo;
  title: string;
  state: RowState;
  active: boolean;
  agentName: string;
  onOpen: () => void;
  /** Long press or the context key: open this row menu. Absent: no menu. */
  onMenu?: () => void;
  /** The PC keeps this phone from going all the way in this agent: a lock on the row. */
  lock: RuleLimit | null;
  now: number;
  /** The chat waits on a question, not an approval. */
  asking: boolean;
  /** Another agent started this chat: it sits one step in under its parent, with a thin guide line. */
  helper?: boolean;
}) {
  const t = useT();
  const age = ageWords(t, pane.last_output_at, now);
  // The same words as under the header (`phoneStatus`): "Claude · Working · 12s · step 3".
  const note = useProgressNote(pane.id);
  const progressNow = useNow(note !== null && state === 'working');
  const meta = useChatMeta(pane.id);
  const status = phoneStatus(t, { state, note, now: progressNow, asking, sending: meta.sending, doneMs: meta.doneMs, stopped: meta.stopped, total: meta.total });
  const press = useRef(0);
  const held = useRef(false);
  const endPress = () => window.clearTimeout(press.current);
  return (
    <li className={helper ? 'ph-dhelper' : undefined} data-testid={helper ? 'drawer-helper' : undefined}>
      <button
        type="button"
        className="ph-drow"
        data-state={state}
        aria-current={active ? 'true' : undefined}
        aria-haspopup={onMenu ? 'menu' : undefined}
        onPointerDown={(event) => {
          if (!onMenu || (event.pointerType === 'mouse' && event.button !== 0)) return;
          held.current = false;
          endPress();
          press.current = window.setTimeout(() => {
            held.current = true;
            onMenu();
          }, LONG_PRESS_MS);
        }}
        onPointerUp={endPress}
        onPointerLeave={endPress}
        onPointerCancel={endPress}
        onContextMenu={(event) => {
          if (!onMenu) return;
          event.preventDefault();
          held.current = true;
          onMenu();
        }}
        onClick={() => {
          if (held.current) {
            held.current = false;
            return;
          }
          onOpen();
        }}
      >
        <PhoneAgentTile id={pane.agent_type} name={agentName} dot={status.dot} />
        <span className="ph-drow-text">
          <span className="ph-drow-title">{title}</span>
          <span className="ph-drow-state" data-kind={status.kind}>
            {helper ? `${t('phone.drawer.helper')} · ` : ''}{agentName} · {status.text}
          </span>
        </span>
        {age && state !== 'working' && <span className="ph-drow-time">{age}</span>}
        {lock && (
          <svg className="ph-lock" viewBox="0 0 24 24" role="img" aria-label={t(lock === 'off' ? 'phone.lock.off' : lock === 'watch' ? 'phone.lock.watch' : 'phone.lock.answer')} data-lock={lock}>
            <rect x="5" y="11" width="14" height="9" rx="2" />
            <path d="M8 11V8a4 4 0 0 1 8 0v3" />
          </svg>
        )}
      </button>
    </li>
  );
}

export function PhoneDrawer({
  open,
  onClose,
  panes,
  labels,
  agentName,
  attention,
  active,
  bridgeReady,
  companions = [],
  onSelect,
  onSearch,
  onSettings,
  children,
  footExtra,
  locks,
  onStopPane,
  onClosePane,
  closed,
  canReopen = false,
  onReopen,
  usage,
  bridge,
}: {
  open: boolean;
  onClose: () => void;
  /** Agent panes in tab order (no companion panes). */
  panes: PaneInfo[];
  labels: Map<string, string>;
  /** The agent's display name from the registry, for the icon's label. */
  agentName: (agentType: string) => string;
  attention: AttentionSnapshot | null;
  /** The open tab (a pane id, a companion tab or the overview). */
  active: string;
  bridgeReady: boolean;
  companions?: CompanionView[];
  /** A row was tapped: a pane id or a companion tab. */
  onSelect: (tab: string) => void;
  onSearch: () => void;
  /** Kept so callers need not change; the drawer has no Overview any more (chat first). */
  onOverview?: () => void;
  onSettings: () => void;
  /** Night, Review and Focus summaries: cards at the top of the drawer. */
  children?: ReactNode;
  /** A button in the bottom bar, between the PC state and Settings ("Leave my desk"). */
  footExtra?: ReactNode;
  /** Per agent: how far the PC lets this phone go (a lock on its row). Agents with no entry have no limit. */
  locks?: Record<string, RuleLimit | null>;
  /** Stop one agent turn. Without it the row menu has no Stop. */
  onStopPane?: (paneId: string) => Promise<string | null>;
  /** Close one agent (asked about first). Without it the row menu has no Close. */
  onClosePane?: (paneId: string) => void;
  /** The chats closed on the PC (a "Closed" part under the open ones). Absent or empty: no such part. */
  closed?: PhoneClosedChat[];
  /** This phone may bring a closed chat back (`control`). Without it the rows are shown but switched off. */
  canReopen?: boolean;
  /** Brings a closed chat back and opens it. Resolves to null, or one plain sentence saying why not. */
  onReopen?: (id: string) => Promise<string | null>;
  /** The foot's usage line: this month's turns (null until known) and a tap that opens the usage sheet. Absent: no such line. */
  usage?: { turns: number | null; onOpen: () => void };
  /** For the Inbox part (Done today, Team activity) and the "Ready" standby helpers. Absent: no such parts. */
  bridge?: Pick<BridgeClient, 'phoneHelpers' | 'phoneDone' | 'teamCards' | 'phoneTasks'>;
}) {
  const t = useT();
  const [menu, setMenu] = useState<{ paneId: string; title: string } | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [menuError, setMenuError] = useState<string | null>(null);
  const [closedOpen, setClosedOpen] = useState(false);
  const [closedNote, setClosedNote] = useState<string | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  const [now, setNow] = useState(() => Date.now());
  const drag = useRef<{ x: number; y: number } | null>(null);
  const menuRef = useRef(false);

  // The parent passes a new onClose every render; the effect below must not restart (and steal focus) each time.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // Escape closes the row menu first, the drawer second.
      if (menuRef.current) {
        menuRef.current = false;
        setMenu(null);
        setConfirmClose(false);
      } else onCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    // Keyboard and screen reader users land inside the drawer, and go back to what opened it when it closes.
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panelRef.current?.querySelector<HTMLElement>('button')?.focus();
    return () => {
      window.removeEventListener('keydown', onKey);
      before?.focus?.({ preventScroll: true });
    };
  }, [open]);

  menuRef.current = menu !== null;
  if (!open) return null;

  const needs = needsPaneIds(panes, attention);
  const waiting = panes.filter((pane) => needs.has(pane.id));
  const groups = groupByProject(panes, needs);
  const rowFor = (pane: PaneInfo, helper = false) => (
    <Row
      key={pane.id}
      helper={helper}
      pane={pane}
      title={labels.get(pane.id) ?? pane.agent_type}
      state={rowState(pane, needs, attention)}
      active={active === pane.id}
      agentName={agentName(pane.agent_type)}
      now={now}
      asking={isAsking(attention, pane.id)}
      lock={locks?.[pane.id] ?? null}
      onMenu={
        onStopPane || onClosePane
          ? () => {
              setMenuError(null);
              setConfirmClose(false);
              setMenu({ paneId: pane.id, title: labels.get(pane.id) ?? pane.agent_type });
            }
          : undefined
      }
      onOpen={() => onSelect(pane.id)}
    />
  );

  return (
    <div className="ph-drawer-scrim" data-testid="phone-drawer-scrim" onClick={onClose}>
      <aside
        ref={panelRef}
        className="ph-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={t('phone.drawer.title')}
        data-testid="phone-drawer"
        onClick={(event) => event.stopPropagation()}
        onTouchStart={(event) => {
          const touch = event.touches[0];
          drag.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
        }}
        onTouchMove={(event) => {
          const from = drag.current;
          const touch = event.touches[0];
          if (!from || !touch) return;
          if (from.x - touch.clientX >= SWIPE_OPEN_PX && Math.abs(touch.clientY - from.y) < 40) {
            drag.current = null;
            onClose();
          }
        }}
      >
        <button type="button" className="ph-dsearch" onClick={onSearch} disabled={!bridgeReady}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="11" cy="11" r="6.5" />
            <path d="m16 16 4.5 4.5" />
          </svg>
          <span>{t('phone.search')}</span>
        </button>
        <div className="ph-dscroll">
          {children}
          {panes.length === 0 && companions.length === 0 && (!closed || closed.length === 0) && <PhoneQuiet kind="empty" compact />}
          {waiting.length > 0 && (
            <section aria-label={t('phone.needsYou')}>
              <h2 className="ph-dsec ph-dsec--needs">{t('phone.needsYou')}</h2>
              <ul className="ph-dlist" data-testid="drawer-needs">
                {waiting.map((pane) => rowFor(pane))}
              </ul>
            </section>
          )}
          {bridge && <PhoneInboxHome bridge={bridge} bridgeReady={bridgeReady} labels={labels} onOpen={onSelect} inDrawer />}
          {bridge && <PhoneReadyHelpers bridge={bridge} open={open} />}
          {bridge && <PhoneSidebarTasks bridge={bridge} open={open} agentName={(id) => labels.get(id) ?? id} />}
          {groups.map((group) => (
            <section key={group.project} aria-label={group.project}>
              <h2 className="ph-dsec">{group.project}</h2>
              <ul className="ph-dlist" data-testid="drawer-project">
                {nestHelpers(group.panes).map((row) => rowFor(row.pane, row.depth > 0))}
              </ul>
            </section>
          ))}
          {closed && closed.length > 0 && (
            <section aria-label={t('phone.closed.title')} data-testid="drawer-closed">
              <button type="button" className="ph-dclosed-toggle" aria-expanded={closedOpen} onClick={() => setClosedOpen((v) => !v)}>
                <span>{t('phone.sh.closedRow')}</span>
                <span className="ph-dclosed-count">{closed.length}</span>
                <svg className="ph-dclosed-chev" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="m9 6 6 6-6 6" />
                </svg>
              </button>
              {closedOpen && (
                <ul className="ph-dlist">
                  {closed.slice(0, 20).map((chat) => (
                    <li key={chat.id}>
                      <button
                        type="button"
                        className="ph-drow"
                        data-closed="true"
                        disabled={!canReopen || !onReopen}
                        aria-label={t('phone.closed.reopen', { name: chat.title ?? chat.label })}
                        onClick={() => {
                          setClosedNote(null);
                          void onReopen?.(chat.id).then((refused) => {
                            if (refused) setClosedNote(refused);
                          });
                        }}
                      >
                        <PhoneAgentTile id={chat.agent} name={chat.label} />
                        <span className="ph-drow-text">
                          <span className="ph-drow-title">{chat.title ?? t('phone.closed.untitled')}</span>
                          <span className="ph-drow-state">{[chat.folder, ageWords(t, chat.updated_ms, now)].filter(Boolean).join(' · ')}</span>
                        </span>
                        <span className="ph-drow-reopen" aria-hidden="true">
                          {t('phone.sh.reopen')}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {closedOpen && !canReopen && <p className="ph-dclosed-note">{t('phone.closed.needControl')}</p>}
              {closedNote && (
                <p className="ph-dclosed-note" role="alert">
                  {closedNote}
                </p>
              )}
            </section>
          )}
          {companions.length > 0 && (
            <section aria-label={t('phone.companions')}>
              <h2 className="ph-dsec">{t('phone.companions')}</h2>
              <ul className="ph-dlist">
                {companions.map((companion) => (
                  <li key={companion.id}>
                    <button
                      type="button"
                      className="ph-drow"
                      aria-current={active === companionTab(companion.id) ? 'true' : undefined}
                      onClick={() => onSelect(companionTab(companion.id))}
                    >
                      <span className="ph-tile">
                        <Avatar id={companion.avatar} size={22} state={companion.state} name={companion.name} />
                      </span>
                      <span className="ph-drow-text">
                        <span className="ph-drow-title">{companion.name}</span>
                        <span className="ph-drow-state">{stateWord(companion.state)}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
        {menu && (
          <Menu
            point={{ x: 16, y: 96 }}
            align="start"
            className="ph-rowmenu"
            label={menu.title}
            testId="drawer-row-menu"
            onClose={() => {
              setMenu(null);
              setConfirmClose(false);
            }}
          >
            {!confirmClose && onStopPane && (
              <button
                type="button"
                role="menuitem"
                autoFocus
                disabled={!!locks?.[menu.paneId]}
                onClick={() => {
                  void onStopPane(menu.paneId).then((refused) => {
                    if (refused) setMenuError(refused);
                    else setMenu(null);
                  });
                }}
              >
                {t('phone.rowmenu.stop')}
              </button>
            )}
            {!confirmClose && onClosePane && (
              <button type="button" role="menuitem" data-danger onClick={() => setConfirmClose(true)}>
                {t('phone.rowmenu.close')}
              </button>
            )}
            {confirmClose && onClosePane && (
              <>
                <p className="ph-rowmenu-ask">{t('phone.header.closeAsk')}</p>
                <button type="button" role="menuitem" autoFocus onClick={() => setConfirmClose(false)}>
                  {t('phone.header.keep')}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  data-danger
                  onClick={() => {
                    onClosePane(menu.paneId);
                    setMenu(null);
                    setConfirmClose(false);
                  }}
                >
                  {t('phone.header.closeYes')}
                </button>
              </>
            )}
            {menuError && (
              <p className="ph-rowmenu-ask" role="alert">
                {menuError}
              </p>
            )}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenu(null);
                setConfirmClose(false);
              }}
            >
              {t('phone.rowmenu.cancel')}
            </button>
          </Menu>
        )}
        <footer className="ph-dfoot">
          <div className="ph-dleft">
            <div className="ph-dpc" role="status" data-online={bridgeReady || undefined}>
              <span className={`ph-conn${bridgeReady ? '' : ' ph-conn--off'}`} aria-hidden="true" />
              <span>{bridgeReady ? t('phone.sh.pcOn') : t('phone.sh.pcOff')}</span>
            </div>
            {usage && (
              <button type="button" className="ph-dusage" data-testid="drawer-usage" aria-label={t('phone.drawer.usageOpen')} onClick={usage.onOpen}>
                <span>{t('phone.drawer.usage')}</span>
                {usage.turns !== null && <span className="ph-dusage-n">{t('phone.drawer.usageTurns', { count: usage.turns })}</span>}
              </button>
            )}
          </div>
          {footExtra}
          <button type="button" className="ph-iconbtn ph-dsettings" aria-label={t('phone.settings')} onClick={onSettings}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
            </svg>
          </button>
        </footer>
      </aside>
    </div>
  );
}
