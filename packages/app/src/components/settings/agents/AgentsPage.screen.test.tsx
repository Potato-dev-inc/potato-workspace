// @vitest-environment jsdom
// Settings > Agents, as a person meets it: one row per agent with chips, a click opens that agent's page, and the page holds
// everything about that agent. Backends are mocked at the lib level, the way the other Settings screen tests do.
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentCaps, Cap } from '../../../lib/agentCaps';
import type { AgentRegistryListing } from '../../../lib/agentRegistry';
import { SECTIONS } from '../catalog';
import { click, mountRows, settle, type Mounted } from '../test-utils';
import { openAgentPage, setOpenAgent } from './agentTarget';
import { LS_ADDED_AGENTS, markAgentAdded } from '../../../lib/optInAgents';
import { LS_CUSTOM_LOGOS } from '../../../lib/customAgentLogos';

const cap = (value: Cap['value'] = 'unknown', source: Cap['source'] = 'unknown'): Cap => ({
  value,
  source,
  proof: value === 'unknown' ? '' : 'a fact',
  at: value === 'unknown' ? null : '2026-11-13T01:00:00Z',
});

function caps(agentId: string, label: string, over: Partial<AgentCaps> = {}): AgentCaps {
  return {
    schema: 1,
    agent_id: agentId,
    label,
    level: 'l0',
    level_proof: cap('yes', 'handshake'),
    program_version: null,
    chat: cap(),
    resume: cap(),
    shows_steps: cap(),
    edits_files: cap(),
    asks_before_edit: cap(),
    asks_before_shell: cap(),
    model_pick: cap(),
    models: [],
    models_total: 0,
    stop: cap(),
    images: cap(),
    usage: cap(),
    read_only: cap(),
    ...over,
  };
}

const mocks = vi.hoisted(() => ({
  capsList: [] as AgentCaps[],
  definitions: [] as { id: string; file: string; source: string; state: string }[],
  recheck: vi.fn(async (_agentId: string) => undefined),
  claudeState: 'ready',
  logins: [] as { agent_id: string; state: string; why: string | null }[],
  proof: false,
  signInStops: 0,
  noChat: false,
  addons: [] as Record<string, unknown>[],
  loginAsks: [] as boolean[],
  healthTest: (async (_id: string) => undefined) as unknown as (id: string) => Promise<unknown>,
  accounts: [] as Record<string, unknown>[],
  signOut: vi.fn(async (_id: string) => 2),
  remove: vi.fn(async () => ({ ok: true, id: 'claude', label: 'Claude', removed_id: 'r1', fixtures: false, wizard: false, was_approved: true })),
}));

