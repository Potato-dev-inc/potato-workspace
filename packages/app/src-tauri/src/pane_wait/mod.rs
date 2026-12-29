//! Long-poll worker pane wait — avoids orchestrator MCP polling loops.

use crate::pane_wait_notify;
use crate::pty::{registry_read_buffer, PaneRegistry};
use parking_lot::Mutex;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::{Duration, Instant};

mod check;
mod task;
mod worker;

use check::*;
pub use task::*;
pub use worker::*;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WaitUntil {
    Idle,
    WaitingInput,
    Error,
    Gone,
    TaskCompleted,
    TaskBlocked,
    OutputMatch,
    /// Worker stopped: idle, waiting_input, tui menu, or error.
    Settled,
    /// A TUI yes/no or numbered menu visible in scrollback.
    TuiPrompt,
    /// Pane is `running` and has produced output. Ink/Claude TUIs often never idle.
    Running,
}

/// Triggers only the OpenCode 1.x API worker could reach. An older caller may still name them: they are skipped, not refused.
const RETIRED_UNTIL: &[&str] = &[
    "permission", "permissions", "unhealthy", "health", "key_swap_required", "key_swap", "key_rotated", "rate_limited",
    "model_ready", "model", "tui_ready", "tui_attached", "attached",
];

impl WaitUntil {
    pub fn parse_all(raw: &[String]) -> Result<Vec<Self>, String> {
        let raw: Vec<_> = raw.iter().filter(|value| !RETIRED_UNTIL.contains(&value.trim().to_lowercase().as_str())).collect();
        if raw.is_empty() {
            return Ok(default_until());
        }
        raw.into_iter().map(|value| Self::parse(value)).collect()
    }

    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim().to_lowercase().as_str() {
            "idle" => Ok(Self::Idle),
            "waiting_input" | "waiting" | "input" => Ok(Self::WaitingInput),
            "error" | "errored" => Ok(Self::Error),
            "gone" | "exit" | "exited" => Ok(Self::Gone),
            "task_completed" | "task_done" => Ok(Self::TaskCompleted),
            "task_blocked" | "blocked" => Ok(Self::TaskBlocked),
            "output_match" | "buffer_match" => Ok(Self::OutputMatch),
            "settled" | "worker_settled" | "stopped" | "done" => Ok(Self::Settled),
            "tui_prompt" | "tui_menu" | "confirmation" => Ok(Self::TuiPrompt),
            "running" => Ok(Self::Running),
            other => Err(format!("unsupported wait trigger '{other}'")),
        }
    }
}

fn default_until() -> Vec<WaitUntil> {
    vec![
        WaitUntil::Idle,
        WaitUntil::WaitingInput,
        WaitUntil::Error,
        WaitUntil::Gone,
    ]
}

#[derive(Debug, Clone, Deserialize)]
pub struct WaitForPanesRequest {
    pub pane_ids: Vec<String>,
    #[serde(default)]
    pub until: Vec<String>,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: u64,
    #[serde(default)]
    pub task_id: Option<String>,
    #[serde(default)]
    pub output_regex: Option<String>,
}

