// The data the Agents list and an agent's page draw: the registered agents, how each stands (installed, signed in)
// and what the app has proof each can do. Each source fails on its own: no desktop shell means no chips, not no list.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useHost } from '../../../lib/host/context';
import { t } from '../../../i18n';
import { useAcpAddons } from '../../../hooks/useAcpAddons';
import { addonFor, tauriAcpAddonApi, type AcpAddonApi } from '../../../lib/acpAddon';
import { tauriAcpChatApi, type AcpLaneView } from '../../../lib/acpChat';
import { canChat, chatWay, type ChatWay } from '../../../lib/chatFirst';
import { agentCapsApi, terminalOnly, type AgentCaps, type AgentCapsApi } from '../../../lib/agentCaps';
import { agentHealthApi, agentHealthApiFor, type AgentHealth, type AgentHealthApi, type HealthState } from '../../../lib/agent-health';
import { useAgentRegistry } from '../../../lib/agentRegistry';
import { agentReadiness, type AgentReadiness } from '../../../lib/agentReadiness';
import { rememberTest, type TestMemory } from '../../../lib/setup-checks/test-memory';
import type { OwnLogin } from './ownSignIn';

export interface AgentRow {
  id: string;
  label: string;
  /** The agent's own mark, if the registry gave one. */
  icon: string | null;
  installed: boolean;
  /** `unchecked` until the health check answers. */
  state: HealthState;
  version: string | null;
  /** The quick check's own sentence (why it did not start). */
  reason?: string;
  loginHint: string | null;
  /** A deep check is possible (the "Check" button). */
  canTest: boolean;
  caps: AgentCaps | null;
  /** What choosing Chat leads to; null or absent: not known, so nothing is claimed. */
  chat?: ChatWay | null;
  /** A deep check of this agent is running right now. */
  checking?: boolean;
}

export interface AgentRowsApi {
  caps: AgentCapsApi;
  health: AgentHealthApi;
  /** The same two reads the New agent picker decides by. Absent (another PC, tests): no claim about chat. */
  lanes?: () => Promise<AcpLaneView>;
  addons?: AcpAddonApi;
}

// Looked up when called, so a test (or a screen test that mocks one of these modules in part) never trips on import.
export const defaultRowsApi: AgentRowsApi = {
  caps: { get: (id) => agentCapsApi.get(id), list: () => agentCapsApi.list(), onChanged: (cb) => agentCapsApi.onChanged(cb) },
  health: { check: () => agentHealthApi.check(), test: (id) => agentHealthApi.test(id) },
  lanes: () => tauriAcpChatApi.laneGet(),
  addons: tauriAcpAddonApi,
};

/** The table with its "Can chat" line taken from `way`. A proven No (the chat stopped answering) stays. */
export function capsFor(caps: AgentCaps | null, way: ChatWay | null): AgentCaps | null {
  if (!caps || terminalOnly(caps)) return caps;
  if (way !== 'chat') return { ...caps, chat: { value: 'unknown', source: 'unknown', proof: '', at: null } };
  if (caps.chat.value === 'yes' && caps.chat.source !== 'unknown') return caps;
  return { ...caps, chat: { value: 'yes', source: 'definition', proof: 'a chat is set up', at: caps.chat.at } };
}

/** The words after a row's standing when choosing Chat would not open a chat right away. */
export function chatNote(row: Pick<AgentRow, 'installed' | 'caps' | 'chat'>): string | null {
  if (terminalOnly(row.caps)) return t('agentList.terminalOnly');
  if (!row.installed) return null;
  return row.chat === 'terminal' ? t('agentList.needsTerminal') : row.chat === 'addon' ? t('agentList.chatNeedsAddon') : null;
}

/** How a row stands, from the one place that says it (`agentReadiness`): the same words on the card, its page, the Overview and the rest. */
export function rowReadiness(row: Pick<AgentRow, 'id' | 'label' | 'installed' | 'state' | 'reason' | 'canTest' | 'checking'>, logins: readonly OwnLogin[] | null, tests: TestMemory): AgentReadiness {
  if (row.checking) return { state: 'not_checked', label: t('agentPage.checking'), detail: null };
  const health = { id: row.id, label: row.label, installed: row.installed, state: row.state, reason: row.reason ?? '', can_test: row.canTest };
  return agentReadiness(row.id, { health: [health], logins, tests });
}

export type NextStep = { label: 'Sign in' | 'Install' | 'Check'; kind: 'signin' | 'install' | 'check' };

