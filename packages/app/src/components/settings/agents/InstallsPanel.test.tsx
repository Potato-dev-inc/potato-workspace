// @vitest-environment jsdom
// The Basics and tools list: commands shown first, one press, visible progress, the winget-missing answer, and the fix hand-over.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { useEnglish } from '../../../i18n/test-utils';
import type { BasicsApi, BasicsItem } from '../../../lib/basicsInstall';
import { InstallsPanel, type InstallsDeps } from './InstallsPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
useEnglish();

const step = (command: string) => ({ index: 0, label: 'x', tool: null, command });
const git: BasicsItem = { id: 'git', label: 'Git', group: 'basics', installed: false, available: true, blocked: null, steps: [step('winget install --id Git.Git -e --source winget')], source: 'https://git-scm.com/download/win', source_host: 'git-scm.com', manual_command: 'winget install --id Git.Git -e --source winget' };
const gh: BasicsItem = { ...git, id: 'gh', label: 'GitHub CLI', installed: true, steps: [] };
const rust: BasicsItem = { ...git, id: 'rust', label: 'Rust', group: 'more', available: false, blocked: 'winget', steps: [], source_host: 'www.rust-lang.org', manual_command: 'winget install --id Rustlang.Rustup -e --source winget' };

function setup(over: Partial<BasicsApi> = {}, panes: InstallsDeps['listPanes'] = async () => []) {
  const api: BasicsApi = {
    list: async () => ({ items: [git, gh, rust] }),
    run: vi.fn(async () => ({ pane_id: 'w1' })),
    status: vi.fn(async () => ({ known: true, done: true, exit_code: 1, message: null })),
    finish: vi.fn(async () => ({ installed: true, needs_restart: false })),
    failure: vi.fn(async () => ({ command: 'winget install --id Git.Git -e --source winget', output: 'no network' })),
    ...over,
  };
  const deps: InstallsDeps = { api, listPanes: panes, send: vi.fn(async () => undefined), openUrl: vi.fn(async () => undefined), sleep: async () => undefined };
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  return { api, deps, host, root, show: async () => { await act(async () => root.render(<InstallsPanel deps={deps} />)); for (let i = 0; i < 4; i++) await act(async () => {}); } };
}
const click = async (el: Element | null) => { await act(async () => (el as HTMLElement).click()); for (let i = 0; i < 6; i++) await act(async () => {}); };

describe('InstallsPanel', () => {
  it('shows the exact command before anything runs, installed ones as installed, and no Agy', async () => {
    const s = setup();
    await s.show();
    expect(s.host.querySelector('[data-testid="install-cmd-git"]')?.textContent).toBe('winget install --id Git.Git -e --source winget');
    expect(s.host.querySelector('[data-testid="install-state-gh"]')?.textContent).toBe('Installed');
    expect(s.host.textContent).not.toMatch(/agy/i);
    expect(s.api.run).not.toHaveBeenCalled();
  });

  it('without winget it says so and shows the manual command and a website button', async () => {
    const s = setup();
    await s.show();
    const manual = s.host.querySelector('[data-testid="install-manual-rust"]');
    expect(manual?.textContent).toContain('winget is missing');
    expect(manual?.textContent).toContain('winget install --id Rustlang.Rustup -e --source winget');
    await click(manual?.querySelector('button') ?? null);
    expect(s.deps.openUrl).toHaveBeenCalledWith('https://git-scm.com/download/win');
  });

  it('one press runs by id only; a failure offers running agents and sends the command and error to the chosen one', async () => {
    const s = setup({}, async () => [{ id: 'pane-9', agent_type: 'opencode', status: 'running', title: 'Helper' }]);
    await s.show();
    await click(s.host.querySelector('[data-testid="install-btn-git"]'));
    expect(s.api.run).toHaveBeenCalledWith('git', 1);
    expect(s.host.textContent).toContain('did not finish');
    await click(s.host.querySelector('[data-testid="install-fix-git"] button'));
    await click(s.host.querySelector('[data-testid="install-fix-pick-pane-9"]'));
    expect(s.api.failure).toHaveBeenCalledWith('git', 'w1');
    expect(s.deps.send).toHaveBeenCalledTimes(1);
    const [pane, text] = (s.deps.send as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(pane).toBe('pane-9');
    expect(text).toContain('no network');
    expect(text).toContain('winget install --id Git.Git -e --source winget');
    expect(s.host.textContent).toContain('Sent to Helper');
  });

  it('with no agent running it says so and sends nothing', async () => {
    const s = setup();
    await s.show();
    await click(s.host.querySelector('[data-testid="install-btn-git"]'));
    await click(s.host.querySelector('[data-testid="install-fix-git"] button'));
    expect(s.host.textContent).toContain('No agent is running');
    expect(s.deps.send).not.toHaveBeenCalled();
  });
});
