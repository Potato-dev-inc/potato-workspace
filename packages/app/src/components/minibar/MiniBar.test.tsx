// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MiniBar, needsYouFirst, projectName } from './MiniBar';
import MiniBarApp from './MiniBarApp';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({
  panes: [] as Array<Record<string, unknown>>,
  toastLeft: 0,
  setUiMode: vi.fn(async (_mode: string) => {}),
  openSettings: vi.fn(async () => {}),
  focus: vi.fn(async (_id: string) => {}),
  kill: vi.fn(async (_id: string) => {}),
  fit: vi.fn(async (_w: number) => {}),
  newAgent: vi.fn(async () => {}),
  reopen: vi.fn(async (_id: string) => 'reopened-1'),
}));

vi.mock('../../lib/tauri', () => ({
  tauri: {
    listPanes: async () => api.panes,
    onPanesChanged: () => Promise.resolve(() => {}),
    onPtyStatus: () => Promise.resolve(() => {}),
    killPane: (id: string) => api.kill(id),
  },
}));
vi.mock('../../lib/closedChats', () => ({ tauriClosedChatsApi: { reopen: (id: string) => api.reopen(id) } }));
vi.mock('../../lib/cockpit-api', () => ({
  cockpitApi: {
    miniBarToastLeft: async () => api.toastLeft,
    miniBarFocusPane: (id: string) => api.focus(id),
    miniBarFit: (w: number) => api.fit(w),
    onMiniBarShown: () => Promise.resolve(() => {}),
    setUiMode: (m: string) => api.setUiMode(m),
    miniBarNewAgent: () => api.newAgent(),
    openSettings: () => api.openSettings(),
  },
}));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  api.panes = [];
  api.toastLeft = 0;
  api.setUiMode.mockClear();
  api.focus.mockClear();
  api.kill.mockReset();
  api.kill.mockResolvedValue(undefined);
  api.fit.mockClear();
  api.newAgent.mockClear();
  api.reopen.mockClear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text));
const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
const pane = (id: string, agent: string, cwd: string, status = 'idle') => ({ id, agent_type: agent, cwd, status });

describe('MiniBar', () => {
  it('names a project by its last folder, either slash style', () => {
    expect(projectName('C:\\work\\my-app')).toBe('my-app');
    expect(projectName('/home/me/app/')).toBe('app');
  });

  it('with no agents says so and offers to start one', () => {
    act(() => root.render(createElement(MiniBar, { panes: [], toast: false, onFocusPane: () => {}, onNew: () => {}, onBack: () => {}, onUndo: () => {} })));
    expect(host.textContent).toContain('No agents yet');
    expect(button('Start one')).toBeTruthy();
    expect(button('One window')).toBeTruthy();
  });
});

