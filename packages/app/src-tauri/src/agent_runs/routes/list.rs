//! `GET /agents`: which runs and adoptable panes a caller sees, with the optional list filter.

use crate::agent_runs::runtime::AgentRunView;
use crate::operations::{self, OperationError, OperationStatus};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::Arc;

use super::wire::query_value;

/// Ended runs (completed/failed/cancelled) stay listed this long after they finish.
const ENDED_RUN_RETENTION_MS: u64 = 24 * 60 * 60 * 1000;

/// Latest turn of every run that is active or ended within the retention window, paired with
/// whether `session_id` owns it. Runs started by other connections are listed with
/// `owned == false`; listing them grants no control (take_over still needs grant=true).
pub(crate) fn visible_runs(
    operations: Vec<crate::operations::OperationSnapshot>,
    session_id: Option<&str>,
    now_ms: u64,
) -> Vec<(crate::operations::OperationSnapshot, bool)> {
    let mut latest = BTreeMap::<String, crate::operations::OperationSnapshot>::new();
    for snapshot in operations {
        let handle = if snapshot.agent_run_id.is_empty() {
            snapshot.operation_id.clone()
        } else {
            snapshot.agent_run_id.clone()
        };
        let should_replace = latest
            .get(&handle)
            .map_or(true, |existing| snapshot.turn_index >= existing.turn_index);
        if should_replace {
            latest.insert(handle, snapshot);
        }
    }
    latest
        .into_values()
        .filter(|snapshot| {
            let ended = matches!(
                snapshot.status,
                OperationStatus::Completed | OperationStatus::Failed | OperationStatus::Cancelled
            );
            !ended
                || snapshot.finished_at_ms.map_or(true, |finished| {
                    now_ms.saturating_sub(finished) <= ENDED_RUN_RETENTION_MS
                })
        })
        .map(|snapshot| {
            let handle = if snapshot.agent_run_id.is_empty() {
                snapshot.operation_id.as_str()
            } else {
                snapshot.agent_run_id.as_str()
            };
            let owned = session_id.map_or(true, |session| {
                snapshot.owner_session_id.as_deref() == Some(session)
                    || crate::mcp_sessions::check_run_access(session, handle).is_ok()
            });
            (snapshot, owned)
        })
        .collect()
}

/// Optional `list_agents` narrowing; the default lists everything visible.
#[derive(Debug, Clone, Copy, Default)]
pub(super) struct AgentListFilter {
    /// Only runs/panes this connection controls.
    pub mine_only: bool,
    /// Only runs that have not ended.
    pub active_only: bool,
    /// Hide ended runs that finished longer ago than this many ms.
    pub ended_within_ms: Option<u64>,
}

impl AgentListFilter {
    pub(super) fn from_query(query: &str) -> Self {
        let flag = |key: &str| {
            query_value(query, key).is_some_and(|value| matches!(value.as_str(), "1" | "true"))
        };
        Self {
            mine_only: flag("mine_only"),
            active_only: flag("active_only"),
            ended_within_ms: query_value(query, "ended_within_ms")
                .and_then(|value| value.parse().ok()),
        }
    }

    pub(crate) fn keeps(
        &self,
        snapshot: &crate::operations::OperationSnapshot,
        owned: bool,
        now_ms: u64,
    ) -> bool {
        if self.mine_only && !owned {
            return false;
        }
        if snapshot.status.terminal() {
            if self.active_only {
                return false;
            }
            if let (Some(window), Some(finished)) = (self.ended_within_ms, snapshot.finished_at_ms)
            {
                return now_ms.saturating_sub(finished) <= window;
            }
        }
        true
    }
}

