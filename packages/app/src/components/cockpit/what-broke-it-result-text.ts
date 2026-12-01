// Plain words for the What broke it result card (SPEC n33 section 3.7). The backend sends the title and the
// subtitle of each finding; this file builds the lines the window writes itself, with the same wording as
// `checkpoints/bisect/words.rs`. Nothing here names an agent except through the labels it is given.
import { kindOf, type FindingView, type SuspectView } from '../../lib/what-broke-it';
import { t } from '../../i18n';
import { backendText } from '../../lib/backendWords';

/** The backend's "Not sure." reasons that allow "Keep looking" (SPEC section 3.5 step 8). */
const BUDGET_REASONS = ['Ran out of runs.', 'Ran out of time.'];

/** `It broke cart.test.ts` / `It broke cart.test.ts and 1 more`. Same rule as `words::broke_line`. */
export function brokeLine(failing: string[]): string {
  if (failing.length === 0) return t('r25.wb.noName');
  if (failing.length === 1) return t('r25.wb.broke', { name: failing[0] });
  return t('r25.wb.brokeMore', { name: failing[0], n: failing.length - 1 });
}

/** The label of a turn whose summary is gone reads as "the agent" inside a sentence. */
function named(agentLabel: string): string {
  return agentLabel === 'An agent' ? t('r25.wb.theAgent') : agentLabel;
}

/** `Undo only turn 7?` */
export function undoTitle(turn: number): string {
  return t('r25.wb.undoTitle', { turn });
}

/** `Undo turn 7` */
export function undoButton(turn: number): string {
  return t('r25.wb.undoButton', { turn });
}

/** The confirm text. `files` is null when the turn's file count is unknown. */
export function undoText(turn: number, files: number | null, agentLabel: string): string {
  const where = files === null ? t('r25.wb.itsFiles') : countFiles(files);
  return t('r25.wb.undoText', { turn, where, agent: named(agentLabel) });
}

/** The refusal that replaces the confirm text. Names the first file and counts the rest. */
export function undoRefusedText(paths: string[]): string {
  if (paths.length === 0) {
    return t('r25.wb.refused');
  }
  if (paths.length === 1) {
    return t('r25.wb.refusedIn', { name: paths[0] });
  }
  return t('r25.wb.refusedMore', { name: paths[0], n: paths.length - 1 });
}

/** `Undone at 14:31.` */
export function undoneLine(atMs: number): string {
  return t('r25.wb.undoneAt', { time: clock(atMs) });
}

/** Local clock time as `14:31`. */
export function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

/** `Last time they passed: 13:42` */
export function lastGoodLine(atMs: number): string {
  return t('r25.wb.lastGood', { time: clock(atMs) });
}

/** `1 file` or `4 files`. */
export function countFiles(n: number): string {
  return t('r25.wb.files', { count: n });
}

/** The "Keep looking" button shows only when the search ran out of runs or time. */
export function canKeepLooking(finding: Pick<FindingView, 'kind' | 'title'>): boolean {
  return kindOf(finding) === 'not_sure' && BUDGET_REASONS.some((reason) => finding.title.includes(reason));
}

/** One line after "Check it again": the tests pass, or the names that still fail. */
export function recheckLine(finding: Pick<FindingView, 'kind' | 'title' | 'failing'>): string {
  if (kindOf(finding) === 'tests_pass') return t('r25.wb.passNow');
  if (finding.failing.length > 0) return t('r25.wb.stillFail', { names: finding.failing.join(', ') });
  return backendText(finding.title);
}

/** One suspect row: `Codex · turn 7` and its sentence (already scrubbed by the backend). */
export function suspectTitle(s: Pick<SuspectView, 'agentLabel' | 'turn'>): string {
  return t('r25.wb.suspect', { agent: backendText(s.agentLabel), turn: s.turn });
}

/** Hides folder paths (Windows drive or home folders) in text that may be copied. */
export function maskPaths(text: string): string {
  return text
    .replace(/[A-Za-z]:[\\/][^\s'"<>|]*/g, '~')
    .replace(/\/(?:home|Users|root)\/[^\s'"<>|]*/g, '~');
}

/**
 * The text of "Copy details": the result in plain lines, with the redacted tail and no folder path.
 * The tail is already redacted by the backend; `maskPaths` is a second guard.
 */
export function detailsText(finding: FindingView): string {
  const lines: string[] = [backendText(finding.title)];
  if (finding.subtitle) lines.push(backendText(finding.subtitle));
  if (kindOf(finding) === 'culprit') lines.push(brokeLine(finding.failing));
  for (const s of finding.suspects) {
    const sentence = s.sentence ? `: ${s.sentence}` : '';
    lines.push(`${suspectTitle(s)}${sentence}`);
  }
  if (finding.tail.trim()) {
    lines.push('', t('r25.wb.tail'), finding.tail.trimEnd());
  }
  return maskPaths(lines.join('\n'));
}

