//! Long-poll waits that stream `notifications/progress` while a tool call is blocked.

use super::*;
use puppet_master_app_lib::wait_reasons;

/// The shortest gap between two wait requests when a slice comes back early. A bridge that answers instantly
/// with a non-final reason must not turn the tool program into a hot loop.
const MIN_REQUEST_GAP: Duration = Duration::from_millis(250);
/// The longest that gap grows to: a normal 4-second long poll is never slowed down.
const MAX_REQUEST_GAP: Duration = Duration::from_millis(4_000);
/// The longest `wait_agents` may wait. It is served as 4-second bridge slices, so no single request
/// comes near the bridge's per-request cap.
pub(crate) const MAX_WAIT_AGENTS_MS: u64 = 3_600_000;

/// How long `wait_agents` waits: `timeout_ms`, default 120 s, never more than `MAX_WAIT_AGENTS_MS`.
fn requested_wait_ms(args: &Value) -> u64 {
    optional_number(args, "timeout_ms")
        .unwrap_or(DEFAULT_AGENT_WAIT_MS)
        .min(MAX_WAIT_AGENTS_MS)
}

pub(crate) fn call_tool_with_progress(
    params: Value,
    cancel: Option<std::sync::mpsc::Receiver<()>>,
    token: Option<Value>,
    notifications: Option<std::sync::mpsc::Sender<String>>,
) -> Result<Value, String> {
    // The restart wait reports through this sink; the wait loops below still send their own progress.
    let sink = ProgressSink::from_parts(token.clone(), notifications.clone());
    let context = CallContext { sink: sink.clone(), cancelled: None };
    with_call_context(context, || call_tool_with_progress_inner(params, cancel, token, notifications, sink))
}

fn call_tool_with_progress_inner(
    params: Value,
    cancel: Option<std::sync::mpsc::Receiver<()>>,
    token: Option<Value>,
    notifications: Option<std::sync::mpsc::Sender<String>>,
    sink: Option<ProgressSink>,
) -> Result<Value, String> {
    if let Some(name) = params.get("name").and_then(Value::as_str) {
        ensure_tool_mode(name)?;
    }
    let tool_name = params.get("name").and_then(Value::as_str);
    if tool_name == Some("ask_user") {
        let args = params
            .get("arguments")
            .cloned()
            .unwrap_or_else(|| json!({}));
        return ask_user::run(&args, cancel.as_ref(), token.as_ref(), notifications.as_ref())
            .map(ask_user::wrap);
    }
    if !matches!(tool_name, Some("wait_for_operation") | Some("wait_agents")) {
        return call_tool_with_sink(params, cancel, sink);
    }
    if tool_name == Some("wait_agents") {
        return call_wait_agents_with_progress(params, cancel, token, notifications);
    }
    let args = params
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let id = required_string(&args, "operation_id")?;
    let timeout_ms = optional_number(&args, "timeout_ms").unwrap_or(120_000);
    let mut revision = optional_number(&args, "after_revision").unwrap_or(0);
    let until = args
        .get("until")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let project = args
        .get("project_path")
        .and_then(Value::as_str)
        .map(|p| format!("?project_path={}", encode_path_segment(p)))
        .unwrap_or_default();
    let deadline = std::time::Instant::now() + Duration::from_millis(timeout_ms);
    loop {
        if cancel.as_ref().is_some_and(|rx| rx.try_recv().is_ok()) {
            return Err(REQUEST_CANCELLED_JSON.into());
        }
        let remaining = deadline
            .saturating_duration_since(std::time::Instant::now())
            .as_millis() as u64;
        let mut body = json!({ "after_revision": revision, "timeout_ms": remaining.min(4_000) });
        if let Some(path) = args.get("project_path").cloned() {
            body["project_path"] = path;
        }
        let response = bridge_request(
            "POST",
            &format!("/operations/{}/wait{}", encode_path_segment(&id), project),
            Some(body),
        )?;
        let value: Value = serde_json::from_str(&response)
            .map_err(|e| format!("invalid operation wait response: {e}"))?;
        let snapshot = value.get("snapshot").unwrap_or(&value);
        let next = snapshot
            .get("revision")
            .and_then(Value::as_u64)
            .unwrap_or(revision);
        let status = snapshot
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if next > revision || matches!(status, "completed" | "failed" | "cancelled") {
            let notification = json!({"jsonrpc":"2.0","method":"notifications/progress","params":{"progressToken":token,"progress":next,"message":snapshot}}).to_string();
            if let (Some(sender), Some(_progress_token)) = (&notifications, &token) {
                let _ = sender.send(notification);
            }
        }
        revision = next;
        let matched_state = until
            .iter()
            .any(|candidate| candidate.as_str() == Some(status));
        if matches!(status, "completed" | "failed" | "cancelled")
            || matched_state
            || std::time::Instant::now() >= deadline
        {
            let mut result = value.clone();
            if matched_state {
                result["reason"] = json!("matched_state");
            }
            return Ok(
                json!({"content":[{"type":"text","text":serde_json::to_string_pretty(&result).unwrap_or(response)}],"structuredContent":result}),
            );
        }
    }
}

