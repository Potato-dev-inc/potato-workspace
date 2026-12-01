// "Start a team" > the recommended way: ONE relay per person. If this PC already has a relay Worker (the one the phone
// uses), the team is made on it with no Cloudflare token. If not, the one guided setup (the same as the phone's) runs
// once, and from then on this card says "Use my relay". The token way lives under "Other ways". No secret is shown or
// sent here: the team makes its own keys, and the phone keeps its own secret.
import { useEffect, useState } from 'react';
import { useT } from '../../../i18n';
import { oneRelay } from '../../../lib/relay';
import { errorSentence } from '../../../lib/sayError';
import type { TeamApi } from '../../../lib/team';
import { useMyDomain } from '../../team-page/useMyDomain';
import type { TunnelStatus } from '../../../lib/tauri-types';
import { verdictFor, workerCheck, type WorkerHealth, type WorkerVerdict } from '../../../lib/worker';
import type { UpdateApi } from '../../../lib/workerUpdate';
import { defaultTunnelApi } from '../../PairingAddress';
import { StableLinkSheet } from '../../StableLinkSheet';
import { RelaySetupSheet } from '../../connect/RelaySetup';
import type { TunnelApi } from '../TunnelSection';
import { WorkerUpdateButton } from '../WorkerUpdateButton';
import { Btn, Note } from '../settings-ui';

const hostOf = (address: string): string => address.replace(/^https:\/\//, '');

export function RelayChoice({
  api,
  onDeploy,
  address,
  disabled,
  onUse,
  onSaved,
  check = workerCheck,
  updateApi,
  tunnelApi = defaultTunnelApi,
}: {
  api?: TeamApi;
  /** Set up a relay for the team only (phones keep their own way). */
  onDeploy?: () => void;
  /** The relay already set up on this PC, or null. */
  address: string | null;
  /** Busy, or the team still has no name. */
  disabled: boolean;
  /** Make the team on this relay. */
  onUse: (address: string) => void;
  /** The one guided setup saved a relay. */
  onSaved: (address: string) => void;
  check?: (address: string) => Promise<WorkerHealth | null>;
  updateApi?: UpdateApi;
  tunnelApi?: TunnelApi;
}) {
  const t = useT();
  const [verdict, setVerdict] = useState<WorkerVerdict | null>(null);
  const [again, setAgain] = useState(0);
  const [sheet, setSheet] = useState<{ status: TunnelStatus | null } | null>(null);
  // The one-button setup (recommended). The old step-by-step sheet stays one quiet press away.
  const [auto, setAuto] = useState(false);
  // The guided setup saves a Worker before it is finished (the secret is shown once in its last step). The card only
  // flips to "Use my relay" when the sheet is closed, so the sheet is never unmounted in the middle of the setup.
  const [made, setMade] = useState<string | null>(null);

  useEffect(() => {
    setVerdict(null);
    if (!address) return;
    let alive = true;
    void Promise.resolve()
      .then(() => check(address))
      .then((h) => alive && setVerdict(verdictFor(h, 'team')))
      .catch(() => alive && setVerdict('unknown'));
    return () => {
      alive = false;
    };
  }, [address, check, again]);

  const domain = useMyDomain(api);
  const [enabling, setEnabling] = useState(false);
  const [domainError, setDomainError] = useState<string | null>(null);
  const useDomain = () => {
    setEnabling(true);
    setDomainError(null);
    void api!.myDomainEnable!()
      .then((d) => onUse(d.address))
      .catch((error) => setDomainError(errorSentence(error)))
      .finally(() => setEnabling(false));
  };
  const domainEl = domain && api?.myDomainEnable && (
    <div className="tp-way" data-testid="relay-domain">
      <div>
        <strong>{t('teamHub.connect.domain', { host: domain.host })}</strong>
        <p className="tp-sub">{t('teamHub.connect.domainSub')}</p>
        {domainError && <Note role="alert">{domainError}</Note>}
      </div>
      <Btn disabled={disabled || enabling} onClick={useDomain}>
        {t('teamPage.createTeam')}
      </Btn>
    </div>
  );

  const openSetup = () => {
    void Promise.resolve()
      .then(() => tunnelApi.getStatus())
      .catch(() => null)
      .then((status) => setSheet({ status }));
  };

  const autoEl = auto && (
    <RelaySetupSheet
      api={tunnelApi}
      updateApi={updateApi}
      onClose={(made) => {
        setAuto(false);
        if (made) {
          setAgain((n) => n + 1);
          onSaved(made);
        }
      }}
    />
  );
  const sheetEl = sheet && (
    <StableLinkSheet
      api={tunnelApi}
      initial={sheet.status}
      onStatus={(s) => {
        const r = oneRelay(s);
        if (r) setMade(r.address);
      }}
      onClose={() => {
        setSheet(null);
        if (made) onSaved(made);
      }}
      checkWorker={check}
      updateApi={updateApi}
    />
  );

  if (address) {
    const ready = verdict === 'ok' || verdict === 'unknown';
    return (
      <>
        <div className="tp-way tp-way-main" data-testid="relay-use">
          <div>
            <strong>{t('teamPage.useMyRelay', { host: hostOf(address) })}</strong> <span className="tp-tag">{t('teamPage.recommended')}</span>
            <p className="tp-sub">
              {verdict === null ? t('teamPage.relayChecking') : verdict === 'unreachable' ? t('teamPage.relayDown') : t('teamPage.useMyRelayHelp')}
            </p>
            {verdict === 'update' && (
              <div data-testid="worker-update" className="stable-update">
                <strong>{t('worker.update')}</strong>
                <p>{t('worker.updateWhy', { url: address })}</p>
                <WorkerUpdateButton address={address} label="wu.update" api={updateApi} onDone={() => setAgain((n) => n + 1)} />
              </div>
            )}
          </div>
          {verdict === 'unreachable' && <Btn onClick={() => setAgain((n) => n + 1)}>{t('teamPage.relayRetry')}</Btn>}
          <Btn primary disabled={disabled || !ready} onClick={() => onUse(address)}>
            {t('teamPage.createTeam')}
          </Btn>
        </div>
        {domainEl}
        {sheetEl}
        {autoEl}
      </>
    );
  }
  // With my own domain the guided setup is left out: it would also change how phones connect.
  if (domainEl) {
    return (
      <>
        {domainEl}
        <div className="tp-way" data-testid="relay-deploy">
          <strong>{t('teamHub.connect.relay')}</strong>
          <Btn disabled={disabled} onClick={onDeploy}>
            {t('teamHub.connect.relay')}
          </Btn>
        </div>
      </>
    );
  }
  return (
    <div className="tp-way tp-way-main" data-testid="relay-setup">
      <div>
        <strong>{t('teamPage.setUpRelay')}</strong> <span className="tp-tag">{t('teamPage.recommended')}</span>
        <p className="tp-sub">{t('teamPage.setUpRelayHelp')}</p>
        <p className="tp-sub">{t('relaySetup.sub')}</p>
        <button type="button" className="rs-quiet" data-testid="relay-manual" onClick={openSetup}>
          {t('relaySetup.manual')}
        </button>
      </div>
      <Btn primary data-testid="relay-set-up" onClick={() => setAuto(true)}>
        {t('relaySetup.set')}
      </Btn>
      {autoEl}
      {sheetEl}
    </div>
  );
}
