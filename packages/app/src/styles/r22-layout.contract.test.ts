// @vitest-environment node
// jsdom has no layout, so these read the CSS and pin the rules the live defects of run 22 depended on.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { NARROW_WINDOW, sideIsStrip } from '../lib/panel-widths';

const flat = (name: string) =>
  readFileSync(new URL(name, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ');

describe('R22-3: only the icon strip hides sidebar words', () => {
  const css = flat('./cockpit-resize.css');
  it('no window media query touches the sidebar, which is still full width at NARROW_WINDOW', () => {
    expect(sideIsStrip({ width: 240, strip: false }, NARROW_WINDOW)).toBe(false);
    // Media blocks here hold no nested braces beyond their rules.
    const blocks = [...css.matchAll(/@media [^{]*max-width[^{]*\{(?:[^{}]*\{[^{}]*\})*\s*\}/g)].map((m) => m[0]);
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) expect(block).not.toMatch(/\.ck-(side|row|proj)/);
  });
});

describe('R22-14: the icon strip has no companion words', () => {
  it('hides the make and new companion lines', () => {
    const css = flat('./cockpit-resize.css');
    const hidden = css.slice(css.indexOf('.cockpit[data-side-strip] .ck-wordmark'));
    const list = hidden.slice(0, hidden.indexOf('{ display: none; }'));
    expect(list).toContain('.cockpit[data-side-strip] .ck-companion-make,');
    expect(list).toContain('.cockpit[data-side-strip] .ck-companion-new,');
  });
});

describe('R22-6: Settings stacks when its own box is narrow, not only the window', () => {
  const css = flat('./settings.css');
  it('data-narrow is one column and comes after the wider inline columns', () => {
    expect(css).toContain('.settings[data-narrow] { grid-template-columns: minmax(0, 1fr);');
    expect(css.indexOf('.settings[data-narrow] {')).toBeGreaterThan(css.lastIndexOf('grid-template-columns: 188px'));
    expect(css).toContain('.settings[data-narrow] .st-title, .settings[data-narrow] .st-scroll { padding-left: 16px;');
  });
  it('the panel sets it from its measured width', () => {
    const tsx = readFileSync(new URL('../components/SettingsPanel.tsx', import.meta.url), 'utf8');
    expect(tsx).toContain('new ResizeObserver');
    expect(tsx).toContain("data-narrow={narrow ? '' : undefined}");
  });
});