/// One `wait_agents` call blocks at most this long; the agent is then told to answer the person and wait to be woken.
const WAIT_CAP_MS: u64 = 60_000;
/// After this many timed-out waits in a row on the same handles, the next one returns at once.
const REPEATS_BEFORE_NO_BLOCK: u32 = 2;
const STILL_RUNNING_NEXT: &str = "The helper is still running. Do not poll wait_agents: answer the person now with what you have and keep talking to them. The app wakes you with a note when the helper finishes; then read its result once.";

/// Timed-out waits in a row per handle set (this process serves one agent).
static WAIT_REPEATS: once_cell::sync::Lazy<std::sync::Mutex<std::collections::HashMap<String, u32>>> = once_cell::sync::Lazy::new(Default::default);

/// The wait length to use: the cap, or 0 once the same wait timed out `repeats` times in a row.
fn capped_wait_ms(asked: u64, repeats: u32) -> u64 {
    if repeats >= REPEATS_BEFORE_NO_BLOCK { 0 } else { asked.min(WAIT_CAP_MS) }
}

fn wait_key(args: &Value) -> String {
    let mut handles: Vec<String> = args.get("handles").and_then(Value::as_array).map(|a| a.iter().filter_map(|h| h.as_str().map(str::to_string)).collect()).unwrap_or_default();
    handles.sort();
    handles.join(",")
}

pub(crate) fn call_wait_agents_with_progress(
    mut params: Value,
    cancel: Option<std::sync::mpsc::Receiver<()>>,
    token: Option<Value>,
    notifications: Option<std::sync::mpsc::Sender<String>>,
) -> Result<Value, String> {
    let key = params.get("arguments").map(wait_key).unwrap_or_default();
    let repeats = WAIT_REPEATS.lock().map(|m| m.get(&key).copied().unwrap_or(0)).unwrap_or(0);
    let asked = params.get("arguments").map_or(DEFAULT_AGENT_WAIT_MS, requested_wait_ms);
    if let Some(args) = params.get_mut("arguments").and_then(Value::as_object_mut) {
        args.insert("timeout_ms".into(), json!(capped_wait_ms(asked, repeats)));
    }
    let mut result = call_wait_agents_with(params, cancel, token, notifications, |body| {
        bridge_request("POST", "/agents/wait", Some(body.clone()))
    })?;
    let value = result.get_mut("structuredContent");
    let still = value.as_ref().is_some_and(|v| {
        let reason = v.get("reason").and_then(Value::as_str).unwrap_or_default();
        !wait_reasons::wakes(reason) && v.get("agents").and_then(Value::as_array).is_some_and(|a| a.iter().all(|x| x.get("status").and_then(Value::as_str) == Some("running")))
    });
    if let Ok(mut map) = WAIT_REPEATS.lock() {
        if still { *map.entry(key).or_default() += 1 } else { map.remove(&key); }
    }
    if still {
        if let Some(v) = result.get_mut("structuredContent") {
            v["status"] = json!("still_running");
            v["next_action"] = json!(STILL_RUNNING_NEXT);
            let text = serde_json::to_string_pretty(v).unwrap_or_default();
            result["content"] = json!([{"type":"text","text":text}]);
        }
    }
    Ok(result)
}

