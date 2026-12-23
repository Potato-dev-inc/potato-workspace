//! Receipts for helper ends (`POST /agents/ack`). The app drops the finish note of a helper only when the answer that carries its
//! end went out to the agent: a cancelled call, or one this program gave up on, sends no receipt and the note still comes.

use super::*;
use std::sync::{Arc, Mutex};

/// Under the app's gap between two waits (`owed.rs`, 2 s).
const HOLD_EVERY: Duration = Duration::from_millis(700);

thread_local! {
    static NOTED: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
}

/// The runs in a tool answer that have ended.
fn ended(answer: &Value) -> Vec<String> {
    let runs = ["agents", "runs"].iter().find_map(|key| answer.get(key).and_then(Value::as_array));
    runs.map_or(std::slice::from_ref(answer), Vec::as_slice)
        .iter()
        .filter(|run| matches!(run["status"].as_str(), Some("completed" | "failed" | "cancelled")))
        .filter_map(|run| run["handle"].as_str().map(str::to_string))
        .collect()
}

fn send(handles: &[String], got: bool) {
    if !handles.is_empty() {
        // One try, no wait for the app: without a receipt the agent gets one note too many.
        let _ = bridge_request_once("POST", "/agents/ack", Some(json!({ "handles": handles, "got": got })));
    }
}

/// Remembers the ends in the answer of the call this thread serves.
pub(super) fn note(tool: &str, answer: Option<&Value>) {
    // Only the tools that carry the result; a list of agents does not.
    let carries = matches!(tool, "run_agent" | "run_agents" | "wait_agents" | "followup_task" | "send_agent" | "send_message" | "inspect_agent");
    let handles = answer.filter(|_| carries).map(ended).unwrap_or_default();
    NOTED.with(|slot| *slot.borrow_mut() = handles);
}

/// The answer of this thread's call went out.
pub(super) fn send_noted() {
    send(&NOTED.with(|slot| slot.take()), true);
}

/// Ends this call already has while it still works on its answer: no note goes out for them until it is dropped or cancelled.
pub(super) struct Hold(Arc<Mutex<Vec<String>>>);

impl Hold {
    pub(super) fn of(answer: &str) -> Hold {
        let held = Hold(Arc::default());
        held.add(answer);
        let (list, session, context) = (Arc::downgrade(&held.0), current_mcp_session_id(), current_call_context());
        std::thread::spawn(move || {
            if let Some(session) = session {
                set_mcp_session_id(session);
            }
            with_call_context(context, || {
                while let Some(list) = list.upgrade().filter(|_| !call_cancelled()) {
                    let handles = list.lock().map(|l| l.clone()).unwrap_or_default();
                    drop(list);
                    send(&handles, false);
                    std::thread::sleep(HOLD_EVERY);
                }
            });
        });
        held
    }

    pub(super) fn add(&self, answer: &str) {
        if let (Ok(answer), Ok(mut list)) = (serde_json::from_str::<Value>(answer), self.0.lock()) {
            list.extend(ended(&answer));
        }
    }
}
