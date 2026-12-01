// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RAIL_KEY, useRailLayout, type RailLayout } from './useRailLayout';
import { resetPanelWidthsForTests } from '../../../lib/panel-widths';
import { setFocusMode } from '../../../lib/focus-mode';
import { openBrowserPane, openMinionView, openWorkflowPaneOnce, resetTaskViews } from '../../../lib/task-view';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let latest: RailLayout;
function Probe() {
  latest = useRailLayout();
  return null;
}
const setWidth = (w: number) =>
  act(() => {
    Object.defineProperty(window, 'innerWidth', { value: w, configurable: true });
    window.dispatchEvent(new Event('resize'));
  });
const press = (key: string, target: EventTarget = window, init: KeyboardEventInit = {}) =>
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...init }));
  });

beforeEach(() => {
  window.localStorage.clear();
  resetPanelWidthsForTests();
  resetTaskViews();
  setFocusMode(false);
  Object.defineProperty(window, 'innerWidth', { value: 1400, configurable: true });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<Probe />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('useRailLayout', () => {
  it('is closed until the person opens it', () => {
    expect(latest.visible).toBe(false);
    act(() => latest.toggle());
    expect(latest.visible).toBe(true);
    expect(window.localStorage.getItem(RAIL_KEY)).toBe('1');
  });
  it('opens for a view asked for inside it, without changing the remembered choice; closing wins again', () => {
    act(() => openMinionView('p', 'm'));
    expect(latest.visible).toBe(true);
    expect(window.localStorage.getItem(RAIL_KEY)).toBeNull();
    // A panel mounted after the click (another chat came to the front) opens too.
    act(() => root.render(<div />));
    act(() => root.render(<Probe />));
    expect(latest.open).toBe(true);
    act(() => latest.toggle());
    act(() => root.render(<div />));
    act(() => root.render(<Probe />));
    expect(latest.open).toBe(false);
  });
  it('opens for a browser new to the chat, and stays closed for its later pages', () => {
    act(() => openBrowserPane('p'));
    expect(latest.open).toBe(true);
    act(() => latest.toggle());
    act(() => openBrowserPane('p'));
    expect(latest.open).toBe(false);
  });
  it('stays closed when a view opens by itself', () => {
    act(() => {
      openWorkflowPaneOnce('p');
      openBrowserPane('p', { expand: false });
    });
    expect(latest.open).toBe(false);
  });
  it('hides when the chat would get under 480 px, whatever was chosen', () => {
    act(() => latest.toggle());
    // 240 sidebar + 240 narrowest panel + 480 chat = 960 px.
    setWidth(950);
    expect(latest.open).toBe(true);
    expect(latest.fits).toBe(false);
    expect(latest.visible).toBe(false);
    setWidth(960);
    expect(latest.visible).toBe(true);
  });
  it('toggles with the ] key and remembers it', () => {
    press(']');
    expect(latest.open).toBe(true);
    expect(window.localStorage.getItem(RAIL_KEY)).toBe('1');
    press(']');
    expect(latest.open).toBe(false);
    expect(window.localStorage.getItem(RAIL_KEY)).toBe('0');
  });
  it('ignores ] while typing, with a modifier, or on a narrow window', () => {
    const input = document.createElement('input');
    document.body.appendChild(input);
    press(']', input);
    expect(latest.open).toBe(false);
    press(']', window, { ctrlKey: true });
    expect(latest.open).toBe(false);
    setWidth(900);
    press(']');
    expect(latest.open).toBe(false);
    input.remove();
  });
  it('starts open when it was left open', () => {
    window.localStorage.setItem(RAIL_KEY, '1');
    act(() => root.render(<div />));
    act(() => root.render(<Probe />));
    expect(latest.open).toBe(true);
  });
  it('still works when storage is blocked', () => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = () => {
      throw new Error('blocked');
    };
    try {
      press(']');
      expect(latest.open).toBe(true);
    } finally {
      Storage.prototype.setItem = original;
    }
  });
});
