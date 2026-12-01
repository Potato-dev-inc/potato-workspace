//! Waiting on operations: the status predicate for "the coordinator can act" and the
//! single- and multi-handle blocking waits driven by the store's change condvar.

use super::model::*;
use super::store::change;
use super::get_operation;
use crate::wait_reasons;
use std::time::{Duration, Instant};

/// Statuses that mean the coordinator can act on a turn (answer, follow up, or handle failure).
pub fn completion_wait_until() -> Vec<OperationStatus> {
    vec![
        OperationStatus::Completed,
        OperationStatus::Failed,
        OperationStatus::Cancelled,
        OperationStatus::WaitingInput,
    ]
}

fn operation_wait_ready(
    snapshot: &OperationSnapshot,
    cursor: &OperationWaitCursor,
    until: &Option<Vec<OperationStatus>>,
    wake_on_progress: bool,
) -> (bool, &'static str) {
    if wake_on_progress {
        if snapshot.revision > cursor.after_revision {
            return (true, wait_reasons::REVISION_CHANGED);
        }
        if snapshot.status.terminal() {
            return (true, wait_reasons::TERMINAL);
        }
        return (false, wait_reasons::TIMEOUT);
    }
    let states = until
        .as_ref()
        .cloned()
        .unwrap_or_else(completion_wait_until);
    let status_matched = states.contains(&snapshot.status);
    if status_matched
        && (snapshot.revision > cursor.after_revision || snapshot.status.terminal())
    {
        return (true, wait_reasons::MATCHED_STATE);
    }
    (false, wait_reasons::TIMEOUT)
}

pub fn wait_for_operation(
    project: &str,
    id: &str,
    after_revision: u64,
    until: Option<Vec<OperationStatus>>,
    timeout_ms: u64,
) -> Result<OperationWaitResult, OperationError> {
    wait_for_operation_with_stage(project, id, after_revision, until, None, timeout_ms)
}

pub fn wait_for_operation_with_stage(
    project: &str,
    id: &str,
    after_revision: u64,
    until: Option<Vec<OperationStatus>>,
    stage: Option<&str>,
    timeout_ms: u64,
) -> Result<OperationWaitResult, OperationError> {
    let deadline = Instant::now() + Duration::from_millis(timeout_ms.min(300_000));
    let _guard = enter_wait(&[id]);
    loop {
        let (lock, cv) = change();
        let mut guard = lock.lock();
        let generation = *guard;
        drop(guard);
        let snapshot = get_operation(project, id)?;
        let matched = until
            .as_ref()
            .is_some_and(|states| states.contains(&snapshot.status));
        let matched_stage = stage.is_some_and(|value| snapshot.stage.as_deref() == Some(value));
        if snapshot.revision > after_revision
            && (until.is_none() || matched || matched_stage || snapshot.status.terminal())
        {
            mark_delivered(id);
            return Ok(OperationWaitResult {
                snapshot,
                reason: if matched { wait_reasons::MATCHED_STATE } else { wait_reasons::REVISION_CHANGED }
                .into(),
            });
        }
        if snapshot.status.terminal() {
            mark_delivered(id);
            return Ok(OperationWaitResult {
                snapshot,
                reason: wait_reasons::TERMINAL.into(),
            });
        }
        let now = Instant::now();
        if now >= deadline {
            return Ok(OperationWaitResult {
                snapshot,
                reason: wait_reasons::TIMEOUT.into(),
            });
        }
        guard = lock.lock();
        if *guard == generation {
            cv.wait_for(&mut guard, deadline.saturating_duration_since(now));
        }
    }
}

/// Operations a call is blocking on right now, and when a wait last returned a hit for each (unix ms): the finish-wake
/// stays quiet for a result the caller already got.
static WAITING: once_cell::sync::Lazy<parking_lot::Mutex<(std::collections::HashMap<String, usize>, std::collections::HashMap<String, u64>)>> =
    once_cell::sync::Lazy::new(Default::default);

