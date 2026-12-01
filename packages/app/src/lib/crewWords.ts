// Sentences Rust writes in English about crews, the project budget and chat lines, in the app's language.
// The rules are made from the English table (i18n/en/r24words.ts), so the Rust text and its key sit in one place.
// A sentence that is not one of these stays as it came; `backendText` never calls this for English.
import type { MessageKey } from '../i18n/en';
import { r24words } from '../i18n/en/r24words';
import { t } from '../i18n';

/** How the refusal of a used-up project budget begins (the held-message card finds it by this, in the English Rust wrote). */
export const BUDGET_REACHED = 'Project budget reached';

const PLURAL: Record<string, [string, string]> = { 'r24.w.budgetTurns': ['turns', 'turns?'], 'r24.w.budgetMinutes': ['minutes', 'minutes?'] };

const RULES: Array<[RegExp, string, string[]]> = Object.entries(r24words).filter(([key]) => key.startsWith('r24.w.')).map(([key, text]) => {
  const vars: string[] = [];
  let source = text.split(/(\{\w+\})/).map((part) => {
    const name = /^\{(\w+)\}$/.exec(part)?.[1];
    if (!name) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    vars.push(name);
    return /^(n|max)$/.test(name) ? '(\\d+)' : '(.+?)';
  }).join('');
  const plural = PLURAL[key];
  if (plural) source = source.replace(plural[0], plural[1]);
  return [new RegExp(`^${source}$`, 's'), key, vars];
});

/** A text said in the app's language when it is one of the sentences above, else as it came. */
export function crewText(text: string): string {
  for (const [pattern, key, vars] of RULES) {
    const hit = pattern.exec(text);
    if (!hit) continue;
    // A part may be a sentence itself ("is empty", the reason a change breaks the crew).
    const values = Object.fromEntries(vars.map((name, i) => [name, crewText(hit[i + 1])]));
    return t(key as MessageKey, values);
  }
  return text;
}