describe('MiniBarApp (the real window content)', () => {
  it('names a chip by the chat title, as the sidebar does', async () => {
    api.panes = [{ ...pane('a1', 'claude', '/x/shop'), title: 'Round the cart total' }];
    act(() => root.render(createElement(MiniBarApp)));
    await flush();
    expect(host.querySelector('.mb-chip-name')?.textContent).toBe('Round the cart total');
  });

  it('shows a chip per live agent (agent + project); a click focuses that pane; companions are left out', async () => {
    api.panes = [pane('a1', 'claude', 'C:\\work\\shop', 'running'), pane('b2', 'codex', '/x/api'), pane('companion-mochi', 'claude', '/x')];
    act(() => root.render(createElement(MiniBarApp)));
    await flush();
    const chips = [...host.querySelectorAll('.mb-chip')];
    expect(chips.map((c) => c.textContent)).toEqual(['Claudeshop', 'Codex CLIapi']);
    expect(host.querySelector('.mb-dot--running')).toBeTruthy();
    act(() => (chips[1] as HTMLElement).click());
    expect(api.focus).toHaveBeenCalledWith('b2');
  });

  it('a chat session (ACP) is a normal chip: it focuses its pane window and never mentions a missing terminal', async () => {
    api.panes = [{ ...pane('c1', 'codex', '/x/api', 'running'), lane: 'acp' }];
    act(() => root.render(createElement(MiniBarApp)));
    await flush();
    const chip = host.querySelector('.mb-chip') as HTMLElement;
    expect(chip.textContent).toBe('Codex CLIapi');
    expect(chip.title).toContain('Chat');
    expect(host.textContent).not.toMatch(/no terminal|not available/i);
    act(() => chip.click());
    expect(api.focus).toHaveBeenCalledWith('c1');
  });

  it('zero panes: "No agents yet" and Start one opens the New agent page', async () => {
    act(() => root.render(createElement(MiniBarApp)));
    await flush();
    expect(host.textContent).toContain('No agents yet');
    act(() => button('Start one')!.click());
    expect(api.newAgent).toHaveBeenCalledTimes(1);
  });

  it('the Undo toast shows after a switch, Undo restores Orchestration, and it goes away after its time', async () => {
    api.panes = [pane('a1', 'claude', '/p')];
    api.toastLeft = 8000;
    act(() => root.render(createElement(MiniBarApp)));
    await flush();
    expect(host.textContent).toContain('Each agent now has its own window.');
    act(() => button('Undo')!.click());
    expect(api.setUiMode).toHaveBeenCalledWith('orchestration');
    await act(async () => void (await vi.advanceTimersByTimeAsync(8001)));
    expect(host.textContent).not.toContain('Undo');
    expect(host.querySelector('.mb-chip')).toBeTruthy();
  });

  it('Back to one window switches the mode', async () => {
    api.panes = [pane('a1', 'claude', '/p')];
    act(() => root.render(createElement(MiniBarApp)));
    await flush();
    act(() => button('One window')!.click());
    expect(api.setUiMode).toHaveBeenCalledWith('orchestration');
  });
});

describe('Separate windows wording', () => {
  it('uses the same names in both languages and no jargon', async () => {
    const { t } = await import('../../i18n');
    const { useChinese, useEnglish } = await import('../../i18n/test-utils');
    useEnglish();
    expect(t('r24.pal.act:mode-ind.d')).toBe('Each agent in its own window');
    expect(t('lookFeel.layout.label')).toBe('Window layout (for Separate windows)');
    expect(t('minibar.fellBack')).toContain('Separate windows');
    useChinese();
    expect(t('r24.pal.act:mode-ind.d')).toBe('每個 AI 助理各用一個視窗');
    expect(t('minibar.fellBack')).toContain('分開視窗');
    expect(t('minibar.newTip')).toContain('單一視窗');
    expect(t('minibar.closedChat', { name: 'X' })).toBe('已關閉 X');
    useEnglish();
  });
});

describe('MiniBarApp New and close', () => {
  it('"+ New" and "Start one" start an agent (New agent page), not just One window', async () => {
    api.panes = [pane('a1', 'claude', '/x/shop')];
    act(() => root.render(createElement(MiniBarApp)));
    await flush();
    act(() => button('+ New')!.click());
    expect(api.newAgent).toHaveBeenCalledTimes(1);
    expect(api.setUiMode).not.toHaveBeenCalled();
    expect(button('+ New')!.title).toBe('Opens One window on the New agent page');
    api.panes = [];
    act(() => root.unmount());
    root = createRoot(host);
    act(() => root.render(createElement(MiniBarApp)));
    await flush();
    act(() => button('Start one')!.click());
    expect(api.newAgent).toHaveBeenCalledTimes(2);
  });

  it('closing a chat with the x offers Undo for 8 s, and Undo reopens that chat window', async () => {
    api.panes = [{ ...pane('c1', 'claude', '/x/shop'), lane: 'acp', title: 'Round the total' }];
    act(() => root.render(createElement(MiniBarApp)));
    await flush();
    api.panes = [];
    act(() => (host.querySelector('.mb-chip-x') as HTMLElement).click());
    await flush();
    expect(host.querySelector('.mb-toast')?.textContent).toContain('Closed Round the total');
    act(() => button('Undo')!.click());
    await flush();
    expect(api.reopen).toHaveBeenCalledWith('c1');
    expect(api.focus).toHaveBeenCalledWith('reopened-1');
  });

  it('the Undo goes away after 8 s, and a terminal close offers none', async () => {
    api.panes = [{ ...pane('c1', 'claude', '/x/shop'), lane: 'acp' }, pane('t1', 'codex', '/x/api')];
    act(() => root.render(createElement(MiniBarApp)));
    await flush();
    act(() => (host.querySelectorAll('.mb-chip-x')[1] as HTMLElement).click());
    await flush();
    expect(host.querySelector('.mb-toast')).toBeNull();
    act(() => (host.querySelector('.mb-chip-x') as HTMLElement).click());
    await flush();
    expect(host.querySelector('.mb-toast')).toBeTruthy();
    await act(async () => void (await vi.advanceTimersByTimeAsync(8100)));
    expect(host.querySelector('.mb-toast')).toBeNull();
  });
});

