// @vitest-environment jsdom
// R22-4: Overview shows its saved rows for ten minutes; a sign-in that ran out since must run the checks again.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { getLanguage } from '../../i18n';
import type { CheckRow } from '../../lib/setup-checks';
import { ownLoginApi } from './agents/ownSignIn';
import { useRunSetupChecks } from './setup-source';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function opened(expired: boolean) {
  const row = (status: 'ok' | 'warn'): CheckRow => ({ id: 'agent-claude', status, sentence: status, fix: null });
  window.localStorage.setItem('pm.setupcheck.rows.v1', JSON.stringify({ at: Date.now(), lang: getLanguage(), groups: [{ id: 'agents', rows: [row('ok')] }] }));
  vi.spyOn(ownLoginApi, 'states').mockImplementation(async () => {
    await new Promise((r) => setTimeout(r, 10));
    return [{ agent_id: 'claude', state: 'signed_in', why: null, expired }];
  });
  const run = vi.fn(async () => [row('warn')]);
  let status: string | undefined;
  const Probe = () => {
    const { result } = useRunSetupChecks(run);
    status = result.state === 'ready' ? result.rows[0].status : result.state;
    return null;
  };
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Probe />));
  await act(async () => new Promise((r) => setTimeout(r, 30)));
  await act(async () => root.unmount());
  return { runs: run.mock.calls.length, status };
}

describe('saved setup rows', () => {
  it('are read again when a sign-in they call fine has run out', async () => {
    expect(await opened(true)).toEqual({ runs: 1, status: 'warn' });
  });
  it('stay as they are otherwise', async () => {
    expect(await opened(false)).toEqual({ runs: 0, status: 'ok' });
  });
});
