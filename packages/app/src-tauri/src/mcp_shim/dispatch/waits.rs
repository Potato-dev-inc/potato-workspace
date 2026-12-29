//! Orchestrator state and wait/event tools: maps each tool call to its bridge request.

use super::super::*;
use std::sync::mpsc::Receiver;

/// Runs `name` when this family owns it; `None` lets the next family try.
pub(super) fn dispatch(
    name: &str,
    args: &Value,
    _cancel_rx: Option<&Receiver<()>>,
) -> Option<Result<String, String>> {
    let mut known = true;
    let result = run(name, args, &mut known);
    known.then_some(result)
}

fn run(name: &str, args: &Value, known: &mut bool) -> Result<String, String> {
    match name {
        "read_orchestrator_state" => bridge_request("GET", "/orchestrator/state", None),
        "update_orchestrator_state" => Ok(bridge_request(
            "PATCH",
            "/orchestrator/state",
            Some(args.clone()),
        )?),
        "wait_for_panes" => bridge_request("POST", "/panes/wait", Some(args.clone())),
        "wait_for_task" => bridge_request("POST", "/panes/wait/task", Some(args.clone())),
        "wait_for_worker" => bridge_request("POST", "/panes/wait/worker", Some(args.clone())),
        "read_recent_events" => {
            let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(50);
            let pane_id = args.get("pane_id").and_then(Value::as_str);
            let since_id = args.get("since_id").and_then(Value::as_str);
            let types = args
                .get("types")
                .and_then(|value| value.as_array())
                .map(|items| {
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join(",")
                });
            let mut path = format!("/events/recent?limit={limit}");
            if let Some(pane_id) = pane_id {
                path.push_str(&format!("&pane_id={}", encode_path_segment(pane_id)));
            }
            if let Some(since_id) = since_id {
                path.push_str(&format!("&since_id={}", encode_path_segment(since_id)));
            }
            if let Some(types) = types.filter(|value| !value.is_empty()) {
                path.push_str(&format!("&types={}", encode_path_segment(&types)));
            }
            Ok(bridge_request("GET", &path, None)?)
        }
        _ => {
            *known = false;
            Ok(String::new())
        }
    }
}
