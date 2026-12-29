// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentDescriptor } from '../../../lib/agentRegistry';
import * as chatImport from '../../../lib/chatImport';
import type { RecentProject } from '../../../lib/ship-api';
import type { NewAgentApi } from './api';
import { EXAMPLES, EXAMPLE_MS, type HomeCard, type LaneView, type StartRequest } from './model';
import { forgetKeptPrompt, NewAgentPage, type NewAgentPageProps } from './NewAgentPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const agent = (id: string, label: string, extra: Partial<AgentDescriptor> = {}): AgentDescriptor =>
  ({ id, label, kind: 'cli', installed: true, modes: { headless: true, visible: true }, ...extra }) as unknown as AgentDescriptor;

const project = (name: string, extra: Partial<RecentProject> = {}): RecentProject => ({ path: `/work/${name}`, name, state: 'repo', last_used_ms: 5, ...extra });

interface Rig {
  api: NewAgentApi;
  saveCards: ReturnType<typeof vi.fn>;
  emit: (next: { name?: string; cards?: HomeCard[] }) => void;
}

function rig(over: Partial<{ name: string; cards: HomeCard[]; recent: RecentProject[]; lanes: LaneView | null; paths: string[]; picked: RecentProject | null }> = {}): Rig {
  let listener: ((next: { name?: string; cards?: HomeCard[] }) => void) | null = null;
  const saveCards = vi.fn(async () => undefined);
  const api: NewAgentApi = {
    recent: async () => over.recent ?? [project('alpha-app'), project('beta-site')],
    pickFolder: async () => over.picked ?? null,
    pickPaths: async () => over.paths ?? [],
    defaultFolder: async () => null,
    gitState: async () => 'repo',
    lanes: async () => over.lanes ?? null,
    accounts: async () => [],
    loadHome: async () => ({ name: over.name ?? '', cards: over.cards ?? [] }),
    saveCards,
    onHomeChanged: async (cb) => {
      listener = cb;
      return () => {
        listener = null;
      };
    },
  };
  return { api, saveCards, emit: (next) => listener?.(next) };
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  forgetKeptPrompt();
  try {
    localStorage.clear();
  } catch {
    /* none */
  }
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root.unmount());
  host.remove();
});

async function mount(r: Rig, props: Partial<NewAgentPageProps> = {}) {
  const onStart = vi.fn(async (_request: StartRequest) => undefined);
  const onOpenPane = vi.fn();
  await act(async () => {
    root.render(
      <NewAgentPage
        agents={[agent('alpha', 'Alpha'), agent('beta', 'Beta'), agent('gone', 'Gone', { installed: false })]}
        panes={[
          { id: 'p1', title: 'Alpha 1', status: 'running' },
          { id: 'p2', title: 'Beta 1', status: 'idle' },
        ]}
        needs={[{ id: 'p3', title: 'Beta 2', status: 'waiting_input' }]}
        api={r.api}
        onStart={onStart}
        onOpenPane={onOpenPane}
        {...props}
      />,
    );
  });
  await act(async () => {});
  return { onStart, onOpenPane };
}

const input = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="What should the agent do?"]')!;
const byLabel = (label: string | RegExp) =>
  [...document.querySelectorAll<HTMLElement>('button, [role=menuitem], [role=menuitemradio], [role=radio]')].find((b) => {
    const text = b.getAttribute('aria-label') ?? b.textContent ?? '';
    return typeof label === 'string' ? text.includes(label) : label.test(text);
  });
const click = async (el: HTMLElement | undefined) => {
  if (!el) throw new Error('element not found');
  await act(async () => el.click());
};
async function type(el: HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function key(el: HTMLElement, k: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });
  await act(async () => {
    el.dispatchEvent(event);
  });
  return event;
}
const send = () => document.querySelector<HTMLButtonElement>('button[aria-label="Start"]')!;
/** Run in, Chat | Terminal, the copy switch, Workflow and the shortcut button sit behind "...": open it (once). */
const openMore = () => act(async () => document.querySelector<HTMLButtonElement>('[data-testid="na-more"][aria-expanded="false"]')?.click());

