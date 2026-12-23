import { useCallback, useEffect, useRef, useState } from 'react';
import { cockpitApi } from '../../lib/cockpit-api';
import { tauri } from '../../lib/tauri';
import type { PaneInfo } from '../../lib/tauri-types';
import { MiniBar, agentName } from './MiniBar';
import { useAgentRegistry } from '../../lib/agentRegistry';
import { ACP_LANE } from '../../lib/acpChat';
import { tauriClosedChatsApi } from '../../lib/closedChats';
import { paneHeading } from '../cockpit/titles';
import { t } from '../../i18n';

/** The mini bar window (`index.html?minibar=1`): live agents from the pane list, and the mode buttons. */
export default function MiniBarApp() {
  const [panes, setPanes] = useState<PaneInfo[]>([]);
  const [toast, setToast] = useState(false);
  const listing = useAgentRegistry();
  const [notice, setNotice] = useState<{ text: string; onUndo?: () => void } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const noticeTimer = useRef<number | undefined>(undefined);
  const panesRef = useRef(panes);
  panesRef.current = panes;

  const showToast = useCallback((ms: number) => {
    window.clearTimeout(timer.current);
    if (ms <= 0) {
      setToast(false);
      return;
    }
    setToast(true);
    timer.current = window.setTimeout(() => setToast(false), ms);
  }, []);

  useEffect(() => {
    document.documentElement.classList.add('mb-root');
    let disposed = false;
    const offs: Array<() => void> = [];
    const refresh = () =>
      void tauri
        .listPanes()
        .then((list) => !disposed && setPanes(list.filter((p) => !p.id.startsWith('companion-'))))
        .catch(() => {});
    refresh();
    for (const sub of [tauri.onPanesChanged(refresh), tauri.onPtyStatus(refresh), cockpitApi.onMiniBarShown((e) => showToast(e.toastMs))]) {
      void sub.then((off) => (disposed ? off() : offs.push(off)));
    }
    cockpitApi.miniBarToastLeft().then(showToast).catch(() => {});
    return () => {
      disposed = true;
      window.clearTimeout(timer.current);
      window.clearTimeout(noticeTimer.current);
      offs.forEach((off) => off());
    };
  }, [showToast]);

  // Close through the app's normal close path (kill_pane_cmd: the pane and the helpers it started), then re-read the list.
  const closePane = useCallback((id: string) => {
    const closing = panesRef.current.find((p) => p.id === id);
    setPanes((cur) => cur.filter((p) => p.id !== id));
    void tauri
      .killPane(id)
      .then(() => {
        // A closed chat stays on disk, so it can come back: say so for 8 s, like the main window's Undo bar.
        if (closing?.lane !== ACP_LANE) return;
        const say = (n: { text: string; onUndo?: () => void } | null) => {
          window.clearTimeout(noticeTimer.current);
          setNotice(n);
          if (n) noticeTimer.current = window.setTimeout(() => setNotice(null), 8000);
        };
        const name = paneHeading(closing, closing.agent_type).primary;
        say({
          text: t('minibar.closedChat', { name }),
          onUndo: () => {
            setNotice(null);
            tauriClosedChatsApi
              .reopen(id)
              .then((opened) => cockpitApi.miniBarFocusPane(opened))
              .catch(() => say({ text: t('undo.failed') }));
          },
        });
      })
      .catch(() => {})
      .then(() => tauri.listPanes())
      .then((list) => setPanes(list.filter((p) => !p.id.startsWith('companion-'))))
      .catch(() => {});
  }, []);
  const wantWidth = useCallback((px: number) => void cockpitApi.miniBarFit(Math.ceil(px)).catch(() => {}), []);

  const toOrchestration = () => void cockpitApi.setUiMode('orchestration').catch(() => {});
  const newAgent = () => void cockpitApi.miniBarNewAgent().catch(() => {});
  return (
    <MiniBar
      panes={panes}
      toast={toast}
      onFocusPane={(id) => void cockpitApi.miniBarFocusPane(id).catch(() => {})}
      onClosePane={closePane}
      onWantWidth={wantWidth}
      onNew={newAgent}
      onBack={toOrchestration}
      onSettings={() => void cockpitApi.openSettings().catch(() => {})}
      onUndo={toOrchestration}
      notice={notice}
      labelOf={(id) => listing.agents.find((a) => a.id === id)?.label || agentName(id)}
    />
  );
}