struct WaitGuard(Vec<String>);
impl Drop for WaitGuard {
    fn drop(&mut self) {
        let mut state = WAITING.lock();
        for id in &self.0 {
            if let Some(n) = state.0.get_mut(id) {
                *n -= 1;
                if *n == 0 {
                    state.0.remove(id);
                }
            }
        }
    }
}

fn mark_delivered(id: &str) {
    let now_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
    WAITING.lock().1.insert(id.to_string(), now_ms);
}

fn enter_wait(ids: &[&str]) -> WaitGuard {
    let mut state = WAITING.lock();
    for id in ids {
        *state.0.entry((*id).to_string()).or_default() += 1;
    }
    WaitGuard(ids.iter().map(|id| id.to_string()).collect())
}

/// A caller blocks on this operation now, or got a hit for it at or after `since_ms`.
pub fn result_reached_caller(operation_id: &str, since_ms: u64) -> bool {
    let state = WAITING.lock();
    state.0.contains_key(operation_id) || state.1.get(operation_id).is_some_and(|at| *at >= since_ms)
}

/// Wait on multiple durable handles without polling the filesystem. Any mode returns on the
/// first changed/terminal operation; all mode returns once every operation meets the predicate.
pub fn wait_for_operations(
    cursors: &[OperationWaitCursor],
    until: Option<Vec<OperationStatus>>,
    timeout_ms: u64,
    wait_for_all: bool,
    wake_on_progress: bool,
) -> Result<MultiOperationWaitResult, OperationError> {
    if cursors.is_empty() {
        return Err(OperationError::new(
            "INVALID_AGENT_HANDLES",
            "at least one agent handle is required",
            false,
        ));
    }
    let deadline = Instant::now() + Duration::from_millis(timeout_ms.min(300_000));
    let ids: Vec<&str> = cursors.iter().map(|c| c.operation_id.as_str()).collect();
    let _guard = enter_wait(&ids);
    loop {
        let (lock, cv) = change();
        let mut guard = lock.lock();
        let generation = *guard;
        drop(guard);
        let snapshots = cursors
            .iter()
            .map(|cursor| get_operation(&cursor.project_path, &cursor.operation_id))
            .collect::<Result<Vec<_>, _>>()?;
        let mut wake_reasons = Vec::with_capacity(snapshots.len());
        let ready = snapshots
            .iter()
            .zip(cursors)
            .map(|(snapshot, cursor)| {
                let (is_ready, reason) =
                    operation_wait_ready(snapshot, cursor, &until, wake_on_progress);
                wake_reasons.push(reason.into());
                is_ready
            })
            .collect::<Vec<_>>();
        let all_ready = ready.iter().all(|value| *value);
        let any_ready = ready.iter().any(|value| *value);
        if (wait_for_all && all_ready) || (!wait_for_all && any_ready) {
            let reason = if any_ready {
                wake_reasons
                    .iter()
                    .find(|value| *value != wait_reasons::TIMEOUT)
                    .cloned()
                    .unwrap_or_else(|| wait_reasons::MATCHED_STATE.into())
            } else {
                wait_reasons::TIMEOUT.into()
            };
            if any_ready {
                let now_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
                let mut state = WAITING.lock();
                for (snapshot, is_ready) in snapshots.iter().zip(&ready) {
                    if *is_ready {
                        state.1.insert(snapshot.operation_id.clone(), now_ms);
                    }
                }
            }
            return Ok(MultiOperationWaitResult {
                snapshots,
                reason,
                wake_reasons,
            });
        }
        let now = Instant::now();
        if now >= deadline {
            return Ok(MultiOperationWaitResult {
                snapshots,
                reason: wait_reasons::TIMEOUT.into(),
                wake_reasons,
            });
        }
        guard = lock.lock();
        if *guard == generation {
            cv.wait_for(&mut guard, deadline.saturating_duration_since(now));
        }
    }
}