describe('coming back to the page', () => {
  const again = async (r: Rig, props: Partial<NewAgentPageProps> = {}) => {
    await act(async () => root.unmount());
    root = createRoot(host);
    return mount(r, props);
  };

  it('keeps what was typed when the person looks at another chat, and is empty after a start', async () => {
    await mount(rig());
    await type(input(), 'half a task');
    const { onStart } = await again(rig(), { project: { path: '/work/alpha-app', name: 'alpha-app' } });
    expect(input().value).toBe('half a task');
    await click(send());
    expect(onStart).toHaveBeenCalledTimes(1);
    await again(rig());
    expect(input().value).toBe('');
  });

  it('a start that failed keeps the text', async () => {
    await mount(rig(), { project: { path: '/work/alpha-app', name: 'alpha-app' }, onStart: async () => null });
    await type(input(), 'half a task');
    await click(send());
    await again(rig());
    expect(input().value).toBe('half a task');
  });

  it('a second press on the same project "+" brings that project back after another was picked', async () => {
    const r = rig();
    await mount(r, { project: { path: '/work/alpha-app', name: 'alpha-app' }, runningFolders: ['/work/other'] });
    await click(byLabel(/^Project:/));
    await click(byLabel(/^other/));
    expect(byLabel(/^Project:/)!.getAttribute('aria-label')).toContain('other');
    await mount(r, { project: { path: '/work/alpha-app', name: 'alpha-app' }, runningFolders: ['/work/other'] });
    expect(byLabel(/^Project:/)!.getAttribute('aria-label')).toContain('alpha-app');
  });
});

describe('the greeting', () => {
  it('offers "Bring my chats from another agent" and pressing it asks for the Bring panel', async () => {
    const ask = vi.spyOn(chatImport, 'requestBringChats').mockImplementation(() => {});
    await mount(rig());
    await click(byLabel('Add to your message'));
    const link = document.querySelector<HTMLButtonElement>('[data-testid="bring-chats-link"]');
    expect(link?.textContent).toBe('Bring my chats from another agent');
    await act(async () => link!.click());
    expect(ask).toHaveBeenCalledTimes(1);
    ask.mockRestore();
  });

  it('has one heading only: no greeting over the question', async () => {
    await mount(rig({ name: 'Sam' }));
    expect(document.querySelector('[data-testid="na-greeting"]')).toBeNull();
    expect([...document.querySelectorAll('h1, h2')].filter((h) => !h.closest('.ck-na-hc')).map((h) => h.textContent)).toEqual(['What should the agent do?']);
  });
});

describe('the example task', () => {
  it('shows an example as the placeholder, and Tab fills it in', async () => {
    await mount(rig());
    expect(input().placeholder).toBe(EXAMPLES[0]);
    expect(host.textContent).toContain('Tab');
    const event = await key(input(), 'Tab');
    expect(event.defaultPrevented).toBe(true);
    expect(input().value).toBe(EXAMPLES[0]);
    expect(document.querySelector('.ck-na-tabhint')).toBeNull();
  });

  it('leaves Tab alone once there is text', async () => {
    await mount(rig());
    await type(input(), 'my own words');
    const event = await key(input(), 'Tab');
    expect(event.defaultPrevented).toBe(false);
    expect(input().value).toBe('my own words');
  });

  it('shows the next example after a while, only while the box is empty', async () => {
    vi.useFakeTimers();
    await mount(rig());
    await act(async () => void vi.advanceTimersByTime(EXAMPLE_MS));
    expect(input().placeholder).toBe(EXAMPLES[1]);
    await type(input(), 'x');
    await act(async () => void vi.advanceTimersByTime(EXAMPLE_MS * 2));
    expect(input().placeholder).toBe(EXAMPLES[1]);
  });
});

