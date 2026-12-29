// One agent's page (Settings > Agents > <agent>): everything about it in one place. The parts are the blocks the
// Agents page already had, narrowed to this agent: sign-ins, default model, how it opens, helper model, version.
// Then what the app has proof it can do, and Remove (asks first; only for an agent the person added themselves).
// The window's title already says "Agents › Claude", so nothing here repeats the name or the status.
import { invoke } from '@tauri-apps/api/core';
import { useEffect, useState } from 'react';
import { terminalOnly } from '../../../lib/agentCaps';
import { removability, tauriAgentDefinitionsApi, type AgentDefinitionsApi, type DefinitionRow } from '../../../lib/agentDefinitions';
import { handleDefinitionsChanged } from '../../../lib/agentRegistry';
import { errorSentence } from '../../../lib/sayError';
import { useT } from '../../../i18n';
import { SIGN_IN } from '../../../lib/glossary';
import { openSignInAgain } from '../../../lib/agentSignIn';
import { AgentLogo } from '../../common/AgentLogo';
import { AccountsGroup } from '../accounts/AccountsGroup';
import { AgentDefaultModels } from '../blocks/AgentDefaultModels';
import { AgentLaneRows } from '../blocks/AgentLaneRows';
import { AgentVersions } from '../blocks/AgentVersions';
import { cleanHelperModels, HelperDefaultModels, withHelperModel } from '../blocks/HelperModels';
import { KeepReadyRow } from '../blocks/KeepReadyRow';
import type { SettingsEnv } from '../model';
import { Btn, InfoRow, Note, SettingBlock, SettingRow } from '../settings-ui';
import { AgentNotifyRows } from '../NotifyRows';
import { openInstall } from './agentTarget';
import { CapChips } from './CapChips';
import { OwnProviders } from './OwnProviders';
import { LogoRow } from './LogoRow';
import { ChatAdapterRow, type ChatAdapterApi } from './ChatAdapterRow';
import { AdapterUpdateRows } from '../blocks/AdapterUpdateRows';
import { YoloRow, type YoloApi } from './YoloRow';
import { applyMark, useSignInMarks } from '../../../lib/signInMark';
import { chatNote, rowReadiness, type AgentRow } from './useAgentRows';
import { useOwnLogins } from './ownSignIn';
import { useHost } from '../../../lib/host/context';
import { useTestMemory } from '../../../lib/useAgentReadiness';

/** Only an agent the person added themselves can be removed here; a built-in one or one from a project folder shows no Remove row at all. */
function removable(def: DefinitionRow | undefined, loaded: boolean): def is DefinitionRow {
  return loaded && Boolean(def) && removability(def as DefinitionRow) === 'own';
}

function RemoveRow({ row, env, api, onRemoved }: { row: AgentRow; env: SettingsEnv; api: DefinitionsPick; onRemoved: () => void }) {
  const t = useT();
  const [def, setDef] = useState<DefinitionRow | undefined>();
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .list()
      .then((listing) => {
        if (!alive) return;
        setDef(listing.definitions.find((d) => d.id === row.id && d.state !== 'shadowed'));
        setLoaded(true);
      })
      .catch(() => alive && setLoaded(true));
    return () => {
      alive = false;
    };
  }, [api, row.id]);

  const remove = async () => {
    if (!def || !api.remove) return;
    setError(null);
    const ok = await env.confirm({
      title: t('agentPage.removeTitle', { label: row.label }),
      body: t('agentPage.removeBody', { label: row.label }),
      confirmLabel: t('settings.remove'),
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api.remove(def.file);
      await handleDefinitionsChanged();
      onRemoved();
    } catch (e) {
      setError(errorSentence(e));
    } finally {
      setBusy(false);
    }
  };

  if (!removable(def, loaded)) return null;
  return (
    <>
      <SettingRow label={t('agentPage.removeLabel', { label: row.label })} description={t('agentPage.removeHelp')}>
        <Btn small disabled={busy} aria-label={t('agentPage.removeLabel', { label: row.label })} onClick={() => void remove()}>
          {t('settings.remove')}
        </Btn>
      </SettingRow>
      {error && <Note role="alert">{error}</Note>}
    </>
  );
}

type DefinitionsPick = Pick<AgentDefinitionsApi, 'list' | 'remove'>;

export interface AgentPageApis {
  definitions: DefinitionsPick;
  /** Runs the free checks of one agent again (version, hello, models). The window hears the new table by the caps event. */
  recheck?: (agentId: string) => Promise<unknown>;
  /** The chat adapter row's backend; the real one when absent. */
  chat?: ChatAdapterApi;
  /** The Yolo switch's backend; the real one when absent. */
  yolo?: YoloApi;
}

export const defaultPageApis: AgentPageApis = {
  definitions: { list: () => tauriAgentDefinitionsApi.list(), remove: (file) => tauriAgentDefinitionsApi.remove!(file) },
  recheck: (agentId) => invoke('agent_caps_recheck', { agentId }),
};

/** Set by the app when an agent updated itself and its chat stopped answering (see `agent_caps/drift.rs`). */
function needsRepair(row: AgentRow): boolean {
  return (row.caps as (typeof row.caps & { needs_repair?: boolean }) | null)?.needs_repair === true;
}

