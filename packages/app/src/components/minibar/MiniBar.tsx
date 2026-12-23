import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type WheelEvent } from 'react';
import type { PaneInfo } from '../../lib/tauri-types';
import { t, useT } from '../../i18n';
import { paneHeading } from '../cockpit/titles';
import '../../styles/individual-mode.css';

export interface MiniBarProps {
  panes: PaneInfo[];
  /** The Undo toast is up. */
  toast: boolean;
  onFocusPane: (id: string) => void;
  /** Close one agent: its pane and, by the app's setting, the helpers it started. */
  onClosePane?: (id: string) => void;
  /** The width (logical px) the bar wants so every chip fits; the window grows up to the screen, then the strip scrolls. */
  onWantWidth?: (px: number) => void;
  onNew: () => void;
  onBack: () => void;
  /** Opens Settings (its own window in Individual mode). Absent: no Settings button. */
  onSettings?: () => void;
  onUndo: () => void;
  /** A line that says what just happened (a chat was closed), with Undo when it can be undone. Shown in place of the mode toast. */
  notice?: { text: string; onUndo?: () => void } | null;
  /** The friendly name of an agent id (the registry's label). Absent: the id, tidied. */
  labelOf?: (agentId: string) => string;
}

/** Last folder name of a path, either slash style. */
export function projectName(cwd: string): string {
  const parts = cwd.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? '';
}

export function agentName(id: string): string {
  return id ? id.charAt(0).toUpperCase() + id.slice(1).replace(/_/g, ' ') : 'Agent';
}

/** Agents that wait on the person (a question, an error) first; the rest keep their order. */
export function needsYouFirst(panes: PaneInfo[]): PaneInfo[] {
  const needs = (p: PaneInfo) => p.status === 'waiting_input' || p.status === 'error';
  return [...panes.filter(needs), ...panes.filter((p) => !needs(p))];
}

/** The strip that stays on screen in Individual mode: a chip per agent, New, Back, and the 8 s Undo. */
export function MiniBar({ panes, toast, onFocusPane, onClosePane, onWantWidth, onNew, onBack, onSettings, onUndo, notice, labelOf = agentName }: MiniBarProps) {
  const t = useT();
  const barRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const [fade, setFade] = useState({ start: false, end: false });

  const measure = useCallback(() => {
    const el = stripRef.current;
    if (!el) return;
    const start = el.scrollLeft > 1;
    const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setFade((f) => (f.start === start && f.end === end ? f : { start, end }));
  }, []);

  // Ask the window for the width every chip needs; New and Back keep their share, the strip takes the rest.
  useLayoutEffect(() => {
    const bar = barRef.current;
    const strip = stripRef.current;
    if (strip && bar && onWantWidth && strip.scrollWidth > 0) onWantWidth(bar.clientWidth - strip.clientWidth + strip.scrollWidth);
    measure();
  }, [panes, toast, notice, onWantWidth, measure]);

  useEffect(() => {
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [measure]);

  // Most mice only turn the wheel vertically: send it sideways along the strip.
  const onWheel = (e: WheelEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (el.scrollWidth <= el.clientWidth) return;
    const dx = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (dx === 0) return;
    el.scrollLeft += dx;
    measure();
  };

  // Delete or Backspace on a focused chip closes it too (the x is the visible way).
  const onChipKey = (e: KeyboardEvent<HTMLElement>, id: string) => {
    const onChip = (e.target as HTMLElement).classList.contains('mb-chip');
    if ((e.key === 'Delete' || e.key === 'Backspace') && onClosePane && onChip) {
      e.preventDefault();
      onClosePane(id);
    }
  };

  return (
    <div className="mb" role="toolbar" aria-label={t('r21.sw.individualMode')} ref={barRef}>
      {onSettings && (
        <button type="button" className="mb-btn mb-btn--icon" title={t('sidebar.settings')} aria-label={t('sidebar.settings')} onClick={onSettings}>
          <svg width={16} height={16} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="8" cy="8" r="2.1" />
            <path d="M7 1.6h2l.4 1.7 1.3.6 1.5-.9 1.4 1.4-.9 1.5.6 1.3 1.7.4v2l-1.7.4-.6 1.3.9 1.5-1.4 1.4-1.5-.9-1.3.6L9 14.4H7l-.4-1.7-1.3-.6-1.5.9-1.4-1.4.9-1.5-.6-1.3-1.7-.4V7l1.7-.4.6-1.3-.9-1.5 1.4-1.4 1.5.9 1.3-.6z" />
          </svg>
        </button>
      )}
      {toast || notice ? (
        <div className="mb-toast" role="status">
          <span title={notice?.text ?? t('r21.sw.eachAgentNowHas')}>{notice?.text ?? t('r21.sw.eachAgentNowHas')}</span>
          {(!notice || notice.onUndo) && <button type="button" className="mb-link" onClick={notice?.onUndo ?? onUndo}>
            {t('minibar.undo')}
          </button>}
        </div>
      ) : panes.length === 0 ? (
        <>
          <span className="mb-empty" title={t('r21.sw.noAgentsYet')}>{t('r21.sw.noAgentsYet')}</span>
          <button type="button" className="mb-btn" title={t('minibar.newTip')} onClick={onNew}>
            {t('minibar.start')}
          </button>
        </>
      ) : (
        <>
          <div className={`mb-chips-wrap${fade.start ? ' mb-fade-start' : ''}${fade.end ? ' mb-fade-end' : ''}`}>
            <div className="mb-chips" ref={stripRef} onWheel={onWheel} onScroll={measure}>
              {needsYouFirst(panes).map((p) => {
                const proj = projectName(p.cwd);
                const agent = labelOf(p.agent_type);
                const name = paneHeading(p, agent).primary;
                const needs = p.status === 'waiting_input' || p.status === 'error';
                return (
                  <span key={p.id} className="mb-chip-slot" onKeyDown={(e) => onChipKey(e, p.id)}>
                    <button
                      type="button"
                      className="mb-chip"
                      // The whole name and folder, for when the chip is cut short.
                      title={`${name === agent ? '' : `${name} · `}${agent}${proj ? ` · ${proj}` : ''}: ${t(`minibar.state.${p.status}`)}${p.lane === 'acp' ? ` · ${t('minibar.chat')}` : ''}`}
                      data-needs={needs ? '' : undefined}
                      onFocus={(e) => e.currentTarget.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })}
                      onClick={() => onFocusPane(p.id)}
                    >
                      <span className={`mb-dot mb-dot--${p.status}`} aria-hidden="true" />
                      <span className="mb-chip-name">{name}</span>
                      {proj && <span className="mb-chip-proj">{proj}</span>}
                    </button>
                    {onClosePane && (
                      <button
                        type="button"
                        className="mb-chip-x"
                        aria-label={t('minibar.closeAgent', { name: `${name}${proj ? ` ${proj}` : ''}` })}
                        title={t('r21.sw.closeThisAgent')}
                        onClick={(e) => {
                          e.stopPropagation();
                          onClosePane(p.id);
                        }}
                      >
                        ×
                      </button>
                    )}
                  </span>
                );
              })}
            </div>
          </div>
          <button type="button" className="mb-btn" title={t('minibar.newTip')} onClick={onNew}>
            {t('minibar.new')}
          </button>
        </>
      )}
      <button type="button" className="mb-btn" title={t('minibar.backTip')} aria-label={t('minibar.backTip')} onClick={onBack}>
        {t('lookFeel.backToWindow')}
      </button>
    </div>
  );
}
