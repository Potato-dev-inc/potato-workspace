// The agent wizard's sentences from Rust: every note and "your turn" message of the capture, and every step and check name, is in
// the list; a Chinese sentence that names a button uses the button's own words.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { setLanguagePref } from '../i18n';
import { wizardWords } from '../i18n/en/wizardWords';
import { wizard as wizardZh } from '../i18n/zh-TW/wizard';
import { wizardWords as wordsZh } from '../i18n/zh-TW/wizardWords';
import { wizardText } from './wizardWords';

const RUST = join(__dirname, '../../src-tauri/crates/pm-core/src/tui/declarative/wizard');
/** Tasks typed into the agent, facts kept for the writer, and what only happens when the wizard answers by itself (switched off). */
const NOT_SHOWN = /^(?:Reply with|Stay in|List the|The wizard (?:did not answer|answered)|The AI look|The agent showed an error|The agent shows an error|The agent needs a sign-in|Answering|The pane (?:changed size|could not be resized|was resized)|No screen of the agent|The agent finished the permission task|This agent did not ask$|\{\} (?:Create a file|The wizard did not answer))/;

const code = (file: string) => readFileSync(join(RUST, file), 'utf8').replace(/\r\n/g, '\n').split('#[cfg(test)]\nmod')[0].replace(/^\s*\/\/.*$/gm, '');
const holes = (text: string) => text.replace(/\{\w*\}/g, '{}');

afterEach(() => setLanguagePref('en', false));

describe('wizardText', () => {
  it('knows every sentence of the capture and every step and check name', () => {
    const known = new Set(Object.values(wizardWords).map(holes));
    const said = [...code('visible/capture.rs').matchAll(/"((?:[^"\\]|\\.)*)"/g)]
      .map((m) => holes(m[1].replace(/\\"/g, '"')))
      .filter((s) => /^(?:[A-Z/]|\{\} )/.test(s) && /[.]$/.test(s) && s.includes(' '));
    const labels = ['visible/capture.rs', 'visible/livetest.rs', 'session.rs'].flatMap((f) =>
      [...code(f).matchAll(/fn (?:label|label_of)\([^{]*\{([\s\S]*?)\n {4}\}|const CHECKS[^=]*=([\s\S]*?);/g)].flatMap((m) => [...(m[1] ?? m[2]).matchAll(/"([A-Z][^"]+)"/g)].map((x) => x[1])),
    );
    const skips = [...code('livetest.rs').matchAll(/skipped\(\s*Stage::\w+,\s*"([^"]+)"/g)].map((m) => m[1]).filter((s) => !s.startsWith('not run:'));
    expect(skips).toHaveLength(2);
    expect(said.length).toBeGreaterThan(50);
    expect(labels.length).toBeGreaterThanOrEqual(23);
    expect([...said, ...labels, ...skips].filter((s) => !known.has(s) && !NOT_SHOWN.test(s))).toEqual([]);
  });

  it('says it in Chinese, also inside another sentence, and leaves names and unknown text alone', () => {
    setLanguagePref('zh-TW', false);
    expect(wizardText('Agy is asking a question in the test pane. Answer it there (it is the wizard\'s isolated temp folder, not your project).')).toMatch(/^Agy 在測試窗格裡/);
    expect(wizardText('The message was not typed: The agent is busy. Waiting until it is quiet. Skip this step, or press "It looks stuck" to go on.')).toBe('訊息沒有輸入：AI 助理正在忙，等它停下來。請略過這一步，或按「看起來卡住了」繼續。');
    expect(wizardText('`agy` was not found on PATH. Install it, or start Potato Workspace from a terminal where `agy` works, then try again')).toContain('找不到 `agy`');
    expect(wizardText('something else')).toBe('something else');
  });

  it('names buttons as the buttons are named', () => {
    const buttons = new Set(Object.values(wizardZh));
    const named = [...Object.values(wordsZh), ...Object.values(wizardZh)].flatMap((s) => [...String(s).matchAll(/「([^」]+)」/g)].map((m) => m[1]));
    expect(named.filter((n) => !buttons.has(n))).toEqual([]);
  });

  it('English stays as it came', () => {
    expect(wizardText('Skipped.')).toBe('Skipped.');
  });
});
