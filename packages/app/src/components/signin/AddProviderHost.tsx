// The sheet that adds a model service of the person's own to OpenCode (`lib/addProvider.ts`). The key goes straight to OpenCode's own
// sign-in store and is not kept here after the sheet closes.
import { useState, type FormEvent } from 'react';
import { en } from '../../i18n/en';
import { useT, type MessageKey } from '../../i18n';
import { addProvider, closeAddProvider, useAddProviderOpen, type NewProvider } from '../../lib/addProvider';
import { clearModelOptionsCache } from '../../lib/modelOptions';
import { USAGE_REFRESH_EVENT } from '../../lib/usage';
import { LendSheet } from '../lend/LendSheet';

export function AddProviderHost({ add = addProvider }: { add?: typeof addProvider }) {
  const open = useAddProviderOpen();
  return open ? <Sheet add={add} from={open.from} /> : null;
}

function Sheet({ add, from }: { add: typeof addProvider; from?: { id: string; name: string; address: string } }) {
  const t = useT();
  const [form, setForm] = useState<NewProvider>({ name: from?.name ?? '', address: from?.address ?? '', key: '', models: '', ...(from ? { id: from.id } : {}) });
  const [askModels, setAskModels] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<{ name: string; models: number } | null>(null);
  const change = (field: keyof NewProvider) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [field]: e.target.value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      setAdded(await add(form));
      clearModelOptionsCache();
      window.dispatchEvent(new Event(USAGE_REFRESH_EVENT));
    } catch (err) {
      const code = typeof err === 'string' ? err : 'INTERNAL';
      if (code === 'NO_LIST') setAskModels(true);
      const key = `addProvider.error.${code}`;
      setError(t((key in en ? key : 'addProvider.error.INTERNAL') as MessageKey));
    } finally {
      setBusy(false);
    }
  };

  return (
    <LendSheet title={t(from ? 'addProvider.updateTitle' : 'addProvider.title')} labelledBy="add-provider-title" onClose={busy ? undefined : closeAddProvider}>
      {added ? (
        <>
          <p role="status">{t(added.models === 1 ? 'addProvider.addedOne' : 'addProvider.added', { name: added.name, n: added.models })}</p>
          <div className="lend-actions">
            <button type="button" className="lend-btn is-primary" autoFocus onClick={closeAddProvider}>
              {t('addProvider.done')}
            </button>
          </div>
        </>
      ) : (
        <form onSubmit={(e) => void submit(e)} data-testid="add-provider">
          <p className="lend-note">{t(from ? 'addProvider.updateIntro' : 'addProvider.intro')}</p>
          <label className="lend-field">
            <span>{t('addProvider.name')}</span>
            <input type="text" value={form.name} onChange={change('name')} maxLength={60} autoFocus={!from} required disabled={busy || !!from} placeholder={t('addProvider.namePlaceholder')} />
          </label>
          <label className="lend-field">
            <span>{t('addProvider.address')}</span>
            <input type="text" value={form.address} onChange={change('address')} required disabled={busy || !!from} spellCheck={false} autoComplete="off" placeholder="https://api.example.com/v1" />
          </label>
          <label className="lend-field">
            <span>{t('addProvider.key')}</span>
            <input type="password" value={form.key} onChange={change('key')} autoFocus={!!from} disabled={busy} spellCheck={false} autoComplete="off" />
          </label>
          {askModels && (
            <label className="lend-field">
              <span>{t('addProvider.models')}</span>
              <input type="text" value={form.models} onChange={change('models')} disabled={busy} spellCheck={false} autoComplete="off" />
            </label>
          )}
          {error && (
            <p className="lend-error" role="alert">
              {error}
            </p>
          )}
          <div className="lend-actions">
            <button type="button" className="lend-btn" disabled={busy} onClick={closeAddProvider}>
              {t('addProvider.cancel')}
            </button>
            <button type="submit" className="lend-btn is-primary" disabled={busy || !form.name.trim() || !form.address.trim()}>
              {t(busy ? (from ? 'addProvider.updating' : 'addProvider.adding') : from ? 'addProvider.update' : 'addProvider.add')}
            </button>
          </div>
        </form>
      )}
    </LendSheet>
  );
}