/** The one next step a row offers beside its words; null when the agent is ready (or cannot be checked). */
export function nextStep(row: Pick<AgentRow, 'canTest'>, standing: AgentReadiness): NextStep | null {
  if (standing.state === 'not_installed') return { label: 'Install', kind: 'install' };
  if (standing.state === 'needs_sign_in') return { label: 'Sign in', kind: 'signin' };
  if ((standing.state === 'not_checked' || standing.state === 'broken' || standing.state === 'signed_in') && row.canTest) return { label: 'Check', kind: 'check' };
  return null;
}

/** The last deep-check answer per agent, kept while the app runs so leaving and reopening the page still shows it. */
const lastChecked = new Map<string, AgentHealth>();

/** The agents, one row each. Shells are not agents and are left out. */
export function useAgentRows(given?: AgentRowsApi): { rows: AgentRow[]; refreshCaps: (agentId: string) => void; recheck: (agentId: string) => Promise<void>; refreshChat: () => void } {
  const registry = useAgentRegistry();
  const host = useHost();
  // Another PC: its health is its own, and this PC's chat setup says nothing about it.
  const api = useMemo<AgentRowsApi>(
    () => given ?? (host.place.kind === 'local' ? { ...defaultRowsApi, health: agentHealthApiFor(host) } : { caps: defaultRowsApi.caps, health: agentHealthApiFor(host) }),
    [given, host],
  );
  const [lanes, setLanes] = useState<AcpLaneView | null>(null);
  const addons = useAcpAddons(api.addons, !!api.addons);
  const readLanes = useCallback(() => {
    api.lanes?.().then(setLanes).catch(() => undefined);
  }, [api]);
  useEffect(readLanes, [readLanes]);
  const [health, setHealth] = useState<AgentHealth[]>([]);
  const [checking, setChecking] = useState<string[]>([]);
  const [caps, setCaps] = useState<Record<string, AgentCaps>>({});

  useEffect(() => {
    let alive = true;
    api.health
      .check()
      .then((all) => alive && setHealth(all))
      .catch(() => undefined);
    api.caps
      .list()
      .then((all) => alive && setCaps(Object.fromEntries(all.map((c) => [c.agent_id, c]))))
      .catch(() => undefined);
    const off = api.caps.onChanged((agentId) => {
      if (!agentId) return;
      readLanes(); // an agent added or removed changes who can chat
      api.caps
        .get(agentId)
        .then((c) => alive && setCaps((cur) => ({ ...cur, [agentId]: c })))
        .catch(() => undefined);
    });
    return () => {
      alive = false;
      off();
    };
  }, [api, readLanes]);

  const refreshCaps = (agentId: string) => {
    api.caps
      .get(agentId)
      .then((c) => setCaps((cur) => ({ ...cur, [agentId]: c })))
      .catch(() => undefined);
  };

  // "Check now": the deep check of one agent; its answer replaces that agent's line.
  const recheck = async (agentId: string): Promise<void> => {
    setChecking((cur) => [...cur, agentId]);
    let fresh: AgentHealth;
    try {
      fresh = await api.health.test(agentId);
    } finally {
      setChecking((cur) => cur.filter((id) => id !== agentId));
    }
    lastChecked.set(agentId, fresh);
    rememberTest(fresh); // the Overview reads the same memory: both say "works" only after a Test
    setHealth((cur) => (cur.some((h) => h.id === agentId) ? cur.map((h) => (h.id === agentId ? fresh : h)) : [...cur, fresh]));
  };

  const rows = registry.agents
    // `cursor` is the same CLI as `cursor_agent`: one card, called "Cursor". The old id stays registered for saved chats.
    .filter((a) => a.kind !== 'shell' && a.id !== 'cursor')
    .map<AgentRow>((a) => {
      const quick = health.find((x) => x.id === a.id);
      // A deep check made in this window stands in for the quick one; what an older Test said is read by `agentReadiness`.
      const h = !quick || quick.state === 'unchecked' ? (lastChecked.get(a.id) ?? quick) : quick;
      const way = lanes?.labs_enabled && (!api.addons || addons.loaded) ? chatWay(canChat(lanes, a.id), addonFor(addons.byAgent, a.id)) : null;
      return {
        id: a.id,
        label: a.id === 'cursor_agent' ? 'Cursor' : a.label,
        icon: a.icon,
        installed: a.installed,
        state: h?.state ?? 'unchecked',
        reason: h?.reason ?? '',
        version: h?.version ?? caps[a.id]?.program_version ?? null,
        loginHint: h?.login_hint ?? null,
        canTest: h?.can_test ?? false,
        caps: capsFor(caps[a.id] ?? null, way),
        chat: way,
        checking: checking.includes(a.id),
      };
    });
  const refreshChat = () => {
    readLanes();
    if (api.addons) void addons.refresh();
  };
  return { rows, refreshCaps, recheck, refreshChat };
}
