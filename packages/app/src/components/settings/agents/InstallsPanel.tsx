// Settings > Agents, under the agent cards: one-click installs for the basics, and a few more tools. The list is fixed and
// built into the app. Each row shows the exact command first; one press runs it in a window you can watch. Windows' own
// permission prompt stays with the person. A failed install can be handed to a running agent ("Ask an agent to fix it").
import { useCallback, useEffect, useRef, useState } from 'react';
import { useT } from '../../../i18n';
import { useAgentRegistry } from '../../../lib/agentRegistry';
import { basicsApi, fixPrompt, runBasicsInstall, runningAgents, type BasicsApi, type BasicsItem, type BasicsOutcome } from '../../../lib/basicsInstall';
import { sendPaneMessage } from '../../../lib/paneOutbox';
import { tauri } from '../../../lib/tauri';
import { errorSentence } from '../../../lib/sayError';
import { Btn, Note } from '../settings-ui';

export interface InstallsDeps {
  api: BasicsApi;
  listPanes: () => Promise<{ id: string; agent_type: string; status: string; title?: string | null; standby_seat?: string | null }[]>;
  send: (paneId: string, text: string) => Promise<unknown>;
  openUrl: (url: string) => Promise<unknown>;
  sleep: (ms: number) => Promise<void>;
}

const defaultDeps: InstallsDeps = {
  api: basicsApi,
  listPanes: () => tauri.listPanes(),
  send: (paneId, text) => sendPaneMessage(paneId, text),
  openUrl: (url) => tauri.openExternalUrl(url),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

type Mine = { phase: 'running'; step: number; of: number } | { phase: 'stopped'; outcome: BasicsOutcome };

function Row({ item, deps, busy, onBusy, onChanged }: { item: BasicsItem; deps: InstallsDeps; busy: boolean; onBusy: (on: boolean) => void; onChanged: () => void }) {
  const t = useT();
  const registry = useAgentRegistry();
  const [mine, setMine] = useState<Mine | null>(null);
  const [picking, setPicking] = useState<{ name: string; paneId: string }[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const label = item.id === 'buildtools' ? t('inst.buildtools') : item.label;
  const failed = mine?.phase === 'stopped' && mine.outcome.tone === 'problem' ? mine.outcome.failedPane : undefined;

  const install = async () => {
    onBusy(true);
    setNote(null);
    setPicking(null);
    setMine({ phase: 'running', step: 1, of: item.steps.length });
    const outcome = await runBasicsInstall({ ...item, label }, { api: deps.api, sleep: deps.sleep, cancelled: () => !alive.current, progress: (step, of) => alive.current && setMine({ phase: 'running', step, of }) });
    onBusy(false);
    if (!alive.current) return;
    setMine({ phase: 'stopped', outcome });
    onChanged();
  };

  const openPicker = async () => {
    setNote(null);
    try {
      setPicking(runningAgents(await deps.listPanes(), registry.agents));
    } catch {
      setNote(t('inst.fixCant'));
    }
  };
  const sendTo = async (paneId: string, name: string) => {
    if (!failed) return;
    try {
      const report = await deps.api.failure(item.id, failed);
      await deps.send(paneId, fixPrompt(label, report));
      setPicking(null);
      setNote(t('inst.fixSent', { name }));
    } catch (e) {
      setNote(errorSentence(e));
    }
  };

  const command = item.steps.map((s) => s.command).join('\n');
  return (
    <div className="ag-card" data-testid={`install-row-${item.id}`} data-installed={item.installed ? 'true' : 'false'}>
      <div className="ag-card-actions">
        <strong className="ag-name">{label}</strong>
        {item.installed ? (
          <span className="ag-standing" data-testid={`install-state-${item.id}`}>{t('inst.installed')}</span>
        ) : (
          <Btn small primary disabled={busy || !item.available} aria-label={t('inst.installAria', { label })} data-testid={`install-btn-${item.id}`} onClick={() => void install()}>
            {t('inst.install')}
          </Btn>
        )}
      </div>
      {!item.installed && item.available && (
        <>
          <small className="ag-card-why">{t(item.steps.length > 1 ? 'inst.willRunMany' : 'inst.willRun')}</small>
          <code className="ag-install-cmd" data-testid={`install-cmd-${item.id}`}>{command}</code>
          {item.id === 'buildtools' && <small className="ag-card-why">{t('inst.noteBuildtools')}</small>}
        </>
      )}
      {!item.installed && !item.available && (
        <div data-testid={`install-manual-${item.id}`}>
          <Note>{t(item.blocked === 'node' ? 'inst.noNode' : 'inst.noWinget')}</Note>
          <small className="ag-card-why">{t('inst.manual', { host: item.source_host })}</small>
          <code className="ag-install-cmd">{item.manual_command}</code>
          <Btn small onClick={() => void deps.openUrl(item.source).catch(() => undefined)}>
            {t('inst.openSite')}
          </Btn>
        </div>
      )}
      {mine?.phase === 'running' && (
        <Note role="status">{t('inst.running', { step: mine.step, of: mine.of })}</Note>
      )}
      {mine?.phase === 'stopped' && <Note role={mine.outcome.tone === 'problem' ? 'alert' : 'status'}>{mine.outcome.text}</Note>}
      {failed && (
        <div data-testid={`install-fix-${item.id}`}>
          <Btn small onClick={() => void openPicker()}>
            {t('inst.askFix')}
          </Btn>
          {picking && picking.length === 0 && <Note>{t('inst.noAgents')}</Note>}
          {picking && picking.length > 0 && (
            <div role="group" aria-label={t('inst.pickAgent')}>
              <small className="ag-card-why">{t('inst.pickAgent')}</small>
              {picking.map((a) => (
                <Btn small key={a.paneId} data-testid={`install-fix-pick-${a.paneId}`} onClick={() => void sendTo(a.paneId, a.name)}>
                  {a.name}
                </Btn>
              ))}
            </div>
          )}
        </div>
      )}
      {note && <Note role="status">{note}</Note>}
    </div>
  );
}

export function InstallsPanel({ deps = defaultDeps }: { deps?: InstallsDeps }) {
  const t = useT();
  const [items, setItems] = useState<BasicsItem[] | null>(null);
  const [busy, setBusy] = useState(false);
  const read = useCallback(() => {
    Promise.resolve().then(deps.api.list).then((l) => setItems(l.items), () => setItems((cur) => cur ?? []));
  }, [deps]);
  useEffect(read, [read]);
  if (!items || items.length === 0) return null;
  const group = (g: 'basics' | 'more') => items.filter((i) => i.group === g);
  return (
    // A <section>: the Settings list hides a row wrapper that holds no direct .st-row or section.
    <section className="ag-installs" data-testid="installs-panel" aria-label={t('inst.title')}>
      <h4 className="ag-installs-title">{t('inst.title')}</h4>
      <p className="ag-card-why">{t('inst.help')}</p>
      {(['basics', 'more'] as const).map((g) => (
        <div key={g} className="ag-cards" data-testid={`installs-${g}`} role="group" aria-label={t(g === 'basics' ? 'inst.basics' : 'inst.more')}>
          {group(g).map((item) => (
            <Row key={item.id} item={item} deps={deps} busy={busy} onBusy={setBusy} onChanged={read} />
          ))}
        </div>
      ))}
    </section>
  );
}