describe('MiniBar with many agents', () => {
  const many = () => Array.from({ length: 12 }, (_, i) => pane(`p${i}`, 'claude', `/x/proj${i}`));
  const strip = () => host.querySelector('.mb-chips') as HTMLElement;
  const sizes = (el: HTMLElement, scrollWidth: number, clientWidth: number) => {
    Object.defineProperty(el, 'scrollWidth', { value: scrollWidth, configurable: true });
    Object.defineProperty(el, 'clientWidth', { value: clientWidth, configurable: true });
  };
  const wheel = (el: HTMLElement, deltaY: number) =>
    act(() => {
      el.dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true }));
    });

  it('the mouse wheel scrolls the chip strip sideways', async () => {
    api.panes = many();
    act(() => root.render(createElement(MiniBarApp)));
    await flush();
    const el = strip();
    sizes(el, 2000, 400);
    el.scrollLeft = 0;
    wheel(el, 120);
    expect(el.scrollLeft).toBe(120);
    wheel(el, -50);
    expect(el.scrollLeft).toBe(70);
  });

  it('shows an edge fade on the sides that hide chips', async () => {
    api.panes = many();
    act(() => root.render(createElement(MiniBarApp)));
    await flush();
    const el = strip();
    sizes(el, 2000, 400);
    wheel(el, 100);
    const wrap = host.querySelector('.mb-chips-wrap')!;
    expect(wrap.classList.contains('mb-fade-start')).toBe(true);
    expect(wrap.classList.contains('mb-fade-end')).toBe(true);
  });

  it('keeps + New and Back to one window outside the scrolling strip', async () => {
    api.panes = many();
    act(() => root.render(createElement(MiniBarApp)));
    await flush();
    expect(strip().contains(button('+ New')!)).toBe(false);
    expect(strip().contains(button('One window')!)).toBe(false);
  });

  it('asks the window for the width the chips need', async () => {
    api.panes = many();
    const proto = HTMLElement.prototype;
    Object.defineProperty(proto, 'scrollWidth', { configurable: true, get: () => 1500 });
    try {
      act(() => root.render(createElement(MiniBarApp)));
      await flush();
      expect(api.fit).toHaveBeenCalled();
      expect(api.fit.mock.calls.at(-1)![0]).toBeGreaterThan(0);
    } finally {
      delete (proto as unknown as Record<string, unknown>).scrollWidth;
    }
  });

  it('the x closes that agent through the pane close command, does not focus, and the list updates', async () => {
    api.panes = [pane('a1', 'claude', '/p/one'), pane('b2', 'codex', '/p/two')];
    api.kill.mockImplementation(async (id: string) => {
      api.panes = api.panes.filter((p) => p.id !== id);
    });
    act(() => root.render(createElement(MiniBarApp)));
    await flush();
    const x = host.querySelector('button[aria-label="Close Codex CLI two"]') as HTMLButtonElement;
    expect(x).toBeTruthy();
    expect(x.tabIndex).toBeGreaterThanOrEqual(0);
    act(() => x.click());
    await flush();
    expect(api.kill).toHaveBeenCalledWith('b2');
    expect(api.focus).not.toHaveBeenCalled();
    expect([...host.querySelectorAll('.mb-chip')].map((c) => c.textContent)).toEqual(['Claudeone']);
  });

  it('Delete on a focused chip closes it', async () => {
    api.panes = [pane('a1', 'claude', '/p/one')];
    act(() => root.render(createElement(MiniBarApp)));
    await flush();
    const chip = host.querySelector('.mb-chip') as HTMLElement;
    act(() => {
      chip.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));
    });
    await flush();
    expect(api.kill).toHaveBeenCalledWith('a1');
    expect(api.focus).not.toHaveBeenCalled();
  });
});

