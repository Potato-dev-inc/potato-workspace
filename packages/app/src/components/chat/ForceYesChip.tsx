// Force yes, as a chip in a pane's header. Off, it is a quiet word; clicking it shows what Force yes does and asks first.
// On, it is a visible chip (risk tone) and one click turns it off. A chat keeps the switch in the app; a terminal pane keeps
// it in the app too (`agent_rules::terminal`). Nothing here answers a question: it only flips the person's own switch.
import { useEffect, useRef, useState } from 'react';
import { useHost } from '../../lib/host/context';
import { useT } from '../../i18n';
import { ruleError, tauriAgentRulesApi, type AgentRulesApi } from '../../lib/agentRules';
import { tauriAcpChatApi, type AcpChatApi, type AcpChatState } from '../../lib/acpChat';
import '../../styles/cockpit-acp.css';
import { Popover } from '../common/Floating';

interface Props {
  paneId: string;
  /** A chat session over ACP (its state says whether Force yes is on); otherwise a terminal pane. */
  isAcp: boolean;
  state: AcpChatState | null;
  agent: string;
  cwd: string;
  chatApi?: Pick<AcpChatApi, 'setForceYes'>;
  rulesApi?: Pick<AgentRulesApi, 'paneSetForceYes' | 'paneForceYes'>;
}

