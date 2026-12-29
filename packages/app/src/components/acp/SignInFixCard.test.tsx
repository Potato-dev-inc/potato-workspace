// @vitest-environment jsdom
// The sign-in card for people who pay by API key: a way out that is not a sign-in, and plain words when their key was refused.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn(async (_cmd: string): Promise<unknown> => []);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string) => invoke(cmd) }));
const openSettingsAt = vi.fn();
vi.mock('../../lib/openSettingsAt', () => ({ openSettingsAt: (...a: unknown[]) => openSettingsAt(...a) }));

import { SignInFixCard, type SignInFixCardProps } from './SignInFixCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  invoke.mockReset().mockResolvedValue([]);
  openSettingsAt.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
const show = (over: Partial<SignInFixCardProps> = {}) =>
  act(async () => root.render(<SignInFixCard label="Claude" agentId="claude" kept="hello" other={null} onOpen={vi.fn()} onRetry={vi.fn(async () => Promise.reject(new Error('no')))} onUseOther={vi.fn()} {...over} />));
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === text);

describe('SignInFixCard and API keys', () => {
  it('offers an API key instead of a sign-in and opens that key in Settings', async () => {
    await show();
    await act(async () => button('Use an API key instead')!.click());
    expect(openSettingsAt).toHaveBeenCalledWith('keys', 'key-anthropic', { focusField: true });
    expect(host.textContent).toContain('Save your API key');
  });

  it('does not offer a key for an agent whose chats cannot use one', async () => {
    await show({ agentId: 'codex' });
    expect(button('Use an API key instead')).toBeUndefined();
  });

  it('a refused key is called a key, never a sign-in', async () => {
    await show({ way: 'saved_key' });
    expect(host.textContent).toContain('Claude did not accept your API key.');
    expect(button('Change the API key')).toBeTruthy();
    expect(button('Try again')).toBeTruthy();
    expect(button('Sign in again')).toBeUndefined();
    await show({ way: 'provider' });
    expect(host.textContent).toContain('your own setup on this PC');
    expect(button('Change the API key')).toBeUndefined();
  });

  it('sends the kept message by itself once a key is there', async () => {
    invoke.mockImplementation(async (cmd) => (cmd === 'agent_login_states' ? [{ agent_id: 'claude', state: 'signed_in', why: null, way: 'saved_key' }] : undefined));
    const onRetry = vi.fn(async () => undefined);
    await show({ onRetry });
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