pub(super) fn list_agents(
    project: &str,
    session_id: Option<&str>,
    registry: &Arc<Mutex<crate::pty::PaneRegistry>>,
    explicit_project: bool,
    filter: AgentListFilter,
    full: bool,
) -> Result<Value, OperationError> {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis() as u64);
    let operations = if explicit_project {
        operations::list_operations(project)?
    } else {
        operations::list_indexed_operations(project)?
    };
    // A chat on another computer is not listed for an agent to drive (`acp::chat::external_panes`).
    let live: BTreeMap<String, crate::pty::PaneInfo> = crate::acp::chat::external_panes(registry)
        .into_iter()
        .filter(|pane| !pane.id.starts_with("potato-workspace-orchestrator-"))
        .map(|pane| (pane.id.clone(), pane))
        .collect();
    let mut claimed = std::collections::BTreeSet::new();
    let mut live_workers = Vec::new();
    let mut other: Vec<(crate::operations::OperationSnapshot, Value)> = Vec::new();
    for (snapshot, owned) in visible_runs(operations, session_id, now_ms) {
        if should_hide_from_agent_list(&snapshot) || !filter.keeps(&snapshot, owned, now_ms) {
            continue;
        }
        let live_pane = snapshot
            .pane_id
            .as_deref()
            .and_then(|pane_id| live.get(pane_id));
        if let Some(pane) = live_pane {
            if snapshot.status.terminal() {
                continue;
            }
            claimed.insert(pane.id.clone());
            live_workers.push(run_worker_entry(&snapshot, owned, session_id, registry));
            continue;
        }
        // Ended runs within the retention window are listed whether or not the caller named a
        // project: an agent that just finished a run and asks "what do I have?" must find it
        // again without its handle.
        other.push((snapshot.clone(), run_worker_entry(&snapshot, owned, session_id, registry)));
    }
    // Live panes first (below), then runs that are still active without a live pane, then ended
    // runs, newest first.
    other.sort_by_key(|(snapshot, _)| {
        (
            snapshot.status.terminal(),
            std::cmp::Reverse(snapshot.finished_at_ms.unwrap_or(snapshot.created_at_ms)),
        )
    });
    let other: Vec<Value> = other.into_iter().map(|(_, entry)| entry).collect();
    for pane in live.values() {
        let hidden_by_mine = filter.mine_only
            && !session_id.is_some_and(|session| {
                crate::mcp_sessions::session_controls_pane(session, &pane.id)
            });
        if !claimed.contains(&pane.id) && !hidden_by_mine {
            live_workers.push(pane_worker_entry(pane, session_id));
        }
    }
    live_workers.extend(other);
    let mut listed = json!({"workers": live_workers, "standbys": standbys_json(explicit_project.then_some(project))});
    if full {
        // What each agent type supports and which run mode is chosen (headless_verified, run_mode).
        listed["agent_types"] = crate::agent_run_mode::types_summary();
        listed["standby_setup"] = json!(STANDBY_SETUP_HINT);
    } else {
        // The ids alone, so a lead can choose one even when no worker is live.
        listed["agent_type_ids"] = crate::tui::agent_types_listing()["dispatchable_ids"].take();
        listed["more"] = json!(MORE_HINT);
    }
    Ok(listed)
}

const MORE_HINT: &str = "list_agents({detail:\"full\"}) adds agent_types (what each type supports, its accounts), each agent's offered permission modes and how to set up standbys.";

const TERMINAL_NOTE: &str = "An agent without permission_mode runs in a terminal (or its chat ended): only the person changes its mode.";

/// The default listing: no nulls or empty fields, ids said once (`worker_id` is the handle, and the pane when `pane_id` is
/// left out), and the text every row would repeat said once or left to `detail=full`. Runs after `mode_report`.
pub(super) fn slim(listed: &mut Value) {
    let mut in_terminal = false;
    for worker in listed["workers"].as_array_mut().into_iter().flatten().filter_map(Value::as_object_mut) {
        let id = worker.get("worker_id").cloned();
        worker.retain(|key, value| !(matches!(key.as_str(), "handle" | "pane_id") && Some(&*value) == id.as_ref()));
        if let Some(mode) = worker.get_mut("permission_mode").and_then(Value::as_object_mut) {
            mode.remove("offered");
            if mode.get("id").is_none_or(Value::is_null) {
                in_terminal |= mode.contains_key("note");
                mode.clear();
            }
        }
    }
    for standby in listed["standbys"].as_array_mut().into_iter().flatten().filter_map(Value::as_object_mut) {
        standby.remove("use");
    }
    strip_empty(listed);
    // `workers` is always there, also when nothing runs.
    if listed.get("workers").is_none() {
        listed["workers"] = json!([]);
    }
    if in_terminal {
        listed["terminal_note"] = json!(TERMINAL_NOTE);
    }
}

