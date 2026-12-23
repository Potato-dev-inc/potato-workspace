//! JSON-schema helpers shared by the catalog families.

use super::types::ToolVisibility;
use serde_json::{json, Value};

pub(super) fn visible_everywhere() -> ToolVisibility {
    ToolVisibility {
        sidebar: true,
        external_mcp: true,
    }
}

pub(super) fn object_schema(properties: Value, required: Vec<&'static str>) -> Value {
    json!({
        "type": "object",
        "properties": properties,
        "required": required,
    })
}

/// The one schema for every tool input naming an agent (`agent_type`, `backend`). A validated
/// string, not an enum: registering an agent must never change the catalog (`catalog_version`).
/// Unknown ids are rejected by the bridge with UNKNOWN_AGENT_TYPE.
pub(super) fn agent_type_schema() -> Value {
    json!({
        "type": "string",
        "pattern": "^[a-z][a-z0-9_]{1,31}$",
        "description": "Agent id, e.g. claude, codex, cursor_agent, opencode_native. list_agents has the ids (agent_type_ids); an unknown one fails with UNKNOWN_AGENT_TYPE.",
    })
}

pub(super) fn env_tool_schema() -> Value {
    json!({"type":"object","properties":{"present":{"type":"boolean"},"version":{"type":["string","null"]},"path":{"type":["string","null"]}},"required":["present"]})
}

pub(super) fn operation_snapshot_schema() -> Value {
    json!({"type":"object","properties":{
        "operation_id":{"type":"string"},"project_path":{"type":"string"},"task":{"type":"string"},
        "pane_id":{"type":["string","null"]},"idempotency_key":{"type":"string"},
        "status":{"type":"string","enum":["queued","starting","running","waiting_input","cancelling","completed","failed","cancelled"]},
        "revision":{"type":"integer","minimum":0},"created_at_ms":{"type":"integer"},"updated_at_ms":{"type":"integer"},
        "source":{"type":"string","enum":["native","inferred"]},"stage":{"type":["string","null"]},
        "progress_pct":{"type":["integer","null"],"minimum":0,"maximum":100},
        "result":{"type":["string","null"]},"error":{"type":["object","null"],"properties":{
            "code":{"type":"string"},"message":{"type":"string"},"recoverable":{"type":"boolean"},
            "retry_after_ms":{"type":"integer"},"context":{}
        },"required":["code","message","recoverable"]},"required_action":{},"pane_state":{}
    },"required":["operation_id","project_path","task","idempotency_key","status","revision","created_at_ms","updated_at_ms","source"]})
}

/// The `guarantees` block, the same on every lane.
fn guarantees_schema() -> Value {
    json!({"type":"object","description":"What this run guarantees. read_only: asked (requested), what enforces it (permission_reject, plan_mode, sandbox, cli_flag, none) and a before/after proof of the project folder (tree_unchanged or tree_changed; null with proof_reason when it could not be checked; it proves nothing about writes outside the folder). isolation: worktree or project_folder. checks: state passed, failed, pending, not_run or none, run by the app. model: asked and confirmed.","properties":{
        "read_only":{"type":"object","properties":{"requested":{"type":"boolean"},"enforcement":{"type":"string","enum":["permission_reject","plan_mode","sandbox","cli_flag","none"]},"proof":{"type":["string","null"],"enum":["tree_unchanged","tree_changed",null]},"proof_reason":{"type":"string"},"changed_paths":{"type":"array","items":{"type":"string"}},"changed_total":{"type":"integer"}}},
        "isolation":{"type":"object","properties":{"mode":{"type":"string","enum":["worktree","project_folder"]},"branch":{"type":"string"}}},
        "checks":{"type":"object","properties":{"state":{"type":"string","enum":["passed","failed","pending","not_run","none"]},"ran":{"type":"array","items":{"type":"string"}},"by":{"type":"string"}}},
        "model":{"type":"object","properties":{"asked":{"type":["string","null"]},"confirmed":{"type":"boolean"}}}}})
}