export function ForceYesChip({ paneId, isAcp, state, agent, cwd, chatApi = tauriAcpChatApi, rulesApi = tauriAgentRulesApi }: Props) {
  const t = useT();
  // A place that does not let this person change this draws the same chip switched off, with its one reason.
  const host = useHost();
  const denied = host.denied?.('change') ?? null;
  // A far PC that does not count this PC as its person's own does not let Force yes be turned on from here (it auto-approves commands).
  const [notOwn, setNotOwn] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void host.forceYesDenied?.().then((why) => alive && setNotOwn(why));
    return () => {
      alive = false;
    };
  }, [host]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The pick shows at once; what the backend says replaces it, and a refusal takes it back.
  const [pending, setPending] = useState<boolean | null>(null);
  const [pendingYolo, setPendingYolo] = useState<boolean | null>(null);
  const [yoloOpen, setYoloOpen] = useState(false);
  const [terminalOn, setTerminalOn] = useState<boolean | null>(null);
  const wrap = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (isAcp) return undefined;
    let alive = true;
    rulesApi
      .paneForceYes(paneId, agent, cwd)
      .then((on) => alive && setTerminalOn(on))
      .catch(() => alive && setTerminalOn(false));
    return () => {
      alive = false;
    };
  }, [isAcp, paneId, agent, cwd, rulesApi]);
  const confirmed = isAcp ? (state?.forceYes ?? false) : terminalOn;
  const confirmedYolo = isAcp ? (state?.yolo ?? false) : false;
  useEffect(() => setPending(null), [confirmed, paneId]);
  useEffect(() => setPendingYolo(null), [confirmedYolo, paneId]);

  // A chat that has not reported yet, or one that is closed, has nothing to switch; a terminal pane waits for its answer.
  if (isAcp ? !state || state.closed || !chatApi.setForceYes : confirmed === null) return null;
  const on = pending ?? confirmed ?? false;
  // Yolo is a chat-only level on top of Force yes.
  const yolo = on && isAcp && (pendingYolo ?? state?.yolo ?? false);

  // On only by the agent's switch in Settings: one click turns it off for this chat.
  const fromSwitch = yolo && state?.yoloFromSwitch === true;

  const set = (next: boolean, nextYolo = false) => {
    setError(null);
    setBusy(true);
    setPending(next);
    setPendingYolo(nextYolo);
    const sent = isAcp
      ? (nextYolo ? chatApi.setForceYes!(paneId, next, true) : chatApi.setForceYes!(paneId, next)).then(() => undefined)
      : rulesApi.paneSetForceYes(paneId, next).then((v) => setTerminalOn(v));
    sent
      .catch((e: unknown) => {
        setPending(null);
        setPendingYolo(null);
        setError(t('forceYes.failed', { why: ruleError(e) }));
      })
      .finally(() => setBusy(false));
  };
  // One click: yolo goes back to plain Force yes, plain Force yes goes off.
  const click = () => (fromSwitch ? set(false) : yolo ? set(true) : on ? set(false) : setOpen((v) => !v));
  // A far PC that does not count this one as its own does not allow yolo either.
  const canYolo = isAcp && on && !yolo && notOwn === null && denied === null;

  const warning =
    open && !on ? (
      <Popover anchorRef={wrap} align="start" className="fy-pop" label={t('forceYes.warnTitle')} testId="force-yes-warning" onClose={() => setOpen(false)}>
        <p className="fy-pop-title">{t('forceYes.warnTitle')}</p>
        <p>{t('forceYes.warnBody')}</p>
        <p>{t('forceYes.warnWaiting')}</p>
        <div className="fy-actions">
          <button type="button" className="ck-btn ck-btn--secondary" onClick={() => setOpen(false)}>
            {t('forceYes.cancel')}
          </button>
          <button
            type="button"
            className="ck-btn"
            data-testid="force-yes-confirm"
            onClick={() => {
              setOpen(false);
              set(true);
            }}
          >
            {t('forceYes.turnOn')}
          </button>
        </div>
      </Popover>
    ) : null;

  const yoloWarning =
    yoloOpen && canYolo ? (
      <Popover anchorRef={wrap} align="start" className="fy-pop" label={t('forceYes.yoloWarnTitle')} testId="yolo-warning" onClose={() => setYoloOpen(false)}>
        <p className="fy-pop-title">{t('forceYes.yoloWarnTitle')}</p>
        <p>{t('forceYes.yoloWarnBody')}</p>
        <div className="fy-actions">
          <button type="button" className="ck-btn ck-btn--secondary" onClick={() => setYoloOpen(false)}>
            {t('forceYes.cancel')}
          </button>
          <button
            type="button"
            className="ck-btn"
            data-testid="yolo-confirm"
            onClick={() => {
              setYoloOpen(false);
              set(true, true);
            }}
          >
            {t('forceYes.goYoloConfirm')}
          </button>
        </div>
      </Popover>
    ) : null;

  return (
    <span className="fy-wrap" ref={wrap}>
      <button
        type="button"
        className={`ck-chip-label fy-chip${yolo ? ' is-danger' : on ? ' is-risk' : ''}`}
        data-testid="force-yes-chip"
        data-on={on ? 'true' : 'false'}
        data-yolo={yolo ? 'true' : 'false'}
        data-from-switch={fromSwitch ? 'true' : undefined}
        aria-pressed={on}
        aria-haspopup={on ? undefined : 'dialog'}
        aria-expanded={on ? undefined : open}
        title={denied ?? (!on && notOwn ? notOwn : fromSwitch ? t('forceYes.chipYoloSwitchTip', { label: state?.label ?? agent }) : yolo ? t('forceYes.chipYoloTip') : on ? t('forceYes.chipOnTip') : t('forceYes.chipOffTip'))}
        disabled={busy || denied !== null || (!on && notOwn !== null)}
        onClick={click}
      >
        {fromSwitch ? t('forceYes.chipYoloSwitch') : yolo ? t('forceYes.chipYolo') : on ? t('forceYes.chipOn') : t('forceYes.chip')}
      </button>
      {canYolo && (
        <button type="button" className="ck-chip-label fy-chip" data-testid="go-yolo" title={t('forceYes.goYoloTip')} disabled={busy} aria-haspopup="dialog" aria-expanded={yoloOpen} onClick={() => setYoloOpen((v) => !v)}>
          {t('forceYes.goYolo')}
        </button>
      )}
      {warning}
      {yoloWarning}
      {error && (
        <span className="fy-error" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}
