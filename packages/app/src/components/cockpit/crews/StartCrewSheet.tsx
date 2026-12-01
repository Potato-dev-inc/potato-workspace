// "Start crew…": pick a crew (one of yours, or a starter) and a folder, check which agent each role uses, then start it.
// The roles start one at a time (the lead first, each helper under the pane of its parent); if one fails, the rest wait
// and the sheet says which. A started agent that asks something (trust, permission) asks in its own pane like any other;
// nothing here answers for it. A starter can be copied to My crews, where it is edited and saved like any crew.
import type { ReactNode } from 'react';
import { rememberCrewStart } from '../../../lib/crew-members';
import { useCallback, useEffect, useState } from 'react';
import {
  crewErrorText,
  crewsApi,
  DEFAULT_AGENT,
  type Crew,
  type CrewAgents,
  type CrewRole,
  type CrewStartOutcome,
  type CrewSummary,
  type CrewsApi,
} from '../../../lib/crews-api';
import { shipApi, type ShipApi } from '../../../lib/ship-api';
import { Sheet } from '../Sheet';
import { crewName, roleName, starterTask } from '../../../lib/crewNames';
import { failureText, roleLine } from './model';
import { SaveCrewSheet } from './SaveCrewSheet';
import '../../../styles/cockpit-crews.css';
import { t } from '../../../i18n';
import { backendText } from '../../../lib/backendWords';

const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