pub(super) fn receipt_schema() -> Value {
    json!({"type":"object","description":"What this run verified and what it did not. A field the run itself already carries (guarantees, lane_used, ...) is not repeated here. not_verified entries are derived from recorded facts only.","properties":{
        "backend":{"type":"string"},"model":{"type":"string","description":"Resolved model when confirmed, else the requested one."},
        "read_only":{"type":"string","enum":["enforced","unenforced","off"],"description":"Deprecated: read guarantees.read_only."},
        "checks":{"type":"string","description":"Deprecated: read guarantees.checks. `none configured` or `<passed>/<total> passed`."},
        "guarantees":guarantees_schema(),
        "timing":{"type":"object","description":"Where the time went, in ms: queue_ms (created to start), start_ms (start to prompt written), first_output_ms (prompt to first output, headless only), total_ms; warm is true when a warm standby worker ran the turn. A part the lane does not mark is absent.","properties":{"queue_ms":{"type":"integer"},"start_ms":{"type":"integer"},"first_output_ms":{"type":"integer"},"total_ms":{"type":"integer"},"warm":{"type":"boolean"}}},
        "result_capture":{"type":"string","enum":["authoritative","inferred","missing","pending","structured"]},
        "structured_result":{"type":"object","description":"Built by the app: summary (the reply), files_changed (git), checks_run (commands run), open_questions."},
        "not_verified":{"type":"array","items":{"type":"string"}},"outcome":{"type":"string","enum":["passed_checks","completed_unchecked","failed_checks","failed","cancelled","needs_input","in_progress"],"description":"The one field for did-it-work. Only passed_checks means the requested behaviour was proven by acceptance checks; completed_unchecked means the worker finished but nothing verified it."},"build_id":{"type":"string","description":"Potato Workspace build that produced this run."},
        "fallback":{"type":["object","null"],"description":"Null when the run used the mode that was asked for. {from:\"visible\",to:\"headless\",reason} when a visible run ran headless: reason no_visible_mode (the agent has no visible mode) or visible_failed (the pane failed to launch or the prompt could not be delivered before the turn started; the failed pane was closed and the task ran once, headless). {from:\"one_task\",to:\"visible\",reason:\"not_verified\"} when the agent is set to One-task mode but its headless mode is not (or no longer) verified, so a visible pane ran.","properties":{"from":{"type":"string"},"to":{"type":"string"},"reason":{"type":"string","enum":["no_visible_mode","visible_failed","not_verified"]}}},"run_mode":{"type":"object","description":"Present when the agent's run-mode setting (Settings > Agents > How agent runs work) decided this run: mode one_task or visible, source agent_setting. Absent when the caller passed headless or the default applied.","properties":{"mode":{"type":"string","enum":["one_task","visible"]},"source":{"type":"string","enum":["agent_setting"]}}},
        "standby_used":{"type":"boolean","description":"Present and true when a warm standby worker (opt-in pool) ran this turn, so no pane spawn or CLI startup was paid for it."},
        "worktree":{"type":"object","description":"Present when the run used isolation=worktree. state is unreviewed, merged or discarded; the counts are those recorded when the run finished.","properties":{"path":{"type":"string"},"branch":{"type":"string"},"base":{"type":"string"},"state":{"type":"string","enum":["unreviewed","merged","discarded"]},"files_changed":{"type":"integer"},"additions":{"type":"integer"},"deletions":{"type":"integer"}}}
    },"required":["backend","read_only","checks","result_capture","not_verified"]})
}

/// The permission mode of an agent as run and list entries carry it (`acp::chat::mode_report`).
pub(super) fn permission_mode_schema() -> Value {
    json!({"type":["object","null"],"description":"The agent's permission mode right now, read live (also after the person changes it in the app): id, name (what the app's picker shows), allows (what it may do without asking) and offered (the ids you may ask for). id yolo: the app allows the agent's asks for the person; source says if that comes from the person's setting for this agent (agent_setting) or this chat only (this_chat), agent_mode is the agent's own mode. For an agent that runs in a terminal (or whose chat ended) id and name are null and note says no mode applies. To change it, pass permission_mode to followup_task.","properties":{"id":{"type":["string","null"]},"name":{"type":["string","null"]},"allows":{"type":["string","null"]},"offered":{"type":"array","items":{"type":"object","properties":{"id":{"type":"string"},"name":{"type":"string"}}}},"note":{"type":"string"},"source":{"type":"string","enum":["agent_setting","this_chat"]},"agent_mode":{"type":"string"}}})
}

