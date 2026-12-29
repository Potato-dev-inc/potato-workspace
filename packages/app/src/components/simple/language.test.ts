// Every string Simple mode shows follows the language rules: sentences of 15 words or fewer, at most
// 3 sentences in a card, only words from the fixed list, none of the words Simple never uses.
import { afterEach, describe, expect, it } from 'vitest';
import { setLanguagePref } from '../../i18n';
import { PHRASES, STRINGS as APPROVAL } from './approval-text';
import { withoutRules } from './conversation-model';
import { F, ownStrings, T } from './copy';
import { problemForCode, problemForLoop, STRINGS as PROBLEMS } from './error-text';
import { MAX_SENTENCES_PER_CARD, MAX_WORDS_PER_SENTENCE, NEVER_WORDS, problemsIn, sentencesOf, wordsOf } from './language-rules';
import { fullPrompt, houseRules, projectName, STRINGS as TEMPLATES, templates, visiblePrompt } from './templates';
import { ALLOWED_WORDS } from './word-list';
import { APPROVAL_ZH } from './zh';

const ALL = [...ownStrings(), ...APPROVAL, ...PROBLEMS, ...TEMPLATES];

describe('Simple mode in Chinese', () => {
  afterEach(() => setLanguagePref('en', false));

  it('problems, refusals and the kept screens follow the language too', () => {
    setLanguagePref('zh-TW', false);
    const texts = ['AGENT_EXITED', 'WORKSPACE_TRUST_DECLINED', 'AGENT_NOT_INSTALLED', 'PANE_NOT_READY', 'OTHER'].map((c) => problemForCode(c, 'Codex').text);
    for (const text of [...texts, problemForLoop({ kind: 'stalled' }, 'Codex').text]) expect(text).toMatch(/[\u4e00-\u9fff]/);
  });

  it('has every text, with no English sentence and no other word for an agent', () => {
    const english = new Set(ALL);
    setLanguagePref('zh-TW', false);
    const chinese = [...ownStrings(), ...PHRASES.map((p) => APPROVAL_ZH[p] ?? `missing: ${p}`), ...houseRules(), ...JSON.stringify(templates()).match(/"(?:title|hint|ask|defaultName|prompt)":"[^"]*"/g)!];
    expect(ownStrings().filter((s) => english.has(s))).toEqual([]);
    expect(chinese.filter((s) => !/[\u4e00-\u9fff]/.test(s) || /代理|missing/.test(s))).toEqual([]);
  });

  it('the words change with the language, and the sent task hides its rules in either one', () => {
    expect(T.keep).toBe('Keep');
    const sent = [fullPrompt('Make a quiz.')];
    setLanguagePref('zh-TW', false);
    expect(T.keep).toBe('保留');
    expect(F.tellAgent('Codex')).toBe('告訴 Codex 要改什麼');
    const [tool] = templates();
    const mine = visiblePrompt(tool, { what: tool.questions[0].choices[0], who: tool.questions[1].choices[0], look: tool.questions[2].choices[0] });
    expect(mine).toContain('tool.html');
    expect(mine).not.toMatch(/[{}…]/);
    sent.push(fullPrompt(mine));
    expect(sent.map(withoutRules)).toEqual(['Make a quiz.', mine]);
    expect(projectName(tool, { what: '10 題的小測驗' })).toBe('10 題的小測驗');
  });
});

describe('Simple mode language', () => {
  it('checks a real number of strings', () => {
    expect(ALL.length).toBeGreaterThan(150);
  });

  it('every string follows the rules', () => {
    const bad = ALL.flatMap((text) => problemsIn(text).map((p) => `${p.reason}: ${p.text}`));
    expect([...new Set(bad)]).toEqual([]);
  });

  it('the checker itself catches what it should', () => {
    const long = 'Claude wants to look at all of the files that you have in this project right now today.';
    expect(problemsIn(long).some((p) => p.reason.includes('words'))).toBe(true);
    expect(problemsIn('It is one. It is two. It is three. It is four.').some((p) => p.reason.includes('sentences'))).toBe(true);
    expect(problemsIn('Claude made a commit to the branch.').map((p) => p.reason).join()).toMatch(/commit/);
    expect(problemsIn('The checkpoint failed.').map((p) => p.reason).join()).toMatch(/checkpoint/);
    expect(problemsIn('Press the xylophone.').map((p) => p.reason).join()).toMatch(/not on the word list/);
    expect(problemsIn('Do it now!').map((p) => p.reason).join()).toMatch(/exclamation/);
    expect(problemsIn('Your exit code is 1.').map((p) => p.reason).join()).toMatch(/code/);
    expect(problemsIn('Press Keep. Your work is safe.')).toEqual([]);
  });

  it('a file name does not end a sentence and does not count as a word to look up', () => {
    expect(sentencesOf('Claude made quiz.html. It works.')).toHaveLength(2);
    expect(wordsOf('Made quiz.html.')).toEqual(['made', 'file']);
  });

  it('the limits are the ones in the design', () => {
    expect(MAX_WORDS_PER_SENTENCE).toBe(15);
    expect(MAX_SENTENCES_PER_CARD).toBe(3);
  });

  it('no word is on both lists', () => {
    expect([...NEVER_WORDS].filter((w) => ALLOWED_WORDS.has(w))).toEqual([]);
  });

  it('every problem says whether her work is safe', () => {
    const problems = [
      T.keepFailed,
      T.conversationUnavailable,
      T.goBackUnavailable,
      T.goBackOff,
      T.previewOpenFailed,
      T.somethingWrong,
      T.makeFailed,
      T.blockedSafe,
      F.agentStopped('Claude'),
      F.keepConflict('Claude'),
      F.agentSlow('Claude'),
      F.agentMissing('Claude'),
      F.messageLost('Claude'),
      F.trustDeclined('Claude'),
      ...PROBLEMS,
    ];
    for (const text of problems) expect(text, text).toMatch(/safe|saved|Nothing was (lost|changed)/);
  });

  it('never says a failure, an error or a crash', () => {
    for (const text of ALL) expect(text, text).not.toMatch(/(error|errors|failed|failure|crash|crashed|exception)/i);
  });
});
