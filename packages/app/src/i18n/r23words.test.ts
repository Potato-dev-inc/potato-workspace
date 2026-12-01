// Live-test run 23: English left in zh-TW, raw error codes, and wording that claimed more than is known.
import { afterEach, describe, expect, it } from 'vitest';
import { blockedReason, roleLine } from '../components/cockpit/crews/model';
import { collisionText } from '../lib/collisionWords';
import { routinesError } from '../lib/routines';
import { errorSentence } from '../lib/sayError';
import { setLanguagePref, t } from '.';
import { useEnglish } from './test-utils';
import { zhTW } from './zh-TW';

afterEach(() => useEnglish());

describe('run 23 words', () => {
  it('zh-TW calls the early features 搶先體驗, never Labs', () => {
    expect(Object.entries(zhTW).filter(([, v]) => /Labs/.test(String(v))).map(([k]) => k)).toEqual([]);
  });

  it('says every routine form refusal in zh-TW, and leaves English as Rust wrote it', () => {
    const rust = [
      'Give it a name.',
      'The name can be at most 60 letters.',
      'Add at least one step.',
      'A workflow can have at most 8 steps.',
      'Pick a time like 09:00.',
      'Pick days from Monday to Sunday.',
      'Pick the chat to wait for.',
      'Pick an agent.',
      'Pick a project.',
      'Write the task.',
      'Write the message to send.',
      'Write what to tell you.',
      'Start an agent before a step that waits for it or writes to it.',
      'Keep it under 4000 letters.',
      'You can have at most 50 routines and chains.',
      'That routine is gone.',
      'It is already running.',
    ];
    for (const s of rust) expect(routinesError(s)).toBe(s);
    setLanguagePref('zh-TW', false);
    for (const s of rust) expect(routinesError(s).replaceAll('AI', ''), s).not.toMatch(/[A-Za-z]{2,}/);
  });

  it('says why a crew cannot be saved, and a role line, in zh-TW', () => {
    setLanguagePref('zh-TW', false);
    const role = { name: 'A', agent_type: 'x', task: '' };
    for (const crew of [
      { name: '', roles: [] },
      { name: 'n', roles: [{ ...role, name: '' }] },
      { name: 'n', roles: [role] },
      { name: 'n', roles: [{ ...role, task: 't' }, { ...role, task: 't' }] },
    ])
      expect(blockedReason(crew)).not.toMatch(/[A-Za-z]{2,}/);
    expect(roleLine(role)).not.toMatch(/[A-Za-z]/);
    expect(roleLine({ ...role, parent: 'B' })).not.toMatch(/[A-Za-z]{2,}/);
  });

  it('a folder that is gone: plain words and a next step, no code', () => {
    const raw = 'INVALID_ARGUMENT: The folder must be an existing folder (a full path).';
    expect(errorSentence(raw)).toBe('That folder is not there any more. Pick another folder, then try again.');
    setLanguagePref('zh-TW', false);
    expect(errorSentence(raw)).not.toMatch(/[A-Za-z]/);
  });

  it('the project budget counts one turn and one minute in the singular', () => {
    expect(t('projectBudget.turns', { count: 1 })).toBe('This project used its 1 turn for today.');
    expect(t('projectBudget.turns', { count: 2 })).toBe('This project used its 2 turns for today.');
    expect(t('projectBudget.minutes', { count: 1 })).toBe('This project used its 1 minute of agent time for today.');
    setLanguagePref('zh-TW', false);
    expect(t('projectBudget.turns', { count: 1 })).toContain('1 輪');
  });

  it('a shared file says only that it changed recently (an older far PC sentence is still translated)', () => {
    setLanguagePref('zh-TW', false);
    for (const s of ['Changed recently', 'They can overwrite each other. Changed recently: x.txt.', 'Changed while both worked', 'They can overwrite each other. Changed while both worked: x.txt.']) {
      expect(collisionText(s).replace('x.txt', ''), s).not.toMatch(/[A-Za-z]/);
      expect(collisionText(s)).not.toContain('期間');
    }
  });
});
