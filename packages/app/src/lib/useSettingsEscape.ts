// Escape leaves Settings (the inline view's Back, the Settings window's Close), unless something nearer owns the key:
// the palette or a confirm sheet (they handle it first), a search box with text (Escape clears it), or a field being
// typed into (Escape leaves the field; a second Escape leaves Settings).
import { useEffect, useRef, type RefObject } from 'react';

/** True for a field where Escape means "stop editing", not "leave Settings". */
function isEditing(target: EventTarget | null): target is HTMLElement {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (!(target instanceof HTMLInputElement)) return false;
  // Search keeps its own Escape (clear the text); other inputs are typed into.
  return !['checkbox', 'radio', 'button', 'submit', 'range'].includes(target.type);
}

export function useSettingsEscape(host: RefObject<HTMLElement | null>, onLeave: () => void): void {
  const leave = useRef(onLeave);
  leave.current = onLeave;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      if (host.current?.querySelector('[role="dialog"]') || document.querySelector('.ck-scrim')) return;
      const target = e.target;
      if (target instanceof HTMLInputElement && target.type === 'search' && target.value !== '') return;
      if (isEditing(target)) {
        target.blur();
        return;
      }
      e.preventDefault();
      leave.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [host]);
}
