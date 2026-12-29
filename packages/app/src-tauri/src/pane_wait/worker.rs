//! `wait_for_worker` and the spawn-readiness checks used before dispatching a prompt.

use super::*;

pub fn wait_for_worker(
    registry: &Arc<Mutex<PaneRegistry>>,
    pane_id: &str,
    timeout_ms: u64,
) -> Result<WaitForPanesResult, String> {
    wait_for_panes(
        registry,
        WaitForPanesRequest {
            pane_ids: vec![pane_id.to_string()],
            until: vec!["settled".into(), "error".into()],
            timeout_ms,
            task_id: None,
            output_regex: None,
        },
    )
}

/// Spawn readiness for `delegate_work`. Claude/Ink TUIs stay `running` and never
/// match `settled` (idle / waiting_input). A live pane with output is enough to
/// accept the task prompt. `wait_for_worker` after a prompt is unchanged.
pub fn wait_for_dispatch_ready(
    registry: &Arc<Mutex<PaneRegistry>>,
    pane_id: &str,
    timeout_ms: u64,
) -> Result<WaitForPanesResult, String> {
    let result = wait_for_panes(
        registry,
        WaitForPanesRequest {
            pane_ids: vec![pane_id.to_string()],
            until: vec!["settled".into(), "running".into(), "error".into()],
            timeout_ms,
            task_id: None,
            output_regex: None,
        },
    )?;
    if result.reason != "timeout" {
        return Ok(result);
    }
    // ponytail: Ink TUIs may never leave `running`; only proceed if the pane
    // is still live and has painted something. Dead/empty panes stay PANE_NOT_READY.
    if let Some(info) = pane_info(registry, pane_id) {
        if live_enough_for_dispatch(Some(&info.status))
            && pane_has_visible_output(registry, pane_id)
        {
            return Ok(wait_result(
                &info.status,
                pane_id,
                info.status.clone(),
                None,
                None,
                None,
            ));
        }
    }
    Ok(result)
}

pub(super) fn pane_has_visible_output(registry: &Arc<Mutex<PaneRegistry>>, pane_id: &str) -> bool {
    registry_read_buffer(registry, pane_id, 40)
        .map(|buf| !buf.trim().is_empty())
        .unwrap_or(false)
}

pub(super) fn live_enough_for_dispatch(status: Option<&str>) -> bool {
    matches!(status, Some("running" | "idle" | "waiting_input"))
}
