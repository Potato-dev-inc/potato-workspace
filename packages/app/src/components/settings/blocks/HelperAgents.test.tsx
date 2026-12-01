// @vitest-environment jsdom
// Settings > Agents > Helpers: "Keep started agents open when they finish"
// (on by default). Each saves through its own command, says what it does in plain words, and is found by search.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rowMatches } from '../model';
import { agentsRows } from '../sections/AgentsSection';
import { click, hasText, mountRows, pickOption, settle, type Mounted } from '../test-utils';

const saved = vi.hoisted(() => ({ mode: 'always_show', keepOpen: true, closeWithAgent: true, mostAtOnce: 8 }));

vi.mock('../../../lib/agentRunMode', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../lib/agentRunMode')>();
  return {
    ...real,
    tauriHelperAgentsApi: {
      get: vi.fn(async () => ({ mode: saved.mode })),
      getKeepOpen: vi.fn(async () => ({ on: saved.keepOpen })),
      setKeepOpen: vi.fn(async (on: boolean) => {
        saved.keepOpen = on;
        return { on };
      }),
      getMostAtOnce: vi.fn(async () => ({ value: saved.mostAtOnce })),
      setMostAtOnce: vi.fn(async (value: number) => {
        saved.mostAtOnce = value;
        return { value };
      }),
      getCloseWithAgent: vi.fn(async () => ({ on: saved.closeWithAgent })),
      setCloseWithAgent: vi.fn(async (on: boolean) => {
        saved.closeWithAgent = on;
        return { on };
      }),
    },
  };
});

const keepRow = agentsRows.filter((r) => r.id === 'keep-helpers-open');
const closeRow = agentsRows.filter((r) => r.id === 'close-helpers-with-agent');
let m: Mounted;
const closeToggle = () => m.host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Close started agents when their agent closes"]');
const toggle = () => m.host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Keep started agents open when they finish"]');

beforeEach(() => {
  saved.mode = 'always_show';
  saved.keepOpen = true;
  saved.closeWithAgent = true;
  saved.mostAtOnce = 8;
});

afterEach(async () => {
  await m?.unmount();
});

describe('Keep started agents open when they finish', () => {
  it('is a row in the Agents settings and on by default', async () => {
    expect(keepRow).toHaveLength(1);
    m = await mountRows(keepRow);
    await settle(10);
    expect(toggle()?.getAttribute('aria-checked')).toBe('true');
    expect(hasText(m.host, 'stays open')).toBe(true);
  });

  it('saves through its own command in both directions', async () => {
    const { tauriHelperAgentsApi } = await import('../../../lib/agentRunMode');
    m = await mountRows(keepRow);
    await settle(10);
    await click(toggle());
    await settle(5);
    expect(tauriHelperAgentsApi.setKeepOpen).toHaveBeenCalledWith(false);
    expect(saved.keepOpen).toBe(false);
    expect(toggle()?.getAttribute('aria-checked')).toBe('false');
    await click(toggle());
    await settle(5);
    expect(tauriHelperAgentsApi.setKeepOpen).toHaveBeenLastCalledWith(true);
    expect(m.env.patches).toEqual([]);
  });

  it('reads a saved off as off', async () => {
    saved.keepOpen = false;
    m = await mountRows(keepRow);
    await settle(10);
    expect(toggle()?.getAttribute('aria-checked')).toBe('false');
  });

  it('is found by the words a person would type', () => {
    for (const words of ['keep open', 'close pane', 'finished']) {
      expect(rowMatches(keepRow[0], words), words).toBe(true);
    }
  });
});

describe('Close started agents when their agent closes', () => {
  it('is a row in the Helpers group, after the keep-open row, and on by default', async () => {
    expect(closeRow).toHaveLength(1);
    expect(closeRow[0].group).toBe('How helpers run');
    m = await mountRows(closeRow);
    await settle(10);
    expect(closeToggle()?.getAttribute('aria-checked')).toBe('true');
    expect(hasText(m.host, 'the agents it started close too')).toBe(true);
    expect(hasText(m.host, 'Claude Code')).toBe(false);
  });

  it('saves through its own command in both directions', async () => {
    const { tauriHelperAgentsApi } = await import('../../../lib/agentRunMode');
    m = await mountRows(closeRow);
    await settle(10);
    await click(closeToggle());
    await settle(5);
    expect(tauriHelperAgentsApi.setCloseWithAgent).toHaveBeenCalledWith(false);
    expect(saved.closeWithAgent).toBe(false);
    expect(closeToggle()?.getAttribute('aria-checked')).toBe('false');
    await click(closeToggle());
    await settle(5);
    expect(tauriHelperAgentsApi.setCloseWithAgent).toHaveBeenLastCalledWith(true);
    expect(saved.keepOpen).toBe(true);
    expect(m.env.patches).toEqual([]);
  });

  it('reads a saved off as off', async () => {
    saved.closeWithAgent = false;
    m = await mountRows(closeRow);
    await settle(10);
    expect(closeToggle()?.getAttribute('aria-checked')).toBe('false');
  });

  it('is found by the words a person would type', () => {
    for (const words of ['close helpers', 'orchestrator', 'subagent', 'parent']) {
      expect(rowMatches(closeRow[0], words), words).toBe(true);
    }
  });
});

describe('Most started agents at once', () => {
  const mostRow = agentsRows.filter((r) => r.id === 'most-helpers-at-once');
  const select = () => m.host.querySelector<HTMLSelectElement>('select[aria-label="Most started agents at once"]');

  it('is a row in the Helpers group and defaults to 8', async () => {
    expect(mostRow).toHaveLength(1);
    expect(mostRow[0].group).toBe('How helpers run');
    m = await mountRows(mostRow);
    await settle(10);
    expect(select()?.value).toBe('8');
    expect(hasText(m.host, 'How many started agents run together')).toBe(true);
  });

  it('saves through its own command, not the phone-patchable settings', async () => {
    const { tauriHelperAgentsApi } = await import('../../../lib/agentRunMode');
    m = await mountRows(mostRow);
    await settle(10);
    await pickOption(select()!, '3');
    await settle(5);
    expect(tauriHelperAgentsApi.setMostAtOnce).toHaveBeenCalledWith(3);
    expect(saved.mostAtOnce).toBe(3);
    expect(select()?.value).toBe('3');
    expect(m.env.patches).toEqual([]);
  });

  it('shows a saved number that is not one of the usual steps', async () => {
    saved.mostAtOnce = 5;
    m = await mountRows(mostRow);
    await settle(10);
    expect(select()?.value).toBe('5');
  });

  it('is found by the words a person would type', () => {
    for (const words of ['how many', 'parallel', 'batch', 'at once']) {
      expect(rowMatches(mostRow[0], words), words).toBe(true);
    }
  });
});
