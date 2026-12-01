// A file clicked in the right panel, as a pane of the dock (TaskColumn): the same FileTab, changes first. Closing,
// replacing, folding or filling the pane keeps unsaved edits (lib/file-drafts, and the tab `file-tabs` gives them).
import type { KeyboardEvent } from 'react';
import { closeDockPane, type FilePaneRef } from '../../lib/task-view';
import { FileTab } from './FileTab';

/** Esc closes the dock's file. It is left to what has its own Esc: a text box, a menu, a card, a diff with picked lines (it clears them), another dock pane. */
export function closeFileOnEsc(e: KeyboardEvent<HTMLElement>, paneId: string): boolean {
  if (e.key !== 'Escape' || e.defaultPrevented) return false;
  const from = e.target as HTMLElement;
  if (from.closest('input, textarea, select, [contenteditable="true"], [role="menu"], [role="dialog"], .tk-pane:not([data-slot="file"])')) return false;
  if (from.closest('[role="listbox"]')?.querySelector('[aria-selected="true"]')) return false;
  e.preventDefault();
  closeDockPane(paneId, 'file');
  return true;
}

export function FileDock({ paneId, file, canTell, refreshKey }: { paneId: string; file: FilePaneRef; canTell: boolean; refreshKey: string }) {
  return (
    <div className="ck-filedock" data-testid="file-dock" onKeyDown={(e) => void closeFileOnEsc(e, paneId)}>
      <FileTab key={file.path} paneId={paneId} path={file.path} canTell={canTell} refreshKey={refreshKey} goTo={file.goTo} preferChanges />
    </div>
  );
}
