// The activity line of a turn: consecutive tool rows fold into one line ("Read 6 files · Ran 2 commands"). This file
// groups a turn's steps and writes that line. Pure code.
import type { ToolCallItem, ToolStep, TurnStep } from '../../lib/sessionChatModel';
import { classifyTool, type ToolKind } from '../../lib/chatToolKinds';
import { distinctPaths } from '../../lib/samePath';
import { formatDuration } from './chatFormat';
import { t } from '../../i18n';
import { questionsOfCall } from './questionCall';

/** A run of tool rows (one activity line), or one other step (text, a notice, a helper row). */
export type Segment = { kind: 'activity'; id: string; steps: ToolStep[] } | { kind: 'step'; step: TurnStep };

/** A helper row, or a question the agent asks the person, is never folded into a line: it is a row of its own. */
/** `hidden`: steps the view draws as nothing (Summary); they must not split one run of tool rows into many lines. */
export function segmentSteps(steps: readonly TurnStep[], hidden?: (step: TurnStep) => boolean): Segment[] {
  const out: Segment[] = [];
  for (const step of steps) {
    if (hidden?.(step)) continue;
    if (step.kind === 'tool' && !step.call.helper && !questionsOfCall(step.call)) {
      const last = out[out.length - 1];
      if (last?.kind === 'activity') last.steps.push(step);
      else out.push({ kind: 'activity', id: step.id, steps: [step] });
    } else {
      out.push({ kind: 'step', step });
    }
  }
  return out;
}

export function kindOfCall(call: ToolCallItem): ToolKind {
  return classifyTool({ name: call.name, summary: call.summary, input: call.input, writes: call.writes, helper: call.helper });
}

export interface ActivityCount {
  kind: ToolKind;
  count: number;
}

const FILE_KINDS = new Set<ToolKind>(['read', 'edit', 'write']);

/**
 * How many of each kind, in the order each kind first came. For reads and edits a file counts once however often it
 * was touched; a call with no path counts once.
 */
export function countActivity(steps: readonly ToolStep[]): ActivityCount[] {
  const slots = new Map<ToolKind, { paths: Set<string>; loose: number }>();
  for (const step of steps) {
    const kind = kindOfCall(step.call);
    let slot = slots.get(kind);
    if (!slot) {
      slot = { paths: new Set(), loose: 0 };
      slots.set(kind, slot);
    }
    const paths = (step.call.paths ?? []).filter((path) => typeof path === 'string' && path !== '');
    if (FILE_KINDS.has(kind) && paths.length > 0) for (const path of paths) slot.paths.add(path);
    else slot.loose += 1;
  }
  return [...slots].map(([kind, slot]) => ({ kind, count: distinctPaths(slot.paths).length + slot.loose }));
}

const WORDS: Record<ToolKind, (count: number) => string> = {
  read: (n) => t('r9.act.read', { count: n }),
  search: (n) => t('r9.act.search', { count: n }),
  edit: (n) => t('r9.act.edit', { count: n }),
  write: (n) => t('r9.act.write', { count: n }),
  run: (n) => t('r9.act.run', { count: n }),
  web: (n) => t('r9.act.web', { count: n }),
  helper: (n) => t('minion.activity.started', { count: n }),
  other: (n) => t('r9.act.other', { count: n }),
};

/** How many rows of each kind ended in an error. A row with no status (read off the screen) never counts. */
function failedByKind(steps: readonly ToolStep[]): Map<ToolKind, number> {
  const failed = new Map<ToolKind, number>();
  for (const step of steps) {
    if (step.status !== 'error' || step.refused) continue;
    const kind = kindOfCall(step.call);
    failed.set(kind, (failed.get(kind) ?? 0) + 1);
  }
  return failed;
}

/** One group of the summary, split so the failed part can be styled: "Ran 2 commands" and "(1 failed)". */
export interface SummaryPart {
  text: string;
  failed: string | null;
}

