// Agents: one row per installed agent, from the same health check the Agent Doctor uses (`agents_health`).
// Every sentence names the agent, and a row that can be acted on carries its button: Sign in, Test or Try again.
import type { MessageKey } from '../../i18n/en';
import type { AgentHealth } from '../agent-health';
import { agentReadiness } from '../agentReadiness';
import type { OwnLogin } from '../../components/settings/agents/ownSignIn';
import type { CheckRow } from './types';
import type { TestMemory } from './test-memory';
import { worded } from './words';

/** "Found it, but it did not start properly: no access" becomes "Codex was found but did not start (no access)"; a bare exit code is left out. */
function didNotStart(a: AgentHealth): { key?: MessageKey; vars: Record<string, string>; raw?: string } {
  const detail = /did not start properly:?\s*(.*)$/i.exec(a.reason)?.[1]?.trim().replace(/\.$/, '').replace(/^exit code -?\d+$/i, '');
  const vars = { label: a.label, detail: detail ?? '' };
  if (detail !== undefined) return { key: detail ? 'overview.check.agent.didNotStartWhy' : 'overview.check.agent.didNotStart', vars };
  return a.reason ? { vars, raw: a.reason } : { key: 'overview.check.agent.problem', vars };
}

/** One row per agent: installed ones first (ready, sign in, test), then a quiet "not installed" row each. The words come from `agentReadiness`, the one truth the Agents cards share. */
export function checkAgents(agents: AgentHealth[], remembered: TestMemory = {}, logins: OwnLogin[] | null = null): CheckRow[] {
  const installed = agents
    .filter((a) => a.installed)
    .map((a): CheckRow => {
      const id = `agent-${a.id}`;
      const r = agentReadiness(a.id, { health: agents, logins, tests: remembered });
      const vars = { label: a.label };
      const at = r.at || undefined;
      const test = { kind: 'test', agentId: a.id } as const;
      switch (r.state) {
        case 'broken': {
          if (at) return worded(id, 'fail', { key: 'overview.check.agent.testFailed', vars: { ...vars, why: (r.reason ?? '').replace(/\.$/, '') }, at, fix: 'overview.fix.tryAgain' }, test);
          const why = didNotStart(a);
          return worded(id, 'fail', { key: why.key, vars: why.vars, fix: 'overview.fix.tryAgain' }, a.can_test ? test : null, why.raw);
        }
        case 'ready':
          return at
            ? worded(id, 'ok', { key: 'overview.check.agent.testedOk', vars, at, fix: 'overview.fix.testAgain' }, test)
            : worded(id, 'ok', { key: 'overview.check.agent.cannotTest', vars, fix: 'overview.fix.open' }, { kind: 'open', agentId: a.id });
        case 'signed_in':
          return worded(id, 'ok', { key: 'overview.check.agent.ready', vars });
        case 'needs_sign_in':
          return worded(id, 'warn', { key: at ? 'overview.check.agent.needsLoginAt' : 'overview.check.agent.needsLogin', vars, at, fix: 'overview.fix.signIn' }, { kind: 'signin', agentId: a.id });
        default:
          return worded(id, 'warn', { key: 'overview.check.agent.notTested', vars, fix: 'overview.fix.test' }, a.can_test ? test : null);
      }
    });
  const missing = agents
    .filter((a) => !a.installed)
    // A different id prefix: "not installed" is never counted as an agent that is set up or a problem.
    .map((a) => worded(`agentoff-${a.id}`, 'quiet', { key: 'overview.check.agent.notInstalled', vars: { label: a.label }, fix: 'overview.fix.install' }, { kind: 'install', agentId: a.id }));
  return [...installed, ...missing];
}
