// "Save this team": the pane and the helpers under it, as a crew you can start again in any folder. The draft comes from
// the live panes (folder -> {folder}, secrets and personal folder names taken out); the person edits names and tasks here
// before anything is saved. "Copy to My crews" passes a starter in as `initial` instead: the same editor, nothing saved yet.
import { t } from '../../../i18n';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useHost } from '../../../lib/host/context';
import { crewErrorText, crewsApiFor, type Crew, type CrewProblem, type CrewsApi } from '../../../lib/crews-api';
import { Sheet } from '../Sheet';
import { blockedReason, dropRole, MAX_CREW_NAME, MAX_ROLE_NAME, renameRole, roleLine, setTask } from './model';
import '../../../styles/cockpit-crews.css';
import { backendText } from '../../../lib/backendWords';

export function SaveCrewSheet({
  paneId,
  initial,
  api: apiProp,
  agentName,
  onClose,
  onSaved,
}: {
  /** The pane whose helpers are saved with it. */
  paneId?: string;
  /** A crew to edit and save as a copy (no pane is read then). */
  initial?: Crew;
  api?: CrewsApi;
  /** Display name of an agent type ("Codex"). */
  agentName: (agentType: string) => string;
  onClose: () => void;
  onSaved: (crewName: string) => void;
}) {
  const host = useHost();
  const api = useMemo(() => apiProp ?? crewsApiFor(host), [apiProp, host]);
  const [crew, setCrew] = useState<Crew | null>(null);
  const [omitted, setOmitted] = useState(0);
  const [problems, setProblems] = useState<CrewProblem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** A saved crew has this name: the person chooses Replace or Rename. */
  const [nameTaken, setNameTaken] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  // The task keeps the word {folder}; the person reads and edits a plain phrase in its place.
  const thisFolder = t('r24.pal.thisFolder');

  useEffect(() => {
    if (initial) {
      setCrew(initial);
      return;
    }
    if (!paneId) return;
    let live = true;
    api
      .draft(paneId)
      .then((d) => {
        if (!live) return;
        setCrew(d.crew);
        setOmitted(d.omitted);
      })
      .catch((err) => live && setError(crewErrorText(err)));
    return () => {
      live = false;
    };
  }, [api, paneId, initial]);

  const edit = (next: Crew) => {
    setCrew(next);
    setProblems([]);
    setError(null);
    setNameTaken(false);
  };

  const blocked = crew ? blockedReason(crew) : null;
  const save = async (replace = false) => {
    if (!crew || blocked) return;
    setBusy(true);
    setError(null);
    try {
      const out = await api.save(crew, replace);
      if (out.slug) {
        onSaved(crew.name.trim());
        return;
      }
      if (out.errors.some((e) => e.code === 'CREW_NAME_TAKEN')) {
        setNameTaken(true);
      } else {
        setProblems(out.errors);
        if (out.errors.some((e) => !e.role)) setError(out.errors.filter((e) => !e.role).map((e) => backendText(e.message)).join(' '));
      }
    } catch (err) {
      setError(crewErrorText(err));
    }
    setBusy(false);
  };

  const rename = () => {
    setNameTaken(false);
    nameRef.current?.focus();
  };

  return (
    <Sheet labelledBy="ck-crew-save-t" role="dialog" className="ck-sheet--crew" onClose={busy ? undefined : onClose}>
      <h2 className="ck-section" id="ck-crew-save-t">
        {initial ? t('r23ui.sheet.copyTitle') : t('r23ui.sheet.saveTitle')}
      </h2>
      {initial ? (
        <p className="ck-sub">{t('r21.sw.editTheCopyThen')}</p>
      ) : (
        /* The placeholder is passed back in as itself: it is the word a crew's task really holds. */
        <p className="ck-sub">{t('r23ui.sheet.saveAbout', { folder: '{folder}' })}</p>
      )}

      {!crew && !error && <p className="ck-sub">{t('r21.sw.readingTheTeam')}</p>}

      {crew && (
        <>
          <label className="ck-pr-field">
            <span>{t('r21.sw.crewName')}</span>
            <input
              ref={nameRef}
              className="ck-pr-input"
              value={crew.name}
              maxLength={MAX_CREW_NAME}
              onChange={(e) => edit({ ...crew, name: e.target.value })}
              disabled={busy}
              aria-label={t('r21.sw.crewName')}
            />
          </label>
          <ul className="ck-crew-roles">
            {crew.roles.map((role, i) => {
              const own = problems.filter((p) => p.role === role.name);
              return (
                <li key={i} className="ck-crew-role" data-testid="crew-role">
                  <div className="ck-crew-role-head">
                    <input
                      className="ck-pr-input ck-crew-role-name"
                      value={role.name}
                      maxLength={MAX_ROLE_NAME}
                      onChange={(e) => edit(renameRole(crew, i, e.target.value))}
                      disabled={busy}
                      aria-label={t('r23ui.sheet.roleName', { n: i + 1 })}
                    />
                    <span className="ck-crew-role-meta">
                      {agentName(role.agent_type)} · {roleLine(role)}
                    </span>
                    {role.parent && (
                      <button type="button" className="ck-btn ck-btn--plain ck-btn--sm" onClick={() => edit(dropRole(crew, i))} disabled={busy} title={t('r23ui.sheet.leaveOutName', { name: role.name })}>
                        {t('r23ui.sheet.leaveOut')}
                      </button>
                    )}
                  </div>
                  <textarea
                    className="ck-pr-body ck-crew-role-task"
                    value={role.task.split('{folder}').join(thisFolder)}
                    onChange={(e) => edit(setTask(crew, i, e.target.value.split(thisFolder).join('{folder}')))}
                    disabled={busy}
                    spellCheck={false}
                    rows={3}
                    aria-label={t('r23ui.sheet.roleTask', { name: role.name || t('r23ui.sheet.roleN', { n: i + 1 }) })}
                  />
                  {own.map((p) => (
                    <p key={p.code} className="ck-changes-error" role="alert">
                      {backendText(p.message)}
                    </p>
                  ))}
                </li>
              );
            })}
          </ul>
          {omitted > 0 && (
            <p className="ck-sub" data-testid="crew-omitted">
              {t('crew.leftOut', { count: omitted })}
            </p>
          )}
        </>
      )}

      {blocked && crew && (
        <p className="ck-sub" role="status">
          {blocked}
        </p>
      )}
      {error && (
        <p className="ck-changes-error" role="alert">
          {error}
        </p>
      )}
      {nameTaken && (
        <p className="ck-changes-error" role="alert" data-testid="crew-name-taken">
          {t('r23ui.sheet.nameTaken')}
        </p>
      )}

      <div className="ck-sheet-actions">
        <button type="button" className="ck-btn ck-btn--secondary" onClick={onClose} disabled={busy} autoFocus>
          {t('r23ui.sheet.cancel')}
        </button>
        {nameTaken ? (
          <>
            <button type="button" className="ck-btn ck-btn--secondary" onClick={rename} disabled={busy}>
              {t('r23ui.sheet.rename')}
            </button>
            <button type="button" className="ck-btn ck-btn--primary" disabled={busy} onClick={() => void save(true)}>
              {busy ? t('r23ui.sheet.saving') : t('r23ui.sheet.replace')}
            </button>
          </>
        ) : (
          <button type="button" className="ck-btn ck-btn--primary" disabled={busy || !crew || !!blocked} onClick={() => void save()}>
            {busy ? t('r23ui.sheet.saving') : t('r23ui.sheet.save')}
          </button>
        )}
      </div>
    </Sheet>
  );
}
