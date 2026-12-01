// R22-4: one answer for a sign-in that ran out, on every screen; "cannot be tested" is never "signed in".
import { describe, expect, it } from 'vitest';
import { useEnglish } from '../i18n/test-utils';
import { watchedRows } from '../components/firstrun/StepAgents';
import { signedInCard } from '../components/settings/overview-model';
import { rowReadiness } from '../components/settings/agents/useAgentRows';
import type { AgentHealth } from './agent-health';
import { agentReadiness } from './agentReadiness';
import { checkAgents } from './setup-checks/agents';

useEnglish();

const health = (id: string, label: string, over: Partial<AgentHealth> = {}) => ({ id, label, installed: true, state: 'unchecked', reason: '', can_test: true, ...over }) as AgentHealth;
const ranOut = [{ agent_id: 'claude', state: 'signed_in' as const, why: null, expired: true }];

describe('a sign-in that ran out', () => {
  const claude = health('claude', 'Claude');
  it('reads "not signed in" on Welcome, Overview, New agent, the Agents card', () => {
    expect(agentReadiness('claude', { logins: ranOut }).state).toBe('needs_sign_in'); // New agent menu, Agent Store, Agent Doctor
    expect(rowReadiness({ id: 'claude', label: 'Claude', installed: true, state: 'unchecked', canTest: true }, ranOut, {}).state).toBe('needs_sign_in');
    expect(watchedRows([claude], {}, ranOut)[0].state).toBe('needs_login');
    expect(checkAgents([claude], {}, ranOut)[0].fix?.kind).toBe('signin');
  });
});

describe('Overview "Signed in" card', () => {
  it('leaves out an agent that cannot be tested and has no sign-in read', () => {
    const rows = checkAgents([health('claude', 'Claude'), health('aider', 'Aider', { state: 'ready', can_test: false })], {}, [{ agent_id: 'claude', state: 'signed_in', why: null }]);
    const card = signedInCard({ agents: [{ agent_id: 'claude' }, { agent_id: 'aider' }], accounts: [] } as never, rows);
    expect(card.line).toContain('Claude');
    expect(card.line).not.toContain('Aider');
    expect(card.glyph).toBe('✓');
    expect(signedInCard({ agents: [{ agent_id: 'aider' }], accounts: [] } as never, rows.filter((r) => r.id === 'agent-aider')).glyph).toBe('…');
  });
});