/** The chat was turned off after an update: say why, in plain words, and offer to look again. */
function RepairNote({ row, recheck }: { row: AgentRow; recheck?: (agentId: string) => Promise<unknown> }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!needsRepair(row) || !recheck) return null;
  const again = async () => {
    setBusy(true);
    setError(null);
    try {
      await recheck(row.id);
    } catch (e) {
      setError(errorSentence(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingRow label={t('agentPage.chatOff')} description={row.caps?.chat.proof || t('agentPage.chatOffHelp', { label: row.label })}>
      <Btn small disabled={busy} aria-label={t('agentPage.checkAgainAria', { label: row.label })} onClick={() => void again()}>
        {busy ? t('agentPage.checking') : t('agentPage.checkAgain')}
      </Btn>
      {error && <Note role="alert">{error}</Note>}
    </SettingRow>
  );
}

/** "Check now" in the header: the deep check of this one agent. Hidden when the agent cannot be checked. */
function CheckNow({ row, onCheck }: { row: AgentRow; onCheck?: () => Promise<void> }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  if (!row.canTest || !row.installed || !onCheck) return null;
  return (
    <Btn
      small
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void onCheck()
          .catch(() => undefined)
          .finally(() => setBusy(false));
      }}
    >
      {busy ? t('agentPage.checking') : t('agentPage.checkNow')}
    </Btn>
  );
}

export function AgentPage({ row, env, onBack, onCheck, onChatChanged, apis = defaultPageApis }: { onChatChanged?: () => void; row: AgentRow; env: SettingsEnv; onBack: () => void; onCheck?: () => Promise<void>; apis?: AgentPageApis }) {
  const t = useT();
  const cli = row.caps !== null && terminalOnly(row.caps);
  const host = useHost();
  const tests = useTestMemory();
  const logins = useOwnLogins(host, row.state);
  const marks = useSignInMarks();
  const standing = applyMark(rowReadiness(row, logins, tests), !!marks[row.id]);
  return (
    // A <section>: the Settings list hides a row wrapper that has no direct .st-row child, and this page holds several.
    <section className="ag-page" data-testid="agent-page" data-agent={row.id}>
      <div className="st-row ag-head">
        <span className="ag-mark">
          <AgentLogo id={row.id} name={row.label} size={28} decorative />
        </span>
        <h3 className="ag-title">{row.label}</h3>
        <span className="ag-standing" data-state={standing.state}>
          {standing.label}
          {chatNote(row) ? ` · ${chatNote(row)}` : ''}
        </span>
        {standing.state === 'needs_sign_in' && (
          <Btn small data-testid="agent-sign-in" onClick={() => openSignInAgain({ agentId: row.id, label: row.label })}>
            {SIGN_IN.action}
          </Btn>
        )}
        <CheckNow row={row} onCheck={onCheck} />
      </div>

      <RepairNote row={row} recheck={apis.recheck} />

      <LogoRow row={row} />

      <SettingBlock label={t('agentPage.canDo')} description={cli || row.chat === 'terminal' ? undefined : t('agentPage.canDoHelp')}>
        {cli ? <p className="ag-terminal-note">{t('agentPage.terminalOnly', { label: row.label })}</p> : row.chat === 'terminal' ? <p className="ag-terminal-note">{t('agentPage.noChat', { label: row.label })}</p> : row.caps ? <CapChips caps={row.caps} name={row.label} /> : <p className="ag-caption">{t('agentPage.nothingChecked')}</p>}
      </SettingBlock>

      <AccountsGroup only={row.id} />

      {row.id === 'opencode' && row.installed && host.place.kind === 'local' && (
        <OwnProviders
          onRemoved={(id) => {
            // A default model of the removed provider would stop every new chat from starting on a model.
            const without = (saved: unknown) => {
              const map = cleanHelperModels(saved);
              return map.opencode?.startsWith(`${id}/`) ? withHelperModel(map, 'opencode', '') : null;
            };
            const agents = without(env.settings.agent_default_models);
            const helpers = without(env.settings.helper_default_models);
            if (agents || helpers) void env.patch({ ...(agents ? { agent_default_models: agents } : {}), ...(helpers ? { helper_default_models: helpers } : {}) });
          }}
        />
      )}

      <AgentDefaultModels only={row.id} saved={env.settings.agent_default_models} onChange={(next) => void env.patch({ agent_default_models: next })} />

      {cli ? <InfoRow label={t('agentPage.howOpens')} description={t('agentPage.inTerminal')} value={t('agentPage.terminal')} /> : <AgentLaneRows only={row.id} noAdapter />}

      <ChatAdapterRow agent={row} api={apis.chat} onChanged={onChatChanged} />

      <AdapterUpdateRows agentId={row.id} />

      {row.installed && !cli && row.chat !== 'terminal' && <YoloRow key={row.id} agentId={row.id} label={row.label} env={env} api={apis.yolo} />}

      <KeepReadyRow agentId={row.id} label={row.label} />

      <AgentNotifyRows agentId={row.id} label={row.label} />

      <HelperDefaultModels only={row.id} saved={env.settings.helper_default_models} onChange={(next) => void env.patch({ helper_default_models: next })} />

      {row.installed ? (
        <AgentVersions only={row.id} />
      ) : (
        <SettingRow label={t('settings.row.version.label')} description={t('keepGoing.notInstalled')}>
          <Btn small aria-label={t('agentPage.installAria', { label: row.label })} onClick={() => openInstall(row.id, row.label)}>
            {t('agentPage.install')}
          </Btn>
        </SettingRow>
      )}

      <RemoveRow row={row} env={env} api={apis.definitions} onRemoved={onBack} />
    </section>
  );
}