export function activitySummaryParts(steps: readonly ToolStep[]): SummaryPart[] {
  const failed = failedByKind(steps);
  return countActivity(steps).map((part) => {
    const group = steps.filter((step) => kindOfCall(step.call) === part.kind);
    // Every call of the kind was refused by the person: nothing was done, so it does not read "Edited 1 file".
    if (group.every((step) => step.refused)) return { text: t('pending.actRefused'), failed: null };
    const n = failed.get(part.kind) ?? 0;
    return { text: WORDS[part.kind](part.count), failed: n > 0 ? t('r9.act.failed', { n }) : null };
  });
}

/** "Read 6 files · Ran 2 commands (1 failed) · Edited 3 files". */
export function activitySummary(steps: readonly ToolStep[]): string {
  return activitySummaryParts(steps)
    .map((part) => (part.failed === null ? part.text : `${part.text} ${part.failed}`))
    .join(' · ');
}

/** What a shell command reads like in a one-line list: its first statement, without option noise, home folder as ~, cut short. */
export function shortCommand(command: string): string {
  const flat = command.replace(/\s+/g, ' ').trim();
  const cut = flat.search(/ ?(;|\||&&)/);
  const first = (cut > 0 ? flat.slice(0, cut) : flat)
    .replace(/ -(ErrorAction|Depth) \S+/gi, '')
    .replace(/\$env:USERPROFILE\\?/gi, '~/')
    .replace(/\\/g, '/');
  const text = first.length > 70 ? first.slice(0, 69) + '…' : first;
  return cut > 0 && !text.endsWith('…') ? text + ' …' : text;
}

/** The words of a call in a one-line list: a shell command is shortened, the full text stays in the tooltip. */
export function callWords(call: ToolCallItem): string {
  const said = kindOfCall(call) === 'run' ? shortCommand(call.summary) : call.summary;
  if (said.trim().toLowerCase() !== call.name.trim().toLowerCase()) return (call.name + ' ' + said).trim();
  // Some agents give only the tool's name as its summary ("read read"): the file it works on is a better word, else the name once.
  const file = call.paths?.[0]?.split(/[\\/]/).pop();
  return file ? `${call.name.charAt(0).toUpperCase()}${call.name.slice(1)} ${file}` : call.name;
}

/** The label of the newest running row: its name and summary ("Bash npm test"), or null when none runs. */
export function runningLabel(steps: readonly ToolStep[]): string | null {
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i]!;
    if (step.status === 'running') return callWords(step.call);
  }
  return null;
}

/** Milliseconds from the first row's start to the last row's end, when both times are known; else null. */
export function activitySpanMs(steps: readonly ToolStep[]): number | null {
  if (steps.length === 0) return null;
  const first = steps[0]!;
  const last = steps[steps.length - 1]!;
  const start = Date.parse(first.call.at ?? '');
  const end = Date.parse(last.result?.at ?? last.call.at ?? '');
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return null;
  return end - start;
}

/** The words of one step in the live list: the tool's name and what it works on ("Edit src/a.ts"). */
export function stepLabel(step: ToolStep): string {
  return callWords(step.call);
}

/** Milliseconds one step took, when it has both times; else null. */
export function stepElapsedMs(step: ToolStep): number | null {
  const start = Date.parse(step.call.at ?? '');
  const end = Date.parse(step.result?.at ?? '');
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return null;
  return end - start;
}

/** The folded line of a finished turn: "Done in 14s · 4 steps" (no time when the rows carry none). */
export function doneSummary(steps: readonly ToolStep[]): string {
  const span = activitySpanMs(steps);
  const count = t('r9.act.step', { count: steps.length });
  const failed = steps.filter((step) => step.status === 'error' && !step.refused).length;
  // Steps that failed never read as "Done".
  if (failed > 0) return `${span !== null ? `${formatDuration(span)} · ` : ''}${count} ${t('r9.act.failed', { n: failed })}`;
  return span !== null ? t('r9.act.doneIn', { time: formatDuration(span), steps: count }) : t('r9.act.done', { steps: count });
}