vi.mock('@tauri-apps/api/core', async (importOriginal) => {
  const real = await importOriginal<typeof import('@tauri-apps/api/core')>();
  return {
    ...real,
    invoke: (cmd: string, args?: { agentId?: string; fresh?: boolean }) => {
      if (cmd === 'agent_caps_recheck') return mocks.recheck(String(args?.agentId));
      if (cmd === 'agent_login_states') {
        mocks.loginAsks.push(args?.fresh === true);
        return Promise.resolve(mocks.logins);
      }
      if (cmd === 'agent_signin_start') return Promise.resolve({ pane_id: 'hidden-1' });
      if (cmd === 'agent_signin_status') return Promise.resolve({ alive: true, asking: false, pane_id: 'hidden-1', signed_in: mocks.proof });
      if (cmd === 'agent_signin_stop') {
        mocks.signInStops += 1;
        return Promise.resolve();
      }
      return real.invoke(cmd, args as never);
    },
  };
});
// The real terminal needs xterm and the pane stream; the card only has to give it the hidden pane's id.
vi.mock('../../lend/SignInTerminal', () => ({ SignInTerminal: ({ paneId }: { paneId: string }) => <div data-testid="fake-signin-terminal" data-pane={paneId} /> }));
vi.mock('../../acp/SignInFixCard', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../acp/SignInFixCard')>()), SIGNIN_POLL_MS: 40, SIGNIN_LOOK_MS: 40 }));
vi.mock('../../../lib/agentCaps', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../lib/agentCaps')>();
  return {
    ...real,
    agentCapsApi: {
      get: async (id: string) => mocks.capsList.find((c) => c.agent_id === id)!,
      list: async () => mocks.capsList,
      onChanged: () => () => undefined,
    },
  };
});
vi.mock('../../../lib/agent-health', () => ({
  agentHealthApi: {
    check: async () => [
      { id: 'claude', label: 'Claude', state: mocks.claudeState, installed: true, version: '2.1.0', reason: '', install_hint: null, login_hint: null, can_test: true },
      { id: 'kimi', label: 'Kimi', state: 'needs_login', installed: true, version: null, reason: '', install_hint: null, login_hint: 'Run kimi once and sign in.', can_test: false },
    ],
    test: (id: string) => mocks.healthTest(id),
  },
}));
vi.mock('../../../lib/agentRegistry', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../lib/agentRegistry')>();
  const agent = (id: string, label: string, kind = 'cli', installed = true) => ({ id, label, icon: null, installed, kind }) as unknown as AgentRegistryListing['agents'][number];
  // Aider is registered but not installed: it stays out of "Your agents" until the person adds it.
  const listing = { ...real.fallbackListing(), agents: [agent('claude', 'Claude'), agent('kimi', 'Kimi'), agent('powershell', 'PowerShell', 'shell'), agent('aider', 'Aider', 'cli', false)] };
  return { ...real, useAgentRegistry: () => listing, handleDefinitionsChanged: vi.fn(async () => undefined) };
});
vi.mock('../../../lib/agentDefinitions', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../lib/agentDefinitions')>();
  return { ...real, tauriAgentDefinitionsApi: { ...real.tauriAgentDefinitionsApi, list: async () => ({ sources: [], definitions: mocks.definitions }), remove: mocks.remove } };
});
vi.mock('../../../lib/accounts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../lib/accounts')>();
  const agents = ['claude', 'kimi'].map((agent_id) => ({ agent_id, home_env: 'X', login_hint: 'Sign in once.' }));
  return { ...real, tauriAccountsApi: { ...real.tauriAccountsApi, list: async () => ({ agents, accounts: mocks.accounts, helper_logins: {} }), signOut: (id: string) => mocks.signOut(id) } };
});
vi.mock('../../../lib/usage', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../lib/usage')>();
  const row = { agent_id: 'claude', label: 'Claude', account_id: 'a1', account_label: 'Work', state: 'ok', reason: null, windows: [{ name: 'Weekly', used_percent: 41.6, reset_since: false }], plan: null, observed_at_ms: null, limited_until_ms: null, page: null };
  return { ...real, usageApi: { ...real.usageApi, snapshot: async () => ({ rows: [row], refreshed_at_ms: 0 }) } };
});
vi.mock('../../../lib/modelOptions', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../lib/modelOptions')>();
  return { ...real, tauriModelOptionsApi: { get: async () => ({ terminal: true, defaultModel: 'sonnet', models: ['opus', 'sonnet'] }) } };
});
vi.mock('../../../lib/acpChat', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../lib/acpChat')>();
  const agents = [
    { id: 'claude', label: 'Claude', lane: 'terminal', effective_lane: 'terminal', disabled: false, disabled_note: null, saved: true },
    { id: 'kimi', label: 'Kimi', lane: 'terminal', effective_lane: 'terminal', disabled: false, disabled_note: null, saved: true },
  ];
  return { ...real, tauriAcpChatApi: { ...real.tauriAcpChatApi, laneGet: async () => ({ labs_enabled: true, agents: mocks.noChat ? [] : agents }) } };
});
vi.mock('../../../lib/acpAddon', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../lib/acpAddon')>();
  return { ...real, tauriAcpAddonApi: { ...real.tauriAcpAddonApi, list: async () => ({ labsEnabled: true, addons: mocks.addons }) } };
});
vi.mock('../../../lib/canary', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../lib/canary')>();
  const agent = (id: string, label: string) => ({
    agent: id, label, installed: true, version: '1.0', tested: null, standing: 'tested', strict: false, strict_reason: null,
    chip: null, plain: 'Tested.', checking: false, last: null, captures: 0, verified: true, change: null,
  });
  const status = { agents: [agent('claude', 'Claude'), agent('kimi', 'Kimi')], auto_check: true, notices: [], captures: 0 };
  return {
    ...real,
    tauriCanaryApi: { status: async () => status, check: vi.fn(), setAuto: vi.fn(), dismissNotice: vi.fn(), openCaptures: vi.fn(), onChanged: async () => () => undefined },
  };
});

