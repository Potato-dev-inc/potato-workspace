// Standalone Settings window (label "settings"): the Settings panel rendered full-window. This is Individual
// mode's Settings; in Orchestration mode Settings opens inside the cockpit instead (components/cockpit/SettingsView).
// Closing it closes only this window; the Rust side hides it and the app keeps running in the tray.
import { useEffect, useMemo, useRef } from 'react';
import { useSettingsEscape } from './lib/useSettingsEscape';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { SettingsPanel } from './components/SettingsPanel';
import { SignInAgainHost } from './components/signin/SignInAgainHost';
import { AddProviderHost } from './components/signin/AddProviderHost';
import { BringChatsHost } from './components/history/ImportHost';
import type { SettingsPageId } from './components/settings/model';
import { useProjectPath } from './hooks/useProjectPath';
import { cockpitApi } from './lib/cockpit-api';
import { settingsEntryTarget } from './lib/settings-target';
import { resolveSettingsTab } from './lib/settings-entry';
import { useComfortRoot } from './lib/comfort/root';
import { t } from './i18n';
import { setWhatsNewRemote } from './whatsnew/store';
// The Connect page (Individual mode's Settings window draws it) is styled by the cockpit's scoped rules.
import './styles/cockpit.css';

const LAST_PAGE_KEY = 'potato.settings.lastPage';

function rememberedPage(): SettingsPageId | null {
  try {
    return resolveSettingsTab(localStorage.getItem(LAST_PAGE_KEY));
  } catch {
    return null;
  }
}

export default function SettingsApp() {
  useEffect(() => {
    document.title = `${t('sidebar.settings')} — Potato Workspace`;
  }, []);
  useComfortRoot();
  // This window has no tour or guide: "Take the tour" and "Feature guide" are answered by the cockpit window.
  useEffect(() => {
    setWhatsNewRemote(true);
    return () => setWhatsNewRemote(false);
  }, []);
  const target = useMemo(() => settingsEntryTarget(window.location.search), []);
  // A window opened with no page named (the bar's gear) comes back on the page used last.
  const named = useMemo(() => /[?&](tab|row)=/.test(window.location.search), []);
  const initialTab = named ? target.page : (rememberedPage() ?? target.page);
  const { projectPath, setProjectPath } = useProjectPath();
  const page = useRef<SettingsPageId>(initialTab);
  const host = useRef<HTMLDivElement>(null);
  // Escape closes this window like its Close button (the Rust side hides it; the bar stays).
  useSettingsEscape(host, () => void getCurrentWindow().close());

  // The mode switched to Orchestration while this window is open: Rust says so (only to a visible window) and
  // Settings moves into the cockpit on the page shown here. `open_settings` in Orchestration mode shows it
  // there and hides this window, so there is never a second Settings surface.
  useEffect(() => {
    let disposed = false;
    let off: (() => void) | undefined;
    void cockpitApi
      .onSettingsToInline(() => {
        void cockpitApi
          .openSettings(page.current)
          // Only after the cockpit took it; if that failed, this window stays so Settings is never lost.
          .then(() => getCurrentWindow().close())
          .catch((err: unknown) => console.error('open_settings failed', err));
      })
      .then((u) => (disposed ? u() : (off = u)));
    return () => {
      disposed = true;
      off?.();
    };
  }, []);

  return (
    <div ref={host} style={{ display: 'contents' }}>
      <SettingsPanel
        open
        withConnect
        initialConnectTab={target.connectTab}
        initialTab={initialTab}
        initialRow={target.row}
        onPageChange={(p) => {
          page.current = p;
          try {
            localStorage.setItem(LAST_PAGE_KEY, p);
          } catch {
            /* storage unavailable: the window just opens on the default page next time */
          }
        }}
        projectPath={projectPath}
        onProjectPathChange={setProjectPath}
        onClose={() => {
          void getCurrentWindow().close();
        }}
      />
      {/* The Bring-chats card in Settings > General asks for its panel here (this window has no cockpit). */}
      <BringChatsHost standalone />
      {/* "Sign in again" in Settings > Accounts: a small sheet here, the sign-in runs in a hidden pane. */}
      <SignInAgainHost />
      <AddProviderHost />
    </div>
  );
}
