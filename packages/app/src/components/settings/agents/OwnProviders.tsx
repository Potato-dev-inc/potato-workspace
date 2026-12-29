// The model services the person added to OpenCode in the app: add one, look for its new models, or take it out again with its key.
import { useEffect, useState } from 'react';
import { useT, type MessageKey } from '../../../i18n';
import { en } from '../../../i18n/en';
import { listProviders, openAddProvider, removeProvider, useAddProviderOpen, type OwnProvider } from '../../../lib/addProvider';
import { clearModelOptionsCache } from '../../../lib/modelOptions';
import { USAGE_REFRESH_EVENT } from '../../../lib/usage';
import { Btn, Note, SettingRow } from '../settings-ui';

export function OwnProviders({ onRemoved, list = listProviders, remove = removeProvider }: { onRemoved?: (id: string) => void; list?: typeof listProviders; remove?: typeof removeProvider }) {
  const t = useT();
  const formOpen = useAddProviderOpen();
  const [rows, setRows] = useState<OwnProvider[]>([]);
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Read again when the form closes: one may have been added.
  useEffect(() => {
    if (formOpen) return undefined;
    let alive = true;
    // A settings file that cannot be read says so when the person adds one; there is nothing to list here.
    list().then((next) => alive && setRows(next), () => alive && setRows([]));
    return () => {
      alive = false;
    };
  }, [formOpen, list]);

  const take = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      await remove(id);
      setRows((now) => now.filter((p) => p.id !== id));
      clearModelOptionsCache();
      window.dispatchEvent(new Event(USAGE_REFRESH_EVENT));
      onRemoved?.(id);
    } catch (e) {
      const key = `addProvider.error.${typeof e === 'string' ? e : 'INTERNAL'}`;
      setError(t((key in en ? key : 'addProvider.error.INTERNAL') as MessageKey));
    } finally {
      setAsking(null);
      setBusy(false);
    }
  };

  return (
    <>
      <SettingRow label={t('addProvider.row')} description={t('addProvider.rowHelp')}>
        <Btn small onClick={() => openAddProvider()}>
          {t('addProvider.rowButton')}
        </Btn>
      </SettingRow>
      {rows.map((p) => (
        <SettingRow
          key={p.id}
          label={p.name}
          description={asking === p.id ? t('addProvider.removeAsk', { name: p.name }) : `${p.address} · ${t(p.models === 1 ? 'addProvider.modelsOne' : 'addProvider.modelsCount', { n: p.models })}`}
        >
          {asking === p.id ? (
            <>
              <Btn small disabled={busy} autoFocus onClick={() => setAsking(null)}>
                {t('addProvider.cancel')}
              </Btn>
              <Btn small disabled={busy} aria-label={t('addProvider.removeAria', { name: p.name })} onClick={() => void take(p.id)}>
                {t(busy ? 'addProvider.removing' : 'addProvider.remove')}
              </Btn>
            </>
          ) : (
            <>
              <Btn small disabled={busy} aria-label={t('addProvider.updateAria', { name: p.name })} onClick={() => openAddProvider(p)}>
                {t('addProvider.update')}
              </Btn>
              <Btn small disabled={busy} aria-label={t('addProvider.removeAria', { name: p.name })} onClick={() => (setError(null), setAsking(p.id))}>
                {t('addProvider.remove')}
              </Btn>
            </>
          )}
        </SettingRow>
      ))}
      {error && <Note role="alert">{error}</Note>}
    </>
  );
}