const listRow = SECTIONS.find((s) => s.id === 'agents')!.rows.filter((r) => r.id === 'agent-list');
let m: Mounted;

beforeEach(() => {
  mocks.capsList = [
    caps('claude', 'Claude', { chat: cap('yes', 'definition'), resume: cap('yes', 'handshake'), asks_before_edit: cap('no', 'seen'), model_pick: cap('yes', 'handshake') }),
    caps('kimi', 'Kimi', { level: 'l5', chat: cap('no', 'check') }),
  ];
  mocks.definitions = [{ id: 'claude', file: 'C:/agents/claude.toml', source: 'user', state: 'active' }];
  mocks.remove.mockClear();
  mocks.accounts = [];
  mocks.claudeState = 'ready';
  mocks.signOut.mockClear();
  mocks.logins = [];
  mocks.proof = false;
  mocks.signInStops = 0;
  mocks.loginAsks = [];
  mocks.noChat = false;
  mocks.addons = [];
});
afterEach(async () => {
  localStorage.removeItem(LS_ADDED_AGENTS);
  localStorage.removeItem(LS_CUSTOM_LOGOS);
  setOpenAgent(null);
  await m?.unmount();
});

const mount = async () => {
  m = await mountRows(listRow);
  await settle(12);
};
const q = (sel: string) => m.host.querySelector<HTMLElement>(sel);
const page = () => q('[data-testid="agent-page"]');
const chipsOf = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>('[data-chip]')];