/// Drops nulls, empty strings, empty lists and empty objects, all the way down.
pub fn strip_empty(value: &mut Value) {
    match value {
        Value::Object(object) => {
            object.values_mut().for_each(strip_empty);
            object.retain(|_, child| !(child.is_null() || child == "" || child == &json!([]) || child == &json!({})));
        }
        Value::Array(items) => items.iter_mut().for_each(strip_empty),
        _ => {}
    }
}

/// How an agent checks or sets up standbys (no default-list tool does; `workspace_config` is callable by name).
pub(super) const STANDBY_SETUP_HINT: &str = "Check standbys with workspace_config {op:\"read\", what:\"standby\"}. Set one up with workspace_config {op:\"plan\", ops:[{kind:\"standby_add\", name, agent, model?, project?}]} and then {op:\"apply\", plan_id}: the person taps Allow in their Inbox first. workspace_config is not in the default tool list: call it by name, or set_mode({mode:\"all\"}). The person can also add one in Settings > Agents > Standbys.";

/// The standby helpers the person made (`list_agents`): what an agent can ask for with `run_agent({ helper })`, or gets on its
/// own when it asks for that agent type and names no model. Paths are not repeated: `project` is only compared.
pub(super) fn standbys_json(project: Option<&str>) -> Value {
    standbys_of(&crate::standby::helpers::view(), project)
}

fn standbys_of(view: &crate::standby::helpers::HelpersView, project: Option<&str>) -> Value {
    let wanted = project.map(crate::standby::key::canonical_project);
    let list: Vec<Value> = view
        .helpers
        .iter()
        .filter(|h| wanted.as_ref().is_none_or(|w| *w == crate::standby::key::canonical_project(&h.project)))
        .map(|h| {
            json!({
                "name": h.name,
                "agent": h.agent,
                "model": h.model,
                "state": h.state,
                "standby_kind": h.kind.as_str(),
                "used_by": h.used_by,
                "project": h.project,
                "use": format!("run_agent({{ agent_type: \"{}\", helper: \"{}\", project_path, task }}); the same type with no model also takes it", h.agent, h.name),
            })
        })
        .collect();
    Value::Array(list)
}

pub(super) fn should_hide_from_agent_list(snapshot: &crate::operations::OperationSnapshot) -> bool {
    matches!(
        snapshot.stage.as_deref(),
        Some("interrupted") | Some("closed")
    )
}

pub(super) fn run_worker_entry(
    snapshot: &crate::operations::OperationSnapshot,
    owned: bool,
    session_id: Option<&str>,
    registry: &Arc<Mutex<crate::pty::PaneRegistry>>,
) -> Value {
    let view = AgentRunView::present(snapshot.clone(), Some(registry));
    let grant_required = snapshot.pane_id.as_deref().is_some_and(|pane_id| {
        session_id
            .is_some_and(|session| !crate::mcp_sessions::session_controls_pane(session, pane_id))
    });
    let workspace = snapshot
        .worker
        .workspace
        .clone()
        .unwrap_or_else(|| snapshot.project_path.clone());
    let pane = snapshot.pane_id.as_deref().and_then(|id| {
        registry
            .lock()
            .list()
            .into_iter()
            .find(|pane| pane.id == id)
    });
    let mut entry = json!({
        "worker_id": view.handle,
        "handle": view.handle,
        "name": snapshot.worker.name,
        "pane_id": snapshot.pane_id,
        "backend": snapshot.agent_type,
        "workspace": pane.as_ref().map(|pane| pane.cwd.clone()).unwrap_or(workspace),
        "status": view.status,
        "model": snapshot.worker.resolved_model.clone().or(snapshot.worker.requested_model.clone()),
        "owned": owned,
        "grant_required": grant_required,
        "read_only_supported": crate::agent_runs::capabilities::read_only_supported_for(&snapshot.agent_type, snapshot.pane_id.as_deref()),
        "adoptable": pane
            .as_ref()
            .map(|pane| pane.status != "error")
            .unwrap_or(owned || !grant_required),
    });
    if let Some(url) = view.watch_url.as_deref() {
        entry["watch_url"] = json!(url);
    }
    // What the agent that started it made it; a hidden run from before the field is a minion (Two types only).
    let kind = pane.as_ref().and_then(crate::agent_run_mode::listed_started_as).or_else(|| {
        let started = snapshot.worker.started.as_ref()?.started_as.clone();
        started
            .and_then(|k| crate::agent_run_mode::StartedAs::parse(&k))
            .map(|k| k.as_str())
    });
    if let (Some(kind), Some(map)) = (kind, entry.as_object_mut()) {
        map.insert("started_as".into(), json!(kind));
    }
    entry
}

