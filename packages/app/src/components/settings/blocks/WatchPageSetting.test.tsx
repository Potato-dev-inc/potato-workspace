// @vitest-environment jsdom
// Settings > Advanced > "Show a watch link to agents started by other apps": off by default, saves through its own commands,
// shows the address with a Copy button only while it is on, and says so in both languages.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguagePref } from '../../../i18n';
import { en } from '../../../i18n/en';
import { zhTW } from '../../../i18n/zh-TW';
import { rowMatches } from '../model';
import { bridgeRows } from '../sections/BridgeSection';
import { buttonByText, click, hasText, mountRows, settle, type Mounted } from '../test-utils';

const saved = vi.hoisted(() => ({ enabled: false, address: null as string | null, supported: true, problem: null as string | null, problem_zh: null as string | null }));

vi.mock('../../../lib/watchPage', () => ({
  tauriWatchPageApi: {
    get: vi.fn(async () => ({ enabled: saved.enabled, address: saved.enabled ? saved.address : null, supported: saved.supported, problem: saved.problem, problem_zh: saved.problem_zh })),
    set: vi.fn(async (on: boolean) => {
      saved.enabled = on;
    }),
  },
}));

const LABEL = 'Show a watch link to agents started by other apps';
const row = bridgeRows.filter((r) => r.id === 'watch-page');
let m: Mounted;
const toggle = () => m.host.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${LABEL}"]`);

beforeEach(() => {
  saved.enabled = false;
  saved.supported = true;
  saved.problem = null;
  saved.problem_zh = null;
  setLanguagePref('en', false);
  saved.address = 'http://127.0.0.1:47555/watch/';
});
afterEach(async () => {
  await m?.unmount();
});

describe('watch link switch', () => {
  it('is a Bridge row, off by default, with a one-sentence view-only explanation and no address', async () => {
    expect(row).toHaveLength(1);
    expect(row[0].label).toBe(LABEL);
    m = await mountRows(row);
    await settle(10);
    expect(toggle()?.getAttribute('aria-checked')).toBe('false');
    expect(hasText(m.host, 'view-only')).toBe(true);
    expect(hasText(m.host, 'Only your Windows user')).toBe(true);
    expect(m.host.querySelector('[data-testid="watch-address"]')).toBeNull();
  });

  it('turns on and off through its own commands, and shows the address with Copy while on', async () => {
    const { tauriWatchPageApi } = await import('../../../lib/watchPage');
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    m = await mountRows(row);
    await settle(10);
    await click(toggle());
    await settle(5);
    expect(tauriWatchPageApi.set).toHaveBeenLastCalledWith(true);
    expect(toggle()?.getAttribute('aria-checked')).toBe('true');
    expect(m.host.querySelector('[data-testid="watch-address"]')?.textContent).toBe('http://127.0.0.1:47555/watch/');
    await click(buttonByText(m.host, 'Copy'));
    expect(writeText).toHaveBeenCalledWith('http://127.0.0.1:47555/watch/');
    await click(toggle());
    await settle(5);
    expect(tauriWatchPageApi.set).toHaveBeenLastCalledWith(false);
    expect(m.host.querySelector('[data-testid="watch-address"]')).toBeNull();
    expect(m.env.patches).toEqual([]);
  });

  it('reads a saved on as on', async () => {
    saved.enabled = true;
    m = await mountRows(row);
    await settle(10);
    expect(toggle()?.getAttribute('aria-checked')).toBe('true');
    expect(hasText(m.host, 'http://127.0.0.1:47555/watch/')).toBe(true);
  });

  it('is hidden where the page cannot work (not Windows)', async () => {
    saved.supported = false;
    m = await mountRows(row);
    await settle(10);
    expect(toggle()).toBeNull();
  });

  it('says plainly when another port than the usual one is in use', async () => {
    saved.enabled = true;
    saved.address = 'http://127.0.0.1:50123';
    saved.problem = 'Port 47555 is in use, so the watch page is using port 50123.';
    m = await mountRows(row);
    await settle(10);
    expect(hasText(m.host, 'using port 50123')).toBe(true);
  });

  it('shows the port note in the app language only, lined up with the rows', async () => {
    saved.enabled = true;
    saved.address = 'http://127.0.0.1:50123';
    saved.problem = 'Port 47555 is in use, so the watch page is using port 50123.';
    saved.problem_zh = '連接埠 47555 已被占用，觀看頁面改用連接埠 50123。';
    m = await mountRows(row);
    await settle(10);
    const note = m.host.querySelector('[role="status"]');
    expect(note?.textContent).toBe(saved.problem);
    expect(note?.className).toContain('st-rowerr');
    await m.unmount();
    setLanguagePref('zh-TW', false);
    m = await mountRows(row);
    await settle(10);
    expect(m.host.querySelector('[role="status"]')?.textContent).toBe(saved.problem_zh);
    expect(hasText(m.host, 'Port 47555')).toBe(false);
  });

  it('is found by the words a person would type', () => {
    for (const words of ['watch link', 'view only', 'codex']) expect(rowMatches(row[0], words), words).toBe(true);
  });

  it('has its words in English and Traditional Chinese', () => {
    for (const k of ['settings.row.watch-page.label', 'settings.row.watch-page.hint', 'watchPage.address'] as const) {
      expect(en[k]).toBeTruthy();
      expect(zhTW[k]).toBeTruthy();
    }
    expect(en['settings.row.watch-page.label']).toBe(LABEL);
  });
});
