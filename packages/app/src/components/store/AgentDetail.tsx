// The detail sheet for one Agent Store entry: who makes it, how it signs in, the exact install and run
// commands, and plain Add, Remove and Uninstall steps. The Store never types into a pane and never reads a
// credential. Catalog text is data: it is shown as plain text, and a link is shown in full and opens only
// through the app's external-link helper.
import { useAgentReadiness } from '../../lib/useAgentReadiness';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { agentInstallApi, type AgentInstallApi, type InstallPlan } from '../../lib/agent-install';
import { agentStoreApi, type AgentStoreApi, type StoreDetail } from '../../lib/agent-store';
import { chatWords, licenseWords, primaryButton, tierWords } from '../../lib/agent-store-model';
import { tauri } from '../../lib/tauri';
import { InstallSheet } from '../cockpit/InstallSheet';
import { Sheet } from '../cockpit/Sheet';
import { errText, useInstallChain, type ChainOutcome } from './useInstallChain';
import { t } from '../../i18n';

const TITLE_ID = 'ck-store-detail-t';
/** States where Potato Workspace's file for the agent is on the list. */
const ON_LIST = ['ready', 'added_no_program', 'needs_review'];

type View = 'detail' | 'install' | 'remove' | 'uninstall';

const openInBrowser = (url: string) => tauri.openExternalUrl(url);

export interface AgentDetailProps {
  id: string;
  api?: AgentStoreApi;
  installApi?: AgentInstallApi;
  /** Opens the agent in its own pane, where the person signs in. */
  onOpenAgent: (id: string) => void;
  /** Something changed on the list (added, removed, installed): the grid should reload. */
  onChanged: () => void;
  onClose: () => void;
  /** Opens the Check sheet for a ready agent. Without it the "Check it works" button is not drawn. */
  onCheck?: (id: string) => void;
  /** Shows the window an install runs in. */
  onShowPane?: (paneId: string) => void;
  /** Opens a link in the person's browser. Defaults to the app's external-link helper. */
  openExternal?: (url: string) => Promise<void>;
}

