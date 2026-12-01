// @vitest-environment jsdom
// The model dropdown's focus: the search box has it when the list opens, and picking gives it back to the chip (R22-16).
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelListState } from '../../lib/modelOptions';
import { ModelPicker } from './ModelPicker';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state: ModelListState = { status: 'ready', options: { terminal: false, defaultModel: null, models: ['alpha', 'beta'], live: null } };

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  // A real browser refuses focus on a hidden box, and the floating layer is hidden until it has been measured. jsdom does not.
  const focus = HTMLElement.prototype.focus;
  vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement) {
    for (let el: HTMLElement | null = this; el; el = el.parentElement) if (el.style.visibility === 'hidden') return;
    focus.call(this);
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

function Harness() {
  const [value, setValue] = useState('');
  return <ModelPicker state={state} value={value} onChange={setValue} label="Model" testId="chip" />;
}
const chip = () => document.querySelector<HTMLButtonElement>('[data-testid="chip"]')!;
const box = () => document.querySelector<HTMLInputElement>('.mp-search')!;
const open = async () => {
  await act(async () => root.render(<Harness />));
  await act(async () => {
    chip().focus();
    chip().click();
  });
  await act(async () => void (await new Promise((r) => setTimeout(r, 50))));
};

describe('model picker focus', () => {
  it('puts the focus in the search box when the list opens', async () => {
    await open();
    expect(document.activeElement).toBe(box());
  });

  it('gives the focus back to the chip after Enter picks a model', async () => {
    await open();
    await act(async () => {
      box().focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box(), 'bet');
      box().dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => void box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(chip().textContent).toContain('Beta');
    expect(document.querySelector('.mp-menu')).toBeNull();
    expect(document.activeElement).toBe(chip());
  });
});