describe('Settings > Agents', () => {
  it('"Can chat" follows what the New agent picker offers, not the capability table', async () => {
    const claude = () => q('[data-testid="agent-row-claude"]')!;
    // A chat is set up but never checked (OpenCode): it says so.
    mocks.capsList = [caps('claude', 'Claude')];
    await mount();
    expect(claude().querySelector('.ag-chips-text')?.textContent).toBe('Can chat');
  });

  it('a fresh PC, chat add-on not installed yet: the card says so instead of "Can chat"', async () => {
    mocks.addons = [{ agent: 'claude', label: 'Claude', state: 'not_installed' }];
    await mount();
    const claude = q('[data-testid="agent-row-claude"]')!;
    expect(claude.textContent).toContain('Chat needs an add-on');
    expect(claude.textContent).not.toContain('Can chat');
  });

  it('an agent the picker has no chat for says "Needs a terminal", on the list and on its page', async () => {
    const claude = () => q('[data-testid="agent-row-claude"]')!;
    // The table says yes from a one-task setup, but the picker has no chat for it (Cursor): no claim, "Needs a terminal".
    mocks.capsList = [caps('claude', 'Claude', { chat: cap('yes', 'definition') })];
    mocks.noChat = true;
    await mount();
    expect(claude().textContent).toContain('Needs a terminal');
    expect(claude().textContent).not.toContain('Can chat');
    await click(claude().querySelector('.ag-open')!);
    await settle(12);
    expect(page()!.textContent).toContain('No chat is set up for Claude');
    expect(page()!.textContent).not.toContain('Can chat');
  });

  it('agents list shows one row per agent with chips', async () => {
    await mount();
    expect(listRow).toHaveLength(1);
    const rows = [...m.host.querySelectorAll('.ag-card')];
    expect(rows.map((r) => r.getAttribute('data-agent'))).toEqual(['claude', 'kimi']);
    const claude = q('[data-testid="agent-row-claude"]')!;
    expect(claude.textContent).toContain('Claude');
    // The quick check only says it starts: "Ready" needs a good Test, so the card says it is not checked yet.
    expect(claude.textContent).toContain('Not checked yet');
    // The list shows plain grey words, no pills; the page shows the pills.
    expect(chipsOf(claude)).toHaveLength(0);
    expect(claude.querySelector('.ag-chips-text')?.textContent).toBe('Can chat · Remembers the chat · Can pick a model');
    const kimi = q('[data-testid="agent-row-kimi"]')!;
    expect(kimi.textContent).toContain('Not signed in');
    expect(kimi.querySelector('.ag-step')?.textContent).toBe('Sign in');
    expect(kimi.textContent).toContain('Terminal only');
    expect(chipsOf(kimi)).toHaveLength(0);
  });

  it('each card shows its account and usage, and Sign out asks first', async () => {
    mocks.accounts = [{ id: 'a1', agent_id: 'claude', label: 'Work', home: 'x', login_state: 'signed_in' }];
    await mount();
    expect(q('[data-testid="card-account-claude"]')?.textContent).toBe('Work · Signed in');
    expect(q('[data-testid="card-usage-claude"]')?.textContent).toBe('Weekly: 42% used');
    // One button: a signed-in account shows Sign out only; Kimi (own sign-in, not known to be signed in) shows Sign in only.
    expect(q('[data-testid="card-signin-claude"]')).toBeNull();
    expect(q('[data-testid="card-account-kimi"]')?.textContent).toBe('Its own sign-in');
    expect(q('[data-testid="card-signout-kimi"]')).toBeNull();
    expect(q('[data-testid="card-signin-kimi"]')).not.toBeNull();
    await click(q('[data-testid="card-signout-claude"]'));
    expect(mocks.signOut).not.toHaveBeenCalled();
    await click(q('[data-testid="card-signout-yes-claude"]'));
    expect(mocks.signOut).toHaveBeenCalledWith('a1');
    expect(q('[data-testid="agent-row-claude"]')?.textContent).toContain('Signed out of Work');
  });

  it('each card says Signed in, Not signed in or Cannot tell for the agent own login, with the reason', async () => {
    mocks.logins = [
      { agent_id: 'kimi', state: 'signed_in', why: null },
      { agent_id: 'claude', state: 'unknown', why: 'Claude keeps its sign-in where this app cannot look.' },
    ];
    await mount();
    expect(q('[data-testid="card-state-kimi"]')?.textContent).toBe('Signed in');
    expect(q('[data-testid="card-state-claude"]')?.textContent).toBe("Can't tellClaude keeps its sign-in where this app cannot look.");
    await m.unmount();
    mocks.logins = [{ agent_id: 'claude', state: 'signed_out', why: null }];
    await mount();
    expect(q('[data-testid="card-state-claude"]')?.textContent).toBe('Not signed in');
    // No login answer for kimi, but its quick check wants a sign-in: the header and this row both say Not signed in (one truth).
    expect(q('[data-testid="card-state-kimi"]')?.textContent).toBe('Not signed in');
    expect(q('[data-testid="agent-row-kimi"] .ag-standing')?.textContent).toContain('Not signed in');
  });

  it('nothing on the cards folds away', async () => {
    await mount();
    expect(m.host.querySelector('details')).toBeNull();
    expect(m.host.querySelector('[aria-expanded]')).toBeNull();
  });

  it('Sign in shows the sign-in terminal inside the card, and the card flips to Signed in when the proof arrives', async () => {
    mocks.logins = [{ agent_id: 'claude', state: 'signed_out', why: null }];
    await mount();
    expect(q('[data-testid="card-state-claude"]')?.textContent).toBe('Not signed in');
    expect(q('[data-testid="card-signin-panel-claude"]')).toBeNull();
    await click(q('[data-testid="card-signin-claude"]'));
    await settle(12);
    const card = q('[data-testid="agent-row-claude"]')!;
    const panel = card.querySelector('[data-testid="card-signin-panel-claude"]');
    expect(panel).not.toBeNull();
    expect(panel?.querySelector('[data-testid="fake-signin-terminal"]')?.getAttribute('data-pane')).toBe('hidden-1');
    expect(panel?.textContent).toContain('Finish signing in below');
    // Not proven yet: it still says Not signed in. Then the credential file is written.
    expect(q('[data-testid="card-state-claude"]')?.textContent).toBe('Not signed in');
    mocks.proof = true;
    mocks.logins = [{ agent_id: 'claude', state: 'signed_in', why: null }];
    await act(async () => new Promise((r) => setTimeout(r, 150)));
    await settle(12);
    expect(q('[data-testid="card-state-claude"]')?.textContent).toBe('Signed in');
    expect(card.textContent).toContain('Signed in. You can close this.');
    expect(card.querySelector('[data-testid="fake-signin-terminal"]')).toBeNull();
    expect(mocks.signInStops).toBeGreaterThan(0);
    // The list was read again with fresh=true (nothing old reused).
    expect(mocks.loginAsks).toContain(true);
    await click(q('[data-testid="card-signin-close-claude"]'));
    expect(q('[data-testid="card-signin-panel-claude"]')).toBeNull();
  });

  it('Close stops the sign-in and removes the terminal', async () => {
    await mount();
    await click(q('[data-testid="card-signin-claude"]'));
    await settle(12);
    expect(q('[data-testid="fake-signin-terminal"]')).not.toBeNull();
    await click(q('[data-testid="card-signin-close-claude"]'));
    expect(q('[data-testid="fake-signin-terminal"]')).toBeNull();
    expect(mocks.signInStops).toBeGreaterThan(0);
  });

  it('Check shows busy at once, and the answer is still there after leaving and reopening', async () => {
    mocks.claudeState = 'unchecked';
    let finish: (v: unknown) => void = () => undefined;
    mocks.healthTest = () => new Promise((r) => (finish = r));
    await mount();
    const card = () => q('[data-testid="agent-row-claude"]')!;
    const checkBtn = () => [...card().querySelectorAll<HTMLButtonElement>('button')].find((b) => /^(Check|Checking)/.test(b.textContent ?? ''))!;
    expect(card().textContent).toContain('Not checked yet');
    await click(checkBtn());
    expect(card().textContent).toContain('Checking…');
    expect(checkBtn().disabled).toBe(true);
    await act(async () => finish({ id: 'claude', label: 'Claude', state: 'needs_login', installed: true, version: null, reason: '', install_hint: null, login_hint: null, can_test: true }));
    await settle(4);
    expect(card().textContent).toContain('Not signed in');
    // Leave the page and come back: the check answer is remembered.
    await m.unmount();
    await mount();
    expect(card().textContent).toContain('Not signed in');
    // Signed out: Sign in only, and no note about Sign out being unavailable.
    expect(q('[data-testid="card-signout-claude"]')).toBeNull();
    expect(q('[data-testid="card-why-claude"]')).toBeNull();
  });

  it('clicking an agent opens its page', async () => {
    await mount();
    expect(page()).toBeNull();
    await click(q('[data-testid="agent-row-claude"] .ag-open'));
    expect(page()?.getAttribute('data-agent')).toBe('claude');
    expect(q('.ag-card')).toBeNull();
    expect(page()?.querySelector('.ag-title')?.textContent).toBe('Claude');
    // The window's title carries the name now; the page has no Status row and no Back button of its own.
    expect(page()?.textContent).not.toContain('Status');
  });

  it('agent page never shows a tick for an unknown capability', async () => {
    mocks.capsList = [caps('claude', 'Claude', { chat: cap('yes', 'definition'), stop: cap('yes', 'unknown'), images: cap('no', 'unknown') })];
    await mount();
    await click(q('[data-testid="agent-row-claude"] .ag-open'));
    const all = chipsOf(page()!);
    expect(all).toHaveLength(10);
    const ticks = all.filter((c) => c.textContent?.includes('✓'));
    expect(ticks.map((c) => c.getAttribute('data-chip'))).toEqual(['chat']);
    // A yes or a no with nothing to back it is not drawn as one.
    for (const key of ['stop', 'images', 'usage', 'shows_steps']) {
      const chip = page()!.querySelector(`[data-chip="${key}"]`)!;
      expect(chip.getAttribute('data-value'), key).toBe('unknown');
      expect(chip.textContent, key).not.toMatch(/[✓✕]/);
    }
    expect(page()!.textContent).toContain('Fills in after your first chat:');
    // Known chips come before the caption, the unknown ones after it.
    const html = page()!.innerHTML;
    expect(html.indexOf('data-chip="chat"')).toBeLessThan(html.indexOf('Fills in after your first chat:'));
    expect(html.indexOf('Fills in after your first chat:')).toBeLessThan(html.indexOf('data-chip="stop"'));
  });

  it('agent page holds sign-ins, default model, opening mode, version and remove', async () => {
    await mount();
    await click(q('[data-testid="agent-row-claude"] .ag-open'));
    const p = page()!;
    expect(p.querySelector('[data-testid="accounts-claude"]')).not.toBeNull();
    expect(p.querySelector('[data-testid="agent-model-claude"]')).not.toBeNull();
    expect(p.querySelector('[data-testid="helper-model-claude"]')).not.toBeNull();
    expect(p.querySelector('select[aria-label="How Claude runs"]')).not.toBeNull();
    expect(p.querySelector('[data-testid="agent-version-claude"]')).not.toBeNull();
    expect(p.querySelector('button[aria-label="Remove Claude"]')).not.toBeNull();
    // Only this agent: nothing of the other one.
    expect(p.querySelector('[data-testid="accounts-kimi"]')).toBeNull();
    expect(p.querySelector('[data-testid="agent-model-kimi"]')).toBeNull();
    expect(p.querySelector('[data-testid="agent-version-kimi"]')).toBeNull();
    expect(p.textContent).toContain('Sign in');
  });

  it('a terminal-only agent says so instead of showing chips, and opens in a terminal', async () => {
    await mount();
    await click(q('[data-testid="agent-row-kimi"] .ag-open'));
    const p = page()!;
    expect(chipsOf(p)).toHaveLength(0);
    expect(p.textContent).toContain('works in a terminal window only');
    expect(p.textContent).toContain('How it opens');
    expect(p.querySelector('select[aria-label="How Kimi runs"]')).toBeNull();
    expect(p.textContent).toContain('Not signed in');
    // The hint is a command line: never shown. A Sign in button is.
    expect(p.textContent).not.toContain('Run kimi once');
    expect(p.querySelector('[data-testid="agent-sign-in"]')?.textContent).toBe('Sign in');
    // Comes with Potato: no Remove row at all.
    expect(p.querySelector('button[aria-label="Remove Kimi"]')).toBeNull();
    expect(p.textContent).not.toContain('Remove Kimi');
  });

  it('an agent whose chat was turned off after an update says why and offers Check it again', async () => {
    mocks.recheck.mockClear();
    const reason = 'Updated to 2.0.0, and its chat did not answer.';
    const broken = caps('kimi', 'Kimi', { level: 'l5', chat: { ...cap('no', 'check'), proof: reason } }) as AgentCaps & { needs_repair: boolean };
    broken.needs_repair = true;
    mocks.capsList = [caps('claude', 'Claude', { chat: cap('yes', 'definition') }), broken];
    await mount();
    await click(q('[data-testid="agent-row-claude"] .ag-open'));
    expect(page()!.textContent).not.toContain('Check it again');
    await act(async () => setOpenAgent(null));
    await click(q('[data-testid="agent-row-kimi"] .ag-open'));
    expect(page()!.textContent).toContain('Chat is off');
    expect(page()!.textContent).toContain(reason);
    await click(page()!.querySelector('button[aria-label="Check Kimi again"]'));
    await settle(4);
    expect(mocks.recheck).toHaveBeenCalledWith('kimi');
  });

  it('deep link opens the agent page', async () => {
    openAgentPage('kimi'); // before the list is on screen
    await mount();
    expect(page()?.getAttribute('data-agent')).toBe('kimi');
    await act(async () => openAgentPage('claude')); // while it is on screen
    await settle(6);
    expect(page()?.getAttribute('data-agent')).toBe('claude');
  });

  it('back returns to the list', async () => {
    await mount();
    await click(q('[data-testid="agent-row-claude"] .ag-open'));
    expect(page()).not.toBeNull();
    await act(async () => setOpenAgent(null)); // the Settings window's "Agents" in the title does this
    expect(page()).toBeNull();
    expect(m.host.querySelectorAll('.ag-card')).toHaveLength(2);
  });

  it('remove asks to confirm', async () => {
    await mount();
    await click(q('[data-testid="agent-row-claude"] .ag-open'));
    m.env.confirm.mockResolvedValueOnce(false);
    await click(page()!.querySelector('button[aria-label="Remove Claude"]'));
    await settle();
    expect(m.env.confirm).toHaveBeenCalledTimes(1);
    expect(m.env.confirm.mock.calls[0][0]).toMatchObject({ title: 'Remove Claude?', confirmLabel: 'Remove' });
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(page()).not.toBeNull();
    await click(page()!.querySelector('button[aria-label="Remove Claude"]'));
    await settle(6);
    expect(mocks.remove).toHaveBeenCalledWith('C:/agents/claude.toml');
    expect(page()).toBeNull();
  });
});