fn default_timeout_ms() -> u64 {
    120_000
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct WaitForPanesResult {
    pub reason: String,
    pub pane_id: String,
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task_status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_hint: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub buffer_tail: Option<String>,
    /// Structured approval prompt blocking the pane: `{prompt_id, kind, choices, text}`.
    /// Answer it with answer_prompt(pane_id, prompt_id, choice).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prompt: Option<Value>,
}

const PROMPT_SETTLE_POLLS: usize = 6;
const PROMPT_SETTLE_STEP: Duration = Duration::from_millis(250);

pub fn wait_for_panes(
    registry: &Arc<Mutex<PaneRegistry>>,
    req: WaitForPanesRequest,
) -> Result<WaitForPanesResult, String> {
    let mut result = wait_for_panes_inner(registry, req)?;
    let blocked = result.status.as_deref() == Some("waiting_input")
        || matches!(result.reason.as_str(), "waiting_input" | "tui_prompt");
    if blocked {
        result.prompt = crate::pane_prompt::detect(registry, &result.pane_id, true);
        // A dialog can still be drawing when the status flips: give a CLI pane a moment to
        // settle so the first wake carries the classified prompt (id, kind, command).
        let settleable = result.prompt.is_none()
            && result.status.as_deref() == Some("waiting_input")
            && pane_info(registry, &result.pane_id).is_some_and(|info| {
                matches!(
                    crate::tui::profile_for(&info.agent_type).features().kind,
                    crate::tui::Kind::Cli
                )
            });
        if settleable {
            for _ in 0..PROMPT_SETTLE_POLLS {
                std::thread::sleep(PROMPT_SETTLE_STEP);
                result.prompt = crate::pane_prompt::detect(registry, &result.pane_id, true);
                if result.prompt.is_some() {
                    break;
                }
            }
        }
    }
    if result.agent_hint.is_none() {
        if let Some(info) = pane_info(registry, &result.pane_id) {
            result.agent_hint =
                tui_hint_for(&info.agent_type, &result.reason, result.status.as_deref());
        }
    }
    Ok(result)
}

fn wait_for_panes_inner(
    registry: &Arc<Mutex<PaneRegistry>>,
    req: WaitForPanesRequest,
) -> Result<WaitForPanesResult, String> {
    if req.pane_ids.is_empty() {
        return Err("pane_ids must not be empty".into());
    }
    let until = WaitUntil::parse_all(&req.until)?;
    let timeout = Duration::from_millis(req.timeout_ms.clamp(1_000, 300_000));
    let deadline = Instant::now() + timeout;
    let output_regex = req
        .output_regex
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(Regex::new)
        .transpose()
        .map_err(|err| format!("invalid output_regex: {err}"))?;
    let mut wake_generation = 0_u64;

    loop {
        for pane_id in &req.pane_ids {
            if let Some(result) = check_pane(
                registry,
                pane_id,
                &until,
                req.task_id.as_deref(),
                output_regex.as_ref(),
            ) {
                return Ok(result);
            }
        }

        if Instant::now() >= deadline {
            let pane_id = req.pane_ids[0].clone();
            let status = pane_info(registry, &pane_id).map(|info| info.status);
            let buffer_tail = registry_read_buffer(registry, &pane_id, 40).ok();
            return Ok(WaitForPanesResult {
                reason: "timeout".into(),
                pane_id,
                status,
                task_id: req.task_id.clone(),
                task_status: task_status(req.task_id.as_deref()),
                agent_hint: None,
                buffer_tail,
                prompt: None,
            });
        }
        pane_wait_notify::wait_for_change(deadline, &mut wake_generation);
    }
}

/// The pane with its live status (`PaneState::info`), not the one it was spawned with.
fn pane_info(registry: &Mutex<PaneRegistry>, pane_id: &str) -> Option<crate::pty::registry::PaneInfo> {
    registry.lock().panes.get(pane_id).map(|pane| pane.info())
}

fn task_status(task_id: Option<&str>) -> Option<String> {
    let task_id = task_id?;
    let read_models = crate::event_log::rebuild_read_models().ok()?;
    read_models
        .tasks
        .iter()
        .find(|task| task.id.0 == task_id)
        .map(|task| task.status.clone())
}

fn wait_result(
    reason: &str,
    pane_id: &str,
    status: String,
    task_id: Option<String>,
    task_status: Option<String>,
    buffer_tail: Option<String>,
) -> WaitForPanesResult {
    WaitForPanesResult {
        reason: reason.to_string(),
        pane_id: pane_id.to_string(),
        status: Some(status),
        agent_hint: None,
        buffer_tail,
        prompt: None,
        task_id,
        task_status,
    }
}

#[cfg(test)]
mod tests;
