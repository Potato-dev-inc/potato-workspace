// @vitest-environment jsdom
// Live-test run 25: English left in the Review Desk and four sheets, Chinese Settings search, the hover card at 140%.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InstallSheet } from '../components/cockpit/InstallSheet';
import { usePeek, type PeekControl } from '../components/cockpit/usePeek';
import { brokeLine, countFiles, undoText } from '../components/cockpit/what-broke-it-result-text';
import { SECTIONS } from '../components/settings/catalog';
import { groupTitle, localizeSections, searchLocalized } from '../components/settings/i18n-labels';
import { backendText } from '../lib/backendWords';
import { startBlockedReason } from '../lib/missions';
import { turnTitle } from '../lib/turn-sentence';
import { wbErrorText } from '../lib/what-broke-it';
import { setLanguagePref, t } from '.';
import { en } from './en';
import { r25words } from './en/r25words';
import { useEnglish } from './test-utils';
import { zhTW } from './zh-TW';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => setLanguagePref('zh-TW', false));
afterEach(() => useEnglish());

const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();

describe('run 25 words', () => {
  it('every new message has a Chinese twin with the same holes', () => {
    for (const key of Object.keys(r25words) as (keyof typeof r25words)[]) {
      const zh = (zhTW as Record<string, string>)[key];
      expect(zh, key).toBeTruthy();
      // "min", "file" and the like: a count may be worded without its hole only in English plurals.
      expect(holes(zh), key).toEqual(holes(en[key]));
    }
  });

  it('every sentence Rust writes is found and said in Chinese, and stays as written in English', () => {
    for (const [key, text] of Object.entries(r25words).filter(([k]) => k.startsWith('r25.b.'))) {
      const rust = text.replace(/\{\w+\}/g, '7');
      expect(backendText(rust), key).toMatch(/\p{Script=Han}/u);
      setLanguagePref('en', false);
      expect(backendText(rust)).toBe(rust);
      setLanguagePref('zh-TW', false);
    }
  });

  it('picks the specific sentence over a shorter one, and translates what is inside', () => {
    expect(backendText('It was one of turns 2 to 5 (Codex, Claude).')).toBe('是第 2 到第 5 輪當中的一輪（Codex, Claude）。');
    expect(backendText('Not sure. Ran out of runs.')).toBe('不確定。執行次數用完了。');
    expect(backendText('Trying save point 1 of 4 · run 2 of 20 · 3 min')).toContain('1/4');
    expect(backendText('Merged 3 files into your current branch.')).toBe('已把 3 個檔案合併到 你目前的分支。');
    expect(turnTitle(t, 'Finished agent work')).toBe('AI 助理完成的工作');
    expect(wbErrorText('WB_TOO_FEW: There is only one save point so far.')).toBe('目前只有一個存檔點。');
  });

  it('the lines the window writes itself are Chinese', () => {
    expect(brokeLine(['a.ts', 'b.ts'])).toBe('它讓 a.ts 和另外 1 項失敗');
    expect(countFiles(1)).toBe('1 個檔案');
    expect(undoText(7, 2, 'An agent')).toContain('第 7 輪');
    const state = { objective: '', checks: [], agents: [], turns: 1, hours: 1, rollback: false, git: true, activeMissions: 0 };
    expect(startBlockedReason(state)).toBe('請說明完成時應該達到什麼結果。');
  });

  it('the Install sheet has no English of its own', () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    const step = { index: 0, label: 'Node.js', tool: 'node', method: 'winget' as const, command: 'x', source: 's', source_host: 'nodejs.org', high_risk: true, note: '' };
    act(() =>
      root.render(
        <InstallSheet plan={{ agent_id: 'a', label: 'Codex', available: true, reason: null, hint: null, steps: [step, step] }} busy={false} error="INSTALL_COMMAND_CHANGED: the command is not the one you were shown. Open Install again." onRun={() => {}} onCancel={() => {}} onCopy={() => {}} />,
      ),
    );
    const text = (host.textContent || document.body.textContent) ?? '';
    expect(text).toContain('安裝 Node.js');
    for (const english of ['Install', 'Copy command', 'Cancel', 'Run', 'needs', 'Next', 'trust', 'comes from', 'shown']) expect(text).not.toContain(english);
    act(() => root.unmount());
  });
});

describe('settings search finds Chinese names', () => {
  const find = (q: string) => searchLocalized(SECTIONS, localizeSections(SECTIONS), q);

  it('今天 finds the Today page among the early features, as "today" does', () => {
    expect(find('今天').hits.flatMap((h) => h.rows.map((r) => r.id))).toContain('labs-index');
    expect(find('today').hits.flatMap((h) => h.rows.map((r) => r.id))).toContain('labs-index');
  });

  it('every page and group is found by its Chinese name', () => {
    for (const page of localizeSections(SECTIONS)) {
      expect(find(page.title).names.map((n) => n.page.id), page.title).toContain(page.id);
      for (const row of page.rows) {
        if (!row.group || row.danger || groupTitle(row.group) === page.title) continue;
        const result = find(groupTitle(row.group));
        expect(result.names.map((n) => n.page.id), groupTitle(row.group)).toContain(page.id);
      }
    }
  });
});

describe('the hover card at 140% text size', () => {
  afterEach(() => {
    document.documentElement.style.removeProperty('--ui-scale');
    vi.useRealTimers();
  });

  it('is placed in zoomed pixels, so it stays inside the window', () => {
    vi.useFakeTimers();
    document.documentElement.style.setProperty('--ui-scale', '1.4');
    window.innerWidth = 700;
    window.innerHeight = 560;
    let peek!: PeekControl;
    function Probe() {
      peek = usePeek();
      return null;
    }
    const root = createRoot(document.createElement('div'));
    act(() => root.render(<Probe />));
    const row = document.createElement('div');
    row.getBoundingClientRect = () => ({ left: 0, right: 364, top: 540, width: 364, height: 20 }) as DOMRect;
    act(() => peek.rowProps('p').onMouseEnter({ currentTarget: row } as never));
    act(() => void vi.advanceTimersByTime(1000));
    const { left, top } = peek.open!;
    expect((left + 280) * 1.4).toBeLessThanOrEqual(700);
    expect((top + 260) * 1.4).toBeLessThanOrEqual(560);
    act(() => root.unmount());
  });
});
