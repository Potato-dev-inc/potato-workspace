// Settings > Agents > Accounts: run one agent under several logins. Per agent that supports
// accounts: its accounts, "Add account", and "Open login pane" (starts the agent under that
// account so the user logs in once). Potato Workspace only points the CLI at a folder the user
// controls; it never reads or shares the credentials inside.
import { errorSentence } from '../../../lib/sayError';
import { useT } from '../../../i18n';
import { SIGN_IN } from '../../../lib/glossary';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  accountsFor,
  tauriAccountsApi,
  type AccountsApi,
  type AccountsOverview,
} from '../../../lib/accounts';
import { agentLabel, useAgentRegistry } from '../../../lib/agentRegistry';
import { SettingBlock, Tip } from '../settings-ui';
import { openSignInAgain } from '../../../lib/agentSignIn';
import { openSettingsAt } from '../../../lib/openSettingsAt';

const BTN = 'rounded-lg border border-pm-border px-3 py-1.5 text-xs font-medium hover:bg-pm-border/40 disabled:opacity-50';

/** `only`: show just this agent (its page in Settings > Agents). */
export function AccountsGroup({ api = tauriAccountsApi, only }: { api?: AccountsApi; only?: string }) {
  const t = useT();
  const [data, setData] = useState<AccountsOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  /** The account whose "Sign out" is waiting for a yes. */
  const [confirming, setConfirming] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const registry = useAgentRegistry();
  const loaded = useRef(false);

  const refresh = useCallback(async () => {
    try {
      setData(await api.list());
      loaded.current = true;
    } catch (err) {
      // Never loaded: no desktop shell or an old backend, so there is nothing to configure.
      // Loaded before: keep what we have and say the refresh failed.
      if (loaded.current) setError(t('accounts.refreshFailed', { reason: errorSentence(err) }));
    }
  }, [api]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** Runs one change. Resolves true when it worked, false when it failed (the error is shown). */
  const run = async (work: () => Promise<unknown>, done?: string | ((result: unknown) => string)): Promise<boolean> => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const result = await work();
      if (done) setNote(typeof done === 'function' ? done(result) : done);
      await refresh();
      return true;
    } catch (err) {
      setError(errorSentence(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const shownAgents = data ? data.agents.filter((a) => !only || a.agent_id === only) : [];
  if (!data || shownAgents.length === 0) return null;

  return (
    <SettingBlock
      label={SIGN_IN.rowLabel}
      description={
        <>
          {t('accounts.help')}{'\u00a0'}<Tip text={t('accounts.terms')} label={t('accounts.about')} />
        </>
      }
    >
      {error && (
        <p role="alert" className="mb-3 text-sm text-pm-muted">
          {error}
        </p>
      )}
      {note && (
        <p role="status" className="mb-3 text-xs text-pm-muted">
          {note}
        </p>
      )}
      <div className="space-y-4">
        {shownAgents.map((agent) => {
          const all = accountsFor(data.accounts, agent.agent_id);
          // Sign-ins made by Lend are listed apart, by their lend profile's name.
          const mine = all.filter((a) => !a.lend_only);
          const lending = all.filter((a) => a.lend_only);
          const draft = drafts[agent.agent_id] ?? '';
          return (
            <section key={agent.agent_id} aria-label={t('accounts.signIns', { agent: agent.agent_id })} data-testid={`accounts-${agent.agent_id}`}>
              {!only && <h4 className="text-sm font-medium">{agentLabel(registry, agent.agent_id)}</h4>}
              {mine.length === 0 && (
                <div className="mt-2 flex items-center gap-2">
                  <p className="flex-1 text-xs text-pm-muted">{t('accounts.none')}</p>
                  {!only && (
                  <button
                    type="button"
                    className={BTN}
                    disabled={busy}
                    data-testid={`signin-${agent.agent_id}`}
                    onClick={() => openSignInAgain({ agentId: agent.agent_id, label: agentLabel(registry, agent.agent_id) })}
                  >
                    {SIGN_IN.action}
                  </button>
                  )}
                </div>
              )}
              <ul className="mt-2 divide-y divide-pm-border rounded-lg border border-pm-border">
                {mine.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                    <input
                      aria-label={t('accounts.nameOf', { label: a.label })}
                      defaultValue={a.label}
                      className="min-w-0 flex-1 bg-transparent text-sm outline-none"
                      onBlur={(e) => {
                        const input = e.target;
                        const label = input.value.trim();
                        if (label && label !== a.label) {
                          // A rejected name (for example one already in use) goes back to the saved one.
                          void run(() => api.rename(a.id, label)).then((ok) => {
                            if (!ok) input.value = a.label;
                          });
                        } else input.value = a.label;
                      }}
                    />
                    <button
                      type="button"
                      className={BTN}
                      disabled={busy}
                      onClick={() => openSignInAgain({ agentId: agent.agent_id, label: agentLabel(registry, agent.agent_id), accountId: a.id })}
                    >
                      {t('accounts.again')}
                    </button>
                    {a.login_state && a.login_state !== 'unknown' && (
                      <span className="text-xs text-pm-muted" data-testid={`state-${a.id}`}>
                        {a.login_state === 'signed_in' ? t('accounts.stateIn') : t('accounts.stateOut')}
                      </span>
                    )}
                    {confirming === a.id ? (
                      <span className="order-last flex basis-full items-center justify-end gap-1" role="group" aria-label={t('accounts.signOutAsk', { label: a.label })}>
                        <span className="text-xs text-pm-muted">{t('accounts.signOutAsk', { label: a.label })}</span>
                        <button
                          type="button"
                          className={BTN}
                          disabled={busy}
                          data-testid={`signout-yes-${a.id}`}
                          onClick={() => {
                            setConfirming(null);
                            void run(
                              () => api.signOut(a.id),
                              (removed) => (removed === 0 ? t('accounts.signOutNothing', { label: a.label }) : t('accounts.signedOut', { label: a.label })),
                            );
                          }}
                        >
                          {t('accounts.signOutYes')}
                        </button>
                        <button type="button" className={BTN} onClick={() => setConfirming(null)}>
                          {t('accounts.signOutNo')}
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        className={BTN}
                        disabled={busy || a.login_state === 'signed_out' || a.login_state === 'unknown'}
                        title={t('accounts.signOutTip')}
                        data-testid={`signout-${a.id}`}
                        onClick={() => setConfirming(a.id)}
                      >
                        {t('accounts.signOut')}
                      </button>
                    )}
                    {removing === a.id ? (
                      <span className="flex basis-full items-center justify-end gap-2 text-xs" role="group" aria-label={t('accounts.removeAsk', { label: a.label })}>
                        <span>{t('accounts.removeAsk', { label: a.label })}</span>
                        <button
                          type="button"
                          className={BTN}
                          disabled={busy}
                          data-testid={`remove-yes-${a.id}`}
                          onClick={() => {
                            setRemoving(null);
                            void run(() => api.remove(a.id, false));
                          }}
                        >
                          {t('settings.remove')}
                        </button>
                        <button type="button" className={BTN} onClick={() => setRemoving(null)}>
                          {t('accounts.signOutNo')}
                        </button>
                      </span>
                    ) : (
                      <button type="button" className={BTN} disabled={busy} title={t('accounts.forgets')} onClick={() => setRemoving(a.id)}>
                        {t('settings.remove')}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              {lending.length > 0 && (
                <div className="mt-3" data-testid={`lending-${agent.agent_id}`}>
                  <h5 className="text-xs font-medium">{t('accounts.usedForLending')}</h5>
                  <p className="mt-0.5 text-xs text-pm-muted">{t('accounts.usedForLendingHelp')}</p>
                  <ul className="mt-1 divide-y divide-pm-border rounded-lg border border-pm-border">
                    {lending.map((a) => (
                      <li key={a.id} className="flex items-center gap-2 px-3 py-2">
                        <span className="min-w-0 flex-1 truncate text-sm">{a.lend_profile || t('accounts.lendNoProfile')}</span>
                        <span className="text-xs text-pm-muted">{t('accounts.lendProfileTag')}</span>
                        <button type="button" className={BTN} onClick={() => openSettingsAt('lend')}>
                          {t('accounts.openLend')}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="mt-3 flex items-center gap-2" data-testid={`helper-login-${agent.agent_id}`}>
                <label htmlFor={`helper-login-${agent.agent_id}`} className="text-xs text-pm-muted">
                  {t('accounts.runHelpers')}
                </label>
                <Tip text={t('accounts.helperTip')} label={t('accounts.helperAbout')} />
                <select
                  id={`helper-login-${agent.agent_id}`}
                  value={helperValue(data.helper_logins?.[agent.agent_id], mine)}
                  disabled={busy}
                  onChange={(e) => void run(() => api.setHelperLogin(agent.agent_id, e.target.value))}
                  className="rounded-lg border border-pm-border bg-pm-bg px-2 py-1.5 text-xs outline-none"
                >
                  <option value="ask">{t('accounts.askMe')}</option>
                  <option value="main">{SIGN_IN.defaultOne}</option>
                  {mine.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label}
                    </option>
                  ))}
                </select>
              </div>
              <form
                className="mt-2 flex items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  const label = draft.trim();
                  if (!label) return;
                  void run(async () => {
                    const created = await api.add(agent.agent_id, label);
                    setDrafts((d) => ({ ...d, [agent.agent_id]: '' }));
                    return created;
                  });
                }}
              >
                <input
                  aria-label={t('accounts.newName', { agent: agent.agent_id })}
                  placeholder={t('accounts.namePlaceholder')}
                  value={draft}
                  maxLength={40}
                  onChange={(e) => setDrafts((d) => ({ ...d, [agent.agent_id]: e.target.value }))}
                  className="min-w-0 flex-1 rounded-lg border border-pm-border bg-pm-bg px-3 py-1.5 text-sm outline-none"
                />
                <button type="submit" className={BTN} disabled={busy || !draft.trim()}>
                  {SIGN_IN.addAnother}
                </button>
              </form>
            </section>
          );
        })}
      </div>
    </SettingBlock>
  );
}

/** The saved choice, or "ask" when it is missing or names an account that is no longer in the list. */
function helperValue(saved: string | undefined, mine: { id: string }[]): string {
  if (saved === 'main') return 'main';
  return saved && mine.some((a) => a.id === saved) ? saved : 'ask';
}