/// The loop over bridge slices. `request` is a seam so tests can drive it without a real bridge.
fn call_wait_agents_with<F>(
    params: Value,
    cancel: Option<std::sync::mpsc::Receiver<()>>,
    token: Option<Value>,
    notifications: Option<std::sync::mpsc::Sender<String>>,
    mut request: F,
) -> Result<Value, String>
where
    F: FnMut(&Value) -> Result<String, String>,
{
    let mut args = params
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));
    // `detail` / `max_result_chars` are the shim's own: the bridge never sees them.
    let asked_detail = args.get("detail").is_some();
    let shape = brief::take_shape("wait_agents", &mut args)?;
    let timeout_ms = requested_wait_ms(&args);
    let deadline = std::time::Instant::now() + Duration::from_millis(timeout_ms);
    let mut body = args.clone();
    let mut chunk = 0_u64;
    let mut fast_rounds = 0_u32;
    loop {
        if cancel.as_ref().is_some_and(|rx| rx.try_recv().is_ok()) {
            return Err(REQUEST_CANCELLED_JSON.into());
        }
        let remaining = deadline
            .saturating_duration_since(std::time::Instant::now())
            .as_millis() as u64;
        body["timeout_ms"] = json!(remaining.clamp(1, 4_000));
        let slice_started = std::time::Instant::now();
        let response = request(&body)?;
        let value: Value = serde_json::from_str(&response)
            .map_err(|e| format!("invalid wait_agents response: {e}"))?;
        chunk += 1;
        if let (Some(sender), Some(_progress_token)) = (&notifications, &token) {
            let notification = json!({
                "jsonrpc":"2.0",
                "method":"notifications/progress",
                "params":{"progressToken":token,"progress":chunk,"message":brief_copy(&value)}
            })
            .to_string();
            let _ = sender.send(notification);
        }
        let reason = value
            .get("reason")
            .and_then(Value::as_str)
            .unwrap_or_default();
        // A per-chunk "timeout" only means this 4s slice elapsed; the overall deadline decides. `status` is the
        // word an older app used for a matched state (see `wait_reasons`), so it still ends the wait.
        let terminal = wait_reasons::wakes(reason);
        let agents = value.get("agents").and_then(Value::as_array);
        let any_needs_input = agents.is_some_and(|list| {
            list.iter().any(|agent| {
                agent
                    .get("status")
                    .and_then(Value::as_str)
                    .is_some_and(|s| s == "needs_input" || s == "waiting_input")
            })
        });
        if terminal || any_needs_input || std::time::Instant::now() >= deadline {
            // The bridge only saw the last <=4s slice; report the caller's whole wait instead.
            let mut value = value;
            // Agents still running need only their handle and state: brief unless the caller chose.
            let still_waiting = !asked_detail && !terminal && !any_needs_input;
            match shape {
                Some(shape) if asked_detail || shape.max_result_chars.is_some() => brief::apply(&mut value, shape),
                _ if still_waiting => {
                    brief::apply(&mut value, brief::Shape { brief: true, max_result_chars: None });
                    if let Some(object) = value.as_object_mut() {
                        object.insert("detail".into(), json!("brief"));
                        object.insert("note".into(), json!("Agents still running are listed briefly. Pass detail \"full\" for receipts."));
                    }
                }
                _ => {}
            }
            if let Some(object) = value.as_object_mut() {
                object.insert("requested_wait_ms".into(), json!(timeout_ms));
                object.insert(
                    "waited_ms".into(),
                    json!(timeout_ms.saturating_sub(
                        deadline
                            .saturating_duration_since(std::time::Instant::now())
                            .as_millis() as u64
                    )),
                );
            }
            return Ok(
                json!({"content":[{"type":"text","text":serde_json::to_string_pretty(&value).unwrap_or(response)}],"structuredContent":value}),
            );
        }
        // The slice ended without finishing. If it came back fast, pause before asking again; a normal long poll
        // (about 4 seconds) leaves the gap at zero.
        let elapsed = slice_started.elapsed();
        if elapsed < MIN_REQUEST_GAP {
            fast_rounds = fast_rounds.saturating_add(1);
            let gap = MIN_REQUEST_GAP
                .saturating_mul(1u32 << (fast_rounds - 1).min(4))
                .min(MAX_REQUEST_GAP);
            let pause = gap.saturating_sub(elapsed);
            if pause > Duration::ZERO {
                std::thread::sleep(pause);
            }
        } else {
            fast_rounds = 0;
        }
    }
}

