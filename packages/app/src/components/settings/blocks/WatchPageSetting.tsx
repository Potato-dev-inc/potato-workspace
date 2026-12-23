// Settings > Advanced > Connections to other tools: the view-only watch page for agents other apps started (off by default).
import { useEffect, useState } from 'react';
import { useLanguage, useT } from '../../../i18n';
import { errorSentence } from '../../../lib/sayError';
import { tauriWatchPageApi, type WatchPageApi, type WatchPageSettings } from '../../../lib/watchPage';
import { Btn, SettingBlock, SettingToggle } from '../settings-ui';

export function WatchPageSetting({ api = tauriWatchPageApi, onSaved }: { api?: WatchPageApi; onSaved?: () => void }) {
  const t = useT();
  const language = useLanguage();
  const [view, setView] = useState<WatchPageSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    // No desktop shell (a browser preview): there is nothing to switch.
    api.get().then((v) => alive && setView(v)).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [api]);
  if (!view || view.supported === false) return null;
  // The app sends the sentence in both languages; only the app's own is shown.
  const problem = language === 'zh-TW' ? (view.problem_zh ?? view.problem) : view.problem;
  const save = async (enabled: boolean) => {
    setError(null);
    try {
      await api.set(enabled);
      setView(await api.get());
      onSaved?.();
    } catch (e) {
      setError(errorSentence(e));
    }
  };
  return (
    <>
      <SettingToggle label={t('settings.row.watch-page.label')} description={t('settings.row.watch-page.hint')} checked={view.enabled} onChange={(v) => void save(v)} />
      {view.enabled && view.address && (
        <SettingBlock label={t('watchPage.address')}>
          <div className="st-code is-wrap">
            <Btn small onClick={() => void navigator.clipboard.writeText(view.address!)}>
              {t('settings.copy')}
            </Btn>
            <pre data-testid="watch-address">{view.address}</pre>
          </div>
        </SettingBlock>
      )}
      {/* `st-rowerr` carries the same side padding as the rows, so the note lines up with them. */}
      {view.enabled && problem && (
        <p className="st-rowerr" role="status">
          {problem}
        </p>
      )}
      {error && (
        <p className="st-rowerr" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
