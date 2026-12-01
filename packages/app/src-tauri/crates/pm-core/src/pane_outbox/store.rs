//! Messages that are not sent yet, kept on disk so a crash, a forced kill or a quit does not lose them. After a
//! restart each one comes back held (`Failed`, never finished, so it is not pruned and no worker sends it): the
//! person sends or discards it.

use super::model::*;
use super::PaneQueue;
use std::collections::HashMap;
use std::path::Path;

/// A message older than this is not brought back (its chat is most likely long gone).
const KEEP_MS: u64 = 7 * 24 * 60 * 60 * 1000;

type Saved = HashMap<String, Vec<OutboxMessage>>;

pub(super) fn unsent(panes: &HashMap<String, PaneQueue>) -> Saved {
    panes
        .iter()
        .filter_map(|(pane, queue)| {
            let list: Vec<_> = queue.entries.iter().map(|e| &e.message).filter(|m| m.state.active() || m.state == State::Failed).cloned().collect();
            (!list.is_empty()).then(|| (pane.clone(), list))
        })
        .collect()
}

pub(super) fn save(file: &Path, unsent: &Saved) {
    let Ok(bytes) = serde_json::to_vec(unsent) else { return };
    if let Err(error) = crate::write_atomic::write_atomic(file, &bytes) {
        tracing::warn!(%error, "could not keep the waiting messages on disk");
    }
}

pub(super) fn load(file: &Path, now_ms: u64) -> HashMap<String, PaneQueue> {
    let saved: Saved = std::fs::read(file).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
    saved
        .into_iter()
        .filter_map(|(pane, list)| {
            let entries: Vec<Entry> = list
                .into_iter()
                .filter(|m| now_ms.saturating_sub(m.created_at) < KEEP_MS)
                .map(|mut message| {
                    let maybe = message.state == State::Sending || message.error.as_deref() == Some(HELD_MAYBE_SENT);
                    message.state = State::Failed;
                    message.waiting_for = None;
                    message.error = Some(if maybe { HELD_MAYBE_SENT } else { HELD_NOT_SENT }.to_string());
                    Entry { message, created: std::time::Instant::now(), finished: None, held: None, watch: None }
                })
                .collect();
            (!entries.is_empty()).then(|| (pane, PaneQueue { entries, ..Default::default() }))
        })
        .collect()
}