describe('Settings > Agents: opt-in agents and custom logos', () => {
  it('Aider is registered but not listed until the person adds it', async () => {
    await mount();
    expect(q('[data-testid="agent-row-aider"]')).toBeNull();
    await m.unmount();
    markAgentAdded('aider');
    await mount();
    expect(q('[data-testid="agent-row-aider"]')).not.toBeNull();
  });

  it('a custom logo picked on an agent page shows in the list, and "Use the original" brings the built-in mark back', async () => {
    await mount();
    expect(q('[data-testid="agent-row-claude"] [data-mark="logo"]')).not.toBeNull();
    await click(q('[data-testid="agent-row-claude"] .ag-open'));
    const input = q('[data-testid="agent-logo-file"]') as HTMLInputElement;
    const file = new File(['<svg xmlns="http://www.w3.org/2000/svg"/>'], 'mine.svg', { type: 'image/svg+xml' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle(6);
    expect(page()?.querySelector('[data-mark="custom"]')).not.toBeNull();
    expect(JSON.parse(localStorage.getItem(LS_CUSTOM_LOGOS) ?? '{}').claude).toMatch(/^data:image\/svg\+xml/);
    await click(page()!.querySelector('button[aria-label="Use the original logo for Claude"]'));
    expect(page()?.querySelector('[data-mark="custom"]')).toBeNull();
    expect(page()?.querySelector('[data-mark="logo"]')).not.toBeNull();
  });

  it('a file that is not a picture is refused with a plain sentence and nothing is saved', async () => {
    await mount();
    await click(q('[data-testid="agent-row-claude"] .ag-open'));
    const input = q('[data-testid="agent-logo-file"]') as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: [new File(['x'], 'a.txt', { type: 'text/plain' })], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle(4);
    expect(page()?.textContent).toContain('not a picture we can use');
    expect(localStorage.getItem(LS_CUSTOM_LOGOS)).toBeNull();
  });
});