/// A progress message needs the state, not every receipt.
fn brief_copy(value: &Value) -> Value {
    let mut copy = value.clone();
    brief::apply(&mut copy, brief::Shape { brief: true, max_result_chars: None });
    copy
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    fn params(timeout_ms: u64) -> Value {
        json!({"name": "wait_agents", "arguments": {"handles": ["h1"], "timeout_ms": timeout_ms}})
    }

    /// Runs the wait against a scripted bridge. `answers` is consumed in order; the last one repeats.
    fn run(answers: Vec<Value>, timeout_ms: u64) -> (Value, usize, std::time::Duration) {
        let started = Instant::now();
        let mut calls = 0usize;
        let result = call_wait_agents_with(
            params(timeout_ms),
            None,
            None,
            None,
            |_body| {
                let answer = answers.get(calls).or_else(|| answers.last()).expect("an answer");
                calls += 1;
                Ok(answer.to_string())
            },
        )
        .expect("the wait succeeds");
        let structured = result.get("structuredContent").cloned().unwrap_or(Value::Null);
        (structured, calls, started.elapsed())
    }

    /// A slice that did not finish.
    fn unfinished(reason: &str) -> Value {
        json!({"agents": [{"status": "running"}], "reason": reason})
    }

    /// A slice that finished.
    fn finished(reason: &str) -> Value {
        json!({"agents": [{"status": "completed", "result": "pong"}], "reason": reason})
    }

    #[test]
    fn a_wait_is_capped_and_the_third_in_a_row_returns_at_once() {
        assert_eq!(capped_wait_ms(3_600_000, 0), WAIT_CAP_MS);
        assert_eq!(capped_wait_ms(5_000, 1), 5_000);
        assert_eq!(capped_wait_ms(3_600_000, 2), 0);
        assert_eq!(wait_key(&json!({"handles": ["b", "a"]})), "a,b");
    }

    #[test]
    fn a_finished_chat_helper_returns_on_the_first_request() {
        for reason in ["matched_state", "status", "terminal"] {
            let (value, calls, _) = run(vec![finished(reason)], 5_000);
            assert_eq!(calls, 1, "{reason}");
            assert_eq!(value["agents"][0]["result"], "pong", "{reason}");
        }
    }

    #[test]
    fn a_progress_wake_returns_to_the_caller_once() {
        let (value, calls, _) = run(vec![unfinished("revision_changed")], 5_000);
        assert_eq!(calls, 1);
        assert_eq!(value["reason"], "revision_changed");
    }

    #[test]
    fn timeout_keeps_waiting_but_never_spins_and_the_deadline_ends_it() {
        let (value, calls, elapsed) = run(vec![unfinished("timeout")], 600);
        assert_eq!(value["reason"], "timeout");
        assert!(calls <= 5, "{calls} requests in 600 ms");
        assert!(elapsed >= Duration::from_millis(550), "{elapsed:?}");
    }

    #[test]
    fn background_keeps_waiting_but_never_spins() {
        let (value, calls, elapsed) = run(vec![unfinished("background")], 600);
        assert_eq!(value["reason"], "background");
        assert!(calls <= 5, "{calls} requests in 600 ms");
        assert!(elapsed >= Duration::from_millis(550), "{elapsed:?}");
    }

    #[test]
    fn background_then_the_real_reply_returns_the_reply_once() {
        let (value, calls, _) = run(vec![unfinished("background"), finished("matched_state")], 5_000);
        assert_eq!(calls, 2);
        assert_eq!(value["agents"][0]["result"], "pong");
        assert_eq!(value["reason"], "matched_state");
    }

    #[test]
    fn a_wait_of_up_to_an_hour_is_sliced_into_short_bridge_requests() {
        assert_eq!(requested_wait_ms(&json!({})), DEFAULT_AGENT_WAIT_MS);
        assert_eq!(requested_wait_ms(&json!({"timeout_ms": 3_600_000})), 3_600_000);
        assert_eq!(requested_wait_ms(&json!({"timeout_ms": 99_000_000})), MAX_WAIT_AGENTS_MS);
        // Two slices come back unfinished, the third finishes: one call, three bridge requests, each
        // at most one 4-second slice, so the bridge cap never applies to the hour.
        let answers = [unfinished("timeout"), unfinished("timeout"), finished("matched_state")];
        let mut slices: Vec<u64> = Vec::new();
        let result = call_wait_agents_with(params(3_600_000), None, None, None, |body| {
            slices.push(body["timeout_ms"].as_u64().unwrap_or(0));
            Ok(answers[(slices.len() - 1).min(answers.len() - 1)].to_string())
        })
        .expect("the wait succeeds");
        assert_eq!(slices.len(), 3, "{slices:?}");
        assert!(slices.iter().all(|ms| (1..=4_000).contains(ms)), "{slices:?}");
        assert_eq!(result["structuredContent"]["reason"], "matched_state");
        assert_eq!(result["structuredContent"]["requested_wait_ms"], 3_600_000);
    }

    #[test]
    fn a_slow_slice_is_not_delayed_further() {
        // The fake pauses like a real 4-second long poll would; the backoff must not add to it.
        let started = Instant::now();
        let mut calls = 0usize;
        let result = call_wait_agents_with(params(400), None, None, None, |_body| {
            calls += 1;
            if calls == 1 {
                std::thread::sleep(Duration::from_millis(120));
            }
            Ok(finished("matched_state").to_string())
        })
        .expect("the wait succeeds");
        assert_eq!(calls, 1);
        assert!(started.elapsed() < Duration::from_millis(1_000));
        assert_eq!(result["structuredContent"]["reason"], "matched_state");
    }

    #[test]
    fn a_timeout_lists_running_agents_briefly_unless_the_caller_asks_for_full() {
        let big = json!({"agents": [{"handle": "h1", "status": "running", "stage": "working", "name": "a", "next_cursor": 4, "receipt": {"build_id": "b"}, "operation_id": "op"}], "reason": "timeout"});
        let run = |args: Value| {
            let params = json!({"name": "wait_agents", "arguments": args});
            call_wait_agents_with(params, None, None, None, |_| Ok(big.to_string())).expect("ok")["structuredContent"].clone()
        };
        let brief = run(json!({"handles": ["h1"], "timeout_ms": 50}));
        assert_eq!(brief["detail"], "brief");
        assert!(brief["agents"][0].get("receipt").is_none() && brief["agents"][0].get("operation_id").is_none());
        assert_eq!(brief["agents"][0]["next_cursor"], 4);
        assert_eq!(brief["agents"][0]["name"], "a");
        let full = run(json!({"handles": ["h1"], "timeout_ms": 50, "detail": "full"}));
        assert!(full["agents"][0].get("receipt").is_some() && full.get("note").is_none());
    }
}
