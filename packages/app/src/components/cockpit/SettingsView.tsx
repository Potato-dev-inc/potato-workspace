// Settings inside the cockpit's main area (Orchestration mode). It is the same `SettingsPanel` the standalone
// Settings window renders (six sections, search, autosave, reload on `settings://changed`), not a copy; this
// file only supplies what that window's `SettingsApp` supplies (project folder) and the inline
// way out: the Back button and Escape both call `onBack`.
import { useRef } from 'react';
import { useSettingsEscape } from '../../lib/useSettingsEscape';
import { SettingsPanel } from '../SettingsPanel';
import { useProjectPath } from '../../hooks/useProjectPath';
import type { SettingsPageId } from '../settings/model';
import type { SettingsApi } from '../SettingsPanel';

interface Props {
  /** Page to open on (a deep link such as Settings > Agents > Preload opens Agents). */
  initialTab?: SettingsPageId;
  /** A row of that page to scroll to (a deep link such as Settings > Agents > Live updates). */
  initialRow?: string;
  onBack: () => void;
  onPageChange?: (page: SettingsPageId) => void;
  /** "Browse more agents" in Settings > Agents opens the Agent Store. */
  onOpenStore?: () => void;
  /** The open chat's project, so the project budget targets it. */
  activeChatProject?: { path: string; name: string } | null;
  /** Tests pass fakes for the panel's load/patch/subscribe. */
  api?: SettingsApi;
}

export function SettingsView({ initialTab, initialRow, onBack, onPageChange, onOpenStore, activeChatProject, api }: Props) {
  const { projectPath, setProjectPath } = useProjectPath();
  const host = useRef<HTMLDivElement>(null);
  useSettingsEscape(host, onBack);

  return (
    <div className="ck-settings-host" ref={host}>
      <SettingsPanel
        open
        inline
        initialTab={initialTab}
        initialRow={initialRow}
        onPageChange={onPageChange}
        projectPath={projectPath}
        activeChatProject={activeChatProject}
        onProjectPathChange={setProjectPath}
        onClose={onBack}
        onOpenStore={onOpenStore}
        api={api}
      />
    </div>
  );
}
