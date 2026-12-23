// @vitest-environment jsdom
// The watch page, built for real (watch/build.mjs) and run in jsdom against a sample feed: nothing on it can act.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
const WATCH_DIST = join(__dirname, '..', 'watch-dist');
import { en } from '../src/i18n/en';
import { zhTW as zh } from '../src/i18n/zh-TW';

const item = (o: Record<string, unknown>) => ({ at: '2026-01-01T00:00:00Z', ...o });
const FEED = {
  available: true,
  rev: 5,
  reset: true,
  items: [
    item({ kind: 'user', id: 'u1', text: 'Fix the dark mode switch.' }),
    item({ kind: 'thinking', id: 't1', text: 'Read the theme code first.', durationMs: 900 }),
    item({ kind: 'toolCall', id: 'c1', callId: 'k1', name: 'Bash', summary: 'npm test', input: { command: 'npm test' }, paths: [] }),
    item({ kind: 'toolResult', id: 'r1', callId: 'k1', ok: false, output: 'FAIL src/a.test.ts' }),
    item({ kind: 'assistant', id: 'a1', text: 'The test fails; I will fix it.', model: 'm', finalAnswer: false }),
  ],
  pane: { id: 'helper-1', agentType: 'opencode', title: 'Fix the switch', status: 'waiting' },
  session: { permissions: [{ title: 'Create src/theme.test.ts' }] },
};

// The only controls a reader may have: expand or collapse, the view-mode pill and its choices, Jump to latest, and the find box.
const MODE = /^(Summary|Normal|Verbose|摘要|一般|詳細)$/;
const FIND = /^(Previous|Next|Close|Find|上一|下一|關閉|尋找)/i;
function strangers(): string[] {
  const out: string[] = [];
  for (const b of document.querySelectorAll<HTMLElement>('button,[role="button"],[role="menuitem"],[role="menuitemradio"],[role="switch"],summary')) {
    const name = (b.getAttribute('aria-label') || b.textContent || '').trim().replace(/\s+/g, ' ');
    const ok =
      (b.getAttribute('aria-expanded') !== null && !b.getAttribute('aria-haspopup')) ||
      (b.closest('.ck-chat-mode-wrap') && b.getAttribute('aria-haspopup') === 'menu') ||
      (b.getAttribute('role') === 'menuitemradio' && MODE.test(name)) ||
      b.getAttribute('data-testid') === 'jump-latest' ||
      (b.closest('[data-testid="chat-find"]') && FIND.test(name));
    if (!ok) out.push(`${b.tagName.toLowerCase()} "${name.slice(0, 40)}"`);
  }
  return out;
}

describe('watch page', () => {
  beforeAll(() => {
    // A fresh build, so the test sees what the release build would ship.
    execFileSync(process.execPath, [join(__dirname, 'build.mjs')], { cwd: join(__dirname, '..'), stdio: 'pipe', env: { ...process.env } });
  }, 120_000);

  it('ships no source map, absolute path or user name', () => {
    const names = readdirSync(WATCH_DIST);
    expect(names.sort()).toEqual(['app.css', 'app.js']);
    for (const n of names) expect(readFileSync(join(WATCH_DIST, n), 'utf8')).not.toMatch(/sourceMappingURL|[A-Za-z]:[\/](Users|potato|pm-wt)/i);
  });

  it('shows the chat and a waiting question with no actionable control', async () => {
    window.history.pushState({}, '', '/watch/helper-1');
    document.body.innerHTML = '<div id="root"></div>';
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as never;
    class Observer { observe() {} unobserve() {} disconnect() {} }
    Object.assign(window, { ResizeObserver: Observer, IntersectionObserver: Observer });
    Element.prototype.scrollTo = () => {};
    Element.prototype.scrollIntoView = () => {};
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => FEED })));
    // The bundle is one script with no imports: run it as the page would.
    (0, eval)(readFileSync(join(WATCH_DIST, 'app.js'), 'utf8'));
    await vi.waitFor(() => expect(document.querySelector('[data-testid="watch-waiting"]')).not.toBeNull(), { timeout: 5000 });
    const card = document.querySelector('[data-testid="watch-waiting"]')!;
    expect(card.textContent).toContain('Answer in Potato Workspace');
    expect(card.querySelector('a')?.getAttribute('href')).toBe('potato-workspace://pane/helper-1');
    expect(card.querySelectorAll('button,input').length).toBe(0);
    expect(document.body.textContent).toContain('Fix the dark mode switch.');
    expect(document.querySelectorAll('button').length).toBeGreaterThan(0); // the check below is not empty
    expect(strangers()).toEqual([]);
    const inputs = [...document.querySelectorAll('input,textarea,select,form,[contenteditable]')].filter((e) => !e.closest('[data-testid="chat-find"]'));
    expect(inputs).toEqual([]);
  });
});

describe('watch page and settings words', () => {
  const keys = ['settings.row.watch-page.label', 'settings.row.watch-page.hint', 'watchPage.address'];
  it.each(keys)('%s is in English and Traditional Chinese', (k) => {
    expect((en as Record<string, string>)[k]).toBeTruthy();
    expect((zh as Record<string, string>)[k]).toBeTruthy();
    expect((zh as Record<string, string>)[k]).not.toBe((en as Record<string, string>)[k]);
  });
  it('the page has its own words in both languages', async () => {
    const src = readFileSync(join(__dirname, 'strings.ts'), 'utf8');
    const block = (name: string) => [...new Set([...src.slice(src.indexOf(name)).split('},')[0].matchAll(/^\s+(\w+):/gm)].map((m) => m[1]))];
    expect(block("'zh-TW'")).toEqual(block('en:'));
  });
});
