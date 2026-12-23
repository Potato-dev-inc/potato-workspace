// Settings > Agents > <agent>: "Keep chat adapters up to date". The agent's own card (an update is available, with one Update
// button; a Roll back button once an update was installed) and the two switches (look for updates; ask first or install by
// itself). Only agent ids and the two switches go to the app; it decides what is installed from its signed tested list.
// Shown only for an agent that has a tested adapter list entry. Nothing here names an agent.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useT } from '../../../i18n';
import { tauriAdapterUpdateApi, type AdapterCard, type AdapterUpdateApi, type AdapterUpdateView, type UpdateMode } from '../../../lib/adapterUpdate';
import { Btn, Note, SettingRow, SettingToggle } from '../settings-ui';

const FAIL_KEYS = {
  start_test: 'adapterUpdate.fail.start_test',
  not_tested_file: 'adapterUpdate.fail.not_tested_file',
  install: 'adapterUpdate.fail.install',
  other: 'adapterUpdate.fail.other',
} as const;

export function AdapterUpdateRows({ agentId, api = tauriAdapterUpdateApi }: { agentId: string; api?: AdapterUpdateApi }) {
  const t = useT();
  const [view, setView] = useState<AdapterUpdateView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const next = await api.status();
      if (live.current) setView(next);
    } catch {
      /* the page works without it */
    }
  }, [api]);

  useEffect(() => {
    live.current = true;
    void refresh();
    let off: (() => void) | undefined;
    void api.watch((next) => live.current && setView(next)).then((stop) => {
      if (live.current) off = stop;
      else stop();
    });
    return () => {
      live.current = false;
      off?.();
    };
  }, [api, refresh]);

  const card: AdapterCard | undefined = view?.agents.find((a) => a.agent.toLowerCase() === agentId.toLowerCase());
  if (!view || !card) return null;

  const run = async (job: () => Promise<void>) => {
    setError(null);
    try {
      await job();
    } catch {
      setError(t('adapterUpdate.error'));
    }
    void refresh();
  };
  const setMode = (check: boolean, mode: UpdateMode) => void run(() => api.set(check, mode));
  const offer = card.offer;
  const failKey = card.failure_kind ? (FAIL_KEYS[card.failure_kind as keyof typeof FAIL_KEYS] ?? FAIL_KEYS.other) : null;

  return (
    <>
      <SettingRow
        label={t('adapterUpdate.rowLabel', { label: card.label })}
        description={
          card.installing
            ? t('adapterUpdate.updating')
            : offer
              ? t('adapterUpdate.available', { label: card.label, from: card.current, to: offer.version })
              : t('adapterUpdate.upToDate', { version: card.current })
        }
      >
        {offer && !card.installing && (
          <Btn small primary aria-label={t('adapterUpdate.updateAria', { label: card.label, version: offer.version })} onClick={() => void run(() => api.apply(card.agent))}>
            {t('adapterUpdate.update')}
          </Btn>
        )}
        {card.rollback_to && !card.installing && (
          <Btn small aria-label={t('adapterUpdate.rollBackAria', { label: card.label, version: card.rollback_to })} onClick={() => void run(() => api.rollBack(card.agent))}>
            {t('adapterUpdate.rollBack')}
          </Btn>
        )}
      </SettingRow>
      {offer && offer.adds.length > 0 && !card.installing && <Note>{t('adapterUpdate.adds', { list: offer.adds.join(', ') })}</Note>}
      {offer && !card.installing && <Note>{t('adapterUpdate.after')}</Note>}
      {failKey && <Note role="alert">{t(failKey)}</Note>}
      {card.program_newer && <Note>{t('adapterUpdate.programNewer', { label: card.label })}</Note>}
      {error && <Note role="alert">{error}</Note>}
      <SettingToggle label={t('adapterUpdate.title')} description={t('adapterUpdate.titleHelp')} checked={view.check} onChange={(value) => setMode(value, view.mode)} />
      {view.check && (
        <SettingRow label={t('adapterUpdate.modeLabel')}>
          <Btn small primary={view.mode === 'ask'} aria-pressed={view.mode === 'ask'} onClick={() => setMode(view.check, 'ask')}>
            {t('adapterUpdate.modeAsk')}
          </Btn>
          <Btn small primary={view.mode === 'auto'} aria-pressed={view.mode === 'auto'} onClick={() => setMode(view.check, 'auto')}>
            {t('adapterUpdate.modeAuto')}
          </Btn>
          <Btn small onClick={() => void run(() => api.checkNow())}>
            {t('adapterUpdate.checkNow')}
          </Btn>
        </SettingRow>
      )}
    </>
  );
}