/// `permission_mode`, `effort` and `permission_change_pending` as properties of a run or list entry.
pub(super) fn permission_fields_schema() -> Value {
    json!({"permission_mode":permission_mode_schema(),"effort":{"type":["string","null"],"description":"The reasoning effort the agent is on now, when it has one."},"permission_change_pending":{"type":"boolean","description":"True while a request for a looser permission mode waits for the person's Allow; only they can approve it."},"permission_change_requested":{"type":"object","description":"Present while permission_change_pending: the mode asked for.","properties":{"id":{"type":"string"},"name":{"type":"string"}}}})
}

pub(super) fn agent_run_schema() -> Value {
    let mut schema = json!({"type":"object","properties":{
        "handle":{"type":"string"},"operation_id":{"type":"string"},"turn_id":{"type":"string"},
        "fallback":{"type":["object","null"],"description":"Null when the run used the mode that was asked for. {from:\"visible\",to:\"headless\",reason} when a visible run ran headless: reason no_visible_mode (the agent has no visible mode) or visible_failed (the pane failed to launch or the prompt could not be delivered before the turn started; the failed pane was closed and the task ran once, headless). {from:\"one_task\",to:\"visible\",reason:\"not_verified\"} when the agent is set to One-task mode but its headless mode is not (or no longer) verified, so a visible pane ran.","properties":{"from":{"type":"string"},"to":{"type":"string"},"reason":{"type":"string","enum":["no_visible_mode","visible_failed","not_verified"]}}},"run_mode":{"type":"object","description":"Present when the agent's run-mode setting (Settings > Agents > How agent runs work) decided this run: mode one_task or visible, source agent_setting. Absent when the caller passed headless or the default applied.","properties":{"mode":{"type":"string","enum":["one_task","visible"]},"source":{"type":"string","enum":["agent_setting"]}}},
        "status":{"type":"string","enum":["running","needs_input","completed","failed","cancelled","timeout","interrupted","closed"]},
        "result":{"type":["string","null"]},"result_capture":{"type":"string","enum":["authoritative","inferred","missing","pending","structured"]},
        "watch_command":{"type":"string"},
        "watch_url":{"type":"string","description":"Present only when the person turned on Watch page in Settings and this helper has a pane. A read-only page (it cannot answer or stop the helper) where they can watch it beside this chat. Offer it to the person as a link; never open or fetch it yourself."},
        "acceptance_status":{"type":"string","enum":["not_checked","passed","failed","blocked"]},
        "verified":{"type":["boolean","null"],"description":"One meaning on every lane: true only when the app ran the run's checks and all passed; false when one failed; null when nothing was verified (no checks set, or not run yet). Read verified_reason and guarantees."},
        "verified_reason":{"type":["string","null"],"description":"Why verified is not true."},
        "guarantees":guarantees_schema(),
        "prompt":{"type":["object","null"]},"error":{"type":["object","null"]},
        "pane_id":{"type":["string","null"]},"duration_ms":{"type":["integer","null"],"description":"Prompt sent to completion."},"total_ms":{"type":["integer","null"],"description":"Run created to completion, including pane spawn and readiness."},"setup_ms":{"type":["integer","null"]},"pane_closing":{"type":"boolean"},"standby_used":{"type":"boolean","description":"Present and true when a warm standby worker ran this turn; the stage log then shows standby_claimed."},"revision":{"type":"integer"},
        "next_cursor":{"type":"integer","minimum":0},
        "name":{"type":["string","null"]},
        "context_policy":{"type":"string","enum":["fresh","packet","parent_summary","resume","selected_history"]},
        "context_continuity":{"type":"string","enum":["resume","reconstructed_summary","none"]},
        "requested_model":{"type":["string","null"]},"resolved_model":{"type":["string","null"]},
        "requested_reasoning":{"type":["string","null"]},"resolved_reasoning":{"type":["string","null"]},
        "permission_mode":permission_mode_schema(),"effort":permission_fields_schema()["effort"].clone(),"permission_change_pending":permission_fields_schema()["permission_change_pending"].clone(),
        "background_running":{"type":"boolean","description":"True when the adapter reports background work that outlives the turn. A completed turn with this true is not finished work."},
        "background_task_count":{"type":"integer","minimum":0},
        "background_tasks":{"type":"array","items":{"type":"object","properties":{"id":{"type":"string"},"name":{"type":["string","null"]},"state":{"type":"string"}}}},
        "background_tracking":{"type":"string","enum":["reported","not_reported_by_adapter","unknown_until_started"],"description":"whether this agent tells the app about background work. not_reported_by_adapter means completed covers the turn only."},
        "background_note":{"type":["string","null"],"description":"A plain sentence when the adapter does not report background work."},
        "last_prompt":{"type":["object","null"],"description":"The last permission prompt that ended: {prompt_id, ask_id, reason, at_ms}. reason is answered_by_person, answered_by_agent, cancelled, turn_ended or session_ended.","properties":{"prompt_id":{"type":"string"},"ask_id":{"type":"integer"},"reason":{"type":"string"},"at_ms":{"type":"integer"}}},
        "model_mismatch":{"type":"boolean"},
        "warnings":{"type":"array","description":"Caveats on a finished run (never change status): SHELL_COMMAND_REJECTED, PROVENANCE_INFERRED, MODEL_UNRESOLVED, RESULT_TRUNCATED (result is only the tail of a reply longer than the screen), OPENCODE_SERVER_UNREACHABLE. source=heuristic means a text match, not a fact.","items":{"type":"object","properties":{"code":{"type":"string"},"source":{"type":"string","enum":["capture","heuristic"]},"detail":{"type":"string"}},"required":["code","source","detail"]}},
        "capabilities":{"type":"object","properties":{
            "session_resume":{"type":"boolean"},"live_messages":{"type":"boolean"},
            "queued_followups":{"type":"boolean"},"structured_results":{"type":"boolean"},
            "model_selection":{"type":"boolean"},"reasoning_selection":{"type":"boolean"},
            "graceful_interrupt":{"type":"boolean"},"visible_terminal":{"type":"boolean"},
            "interface":{"type":"string","enum":["native_protocol","structured_headless","tui_observation"]},
            "notes":{"type":"array","items":{"type":"string"}}
        }}
    },"required":["handle","operation_id","status","verified","revision"]});
    if let Some(properties) = schema
        .pointer_mut("/properties")
        .and_then(Value::as_object_mut)
    {
        properties.insert("result_unchanged".into(), json!({"type":"boolean"}));
        properties.insert("wait_extended".into(), json!({"type":"boolean","description":"True when run_agent/followup_task kept waiting past the bridge's 300 s cap inside the same call."}));
        properties.insert("waited_ms".into(), json!({"type":"integer","minimum":0,"description":"Total milliseconds this call waited."}));
        properties.insert("reopened".into(), json!({"type":"object","description":"Present when followup_task reopened a closed or stale handle: how (resumed_session | new_pane_with_summary | new_chat_resumed), previous_pane_id, previous_handle, note.","properties":{"how":{"type":"string"},"previous_pane_id":{"type":["string","null"]},"previous_handle":{"type":["string","null"]},"note":{"type":"string"}}}));
        properties.insert("wake_reason".into(), json!({"type":"string"}));
        properties.insert("result_verified".into(), json!({"type":"boolean","description":"Deprecated: a native completion event was seen. Read verified and guarantees."}));
        properties.insert("model_verified".into(), json!({"type":["boolean","null"],"description":"Deprecated: read guarantees.model.confirmed."}));
        properties.insert("recovery".into(), json!({"type":["object","null"]}));
        properties.insert("receipt".into(), receipt_schema());
    }
    schema
}
