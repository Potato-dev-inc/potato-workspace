// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { asksForProvider, closeAddProvider, openAddProvider } from '../../lib/addProvider';
import { AddProviderHost } from './AddProviderHost';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let box: HTMLElement;
beforeEach(() => {
  box = document.body.appendChild(document.createElement('div'));
  root = createRoot(box);
});
afterEach(() => {
  act(() => (closeAddProvider(), root.unmount()));
  box.remove();
});
const inputs = () => [...document.querySelectorAll<HTMLInputElement>('[data-testid="add-provider"] input')];
const type = (el: HTMLInputElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
const submit = () => act(async () => void document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));

it('keeps what was typed after a refusal, asks for model names when the service gives none, then says it is added', async () => {
  const add = vi.fn().mockRejectedValueOnce('NO_LIST').mockResolvedValueOnce({ name: 'Kodo', models: 2 });
  act(() => root.render(<AddProviderHost add={add} />));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  act(openAddProvider);
  expect(inputs()).toHaveLength(3);
  expect(inputs()[2].type).toBe('password');
  type(inputs()[0], 'Kodo');
  type(inputs()[1], 'https://k.example/v1');
  await submit();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('did not say which models');
  expect(inputs().map((i) => i.value)).toEqual(['Kodo', 'https://k.example/v1', '', '']);
  type(inputs()[3], 'a, b');
  await submit();
  expect(add).toHaveBeenLastCalledWith({ name: 'Kodo', address: 'https://k.example/v1', key: '', models: 'a, b' });
  expect(document.querySelector('[role="status"]')?.textContent).toContain('Kodo is added with 2 models');
});

it('only a message that is nothing but the request opens the form', () => {
  for (const yes of ['/add-provider', '/add provider', ' /connect ', '/provider add', '/login']) expect(asksForProvider(yes), yes).toBe(true);
  for (const no of ['add a provider', '/connect the two files', '/address', '/model']) expect(asksForProvider(no), no).toBe(false);
});
