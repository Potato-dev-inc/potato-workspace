// @vitest-environment jsdom
// R22-5: the review sheet is drawn on the Settings window (inside another sheet it ran off the right edge), and
// closing a sheet puts focus back on the button that opened it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buttonByText, click, mountRows, settle, type Mounted } from '../test-utils';

vi.mock('@tauri-apps/plugin-dialog', () => ({ save: vi.fn(async () => null) }));
vi.mock('../../../lib/tauri', () => ({
  tauri: {
    diagnosticPreview: vi.fn(async () => ({ totalBytes: 10, files: [{ path: 'README.txt', label: 'A short note', bytes: 10 }] })),
    diagnosticShow: vi.fn(async () => ''),
    lastRunStatus: vi.fn(async () => ({ closedUnexpectedly: false, crashedAtMs: null })),
    perfSummary: vi.fn(async () => null),
    diagnosticSave: vi.fn(),
  },
}));

import { generalRows } from '../sections/GeneralSection';

let m: Mounted;
let win: HTMLDivElement;
beforeEach(async () => {
  win = document.createElement('div');
  win.className = 'settings';
  document.body.appendChild(win);
  m = await mountRows(generalRows.filter((r) => r.id === 'whats-new'));
  // The page lives in the window in the app, so a press on it and the sheets share one document.
  win.appendChild(m.host);
});
afterEach(async () => {
  await m.unmount();
  win.remove();
});

const escape = async () => {
  await act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
};

describe('diagnostic sheets', () => {
  // R23-7: at 375 px and 140% text the sheet opened from What's new was taller than the window, with no way to scroll.
  it("the What's new sheet is bounded, scrolls its body, and keeps Close outside the scrolling part", async () => {
    await click([...m.host.querySelectorAll<HTMLButtonElement>('.st-labs-item')].find((b) => b.textContent?.includes('diagnostic file'))!);
    await settle(2);
    const outer = win.querySelector<HTMLElement>('[data-testid="diagnostic-sheet"]')!;
    expect(outer.classList.contains('st-diag-outer')).toBe(true);
    const body = outer.querySelector<HTMLElement>(':scope > .st-diag-body')!;
    expect(buttonByText(body, 'Review…')).toBeTruthy();
    expect(outer.querySelector(':scope > .st-diag-actions')!.textContent).toBe('Close');
    const css = readFileSync(join(__dirname, '../../../styles/settings.css'), 'utf8').replace(/\r/g, '');
    expect(css).toMatch(/\.st-sheet\.st-diag-outer[^{]*\{[^}]*max-height: calc\(calc\(85vh \/ var\(--ui-scale/);
    expect(css).toMatch(/\.st-diag-outer \.st-diag-body[^{]*\{[^}]*overflow-y: auto/);
  });

  it('both sit directly on the Settings window, and Escape hands focus back each time', async () => {
    const line = [...m.host.querySelectorAll<HTMLButtonElement>('.st-labs-item')].find((b) => b.textContent?.includes('diagnostic file'))!;
    line.focus();
    await click(line);
    await settle(2);
    const outer = win.querySelector<HTMLElement>('[data-testid="diagnostic-sheet"]')!;
    expect(outer.parentElement!.parentElement).toBe(win);
    // Fixed to the window: at large text the Settings box is narrower than this sheet.
    expect(outer.parentElement!.classList.contains('st-diag-scrim')).toBe(true);
    const review = buttonByText(outer, 'Review…') as HTMLButtonElement;
    review.focus();
    await click(review);
    await settle(2);
    const inner = win.querySelector<HTMLElement>('.st-diag-sheet')!;
    expect(inner.parentElement!.parentElement).toBe(win);
    expect(document.activeElement).toBe(inner);
    await escape();
    expect(win.querySelector('.st-diag-sheet')).toBeNull();
    expect(win.querySelector('[data-testid="diagnostic-sheet"]')).not.toBeNull();
    expect(document.activeElement).toBe(review);
    await escape();
    expect(win.querySelector('[data-testid="diagnostic-sheet"]')).toBeNull();
    expect(document.activeElement).toBe(line);
  });
});
