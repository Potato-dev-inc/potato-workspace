// Sentences Rust writes about crews, the project budget and routine runs, said in zh-TW; English stays as written.
import { afterEach, describe, expect, it } from 'vitest';
import { setLanguagePref } from '../i18n';
import { useEnglish } from '../i18n/test-utils';
import { en } from '../i18n/en';
import { backendText } from './backendWords';
import { BUDGET_REACHED, crewText } from './crewWords';
import { roleName } from './crewNames';

afterEach(() => useEnglish());

const SAMPLES = [
  'Project budget reached: 1 turn for today. New turns in this project wait until tomorrow, unless you raise the limit.',
  'Project budget reached: 30 minutes of agent time for today. New turns in this project wait until tomorrow, unless you raise the limit.',
  'Project budget reached: 80% of the plan for today. New turns in this project wait until tomorrow, unless you raise the limit.',
  'Builder needs an agent, and no agent is set up on this computer.',
  'Two roles are called "Fixer". Give each role its own name.',
  'The crew name is empty.',
  'That change would break the crew: The crew name is too long. Nothing was changed.',
  'Still working on the last message. Wait, or press Stop.',
  'The chat was closed.',
  'Nightly build is paused after 2 failed runs.',
];

describe('crew and budget words', () => {
  it('leaves English as Rust wrote it, and the budget sentence still starts the way the held-message card looks for', () => {
    for (const s of SAMPLES) expect(backendText(s)).toBe(s);
    expect(SAMPLES[0].startsWith(BUDGET_REACHED)).toBe(true);
  });

  it('says each sentence in zh-TW with no English words left', () => {
    setLanguagePref('zh-TW', false);
    for (const s of SAMPLES) {
      const said = backendText(s);
      expect(said, s).not.toBe(s);
      expect(said.replaceAll('AI', '').replace(/Builder|Fixer|Nightly build/g, ''), s).not.toMatch(/[A-Za-z]{2,}/);
    }
    expect(backendText(SAMPLES[0])).toContain('1 輪');
  });

  it('only takes whole sentences', () => {
    setLanguagePref('zh-TW', false);
    expect(crewText('The chat was closed. Really.')).toBe('The chat was closed. Really.');
  });

  it('names the roles of a starter crew in zh-TW, and no other role', () => {
    expect(roleName('starter:builder-reviewer', 'Builder')).toBe('Builder');
    setLanguagePref('zh-TW', false);
    expect(roleName('starter:builder-reviewer', 'Builder')).toBe('動手');
    expect(roleName('my-crew', 'Builder')).toBe('Builder');
    expect(Object.keys(en).filter((k) => k.startsWith('r24.role.')).length).toBe(6);
  });
});