export function AgentDetail({
  id,
  api = agentStoreApi,
  installApi = agentInstallApi,
  onOpenAgent,
  onChanged,
  onClose,
  onCheck,
  onShowPane,
  openExternal = openInBrowser,
}: AgentDetailProps) {
  const readiness = useAgentReadiness();
  const [detail, setDetail] = useState<StoreDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [view, setView] = useState<View>('detail');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<ChainOutcome | null>(null);
  const [uninstallPlan, setUninstallPlan] = useState<InstallPlan | null>(null);
  const chain = useInstallChain({ store: api, install: installApi });

  const load = useCallback(() => {
    api
      .detail(id)
      .then((d) => {
        setDetail(d);
        setLoadError(null);
      })
      .catch((e) => setLoadError(errText(e)));
  }, [api, id]);

  useEffect(() => {
    load();
  }, [load]);

  /** After a change: show what happened, go back to the card, reload it, and tell the grid. */
  const changed = (outcome: ChainOutcome | null) => {
    setNotice(outcome);
    setError(null);
    setView('detail');
    setUninstallPlan(null);
    load();
    onChanged();
  };

  const fail = (e: unknown) => {
    setError(errText(e));
    setBusy(false);
  };

  const copy = (text: string) => {
    if (!navigator.clipboard) return setError(t('agentDetail.copyFailed'));
    navigator.clipboard.writeText(text).catch(() => setError(t('agentDetail.copyFailed')));
  };

  const openLink = (url: string) => {
    openExternal(url).catch((e) => setError(errText(e)));
  };

  if (chain.state.phase === 'running') {
    const run = chain.state;
    return (
      <Sheet labelledBy={TITLE_ID}>
        <h2 className="ck-section" id={TITLE_ID}>
          {t(run.verb === 'Installing' ? 'agentDetail.installingName' : 'agentDetail.uninstallingName', { name: detail?.label ?? id })}
        </h2>
        <p className="ck-sub">
          {t('agentDetail.step', { step: run.step, of: run.of, label: run.label })} {t('store.runsInSidebar')}
        </p>
        {run.paneId && onShowPane && (
          <div className="ck-sheet-actions">
            <button type="button" className="ck-btn ck-btn--secondary" onClick={() => onShowPane(run.paneId!)}>
              {t('r21.doc.showWindow')}
            </button>
          </div>
        )}
      </Sheet>
    );
  }

  if (!detail) {
    return (
      <Sheet labelledBy={TITLE_ID} onClose={onClose}>
        <h2 className="ck-section" id={TITLE_ID}>
          {t(loadError ? 'agentDetail.loadFailed' : 'agentDetail.loading')}
        </h2>
        {loadError && <p className="ck-sub ck-doctor-error">{loadError}</p>}
        <div className="ck-sheet-actions">
          <button type="button" className="ck-btn ck-btn--secondary" autoFocus onClick={onClose}>
            {t('agentDetail.close')}
          </button>
        </div>
      </Sheet>
    );
  }

  const name = detail.label;
  const button = primaryButton(detail);
  const onList = ON_LIST.includes(detail.state);

  const runInstall = (acknowledgedRisk: boolean) => {
    setError(null);
    setNotice(null);
    void chain
      .install({
        id,
        label: name,
        steps: detail.install_plan.steps,
        acknowledgedRisk,
        alreadyAdded: detail.state === 'added_no_program',
        ambiguous: detail.ambiguous_name,
      })
      .then(changed);
  };

  if (view === 'install') {
    return (
      <InstallSheet
        plan={detail.install_plan}
        busy={false}
        error={error}
        onRun={runInstall}
        onCancel={() => {
          setError(null);
          setView('detail');
        }}
        onCopy={copy}
      />
    );
  }

  const addToList = () => {
    setBusy(true);
    setError(null);
    api
      .add(id, true)
      .then(() => {
        setBusy(false);
        changed({ tone: 'ok', text: t('agentDetail.addedToast', { name }) });
      })
      .catch(fail);
  };

  const removeFromList = () => {
    setBusy(true);
    setError(null);
    api
      .remove(id)
      .then(() => {
        setBusy(false);
        changed({ tone: 'ok', text: t('agentDetail.removedToast', { name }) });
      })
      .catch(fail);
  };

  const askUninstall = () => {
    setBusy(true);
    setError(null);
    api
      .uninstallPlan(id)
      .then((plan) => {
        setBusy(false);
        if (!plan.available || plan.steps.length !== 1) {
          setError(plan.reason ?? t('agentDetail.cannotRemove'));
          return;
        }
        setUninstallPlan(plan);
        setView('uninstall');
      })
      .catch(fail);
  };

  const runUninstall = (plan: InstallPlan) => {
    setError(null);
    setNotice(null);
    void chain.uninstall({ id, label: name, step: plan.steps[0] }).then(changed);
  };

  return (
    <Sheet labelledBy={TITLE_ID} onClose={busy ? undefined : onClose}>
      <h2 className="ck-section" id={TITLE_ID}>
        {name}
      </h2>
      <p className="ck-sub">{detail.tagline}</p>
      <p className="ck-sub">
        <span className="ck-chip-label ck-chip">
          <span className="ck-chip-name">{tierWords(detail)}</span>
        </span>{' '}
        <span className="ck-chip-label ck-chip">
          <span className="ck-chip-name">{licenseWords(detail)}</span>
        </span>
      </p>
      <p className="ck-sub">{detail.state === 'ready' ? [readiness.of(detail.id).label, readiness.of(detail.id).detail].filter(Boolean).join('. ') : detail.state_reason}</p>
      {notice && <p className={`ck-sub${notice.tone === 'problem' ? ' ck-doctor-error' : ''}`}>{notice.text}</p>}
      {error && <p className="ck-sub ck-doctor-error">{error}</p>}
      {loadError && <p className="ck-sub ck-doctor-error">{loadError}</p>}

      <Fact label={t('agentDetail.vendor')}>{detail.vendor.name}</Fact>
      <Fact label={t('agentDetail.homepage')}>
        <LinkButton url={detail.vendor.homepage} onOpen={openLink} />
      </Fact>
      <Fact label={t('agentDetail.license')}>
        {detail.vendor.license}
        {detail.vendor.license_url && (
          <>
            {' '}
            <LinkButton url={detail.vendor.license_url} onOpen={openLink} />
          </>
        )}
      </Fact>
      {detail.vendor.terms_url && (
        <Fact label={t('agentDetail.terms')}>
          <LinkButton url={detail.vendor.terms_url} onOpen={openLink} />
        </Fact>
      )}
      <Fact label={t('agentDetail.signIn')}>
        {detail.sign_in.summary} {t('agentDetail.signInNote')}
      </Fact>
      <Fact label={t('agentDetail.chat')}>{chatWords(detail)}</Fact>
      {detail.modes.length > 0 && <Fact label={t('agentDetail.modes')}>{detail.modes.join(', ')}</Fact>}
      <Fact label={t('agentDetail.checked')}>
        {t('agentDetail.lastChecked', { date: detail.checked.date, version: detail.checked.version })}
        {detail.last_check &&
          ` ${t('agentDetail.ourCheck', { passed: detail.last_check.passed, total: detail.last_check.total, version: detail.last_check.version })}`}
      </Fact>
      {!detail.checked.windows_tested && <p className="ck-sub">{t('r21.sw.weHaveNotRun')}</p>}
      {detail.installed_version && <Fact label={t('r21.sw.installedVersion')}>{detail.installed_version}</Fact>}
      {detail.found_path_display && <Fact label={t('r21.sw.foundAt')}>{detail.found_path_display}</Fact>}
      {detail.status === 'deprecated' && (
        <p className="ck-sub">{t('agentDetail.deprecated', { name: detail.replaced_by || t('agentDetail.notNamed') })}</p>
      )}
      {detail.run_preview && (
        <>
          <p className="ck-sub">{t('agentDetail.runWith', { name })}</p>
          <code className="ck-doctor-cmd" data-testid="run-command">
            {detail.run_preview.join(' ')}
          </code>
        </>
      )}

      {view === 'remove' && (
        <>
          <p className="ck-sub">
            {t('agentDetail.removeAsk', { name })}
          </p>
          <div className="ck-sheet-actions">
            <button type="button" className="ck-btn ck-btn--secondary" disabled={busy} onClick={() => setView('detail')}>
              {t('agentDetail.cancel')}
            </button>
            <button type="button" className="ck-btn ck-btn--primary" disabled={busy} onClick={removeFromList}>
              {t('agentDetail.remove')}
            </button>
          </div>
        </>
      )}

      {view === 'uninstall' && uninstallPlan && (
        <>
          <p className="ck-sub">{t('r21.sw.potatoWorkspaceRunsThis')}</p>
          <code className="ck-doctor-cmd" data-testid="uninstall-command">
            {uninstallPlan.steps[0]?.command}
          </code>
          <p className="ck-sub">
            {t('agentDetail.uninstallAsk', { name })}
          </p>
          <div className="ck-sheet-actions">
            <button
              type="button"
              className="ck-btn ck-btn--secondary"
              onClick={() => {
                setUninstallPlan(null);
                setView('detail');
              }}
            >
              {t('agentDetail.cancel')}
            </button>
            <button type="button" className="ck-btn ck-btn--primary" onClick={() => runUninstall(uninstallPlan)}>
              {t('agentDetail.uninstallName', { name })}
            </button>
          </div>
        </>
      )}

      {view === 'detail' && (
        <>
          {button.kind === 'install' && (
            <>
              <p className="ck-sub">
                {t(detail.ambiguous_name ? 'agentDetail.installAmbiguous' : 'agentDetail.installAbout', { name })}
              </p>
              <div className="ck-sheet-actions">
                <button type="button" className="ck-btn ck-btn--primary" disabled={busy} onClick={() => setView('install')}>
                  {t('agentDetail.installName', { name })}
                </button>
              </div>
            </>
          )}

          {button.kind === 'add' && detail.ambiguous_name && (
            <>
              <p className="ck-sub">
                {t('agentDetail.isIt', { path: detail.found_path_display ?? t('agentDetail.thisPc'), name })}
              </p>
              <div className="ck-sheet-actions">
                <button type="button" className="ck-btn ck-btn--primary" disabled={busy} onClick={addToList}>
                  {t('agentDetail.yesAdd', { name })}
                </button>
              </div>
            </>
          )}

          {button.kind === 'add' && !detail.ambiguous_name && (
            <>
              <p className="ck-sub">
                {t('agentDetail.onPc', { name })}
              </p>
              <div className="ck-sheet-actions">
                <button type="button" className="ck-btn ck-btn--primary" disabled={busy} onClick={addToList}>
                  {t('agentDetail.add')}
                </button>
              </div>
            </>
          )}

          {button.kind === 'open' && (
            <>
              <p className="ck-sub">{t('agentDetail.openAbout', { name })}</p>
              <div className="ck-sheet-actions">
                <button type="button" className="ck-btn ck-btn--primary" onClick={() => onOpenAgent(id)}>
                  {t('agentDetail.openName', { name })}
                </button>
              </div>
            </>
          )}

          {button.kind === 'howto' && (
            <p className="ck-sub">
              {t('agentDetail.howto', { name })}{' '}
              <LinkButton url={detail.vendor.homepage} onOpen={openLink} />
            </p>
          )}

          {onCheck && detail.state === 'ready' && (
            <div className="ck-sheet-actions">
              <button type="button" className="ck-btn ck-btn--secondary" disabled={busy} onClick={() => onCheck(id)}>
                {t('agentDetail.check')}
              </button>
            </div>
          )}

          {onList && (
            <p className="ck-sub">{t('agentDetail.removeAbout', { name })}</p>
          )}
          {detail.uninstall.available && (
            <p className="ck-sub">
              {t('agentDetail.uninstallAbout', { name })}
            </p>
          )}
          {(onList || detail.uninstall.available) && (
            <div className="ck-sheet-actions">
              {onList && (
                <button type="button" className="ck-btn ck-btn--secondary" disabled={busy} onClick={() => setView('remove')}>
                  {t('agentDetail.remove')}
                </button>
              )}
              {detail.uninstall.available && (
                <button type="button" className="ck-btn ck-btn--secondary" disabled={busy} onClick={askUninstall}>
                  {t('agentDetail.uninstall')}
                </button>
              )}
            </div>
          )}
          {onList && !detail.uninstall.available && (
            <p className="ck-sub" data-testid="uninstall-unavailable">
              {detail.uninstall.reason || t('agentDetail.cannotUninstall')}
            </p>
          )}
          {onList && !detail.uninstall.available && detail.uninstall.note && (
            <p className="ck-sub">{t('agentDetail.toRemove', { note: detail.uninstall.note })}</p>
          )}
        </>
      )}

      {view === 'detail' && (
        <div className="ck-sheet-actions">
          <button type="button" className="ck-btn ck-btn--secondary" disabled={busy} onClick={onClose}>
            {t('agentDetail.close')}
          </button>
        </div>
      )}
    </Sheet>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <p className="ck-sub">
      <b>{label}:</b> {children}
    </p>
  );
}

/** A link from the catalog. The full URL is the button text. Only https links are offered; anything else is plain text. */
function LinkButton({ url, onOpen }: { url: string; onOpen: (url: string) => void }) {
  if (!url.startsWith('https://')) return <span>{url}</span>;
  return (
    <button type="button" className="ck-btn ck-btn--plain ck-btn--sm" onClick={() => onOpen(url)}>
      {url}
    </button>
  );
}