pub(super) fn pane_worker_entry(pane: &crate::pty::PaneInfo, session_id: Option<&str>) -> Value {
    let grant_required = session_id
        .is_some_and(|session| !crate::mcp_sessions::session_controls_pane(session, &pane.id));
    let mut entry = json!({
        "worker_id": pane.id,
        "handle": pane.id,
        "pane_id": pane.id,
        "backend": pane.agent_type,
        "workspace": pane.cwd,
        "status": pane.status,
        "model": Value::Null,
        "owned": !grant_required,
        "grant_required": grant_required,
        "read_only_supported": crate::agent_runs::capabilities::read_only_supported_for(&pane.agent_type, Some(&pane.id)),
        "adoptable": pane.status != "error",
    });
    if let (Some(kind), Some(map)) = (crate::agent_run_mode::listed_started_as(pane), entry.as_object_mut()) {
        map.insert("started_as".into(), json!(kind));
    }
    if let Some(url) = crate::watch_page::url_for(&pane.id) {
        entry["watch_url"] = json!(url);
    }
    entry
}

#[cfg(test)]
mod standby_list_tests {
    use super::*;
    use crate::acp::warm::HelperState;
    use crate::standby::helpers::{AfterTask, HelperEntry, HelpersView};

    fn entry(name: &str, agent: &str, model: Option<&str>, project: &str, state: HelperState) -> HelperEntry {
        HelperEntry { id: name.into(), name: name.into(), agent: agent.into(), model: model.map(str::to_string), project: project.into(), after_task: AfterTask::Wait, home: None, used_by: None, taken_over: false, state, note: None, pane_id: None, open_pane: None, person_pane: None, warm: false, kind: Default::default(), stage: None, stage_ms: None, used_today: 0, skip_reason: None }
    }

    #[test]
    fn list_agents_shows_the_standbys_with_name_agent_model_and_state_and_says_how_to_use_them() {
        let view = HelpersView { helpers: vec![entry("Reviewer", "claude", Some("sonnet"), "C:/work/app", HelperState::Ready), entry("Other", "codex", None, "C:/work/else", HelperState::Starting)], max: 4, idle_minutes: 30, default_kind: Default::default(), never_close: false, two_types: false };
        let all = standbys_of(&view, None);
        assert_eq!(all.as_array().unwrap().len(), 2);
        assert_eq!(all[0]["name"], "Reviewer");
        assert_eq!(all[0]["agent"], "claude");
        assert_eq!(all[0]["model"], "sonnet");
        assert_eq!(all[0]["state"], "ready");
        assert!(all[0]["use"].as_str().unwrap().contains("helper: \"Reviewer\""));
        assert_eq!(all[1]["model"], serde_json::Value::Null);
        assert_eq!(all[1]["state"], "starting");
        // A project passed to list_agents narrows the list to that project's standbys.
        let here = standbys_of(&view, Some("C:/work/app"));
        assert_eq!(here.as_array().unwrap().len(), 1);
        assert_eq!(here[0]["name"], "Reviewer");
    }

