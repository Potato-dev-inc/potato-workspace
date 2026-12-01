// Whether the session rail is shown: closed until the person opens it (remembered), the window being wide enough,
// the `]` key, and a click that asks for a view inside it. Storage can be blocked (private window), so every read and write is guarded.
import { useCallback, useEffect, useState } from 'react';
import { useLayout } from '../../../lib/panel-widths';
import { useFocusMode } from '../../../lib/focus-mode';
import { forgetPanelAsk, isPanelAsked, onPanelAsked } from '../../../lib/task-view';

export const RAIL_KEY = 'pm.sessionRail.open';

function readOpen(): boolean {
  try {
    return window.localStorage.getItem(RAIL_KEY) === '1';
  } catch {
    return false;
  }
}

function writeOpen(open: boolean): void {
  forgetPanelAsk();
  try {
    window.localStorage.setItem(RAIL_KEY, open ? '1' : '0');
  } catch {
    // The choice just is not remembered.
  }
}

/** A key press in a place where typing a character is the point. */
export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== 'string') return false;
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
}

export interface RailLayout {
  /** The person wants the rail. */
  open: boolean;
  /** The window leaves the chat at least 480 px beside the narrowest panel. */
  fits: boolean;
  /** Show it: open and fits. */
  visible: boolean;
  toggle: () => void;
  /** Hide it (dragging the edge under the snap width). */
  close: () => void;
}

export function useRailLayout(): RailLayout {
  const [open, setOpen] = useState(() => isPanelAsked() || readOpen());
  useEffect(() => onPanelAsked(() => setOpen(true)), []);
  const fits = useLayout().railFits;
  const focus = useFocusMode();

  const toggle = useCallback(() => {
    setOpen((was) => {
      writeOpen(!was);
      return !was;
    });
  }, []);

  const close = useCallback(() => {
    setOpen(false);
    writeOpen(false);
  }, []);

  useEffect(() => {
    if (!fits) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== ']' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || e.isComposing) return;
      if (isTypingTarget(e.target)) return;
      toggle();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fits, toggle]);

  return { open, fits, visible: open && fits && !focus, toggle, close };
}
