// Sentences Rust writes in English (agent checks, live-update lines, Plans and Scores notes), shown in the app's language.
// A sentence that is not one of these stays as it came. English never goes through the rules.
import { getLanguage, t } from '../i18n';
import { canaryText } from './canaryWords';
import { crewText } from './crewWords';
import { r25words } from '../i18n/en/r25words';

type Say = (m: RegExpExecArray) => string;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- keys are checked where the rules are written
const k = (key: string, vars?: (m: RegExpExecArray) => Record<string, string | number>): Say => (m) => t(key as any, vars?.(m));
const same = (key: string): [RegExp, Say] => [new RegExp(`^${EN[key].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`), k(key)];

// Fixed English sentences (the first column is the exact Rust text).
const EN: Record<string, string> = {
  'r21.w.installedPress': 'Installed. Press Test to check it can answer.',
  'r21.w.installed': 'Installed.',
  'r21.w.needsSignIn': 'It needs you to sign in first.',
  'r21.w.tooSlow': 'It is taking too long to answer.',
  'r21.w.askedPermission': 'It stopped to ask for permission instead of answering.',
  'r21.w.emptyAnswer': 'It ran but gave an empty answer.',
  'r21.w.answered': 'Ready. It answered the test question.',
  'r21.w.cannotTest': 'This agent cannot be tested automatically. Open it and say hello instead.',
  'r21.w.unknownAgent': 'Potato Workspace does not know this agent.',
  'r21.w.cantReport': "This agent can't report to Potato Workspace directly. Potato Workspace reads its screen.",
  'r21.w.liveOff': 'Live updates are off.',
  'r21.w.codexNote': 'Potato Workspace adds a small file to .codex in each project; Codex asks you to review it once per folder.',
  'r21.w.warm.dialog': 'it stops at a trust or approval prompt (open it once yourself first)',
  'r21.w.warm.untested': 'this version of it has not been tested with Potato Workspace yet',
  'r21.w.warm.attention': 'it stops at a login or update screen (finish that once yourself)',
  'r21.w.warm.dead': 'it exited right after starting',
  'r21.w.warm.exited': 'it started fine, then exited by itself',
  'r21.w.warm.timeout': 'it never reached its input box',
  'r21.w.warm.claim': 'it was not ready when a run asked for it',
  'r21.w.limitsNow': 'Counting limits from now on. Earlier limits were not recorded.',
  'r21.w.tokensPlans': 'Tokens are not counted. Only usage an agent reports itself would show here.',
  'r21.w.undoNow': 'Counting Undo from now on.',
  'r21.w.tokensScores': 'Tokens are not counted. Only usage an agent reports itself could show here, and it is not saved per turn.',
  'r23ui.w.defaultAccount': 'Default account',
  'r21.w.noTurnsProject': 'No turns have been recorded for this project yet.',
  // The routine form's refusals (routines/model.rs, engine.rs).
  'r23ui.rt.name': 'Give it a name.',
  'r23ui.rt.step': 'Add at least one step.',
  'r23ui.rt.time': 'Pick a time like 09:00.',
  'r23ui.rt.days': 'Pick days from Monday to Sunday.',
  'r23ui.rt.chat': 'Pick the chat to wait for.',
  'r23ui.rt.agent': 'Pick an agent.',
  'r23ui.rt.project': 'Pick a project.',
  'r23ui.rt.task': 'Write the task.',
  'r23ui.rt.message': 'Write the message to send.',
  'r23ui.rt.tell': 'Write what to tell you.',
  'r23ui.rt.order': 'Start an agent before a step that waits for it or writes to it.',
  'r23ui.rt.gone': 'That routine is gone.',
  'r23ui.rt.running': 'It is already running.',
  // The Review Desk's reasons for a switched-off button, and its refusals (review_desk/).
  'r11.rd.paneClosed': "The agent's pane is closed.",
  'r24.rd.why.closedUndo': "The agent's pane is closed. Use History to undo.",
  'r24.rd.why.stillWorking': "The agent is still working.",
  'r24.rd.why.noSave': "No save point before this work. Use History to undo.",
  'r24.rd.why.otherChanged': "Another agent changed this folder since this work started. Use History to undo.",
  'r24.rd.why.changed': "This changed since you looked. Look again.",
  'r24.rd.why.gone': "This is no longer waiting for review.",
  'r24.rd.why.busy': "An action on this item is already running.",
  'r24.rd.why.finishFirst': "Finish the one in progress first",
};

/**
 * One rule per `r25.b.*` sentence; its `{x}` holes take any text, which is translated too when it is itself a known
 * sentence ("Not sure. Ran out of runs."). Fixed sentences first, then the templates with the most fixed text.
 */