describe('sending', () => {
  it('Send is off until something is written, and says why', async () => {
    await mount(rig());
    expect(send().disabled).toBe(true);
    await type(input(), 'fix the build');
    expect(send().disabled).toBe(false);
  });

  it('Enter starts the first ready agent with the message', async () => {
    const { onStart } = await mount(rig());
    await type(input(), '  fix the build ');
    const event = await key(input(), 'Enter');
    expect(event.defaultPrevented).toBe(true);
    expect(onStart).toHaveBeenCalledTimes(1);
    // The folder is the newest recent project; there is no copy and no chat.
    expect(onStart).toHaveBeenCalledWith({ agentId: 'alpha', accountId: undefined, folder: '/work/alpha-app', isolated: false, runAs: 'terminal', prompt: 'fix the build' });
  });

  it('Shift+Enter is a new line, not a send', async () => {
    const { onStart } = await mount(rig());
    await type(input(), 'line one');
    await key(input(), 'Enter', { shiftKey: true });
    expect(onStart).not.toHaveBeenCalled();
  });

  it('the Send button sends too, and Enter on an empty box does nothing', async () => {
    const { onStart } = await mount(rig());
    await key(input(), 'Enter');
    expect(onStart).not.toHaveBeenCalled();
    await type(input(), 'go');
    await click(send());
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it('lists each saved login of an agent that has accounts and starts under the one picked', async () => {
    const r = rig();
    r.api.accounts = async () => [{ id: 'acc_w', agent_id: 'beta', label: 'Work', home: 'C:/h' }];
    const { onStart } = await mount(r);
    await click(byLabel(/^Agent:/));
    expect(byLabel('Alpha · Work'), 'an agent without accounts has no login row').toBeUndefined();
    await click(byLabel('Beta · Work'));
    await type(input(), 'go');
    await click(send());
    expect(onStart.mock.calls[0][0]).toMatchObject({ agentId: 'beta', accountId: 'acc_w' });
  });

  it('remembers the agent that was used', async () => {
    const r = rig();
    const { onStart } = await mount(r);
    await click(byLabel(/^Agent:/));
    await click(byLabel('Beta'));
    await type(input(), 'go');
    await click(send());
    expect(onStart.mock.calls[0][0].agentId).toBe('beta');
    await act(async () => root.unmount());
    root = createRoot(host);
    const second = await mount(r);
    await type(input(), 'again');
    await click(send());
    expect(second.onStart.mock.calls[0][0].agentId).toBe('beta');
  });
});

describe('the agent picker', () => {
  it('lists the agents with ready or not installed, and an agent that is not installed cannot send', async () => {
    await mount(rig());
    await click(byLabel(/^Agent:/));
    const menu = document.querySelector('[role=menu][aria-label^="Agent"]')!;
    expect(menu.textContent).toContain('Alpha');
    expect(menu.textContent).toContain('not installed');
    await click(byLabel('Gone'));
    await type(input(), 'go');
    expect(send().disabled).toBe(true);
    expect(host.textContent).toContain('Gone is not installed.');
  });

  it('draws no permission mode, model or effort control: the app has nothing behind them', async () => {
    await mount(rig());
    expect(host.textContent).not.toMatch(/full access|permission|effort|\bmodel\b/i);
  });
});

const savedProjects = (list: { path: string; name?: string }[]) => localStorage.setItem('pm.sidebar.projects', JSON.stringify(list));
const menuItems = () => [...document.querySelectorAll<HTMLElement>('.ck-na-menu [role="menuitem"]')].map((b) => b.textContent ?? '');

describe('the project picker', () => {
  it('starts in the newest recent project (nothing saved) and shows saved projects with a short path', async () => {
    savedProjects([{ path: '/work/gamma', name: 'Gamma' }, { path: '/home/me/code/delta' }]);
    const { onStart } = await mount(rig());
    expect(byLabel(/^Project:/)!.textContent).toContain('alpha-app');
    await click(byLabel(/^Project:/));
    const items = menuItems();
    expect(items[0]).toContain('Gamma');
    expect(items[1]).toContain('delta');
    expect(items[1]).toContain('…/code/delta');
    expect(items.slice(-2)).toEqual(['Add project…', 'Choose another folder…']);
    await click(byLabel('Gamma'));
    expect(byLabel(/^Project:/)!.textContent).toContain('Gamma');
    await type(input(), 'go');
    await click(send());
    expect(onStart.mock.calls[0][0].folder).toBe('/work/gamma');
  });

  it('lists the folders of running agents that are not saved yet, once, and maps copies to their project', async () => {
    savedProjects([{ path: '/work/gamma' }]);
    const { onStart } = await mount(rig(), {
      runningFolders: ['/work/gamma', '/work/live-one', '/work/live-one', '/work/live-two/.potato-workspace/worktrees/x'],
    });
    await click(byLabel(/^Project:/));
    const items = menuItems();
    expect(items.filter((t) => t.includes('live-one'))).toHaveLength(1);
    expect(items.filter((t) => t.includes('gamma'))).toHaveLength(1);
    expect(document.querySelector('.ck-na-menu')!.textContent).toContain('Running now');
    await click(byLabel('live-two'));
    await type(input(), 'go');
    await click(send());
    expect(onStart.mock.calls[0][0].folder).toBe('/work/live-two');
  });

  it('Add project… opens the system dialog, saves the folder as a project and selects it', async () => {
    const { onStart } = await mount(rig({ picked: project('picked-one') }));
    await click(byLabel(/^Project:/));
    await click(byLabel('Add project…'));
    expect(JSON.parse(localStorage.getItem('pm.sidebar.projects') ?? '[]')).toEqual([{ path: '/work/picked-one' }]);
    expect(byLabel(/^Project:/)!.textContent).toContain('picked-one');
    await type(input(), 'go');
    await click(send());
    expect(onStart.mock.calls[0][0].folder).toBe('/work/picked-one');
  });

  it('Choose another folder… uses the folder once: it is not saved and not remembered', async () => {
    const { onStart } = await mount(rig({ picked: project('one-off') }));
    await click(byLabel(/^Project:/));
    await click(byLabel('Choose another folder…'));
    expect(localStorage.getItem('pm.sidebar.projects')).toBeNull();
    expect(localStorage.getItem('pm.newagent.lastProject')).toBeNull();
    await type(input(), 'go');
    await click(send());
    expect(onStart.mock.calls[0][0].folder).toBe('/work/one-off');
  });

  it('remembers the last project picked, for the next time the page opens', async () => {
    savedProjects([{ path: '/work/gamma', name: 'Gamma' }, { path: '/work/delta' }]);
    await mount(rig());
    await click(byLabel(/^Project:/));
    await click(byLabel('delta'));
    await act(async () => root.unmount());
    root = createRoot(host);
    const { onStart } = await mount(rig());
    expect(byLabel(/^Project:/)!.textContent).toContain('delta');
    await type(input(), 'go');
    await click(send());
    expect(onStart.mock.calls[0][0].folder).toBe('/work/delta');
  });

  it('a project passed in (the sidebar "+") beats the last-used one', async () => {
    localStorage.setItem('pm.newagent.lastProject', JSON.stringify({ path: '/work/old', name: 'old' }));
    const { onStart } = await mount(rig(), { project: { path: '/work/chosen', name: 'chosen' } });
    expect(byLabel(/^Project:/)!.textContent).toContain('chosen');
    await type(input(), 'go');
    await click(send());
    expect(onStart.mock.calls[0][0].folder).toBe('/work/chosen');
  });

  it('starts from the folder of the selected pane when nothing else is chosen', async () => {
    const { onStart } = await mount(rig(), { selectedCwd: '/work/open-pane' });
    await type(input(), 'go');
    await click(send());
    expect(onStart.mock.calls[0][0].folder).toBe('/work/open-pane');
  });
});

describe('Terminal | Chat', () => {
  const lanes = (labsEnabled: boolean, lane: 'terminal' | 'acp' = 'terminal'): LaneView => ({ labsEnabled, agents: [{ id: 'alpha', lane, disabled: false }] });

  it('is not drawn without Labs chat, or for an agent with no chat way to run', async () => {
    await mount(rig({ lanes: lanes(false) }));
    await openMore();
    expect(document.querySelector('[data-testid="na-pin"]')).not.toBeNull(); // the card is open
    expect(document.querySelector('[aria-label="Run as"]')).toBeNull();
    await act(async () => root.unmount());
    root = createRoot(host);
    await mount(rig({ lanes: lanes(true) }));
    await openMore();
    expect(document.querySelector('[aria-label="Run as"]')).not.toBeNull();
    await click(byLabel(/^Agent:/));
    await click(byLabel('Beta'));
    await openMore();
    expect(document.querySelector('[aria-label="Run as"]')).toBeNull();
  });

  it('starts on the agent\u2019s saved way and sends the chosen one', async () => {
    const { onStart } = await mount(rig({ lanes: lanes(true, 'acp') }));
    await openMore();
    expect(byLabel('Chat')!.getAttribute('aria-checked')).toBe('true');
    await click(byLabel('Terminal'));
    await type(input(), 'go');
    await click(send());
    expect(onStart.mock.calls[0][0].runAs).toBe('terminal');
  });

  it('a chat needs a folder', async () => {
    await mount(rig({ lanes: lanes(true, 'acp'), recent: [] }));
    await type(input(), 'go');
    expect(send().disabled).toBe(true);
    expect(host.textContent).toContain('Pick a folder for the chat.');
  });
});

describe('add files', () => {
  it('puts the chosen paths in the message', async () => {
    await mount(rig({ paths: ['/a/notes.md', 'C:\\My Docs\\x.txt'] }));
    await type(input(), 'Read these');
    await click(byLabel('Add to your message'));
    await click(byLabel('Add files'));
    expect(input().value).toBe('Read these\n/a/notes.md\n"C:\\My Docs\\x.txt"\n');
  });
});

describe('home cards', () => {
  it('shows no card until one is added, then Add card pins it and saves the list', async () => {
    const r = rig({ cards: [{ id: 'p', kind: 'running' }] });
    await mount(r);
    expect(document.querySelectorAll('.ck-na-hc')).toHaveLength(1);
    await click(byLabel('Add card'));
    await click(byLabel('Recent projects'));
    expect(host.textContent).toContain('alpha-app');
    expect(r.saveCards).toHaveBeenCalledTimes(1);
    const saved = r.saveCards.mock.calls[0][0] as HomeCard[];
    expect(saved.map((c) => c.kind)).toEqual(['running', 'recent']);
  });

  it('pins a saved prompt, and a click on it fills the box', async () => {
    const r = rig({ cards: [{ id: 'p', kind: 'running' }] });
    await mount(r);
    await click(byLabel('Add card'));
    await click(byLabel('A saved prompt'));
    await type(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Saved prompt text"]')!, 'Write short commit messages.');
    await click(byLabel(/^Pin$/));
    expect((r.saveCards.mock.calls[0][0] as HomeCard[])[1]).toMatchObject({ kind: 'prompt', text: 'Write short commit messages.' });
    await click(document.querySelector<HTMLElement>('.ck-na-prompt')!);
    expect(input().value).toBe('Write short commit messages.');
  });

  it('Customize shows remove and move buttons; Remove drops the card and saves', async () => {
    const r = rig({
      cards: [
        { id: 'a', kind: 'recent' },
        { id: 'b', kind: 'running' },
        { id: 'c', kind: 'needs' },
      ],
    });
    await mount(r);
    expect(byLabel('Remove Running agents')).toBeUndefined();
    await click(byLabel('Customize'));
    expect(byLabel('Done')).toBeDefined();
    await click(byLabel('Remove Running agents'));
    expect(document.querySelectorAll('.ck-na-hc')).toHaveLength(2);
    expect((r.saveCards.mock.calls[0][0] as HomeCard[]).map((c) => c.id)).toEqual(['a', 'c']);
    await click(byLabel('Move Needs you up'));
    expect((r.saveCards.mock.calls[1][0] as HomeCard[]).map((c) => c.id)).toEqual(['c', 'a']);
    await click(byLabel('Done'));
    expect(byLabel('Remove Needs you')).toBeUndefined();
  });

  it('the running and needs-you cards open the pane that is clicked', async () => {
    const { onOpenPane } = await mount(
      rig({
        cards: [
          { id: 'b', kind: 'running' },
          { id: 'c', kind: 'needs' },
        ],
      }),
    );
    const lines = [...document.querySelectorAll<HTMLElement>('.ck-na-line')];
    expect(lines.map((l) => l.textContent)).toEqual(['Alpha 1', 'Beta 2']);
    await click(lines[1]);
    expect(onOpenPane).toHaveBeenCalledWith('p3');
  });

  it('the recent card sets the folder', async () => {
    const { onStart } = await mount(rig({ cards: [{ id: 'a', kind: 'recent' }] }));
    await click([...document.querySelectorAll<HTMLElement>('.ck-na-line')].find((l) => l.textContent?.includes('beta-site')));
    await type(input(), 'go');
    await click(send());
    expect(onStart.mock.calls[0][0].folder).toBe('/work/beta-site');
  });

  it('a card list that changes in Settings shows up here', async () => {
    const r = rig();
    await mount(r);
    await act(async () => r.emit({ cards: [{ id: 'z', kind: 'needs' }] }));
    expect(document.querySelector('.ck-na-hc')!.textContent).toContain('Needs you');
  });
});

describe('page words', () => {
  it('the header says New agent and a heading asks what the agent should do', async () => {
    await mount(rig());
    expect(document.querySelector('.ck-na-top-title')?.textContent).toBe('New agent');
    expect(document.querySelector('[data-testid="na-ask"]')?.textContent).toBe('What should the agent do?');
    expect(document.querySelector('h1[data-testid="na-ask"]')).not.toBeNull();
  });

  it('draws no star and no starters; the shortcut button saves the typed text, and Add card shows only after the first one', async () => {
    const r = rig();
    await mount(r);
    expect(document.querySelector('.ck-na-mark')).toBeNull();
    expect(document.querySelector('[data-testid="na-starters"]')).toBeNull();
    expect(byLabel('Add card')).toBeUndefined();
    expect(byLabel('Add shortcut')).toBeUndefined();
    const pin = () => document.querySelector<HTMLButtonElement>('[data-testid="na-pin"]')!;
    await openMore();
    expect(pin().disabled).toBe(true);
    expect(pin().textContent).toContain('Type a message first.');
    await type(input(), 'x'.repeat(2001));
    await openMore();
    expect(pin().disabled).toBe(true); // never saved cut short
    await type(input(), 'Find and fix one small bug');
    await openMore();
    await click(pin());
    expect((r.saveCards.mock.calls[0][0] as HomeCard[])[0]).toMatchObject({ kind: 'prompt', text: 'Find and fix one small bug' });
    expect(input().value).toBe('Find and fix one small bug');
    expect(byLabel('Add card')).toBeDefined();
  });

  it('the footer strip has the pickers and a Start button that is solid once there is text', async () => {
    await mount(rig());
    expect(document.querySelector('.ck-na-composer > .ck-na-row .ck-na-send')?.textContent).toBe('Start');
    expect(send().disabled).toBe(true);
    await type(input(), 'Do a thing');
    expect(send().disabled).toBe(false);
  });
});
