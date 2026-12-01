// Live-test run 22: backend sentences shown in zh-TW, one word for "review", and a finished turn that says "done".
import { afterEach, describe, expect, it } from 'vitest';
import { setLanguagePref, t } from '../i18n';
import { useEnglish } from '../i18n/test-utils';
import { zhTW } from '../i18n/zh-TW';
import { backendText } from './backendWords';
import type { CollisionView } from './collision';
import { collisionText, collisionTitle } from './collisionWords';
import { turnSentence } from './turn-sentence';

afterEach(() => useEnglish());

/** Latin words left once the names, paths and commands that stay as they are have been removed. */
const english = (s: string, keep: string[] = []) => keep.reduce((out, k) => out.split(k).join(''), s).match(/[A-Za-z]{2,}/g);

describe('run 22 words', () => {
  it('translates every collision sentence Rust writes', () => {
    setLanguagePref('zh-TW', false);
    const rust = [
      'Lines 40-80 overlap.',
      'Line 40 overlaps.',
      'The change is big, so lines were not compared.',
      'Both made a new file with this name.',
      'fake_a deleted it. fake_b changed it.',
      'Both changed a file that is not text.',
      'Different places in the file. No clash yet.',
      'They started from different versions, so lines were not compared.',
      'They can overwrite each other.',
      'They can overwrite each other. Changed recently: x.txt.',
      'In separate copies.',
      'In the same folder.',
      'Both wrote the same file.',
      'Finish fake_a first. It has stopped working. Look at its changes and merge them first. Then fake_b can build on it.',
      'Finish fake_a first. It has changed fewer files, so it is quicker to finish. Merge it first. Then fake_b can build on it.',
      'Finish fake_a first. It started first. Merge it first. Then fake_b can build on it.',
      'fake_a has stopped working. Ask fake_b to read the file again before it changes more.',
      'Let fake_a finish first. Then ask fake_b to read the file again before it changes more.',
      'Lines 40-80',
      'Line 4',
      'Lines not compared',
      'New in both',
      'Deleted in one, changed in the other',
      'Not a text file',
      'Different places',
      'Different starting versions',
      'Changed recently',
    ];
    for (const s of rust) expect(english(collisionText(s), ['fake_a', 'fake_b', 'x.txt']), s).toBeNull();
  });

  it('builds the collision title from the names, so a name with "and" in it stays whole', () => {
    const view = { level: 'same_file', title: 'as Rust wrote it', sides: [{ label: 'Rock and roll' }, { label: 'B2' }], files: [{ path: 'x.txt' }, { path: 'y.txt' }], more: 1 } as unknown as CollisionView;
    expect(collisionTitle(view)).toBe('as Rust wrote it');
    setLanguagePref('zh-TW', false);
    expect(collisionTitle(view)).toContain('Rock and roll');
    expect(english(collisionTitle(view), ['Rock and roll', 'B2', 'x.txt'])).toBeNull();
    expect(english(collisionTitle({ ...view, level: 'shared_folder' }), ['Rock and roll', 'B2'])).toBeNull();
  });

  it('translates the version-check cards and the sign-in lines', () => {
    setLanguagePref('zh-TW', false);
    const cases: Array<[string, string[]]> = [
      ['OpenCode 2.2.7: checked, all good.', ['OpenCode']],
      ['Claude 2.3.0 → 2.4.0: screens changed. Potato Workspace will ask you before acting.', ['Claude', 'Potato Workspace']],
      ['Claude 2.4.0: not checked yet.', ['Claude']],
      ['Open Claude and type /login', ['Claude', '/login']],
      ['Run: codex login', ['codex login']],
      ['Run: agent login', ['agent login']],
      ['Open Kilo and type /connect', ['Kilo', '/connect']],
      ['Start Pi and type /login.', ['Pi', '/login']],
      ['Start jcode and follow its own sign-in steps.', ['jcode']],
      ['Run vibe --setup and enter your Mistral API key.', ['vibe --setup', 'Mistral', 'API']],
    ];
    for (const [s, keep] of cases) expect(english(backendText(s), keep), s).toBeNull();
  });

  it('says "done" for a finished turn, as the header does', () => {
    expect(turnSentence(t, 'OpenCode made no file changes, now idle.')).toBe('OpenCode made no file changes, done.');
    setLanguagePref('zh-TW', false);
    expect(turnSentence(t, 'OpenCode made no file changes, now idle.')).toContain('完成');
  });

  it('uses one word for review in zh-TW', () => {
    expect(Object.entries(zhTW).filter(([, v]) => String(v).includes('審閱'))).toEqual([]);
  });
});
