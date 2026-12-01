// "Undo last turn" from the palette. It does not restore silently: it finds the start of the last
// turn, then asks with the same sheet the History tab uses (shared-folder warning included).
import { errorSentence } from '../../lib/sayError';
import { useEffect, useRef, useState } from 'react';
import { useT } from '../../i18n';
import { cockpitApi, type Checkpoint, type CheckpointsApi } from '../../lib/cockpit-api';
import { alreadyUndone, lastTurnStart } from './history-model';
import { useHost } from '../../lib/host/context';
import { turnReviewApiFor } from '../../lib/turn-review';
import { RestoreSheet } from './RestoreSheet';
import { filesAfter, restoreWithUndo, type Notify } from './restore-flow';

export function UndoSheet({
  paneId,
  chat,
  sharedWith,
  notify,
  onClose,
  api = cockpitApi,
}: {
  paneId: string;
  chat?: string;
  sharedWith: string[];
  notify: Notify;
  onClose: () => void;
  api?: Pick<CheckpointsApi, 'checkpointsList' | 'checkpointRestore'> & Partial<Pick<CheckpointsApi, 'checkpointDiff'>>;
}) {
  const t = useT();
  const [target, setTarget] = useState<Checkpoint | null>(null);
  const [files, setFiles] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  const host = useHost();

  useEffect(() => {
    alive.current = true;
    // Not known whether the turn was undone: ask as usual.
    const review = Promise.resolve().then(() => turnReviewApiFor(host).review(paneId)).catch(() => null);
    Promise.all([api.checkpointsList(paneId), review]).then(
      ([listing, last]) => {
        if (!alive.current) return;
        const start = listing.state === 'ok' && !alreadyUndone(listing.items, last?.undoneAtMs) ? lastTurnStart(listing.items) : undefined;
        if (start) {
          setTarget(start);
          void filesAfter(api, paneId, listing.items, start).then((f) => alive.current && setFiles(f));
          return;
        }
        notify(listing.state === 'ok' ? t('inbox.nothingToUndo') : listing.message || t('inbox.checkpointsUnavailable'));
        onClose();
      },
      (e) => {
        if (!alive.current) return;
        notify(errorSentence(e));
        onClose();
      },
    );
    return () => {
      alive.current = false;
    };
    // Load once per open: notify/onClose identities change every render of the parent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, paneId]);

  if (!target) return null;
  return (
    <RestoreSheet
      title={t('inbox.undoLastTurnTitle')}
      confirmLabel={t('inbox.undoLastTurn')}
      sharedWith={sharedWith}
      chat={chat}
      files={files}
      busy={busy}
      onCancel={onClose}
      onConfirm={() => {
        setBusy(true);
        void restoreWithUndo(api, paneId, { ...target, kind: 'before' }, notify).finally(() => {
          if (alive.current) setBusy(false);
          onClose();
        });
      }}
    />
  );
}