    /// Ten workers (half chats, half terminals) as `routes.rs` answers them, with the text every row repeats.
    fn ten_workers() -> Value {
        let workers: Vec<Value> = (0..10)
            .map(|i| {
                let id = format!("57c03490-a9bd-4e4e-bde8-00000000000{i}");
                let mode = if i % 2 == 0 {
                    json!({"id": "default", "name": "Default", "allows": "Asks the person before it edits files or runs commands.", "offered": [{"id": "default", "name": "Default"}, {"id": "plan", "name": "Plan"}]})
                } else {
                    json!({"id": null, "name": null, "note": "No permission mode applies here."})
                };
                json!({"worker_id": id, "handle": id, "pane_id": if i == 9 { Value::Null } else { json!(id) }, "name": null, "backend": "claude", "workspace": "C:/work/app", "status": "running",
                    "model": if i % 2 == 0 { json!("opus") } else { Value::Null }, "effort": null, "owned": true, "grant_required": false, "read_only_supported": true, "adoptable": true,
                    "permission_mode": mode, "permission_change_pending": false})
            })
            .collect();
        let view = HelpersView { helpers: vec![entry("Reviewer", "claude", None, "C:/work/app", HelperState::Ready)], max: 4, idle_minutes: 30, default_kind: Default::default(), never_close: false, two_types: false };
        json!({"workers": workers, "standbys": standbys_of(&view, None), "agent_type_ids": ["claude", "codex"], "more": MORE_HINT})
    }

    #[test]
    fn the_default_listing_stays_small_and_still_says_what_a_caller_chooses_by() {
        let mut listed = ten_workers();
        let before = listed.to_string().len();
        slim(&mut listed);
        let bytes = listed.to_string().len();
        println!("list_agents, ten workers: {before} -> {bytes} bytes");
        assert!(bytes < 3_600, "{bytes} bytes for ten workers");
        let (chat, terminal) = (&listed["workers"][0], &listed["workers"][1]);
        // To adopt: the id, what it is, whether it may be taken. To choose a new one: the type ids and the standbys.
        for key in ["worker_id", "backend", "workspace", "status", "owned", "grant_required", "adoptable", "read_only_supported"] {
            assert!(!chat[key].is_null() && !terminal[key].is_null(), "{key}");
        }
        assert_eq!((chat["permission_mode"]["id"].as_str(), chat["model"].as_str()), (Some("default"), Some("opus")));
        assert!(chat["permission_mode"]["allows"].is_string() && chat["permission_mode"].get("offered").is_none());
        assert!(terminal.get("permission_mode").is_none() && terminal.get("model").is_none());
        assert_eq!(listed["terminal_note"], TERMINAL_NOTE);
        assert_eq!(listed["agent_type_ids"][1], "codex");
        assert_eq!((listed["standbys"][0]["name"].as_str(), listed["standbys"][0].get("use")), (Some("Reviewer"), None));
        assert!(listed["more"].as_str().unwrap().contains("detail"));
    }

    #[test]
    fn a_pane_that_is_not_the_workers_id_is_said_and_an_empty_listing_keeps_its_workers() {
        let mut listed = json!({"workers": [{"worker_id": "run-1", "handle": "run-1", "pane_id": "pane-1"}], "standbys": []});
        slim(&mut listed);
        assert_eq!(listed, json!({"workers": [{"worker_id": "run-1", "pane_id": "pane-1"}]}));
        let mut none = json!({"workers": [], "standbys": []});
        slim(&mut none);
        assert_eq!(none, json!({"workers": []}));
    }

    #[test]
    fn list_agents_says_how_to_check_and_set_up_standbys_with_the_real_tool_and_page_names() {
        assert!(STANDBY_SETUP_HINT.contains("workspace_config"));
        assert!(STANDBY_SETUP_HINT.contains("standby_add"));
        assert!(STANDBY_SETUP_HINT.contains("Settings > Agents > Standbys"));
        assert!(!STANDBY_SETUP_HINT.contains("Helper agents"));
    }
}

