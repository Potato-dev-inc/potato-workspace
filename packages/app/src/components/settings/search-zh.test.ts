// Settings search while the app speaks Chinese: the words on screen find their rows.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLanguagePref } from '../../i18n';
import { SECTIONS } from './catalog';
import { localizeSections, searchLocalized } from './i18n-labels';

beforeEach(() => setLanguagePref('zh-TW', false));
afterEach(() => setLanguagePref('en', false));

const ids = (query: string) => searchLocalized(SECTIONS, localizeSections(SECTIONS), query).hits.flatMap((h) => h.rows.map((r) => r.id));

describe('settings search in Chinese', () => {
  it('finds rows by their translated words, from any place inside the phrase', () => {
    expect(ids('文字大小')).toContain('text-size');
    expect(ids('文字')).toContain('text-size');
    expect(ids('大小')).toContain('text-size');
    expect(ids('終端機')).toContain('show-terminals');
    expect(ids('text size')).toContain('text-size');
  });

  it('every row has a Chinese label to be found by', () => {
    const english = localizeSections(SECTIONS).flatMap((s) => s.rows).filter((r) => !/\p{Script=Han}/u.test(r.label));
    // Product names stay as they are.
    expect(english.map((r) => r.id).filter((id) => !['live-room', 'telegram'].includes(id))).toEqual([]);
  });
});
