//! `wait_for_task`: panes blocked on a task-board status.

use super::*;

pub fn wait_for_task(
    registry: &Arc<Mutex<PaneRegistry>>,
    pane_id: &str,
    task_id: &str,
    until: &[&str],
    timeout_ms: u64,
) -> Result<WaitForPanesResult, String> {
    wait_for_panes(
        registry,
        WaitForPanesRequest {
            pane_ids: vec![pane_id.to_string()],
            until: until.iter().map(|value| value.to_string()).collect(),
            timeout_ms,
            task_id: Some(task_id.to_string()),
            output_regex: None,
        },
    )
}