describe('MiniBar names and order', () => {
  const props = { toast: false, onFocusPane: () => {}, onNew: () => {}, onBack: () => {}, onUndo: () => {} };

  it('shows the friendly name the caller gives, not the raw id', () => {
    const panes = [pane('o1', 'opencode_native', '/x/api')] as never;
    act(() => root.render(createElement(MiniBar, { ...props, panes, labelOf: () => 'OpenCode' })));
    expect(host.querySelector('.mb-chip-name')?.textContent).toBe('OpenCode');
  });

  it('tidies the id when no name is given', () => {
    const panes = [pane('o1', 'opencode_native', '/x/api')] as never;
    act(() => root.render(createElement(MiniBar, { ...props, panes })));
    expect(host.querySelector('.mb-chip-name')?.textContent).toBe('Opencode native');
  });

  it('puts agents that need you first and keeps the order of the rest', () => {
    const list = [pane('a', 'claude', '/x/a', 'running'), pane('b', 'codex', '/x/b', 'idle'), pane('c', 'claude', '/x/c', 'waiting_input'), pane('d', 'codex', '/x/d', 'error')];
    expect(needsYouFirst(list as never).map((p) => p.id)).toEqual(['c', 'd', 'a', 'b']);
    act(() => root.render(createElement(MiniBar, { ...props, panes: list as never })));
    expect([...host.querySelectorAll('.mb-chip')].map((c) => c.textContent)).toEqual(['Claudec', 'Codexd', 'Claudea', 'Codexb']);
    expect(host.querySelectorAll('.mb-chip[data-needs]')).toHaveLength(2);
  });

  it('a chip that is cut short still has its whole name and folder in the title', () => {
    const panes = [pane('a', 'claude', '/work/a-very-long-project-folder-name', 'waiting_input')] as never;
    act(() => root.render(createElement(MiniBar, { ...props, panes, labelOf: () => 'Claude with a long name' })));
    const chip = host.querySelector('.mb-chip') as HTMLElement;
    expect(chip.title).toBe('Claude with a long name · a-very-long-project-folder-name: needs you');
  });

  it('a chip that gets the keyboard scrolls into view', () => {
    const panes = [pane('a', 'claude', '/x/a')] as never;
    act(() => root.render(createElement(MiniBar, { ...props, panes })));
    const chip = host.querySelector('.mb-chip') as HTMLElement;
    const scroll = vi.fn();
    chip.scrollIntoView = scroll;
    act(() => chip.focus());
    expect(scroll).toHaveBeenCalled();
  });
});

describe('Settings button', () => {
  it('is the first control of the bar, named for screen readers, and opens Settings', async () => {
    await act(async () => root.render(createElement(MiniBarApp)));
    await flush();
    const first = host.querySelector('.mb button') as HTMLButtonElement;
    expect(first.getAttribute('aria-label')).toBe('Settings');
    expect(first.title).toBe('Settings');
    await act(async () => first.click());
    expect(api.openSettings).toHaveBeenCalledTimes(1);
  });

  it('shows with the Undo toast too', async () => {
    api.toastLeft = 5000;
    await act(async () => root.render(createElement(MiniBarApp)));
    await flush();
    expect(host.querySelector('.mb-toast')).not.toBeNull();
    expect(host.querySelector('button[aria-label="Settings"]')).not.toBeNull();
  });
});
