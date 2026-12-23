// Settings > Agents > <agent>: Yolo for every chat of this agent, whoever starts it. Turning it on asks first. The app keeps it on
// this computer in `agent_rules.json` (never in settings.json), and only the app's own window can read or change it.
import { useEffect, useState } from 'react';
import { useT } from '../../../i18n';
import { ruleError, tauriAgentRulesApi, type AgentRulesApi } from '../../../lib/agentRules';
import type { SettingsEnv } from '../model';
import { Note, SettingToggle } from '../settings-ui';

export type YoloApi = Pick<AgentRulesApi, 'overview' | 'setYoloAgent'>;

export function YoloRow({ agentId, label, env, api = tauriAgentRulesApi }: { agentId: string; label: string; env: SettingsEnv; api?: YoloApi }) {
  const t = useT();
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .overview()
      .then((o) => alive && setOn((o?.yoloAgents ?? []).includes(agentId.toLowerCase())))
      .catch((e: unknown) => alive && setError(ruleError(e)));
    return () => {
      alive = false;
    };
  }, [api, agentId]);

  const change = async (next: boolean) => {
    setError(null);
    if (next && !(await env.confirm({ title: t('agentPage.yoloConfirmTitle', { label }), body: t('agentPage.yoloConfirmBody', { label }), confirmLabel: t('agentPage.yoloConfirm') }))) return;
    setBusy(true);
    try {
      setOn(await api.setYoloAgent(agentId, next));
    } catch (e) {
      setError(t('rules.failed', { why: ruleError(e) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <SettingToggle label={t('agentPage.yolo', { label })} description={t('agentPage.yoloHelp')} checked={on === true} disabled={on === null || busy} onChange={(next) => void change(next)} />
      {error && <Note role="alert">{error}</Note>}
    </>
  );
}
