// Restoring files and the safety net around it, shared by the History tab and the "Undo last turn"
// palette action: one code path, so both show the same toast with an Undo that puts back what the
// restore replaced.
import { t } from '../../i18n';
import { errorSentence, rawText } from '../../lib/sayError';
import type { Checkpoint, CheckpointsApi, RestoreReport } from '../../lib/cockpit-api';
import { checkpointTitle } from './history-model';
import { markStep } from '../../lib/getting-started';
import { clearReverted, isChangedSince, markReverted, paneFilesTouched } from '../../lib/turn-review';

export interface ToastAction {
  label: string;
  run: () => void;
  /** Set for a question: the note stays until answered and offers this second button. */
  dismissLabel?: string;
}

export type Notify = (text: string, action?: ToastAction) => void;

const errText = (e: unknown): string => (errorSentence(e));

/** Other words for the same toasts (Simple mode says "went back", never "restored"). */
export interface RestoreWords {
  restored: (target: Pick<Checkpoint, 'id' | 'label'>, report: RestoreReport) => string;
  undo: string;
  undone: string;
}

/**
 * Restore `target`, then say so. When the restore saved the current files first (`safetyId`, the
 * "Before undo" checkpoint), the toast carries an Undo that restores exactly that. Returns the
 * report, or null when the restore failed (the toast already says why).
 */
export async function restoreWithUndo(
  api: Pick<CheckpointsApi, 'checkpointRestore'>,
  paneId: string,
  target: Pick<Checkpoint, 'id' | 'label'> & { kind?: string },
  notify: Notify,
  words?: RestoreWords,
  force?: boolean,
): Promise<RestoreReport | null> {
  try {
    const report = await (force ? api.checkpointRestore(paneId, target.id, true) : api.checkpointRestore(paneId, target.id));
    markStep('undo');
    // Changes, Outputs and Review stop listing what the restore put back, and read the files again.
    const paths = report.paths ?? [];
    // Going forward again (to an end-of-turn or a safety point) brings those files back, so they are listed again.
    if (target.kind === 'after' || target.kind === 'undo') clearReverted(paneId, paths);
    else markReverted(paneId, paths);
    paneFilesTouched(paneId);
    const failed = report.failed.length ? t('risk.restore.failedFiles', { n: report.failed.length }) : '';
    const text = words ? words.restored(target, report) : t('risk.restore.done', { title: checkpointTitle(target), failed });
    // Nothing differed: say so, rather than "restored" over identical files.
    if (report.paths?.length === 0 && report.failed.length === 0) {
      notify(t('risk.restore.nothing'));
      return report;
    }
    const safetyId = report.safetyId;
    notify(
      text,
      safetyId
        ? {
            label: words?.undo ?? t('risk.restore.undo'),
            run: () => {
              const back = (replace?: boolean) => {
                (replace ? api.checkpointRestore(paneId, safetyId, true) : api.checkpointRestore(paneId, safetyId)).then(
                  () => {
                    clearReverted(paneId, paths);
                    paneFilesTouched(paneId);
                    notify(words?.undone ?? t('risk.restore.undone'));
                  },
                  (e) => (isChangedSince(e) ? askReplace(e, notify, () => back(true)) : notify(errText(e))),
                );
              };
              back();
            },
          }
        : undefined,
    );
    return report;
  } catch (e) {
    if (isChangedSince(e)) askReplace(e, notify, () => void restoreWithUndo(api, paneId, target, notify, words, true));
    else notify(errText(e));
    return null;
  }
}

/** "a, b, c and N more": up to 3 names, the rest counted. */
export function fileNames(all: string[]): string {
  const named = all.slice(0, 3).join(', ');
  return all.length > 3 ? t('risk.restore.more', { files: named, n: all.length - 3 }) : named;
}

/**
 * The files a restore to `target` would touch: those changed by the newer save points (each row's own diff,
 * the nearest 8). Best effort: any failure just means the sheet names no files.
 */
export async function filesAfter(
  api: Partial<Pick<CheckpointsApi, 'checkpointDiff'>>,
  paneId: string,
  items: Pick<Checkpoint, 'id' | 'files'>[],
  target: Pick<Checkpoint, 'id'>,
): Promise<string[]> {
  const at = items.findIndex((c) => c.id === target.id);
  if (at <= 0 || !api.checkpointDiff) return [];
  const newer = items.slice(0, at).filter((c) => c.files > 0).slice(-8);
  const lists = await Promise.all(newer.map((c) => api.checkpointDiff!(paneId, c.id).catch(() => [])));
  return [...new Set(lists.flat().map((f) => f.path))];
}

/** The restore waits because newer edits would be lost: ask, naming them, and replace them only on a click. */
function askReplace(e: unknown, notify: Notify, replace: () => void): void {
  const all = rawText(e).split('lost in: ')[1]?.split(' | ') ?? [];
  // A toast holds a few names; the rest are counted.
  notify(t('risk.restore.changed', { files: fileNames(all) }), { label: t('risk.restore.replace'), run: replace, dismissLabel: t('risk.restore.leave') });
}
