// The collision sentences Rust writes in English (src-tauri/src/collision/copy.rs, view.rs, advice.rs), in the
// app's language. A sentence that is not one of these stays as it came. English never goes through the rules.
import { getLanguage, t } from '../i18n';
import type { CollisionView } from './collision';

type Rule = [RegExp, (m: RegExpExecArray) => string];
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- keys are checked where the rules are written
const k = (key: string, ...vars: string[]) => (m: RegExpExecArray): string => t(`r23ui.coll.${key}` as any, Object.fromEntries(vars.map((v, i) => [v, m[i + 1]])));
const fixed = (english: string, key: string): Rule => [new RegExp(`^${english.replace(/[.?]/g, '\\$&')}$`), k(key)];

const RULES: Rule[] = [
  [/^Lines (\d+-\d+) overlap\.$/, k('linesOverlap', 'n')],
  [/^Line (\d+) overlaps\.$/, k('lineOverlaps', 'n')],
  [/^Lines (\d+-\d+)$/, k('lines', 'n')],
  [/^Line (\d+)$/, k('line', 'n')],
  fixed('The change is big, so lines were not compared.', 'big'),
  fixed('Both made a new file with this name.', 'bothNew'),
  [/^(.+?) deleted it\. (.+) changed it\.$/, k('deleted', 'first', 'other')],
  fixed('Both changed a file that is not text.', 'binary'),
  fixed('Different places in the file. No clash yet.', 'apart'),
  fixed('They started from different versions, so lines were not compared.', 'differentStart'),
  fixed('They can overwrite each other.', 'overwrite'),
  // "while both worked" is what an older build on another PC still sends.
  [/^They can overwrite each other\. (?:Changed recently|Changed while both worked): (.+)\.$/s, k('overwriteFiles', 'files')],
  fixed('In separate copies.', 'copies'),
  fixed('In the same folder.', 'sameFolder'),
  fixed('Both wrote the same file.', 'sameFile'),
  [/^Finish (.+?) first\. It has stopped working\. Look at its changes and merge them first\. Then (.+) can build on it\.$/, k('adviseDone', 'first', 'other')],
  [/^Finish (.+?) first\. It has changed fewer files, so it is quicker to finish\. Merge it first\. Then (.+) can build on it\.$/, k('adviseSmaller', 'first', 'other')],
  [/^Finish (.+?) first\. It started first\. Merge it first\. Then (.+) can build on it\.$/, k('adviseStarted', 'first', 'other')],
  [/^(.+?) has stopped working\. Ask (.+) to read the file again before it changes more\.$/, k('adviseFolderDone', 'first', 'other')],
  [/^Let (.+?) finish first\. Then ask (.+) to read the file again before it changes more\.$/, k('adviseFolder', 'first', 'other')],
  fixed('Lines not compared', 'fileUnknown'),
  fixed('New in both', 'fileNew'),
  fixed('Deleted in one, changed in the other', 'fileDeleted'),
  fixed('Not a text file', 'fileBinary'),
  fixed('Different places', 'fileApart'),
  fixed('Different starting versions', 'fileStart'),
  fixed('Changed recently', 'fileShared'),
  fixed('Changed while both worked', 'fileShared'),
];

/** A chat name Rust made unique with " (started 14:05)", in the app's language. */
export function sideName(name: string): string {
  if (getLanguage() === 'en') return name;
  return name.replace(/ \(started (\d{2}:\d{2})\)/g, (_m, time: string) => ' ' + t('r24.coll.started', { time }));
}

export function collisionText(text: string): string {
  if (getLanguage() === 'en') return text;
  text = sideName(text);
  for (const [pattern, say] of RULES) {
    const hit = pattern.exec(text);
    if (hit) return say(hit);
  }
  return text;
}

/** The card title, built from its parts: a chat name may itself hold " and ", so the English title is not taken apart. */
export function collisionTitle(view: CollisionView): string {
  if (getLanguage() === 'en') return view.title;
  const [a, b] = view.sides.map((s) => sideName(s.label));
  if (view.level === 'shared_folder') return t('r23ui.coll.titleFolder', { a, b });
  const path = view.files[0]?.path;
  if (!path) return t('r23ui.coll.titleAny', { a, b });
  const files = view.files.length + view.more;
  return files > 1 ? t('r23ui.coll.titleMore', { a, b, path, n: files - 1 }) : t('r23ui.coll.titleOne', { a, b, path });
}
