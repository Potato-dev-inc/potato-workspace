// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OwnProviders } from './OwnProviders';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let box: HTMLElement;
beforeEach(() => {
  box = document.body.appendChild(document.createElement('div'));
  root = createRoot(box);
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
});
const click = (word: string) => act(async () => [...box.querySelectorAll('button')].find((b) => b.textContent === word)!.click());

it('asks before it removes a provider, keeps it when that fails, then takes it off the list', async () => {
  const list = vi.fn(async () => [{ id: 'my-kodo', name: 'Kodo', address: 'https://k.example/v1', models: 2 }]);
  const remove = vi.fn().mockRejectedValueOnce('KEY_NOT_REMOVED').mockResolvedValueOnce(undefined);
  const onRemoved = vi.fn();
  await act(async () => root.render(<OwnProviders list={list} remove={remove} onRemoved={onRemoved} />));
  expect(box.textContent).toContain('https://k.example/v1 · 2 models');
  await click('Remove');
  expect(remove).not.toHaveBeenCalled();
  expect(box.textContent).toContain('Remove Kodo and its saved key');
  await click('Remove');
  expect(box.querySelector('[role="alert"]')?.textContent).toContain('nothing was removed');
  expect(box.textContent).toContain('Kodo');
  await click('Remove');
  await click('Remove');
  expect(box.textContent).not.toContain('Kodo');
  expect(onRemoved).toHaveBeenCalledWith('my-kodo');
});