function r25Rules(): Array<[RegExp, Say]> {
  const literal = (s: string) => s.replace(/\{\w+\}/g, '').length;
  return Object.entries(r25words)
    .filter(([key]) => key.startsWith('r25.b.'))
    .sort(([, a], [, b]) => Number(a.includes('{')) - Number(b.includes('{')) || literal(b) - literal(a))
    .map(([key, text]) => {
      const names: string[] = [];
      const source = text
        .split(/\{(\w+)\}/)
        .map((piece, i) => (i % 2 ? (names.push(piece), '(.+?)') : piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
        .join('');
      return [new RegExp(`^${source}$`), k(key, (m) => Object.fromEntries(names.map((name, i) => [name, backendText(m[i + 1])])))];
    });
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** "24 November 2026" -> "2026年11月24日" (a day the backend wrote in English). Anything else stays. */
function day(text: string): string {
  const m = /^(\d{1,2}) (\w+) (\d{4})$/.exec(text);
  const at = m ? MONTHS.indexOf(m[2]) : -1;
  return m && at >= 0 ? `${m[3]}年${at + 1}月${+m[1]}日` : text;
}
const n = (m: RegExpExecArray, i = 1): number => +m[i];

const RULES: Array<[RegExp, Say]> = [
  ...Object.keys(EN).map(same),
  [/^The name can be at most (\d+) letters\.$/, k('r23ui.rt.nameMax', (m) => ({ n: n(m) }))],
  [/^Keep it under (\d+) letters\.$/, k('r23ui.rt.textMax', (m) => ({ n: n(m) }))],
  [/^You can have at most (\d+) routines and chains\.$/, k('r23ui.rt.countMax', (m) => ({ n: n(m) }))],
  [/^A workflow can have at most (\d+) steps\.$/, k('r23ui.rt.stepsMax', (m) => ({ n: n(m) }))],
  // The sign-in lines of the agent definitions ("Set up agents").
  [/^Open (.+) and type (\/[\w-]+)$/, k('r23ui.signIn.openType', (m) => ({ name: m[1], command: m[2] }))],
  [/^Run: (.+)$/, k('r23ui.signIn.run', (m) => ({ command: m[1] }))],
  [/^Start (.+) and follow its own sign-in steps\.$/, k('r23ui.signIn.startFollow', (m) => ({ name: m[1] }))],
  [/^Start (.+) and type (\/[\w-]+)\.$/, k('r23ui.signIn.startType', (m) => ({ name: m[1], command: m[2] }))],
  [/^Run (.+) and enter your (.+) API key\.$/, k('r23ui.signIn.runKey', (m) => ({ command: m[1], name: m[2] }))],
  [/^Found it, but it did not start properly: (.+)$/s, k('r21.w.didNotStartProperly', (m) => ({ why: m[1] }))],
  [/^It failed: (.+)$/s, k('r21.w.failed', (m) => ({ why: m[1] }))],
  [/^Untested (.+) version\. Live updates stay watch only\.$/, k('r21.w.untestedVersion', (m) => ({ label: m[1] }))],
  [/^Connected\. (.+) tells Potato Workspace when it starts, asks and finishes\. Watch only: Potato Workspace still decides from the screen\.$/, k('r21.w.connected', (m) => ({ label: m[1] }))],
  [/^Turns on when you open (.+) in a project\. .+ then asks for your OK once per project\.$/, k('r21.w.turnsOnReview', (m) => ({ label: m[1] }))],
  [/^Turns on the next time you open (.+)\.$/, k('r21.w.turnsOnNext', (m) => ({ label: m[1] }))],
  [/^This project shares its (.+) settings in git, so Potato Workspace doesn't change them\.$/, k('r21.w.sharedInGit', (m) => ({ label: m[1] }))],
  [/^Waiting for you to trust this folder in (.+)\.$/, k('r21.w.waitTrust', (m) => ({ label: m[1] }))],
  [/^Needs your OK in (.+)\.$/, k('r21.w.needsOk', (m) => ({ label: m[1] }))],
  [/^it would not start \((.*)\)$/s, k('r21.w.warm.spawn', (m) => ({ why: m[1] }))],
  [/^Counting limits since (.+)\. Earlier limits were not recorded\.$/, k('r21.w.limitsSince', (m) => ({ day: day(m[1]) }))],
  [/^Counting limits since (.+)\.$/, k('r21.w.limitsSinceShort', (m) => ({ day: day(m[1]) }))],
  [/^(\d+) limits? ha(?:s|ve) no end time, so no waiting time is added for it\.$/, k('r21.w.noEnd', (m) => ({ count: n(m) }))],
  [/^(\d+) turns? had no file information, so (?:they|it) add(?:s)? no files\.$/, k('r21.w.noFileInfo', (m) => ({ count: n(m) }))],
  [/^(\d+) records? could not be read\. (?:Its|Their) turns are not counted\.$/, k('r21.w.unreadable', (m) => ({ count: n(m) }))],
  [/^Counting Undo since (.+)\. Earlier undos were not recorded\.$/, k('r21.w.undoSince', (m) => ({ day: day(m[1]) }))],
  [/^Counting Undo since (.+)\.$/, k('r21.w.undoSinceShort', (m) => ({ day: day(m[1]) }))],
  [/^(\d+) turns? had no summary, so (?:they are|it is) left out of Undone and Asked you\.$/, k('r21.w.noSummary', (m) => ({ count: n(m) }))],
  [/^(\d+) of (\d+) turns had checks\. Checks count only when a run is started with them\.$/, k('r21.w.checksOf', (m) => ({ with: n(m), total: n(m, 2) }))],
  ...r25Rules(),
];

export function backendText(text: string | null | undefined): string {
  if (!text) return text ?? '';
  if (getLanguage() === 'en') return text;
  for (const [pattern, say] of RULES) {
    const hit = pattern.exec(text);
    if (hit) return say(hit);
  }
  return canaryText(crewText(text));
}
