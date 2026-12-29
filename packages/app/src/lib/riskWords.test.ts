// The approval sentences: every one Rust can write has a translation, holes keep their path, and English stays as it came.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { setLanguagePref } from '../i18n';
import { riskWords } from '../i18n/en/riskWords';
import { packageText, riskText } from './riskWords';

const RUST = join(__dirname, '../../src-tauri/crates/pm-core/src/prompt_risk');
/** Settings texts that live in words.rs but have their own rows. */
const ELSEWHERE = /^(Check packages before installs|Before an agent installs a package)/;

afterEach(() => setLanguagePref('en', false));

describe('riskText', () => {
  it('knows every sentence of the Rust rules', () => {
    const known = new Set(Object.values(riskWords).map((s) => s.replace(/\{\w+\}/g, '{}')));
    const missing: string[] = [];
    for (const file of ['mod.rs', 'rules.rs', 'packages/words.rs', '../../../../src/team/shelf/gate.rs']) {
      const source = readFileSync(join(RUST, file), 'utf8').replace(/\r\n/g, '\n').split('#[cfg(test)]\nmod')[0].replace(/^\s*\/\/.*$/gm, '');
      for (const [, raw] of source.matchAll(/"((?:[^"\\\n]|\\.)*)"/g)) {
        const text = raw.replace(/\\"/g, '"').replace('{verb}', 'writes to').replace(/\{\w*\}/g, '{}');
        if (/^(?:[A-Z][a-z]|It |\{\} (?:looks|downloads|maintainers))/.test(text) && text.includes(' ') && !ELSEWHERE.test(text) && !known.has(text)) missing.push(text);
      }
    }
    expect(missing).toEqual([]);
  });

  it('says it in Chinese and leaves paths and unknown text alone', () => {
    setLanguagePref('zh-TW', false);
    expect(riskText('Run tests')).toBe('執行測試');
    expect(riskText('It deletes C:\\old files\\a, b and everything in it, and it cannot be undone.')).toBe('會刪除 C:\\old files\\a, b 和裡面的所有內容，而且無法復原。');
    expect(riskText('It runs the project\'s "build:css" script; what it does depends on that script.')).toContain('「build:css」');
    expect(riskText('Which 3 days?')).toBe('Which 3 days?');
    expect(riskText('')).toBe('');
    expect(packageText('First published 3 days ago · 52K downloads a week · 1 maintainer')).toBe('3 天前第一次發布 · 每週下載 52K 次 · 1 位維護者');
    expect(packageText('Looks like lodash (2 letters swapped) · Checking…')).toBe('很像 lodash（有 2 個字母對調） · 檢查中…');
    expect(packageText('Look closer · 1 of 3')).toBe('請看仔細 · 3 個中的 1 個');
  });

  it('English stays as it came', () => {
    expect(riskText('Run tests')).toBe('Run tests');
  });
});
