// "Open in my editor" for the places that show a file: the menu items of a right-click, and a hook for a button or a key.
// The editor is the one the person chose (Settings > General > My editor), else the first one found. The backend only
// starts an editor program it found itself, with a file inside the pane's project folder.
import { useCallback, useEffect, useState } from 'react';
import { useHost } from '../../lib/host/context';
import { useT } from '../../i18n';
import { errorSentence } from '../../lib/sayError';
import { fileRefApi, type FileRefApi, type FileRefInfo } from '../../lib/fileRef';
import { useRemotePane } from '../../lib/remotePanes';
import { editorApi, getMyEditor, setMyEditor, useMyEditor, type EditorApi } from '../../lib/my-editor';

export interface OpenInEditor {
  /** Name of the editor that would open, for a label; null while looking, or when there is none. */
  name: string | null;
  /** The search is done and found nothing. */
  none: boolean;
  /** Opens `path` (relative to the project, or an absolute path inside it) at `line`. Resolves to a plain error sentence, or null when it started. */
  open: (path: string, line?: number) => Promise<string | null>;
}

export function useOpenInEditor(paneId: string, api: EditorApi = editorApi): OpenInEditor {
  const t = useT();
  const { editors, mine } = useMyEditor(api);
  const open = useCallback(
    async (path: string, line?: number): Promise<string | null> => {
      if (!mine) return t('editor.none');
      try {
        await api.open(paneId, path, mine.id, line);
        return null;
      } catch (err) {
        return t('editor.failed', { reason: errorSentence(err) });
      }
    },
    [api, mine, paneId, t],
  );
  return { name: mine?.name ?? null, none: editors !== null && editors.length === 0, open };
}

/** The plain sentence for a refusal of the file calls. */
function fileSentence(t: ReturnType<typeof useT>, err: unknown): string {
  const said = errorSentence(err);
  return said === t('r9.err.fileGone') ? said : t('files.refRefused');
}

/**
 * The menu items for a file in a `FloatingMenu`: Show in Explorer, Open (a document or picture), Open in editor (a file
 * of the project) and Copy path. A file of a chat on another PC only gets Copy path. `editorOnly` is for a menu that
 * has its own file items. One editor to open it in (the chosen or the first); when the person has chosen none and
 * several are installed, one item for each, and picking one makes it theirs.
 */
export function EditorMenuItems({
  paneId,
  path,
  onDone,
  onFail,
  editorOnly = false,
  api = editorApi,
  files = fileRefApi,
}: {
  paneId: string;
  path: string;
  /** The menu can close. */
  onDone: () => void;
  /** A sentence to show: an error, or that the path was copied. */
  onFail: (text: string) => void;
  editorOnly?: boolean;
  api?: EditorApi;
  files?: FileRefApi;
}) {
  const t = useT();
  const farHost = useHost().place.kind !== 'local';
  const remote = useRemotePane(paneId) !== null;
  const far = farHost || remote;
  const { editors, mine } = useMyEditor(api);
  // What the path is on this PC; the sentence when it is not there or not allowed.
  const [info, setInfo] = useState<FileRefInfo | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const look = !editorOnly && !far;
  useEffect(() => {
    if (!look) return;
    let cancelled = false;
    files.find(paneId, path).then(
      (found) => !cancelled && setInfo(found),
      (err: unknown) => !cancelled && setProblem(fileSentence(t, err)),
    );
    return () => {
      cancelled = true;
    };
  }, [look, files, paneId, path, t]);

  const item = (key: string, label: string, onClick: () => void) => (
    <button key={key} type="button" role="menuitem" className="ck-menu-item" onClick={onClick}>
      {label}
    </button>
  );
  const act = (call: Promise<void>) => {
    onDone();
    call.catch((err: unknown) => onFail(fileSentence(t, err)));
  };
  const copy = () => {
    onDone();
    const failed = () => onFail(t('files.copyFailed'));
    if (!navigator.clipboard) return failed();
    navigator.clipboard.writeText(info?.path ?? path).then(() => onFail(t('files.copied')), failed);
  };
  const run = (id: string, remember: boolean) => {
    onDone();
    if (remember) setMyEditor(id);
    api.open(paneId, path, id).catch((err: unknown) => onFail(t('editor.failed', { reason: errorSentence(err) })));
  };
  // The editors are this PC's programs, and they only take a file of the project.
  const editable = !far && editors !== null && (editorOnly || (!!info && info.inProject && !info.isDir));
  const list = !editable ? [] : mine && (editors.length === 1 || getMyEditor() === mine.id) ? [mine] : editors;
  return (
    <>
      {look && item('reveal', t('files.menuReveal'), () => act(files.reveal(paneId, path)))}
      {look && info?.openable && item('open', t('files.menuOpen'), () => act(files.open(paneId, path)))}
      {editable && editors.length === 0 && (
        <button type="button" role="menuitem" className="ck-menu-item" disabled title={t('editor.none')}>
          {t('editor.openGeneric')}
        </button>
      )}
      {list.map((e) => item(e.id, t('editor.open', { name: e.name }), () => run(e.id, list.length > 1)))}
      {!editorOnly && item('copy', t('files.menuCopy'), copy)}
      {problem && (
        <p className="ck-sub" role="status">
          {problem}
        </p>
      )}
    </>
  );
}