export function StartCrewSheet({
  api = crewsApi,
  ship = shipApi,
  defaultFolder,
  agentName,
  onClose,
}: {
  api?: CrewsApi;
  ship?: Pick<ShipApi, 'pickFolder'>;
  /** The folder of the pane the person is looking at, as a starting point. */
  defaultFolder?: string | null;
  agentName: (agentType: string) => string;
  onClose: () => void;
}) {
  const [saved, setSaved] = useState<CrewSummary[] | null>(null);
  const [starters, setStarters] = useState<CrewSummary[] | null>(null);
  const [agents, setAgents] = useState<CrewAgents | null>(null);
  const [slug, setSlug] = useState<string | null>(null);
  /** The roles of the crew picked last, with the agent each one will use (role name -> agent id). */
  const [picked, setPicked] = useState<{ slug: string; roles: CrewRole[] } | null>(null);
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [folder, setFolder] = useState<string | null>(defaultFolder ?? null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<CrewStartOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** A starter being copied: the same editor as "Save this team", with nothing saved until Save. */
  const [copying, setCopying] = useState<Crew | null>(null);
  /** A crew of the person's waiting for "yes, remove it". */
  const [removing, setRemoving] = useState<CrewSummary | null>(null);

  const defaultAgent = agents?.default ?? null;
  /** A role of a starter in the app's language (the crew itself keeps its own names). */
  const roleLabel = (name: string) => roleName(slug ?? '', name);
  /** A starter role shows the default agent's name until the crew starts. */
  const label = (id: string) => (id === DEFAULT_AGENT ? t('r23ui.sheet.defaultAgent') : agentName(id));

  const load = useCallback(() => {
    // The same ready-made crews as Settings: the starters, then the templates ("Our way", "How we work").
    Promise.all([api.list(), api.starters(), (api.templates ? api.templates() : Promise.resolve([] as CrewSummary[])).catch(() => [] as CrewSummary[]), api.agents()])
      .then(([mine, starts, templates, choices]) => {
        const built = [...starts, ...templates];
        setSaved(mine);
        setStarters(built);
        setAgents(choices);
        setSlug((cur) => {
          const all = [...mine, ...built];
          return cur && all.some((c) => c.slug === cur) ? cur : (all.find((c) => !c.problem)?.slug ?? null);
        });
      })
      .catch((err) => setError(crewErrorText(err)));
  }, [api]);
  useEffect(load, [load]);

  // The roles of the crew picked, each with its agent: a `{default}` role takes the default agent.
  useEffect(() => {
    if (!slug) return;
    let live = true;
    api
      .get(slug)
      .then((crew) => {
        if (!live) return;
        setPicked({ slug, roles: crew.roles });
        setChosen(Object.fromEntries(crew.roles.map((r) => [r.name, r.agent_type === DEFAULT_AGENT ? (defaultAgent ?? '') : r.agent_type])));
      })
      .catch((err) => live && setError(crewErrorText(err)));
    return () => {
      live = false;
    };
  }, [api, slug, defaultAgent]);

  const all = [...(saved ?? []), ...(starters ?? [])];
  const chosenCrew = all.find((c) => c.slug === slug) ?? null;
  const roles = picked?.slug === slug ? picked.roles : null;
  const ready = !!roles && roles.length > 0 && roles.every((r) => !!chosen[r.name]);
  const canStart = !!chosenCrew && !chosenCrew.problem && !!folder && !busy && ready;

  const pick = async () => {
    setError(null);
    try {
      const found = await ship.pickFolder();
      if (found) setFolder(found.path);
    } catch (err) {
      setError(crewErrorText(err));
    }
  };

  const start = async () => {
    if (!chosenCrew || !folder) return;
    setBusy(true);
    setError(null);
    try {
      const started = await api.start(chosenCrew.slug, folder, chosen);
      rememberCrewStart(chosenCrew.slug, started.started, roles?.find((r) => r.front)?.name, chosenCrew.name);
      setOutcome(started);
    } catch (err) {
      setError(crewErrorText(err));
    }
    setBusy(false);
  };

  const remove = async (c: CrewSummary) => {
    setRemoving(null);
    setError(null);
    try {
      await api.remove(c.slug);
      load();
    } catch (err) {
      setError(crewErrorText(err));
    }
  };

  const copy = async (c: CrewSummary) => {
    setError(null);
    setNotice(null);
    try {
      const crew = await api.get(c.slug);
      const local = (name: string) => roleName(c.slug, name);
      setCopying({ ...crew, name: crewName(c), roles: crew.roles.map((r) => ({ ...r, name: local(r.name), task: starterTask(c.slug, r.name, r.task), parent: r.parent ? local(r.parent) : r.parent, agent_type: r.agent_type === DEFAULT_AGENT ? (defaultAgent ?? r.agent_type) : r.agent_type })) });
    } catch (err) {
      setError(crewErrorText(err));
    }
  };

  if (copying) {
    return (
      <SaveCrewSheet
        initial={copying}
        api={api}
        agentName={label}
        onClose={() => setCopying(null)}
        onSaved={(name) => {
          setCopying(null);
          setNotice(t('r23ui.sheet.copied', { name }));
          load();
        }}
      />
    );
  }

  if (removing) {
    return (
      // Its own key: a fresh sheet, so Cancel takes the focus and Enter never removes anything.
      <Sheet key="remove" labelledBy="ck-crew-remove-t" role="alertdialog" className="ck-sheet--crew" onClose={() => setRemoving(null)}>
        <h2 className="ck-section" id="ck-crew-remove-t">
          {t('r23ui.sheet.removeAsk', { name: crewName(removing) })}
        </h2>
        <p className="ck-sub">{t('r23ui.sheet.removeBody')}</p>
        <div className="ck-sheet-actions">
          <button type="button" className="ck-btn ck-btn--secondary" onClick={() => setRemoving(null)} autoFocus>
            {t('r23ui.sheet.cancel')}
          </button>
          <button type="button" className="ck-btn ck-btn--primary" onClick={() => void remove(removing)}>
            {t('r23ui.sheet.remove')}
          </button>
        </div>
      </Sheet>
    );
  }

  if (outcome) {
    const failure = failureText(outcome);
    return (
      <Sheet labelledBy="ck-crew-start-t" role="dialog" className="ck-sheet--crew" onClose={onClose}>
        <h2 className="ck-section" id="ck-crew-start-t">
          {outcome.failed ? t('r23ui.sheet.didNotFinish') : t('r23ui.sheet.started')}
        </h2>
        <ul className="ck-crew-result" data-testid="crew-result">
          {outcome.started.map((s) => (
            <li key={s.pane_id}>
              <span className="ck-crew-mark">{t('r23ui.sheet.roleStarted')}</span>
              <span className="ck-crew-result-name">{roleLabel(s.role)}</span>
              <span className="ck-crew-role-meta">{agentName(s.agent_type)}</span>
            </li>
          ))}
          {outcome.failed && (
            <li className="is-failed">
              <span className="ck-crew-mark">{t('r23ui.sheet.roleFailed')}</span>
              <span className="ck-crew-result-name">{roleLabel(outcome.failed.role)}</span>
            </li>
          )}
          {outcome.not_started.map((name) => (
            <li key={name} className="is-waiting">
              <span className="ck-crew-mark">{t('r21.sw.notStarted')}</span>
              <span className="ck-crew-result-name">{roleLabel(name)}</span>
            </li>
          ))}
        </ul>
        {failure && (
          <p className="ck-changes-error" role="alert">
            {failure}
          </p>
        )}
        {!outcome.failed && <p className="ck-sub">{t('r21.sw.ifAnAgentAsks')}</p>}
        <div className="ck-sheet-actions">
          <button type="button" className="ck-btn ck-btn--primary" onClick={onClose} autoFocus>
            {t('r23ui.sheet.done')}
          </button>
        </div>
      </Sheet>
    );
  }

  /** One crew in a list: the radio that picks it, and the action beside it (Remove, or Copy for a starter). */
  const row = (c: CrewSummary, action: ReactNode) => (
    <li key={c.slug} className="ck-crew-item">
      <button
        type="button"
        role="radio"
        aria-checked={c.slug === slug}
        className={`ck-crew-pick${c.slug === slug ? ' is-picked' : ''}`}
        onClick={() => setSlug(c.slug)}
        disabled={busy}
      >
        <span className="ck-crew-name">{crewName(c)}</span>
        <span className="ck-crew-role-meta">
          {t('r23ui.sheet.agentCount', { count: c.roles })}
          {c.agents.length > 0 && ` · ${c.agents.map(label).join(', ')}`}
        </span>
        {c.problem && <span className="ck-crew-problem">{backendText(c.problem)}</span>}
      </button>
      {action}
    </li>
  );

  // A role's agent: the agents that can take a role, plus the one the role has now even if it is not set up.
  const agentOptions = (current: string) => {
    const list = agents?.agents ?? [];
    return current && !list.some((a) => a.id === current) ? [...list, { id: current, label: t('r23ui.sheet.notSetUp', { name: label(current) }) }] : list;
  };

  return (
    <Sheet labelledBy="ck-crew-start-t" role="dialog" className="ck-sheet--crew" onClose={busy ? undefined : onClose}>
      <h2 className="ck-section" id="ck-crew-start-t">
        {t('r23ui.sheet.start')}
      </h2>
      {!saved && !error && <p className="ck-sub">{t('r21.sw.lookingForCrews')}</p>}
      {notice && (
        <p className="ck-sub" role="status">
          {notice}
        </p>
      )}
      {saved && (
        <section aria-labelledby="ck-crew-mine-t">
          <p className="ck-crew-folder-label" id="ck-crew-mine-t">
            {t('r21.sw.myCrews')}
          </p>
          {saved.length === 0 && (
            <p className="ck-sub" data-testid="crew-empty">
              {t('r23ui.sheet.empty')}
            </p>
          )}
          {saved.length > 0 && (
            <ul className="ck-crew-list" role="radiogroup" aria-label={t('r21.sw.myCrews')}>
              {saved.map((c) =>
                row(
                  c,
                  <button type="button" className="ck-btn ck-btn--plain ck-btn--sm" onClick={() => setRemoving(c)} disabled={busy} title={t('r23ui.sheet.removeName', { name: crewName(c) })}>
                    {t('r23ui.sheet.remove')}
                  </button>,
                ),
              )}
            </ul>
          )}
        </section>
      )}
      {starters && starters.length > 0 && (
        <section aria-labelledby="ck-crew-starters-t">
          <p className="ck-crew-folder-label" id="ck-crew-starters-t">
            {t('r23ui.sheet.starters')}
          </p>
          <ul className="ck-crew-list" role="radiogroup" aria-label={t('r23ui.sheet.starters')}>
            {starters.map((c) =>
              row(
                c,
                <button type="button" className="ck-btn ck-btn--plain ck-btn--sm" onClick={() => void copy(c)} disabled={busy} title={t('r23ui.sheet.copyName', { name: crewName(c) })}>
                  {t('r23ui.sheet.copy')}
                </button>,
              ),
            )}
          </ul>
        </section>
      )}
      {roles && roles.length > 0 && (
        <div className="ck-crew-agents" data-testid="crew-start-roles">
          <p className="ck-crew-folder-label">{t('r23ui.sheet.agents')}</p>
          <ul className="ck-crew-roles">
            {roles.map((role) => {
              const current = chosen[role.name] ?? '';
              return (
                <li key={role.name} className="ck-crew-role">
                  <div className="ck-crew-role-head">
                    <span className="ck-crew-result-name">{roleLabel(role.name)}</span>
                    <span className="ck-crew-role-meta">{roleLine({ ...role, parent: role.parent ? roleLabel(role.parent) : role.parent })}</span>
                    <select
                      className="ck-pr-input"
                      aria-label={t('r23ui.sheet.agentFor', { role: roleLabel(role.name) })}
                      value={current}
                      disabled={busy}
                      onChange={(e) => setChosen((cur) => ({ ...cur, [role.name]: e.target.value }))}
                    >
                      {!current && <option value="">{t('r21.sw.chooseAnAgent')}</option>}
                      {agentOptions(current).map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </li>
              );
            })}
          </ul>
          {!defaultAgent && roles.some((r) => r.agent_type === DEFAULT_AGENT) && (
            <p className="ck-sub">{t('r21.sw.noAgentIsSet')}</p>
          )}
        </div>
      )}
      {saved && starters && (
        <div className="ck-crew-folder">
          <span className="ck-crew-folder-label">{t('r23ui.sheet.folder')}</span>
          <span className="ck-crew-folder-path ck-mono" title={folder ?? undefined}>
            {folder ? folderName(folder) : t('r23ui.sheet.noFolder')}
          </span>
          <button type="button" className="ck-btn ck-btn--secondary ck-btn--sm" onClick={() => void pick()} disabled={busy}>
            {t('r23ui.sheet.chooseFolder')}
          </button>
        </div>
      )}
      {error && (
        <p className="ck-changes-error" role="alert">
          {error}
        </p>
      )}
      <div className="ck-sheet-actions">
        <button type="button" className="ck-btn ck-btn--secondary" onClick={onClose} disabled={busy} autoFocus>
          {t('r23ui.sheet.cancel')}
        </button>
        <button type="button" className="ck-btn ck-btn--primary" disabled={!canStart} onClick={() => void start()}>
          {busy ? t('r23ui.sheet.starting') : t('r23ui.sheet.start')}
        </button>
      </div>
    </Sheet>
  );
}
