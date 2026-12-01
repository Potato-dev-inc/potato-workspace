// @vitest-environment jsdom
// Setup check rows follow the language on screen: switching it translates them at once, with no new check.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useChinese, useEnglish } from '../../i18n/test-utils';
import { runAllChecks, type CheckRow, type RunOptions } from '../../lib/setup-checks';
import { useRunSetupChecks } from './setup-source';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(useEnglish);

const wait = () => new Promise((r) => setTimeout(r, 10));
const deps = {
  agentHealth: async () => (await wait(), [{ id: 'claude', label: 'Claude', installed: false, state: 'missing', reason: '', can_test: false }] as never),
  addons: async () => (await wait(), { addons: [{ agent: 'codex', label: 'Chat add-on for Codex', state: 'missing', version: null, pinned_version: null, detail: null }] } as never),
  tests: () => ({}),
};

describe('setup rows after a language switch', () => {
  it('translate the sentences and the buttons without checking again', async () => {
    useEnglish();
    window.localStorage.clear();
    const run = vi.fn((options: RunOptions) => runAllChecks(deps, { bridgeUrl: 'http://127.0.0.1:1', labs: { acp_chat_enabled: true } }, options));
    let flat: CheckRow[] = [];
    let grouped: CheckRow[] = [];
    const Probe = () => {
      const { result, groups } = useRunSetupChecks(run);
      flat = result.state === 'ready' ? result.rows : [];
      grouped = (groups ?? []).flatMap((g) => g.rows ?? []);
      return null;
    };
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(<Probe />));
    await act(async () => new Promise((r) => setTimeout(r, 60)));
    const said = (rows: CheckRow[]) => rows.flatMap((r) => [r.sentence, r.fix?.label ?? '']).join(' | ');
    expect(said(flat)).toContain('Potato Workspace is running');
    const english = said(flat);

    await act(async () => useChinese());
    for (const rows of [flat, grouped]) {
      expect(rows).toHaveLength(3);
      expect(said(rows)).not.toContain('is running');
      expect(said(rows)).not.toContain('not installed');
      expect(said(rows)).not.toContain('Install');
    }
    await act(async () => useEnglish());
    expect(said(flat)).toBe(english);
    expect(run).toHaveBeenCalledTimes(1);
    await act(async () => root.unmount());
  });
});
