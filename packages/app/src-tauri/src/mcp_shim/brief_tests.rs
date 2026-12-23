use super::*;

fn terminal_run() -> Value {
    json!({
        "handle": "h1", "operation_id": "op", "turn_id": "turn-0", "status": "completed",
        "stage": null, "result": "done", "result_capture": "authoritative", "acceptance_status": "not_checked",
        "verified": null, "verified_reason": "No checks were configured.", "prompt": null, "error": null,
        "pane_id": null, "duration_ms": 5, "revision": 3, "next_cursor": 3, "name": null,
        "requested_model": null, "resolved_model": "m1", "model_mismatch": false, "warnings": [],
        "guarantees": {
            "read_only": {"requested": false, "enforcement": "none", "proof": null, "proof_reason": "not_requested"},
            "isolation": {"mode": "project_folder"}, "checks": {"state": "none", "ran": [], "by": "app"},
            "model": {"asked": null, "confirmed": false}
        },
        "receipt": {"build_id": "b", "structured_result": {"summary": "all good"}, "timing": {"total_ms": 9, "warm": false}}
    })
}

fn no_nulls(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Object(o) => o.values().all(no_nulls),
        Value::Array(a) => a.iter().all(no_nulls),
        _ => true,
    }
}

#[test]
fn brief_keeps_what_the_caller_reads_next_and_leaves_out_nulls_and_ids() {
    let mut value = terminal_run();
    apply(&mut value, Shape { brief: true, max_result_chars: None });
    assert_eq!(value["handle"], "h1");
    assert_eq!(value["summary"], "all good");
    assert_eq!(value["model"], "m1");
    assert_eq!(value["next"], json!(["followup_task", "close_agent"]));
    for gone in ["operation_id", "turn_id", "receipt", "build_id", "prompt", "error", "guarantees", "duration_ms"] {
        assert!(value.get(gone).is_none(), "{gone} should be left out: {value}");
    }
    // verified is the one null that stays: it says nothing was verified.
    assert!(value["verified"].is_null() && value.as_object().unwrap().contains_key("verified"));
    let mut rest = value.clone();
    rest.as_object_mut().unwrap().remove("verified");
    assert!(no_nulls(&rest), "{value}");
    assert!(value.to_string().len() < 1200, "{} bytes", value.to_string().len());
}

#[test]
fn brief_shows_only_the_guarantees_that_say_something() {
    let mut run = terminal_run();
    run["guarantees"]["read_only"] = json!({"requested": true, "enforcement": "cli_flag", "proof": "tree_unchanged"});
    run["guarantees"]["checks"] = json!({"state": "passed", "ran": ["command_exits npm test"], "by": "app"});
    run["verified"] = json!(true);
    run["verified_reason"] = Value::Null;
    apply(&mut run, Shape { brief: true, max_result_chars: None });
    assert_eq!(run["guarantees"]["read_only"]["proof"], "tree_unchanged");
    assert_eq!(run["guarantees"]["checks"]["state"], "passed");
    assert!(run["guarantees"].get("isolation").is_none() && run["guarantees"].get("model").is_none());
    assert_eq!(run["verified"], true);
    assert!(run.get("verified_reason").is_none());
}

#[test]
fn full_changes_nothing_unless_a_cap_is_named() {
    let mut value = terminal_run();
    let before = value.clone();
    apply(&mut value, Shape { brief: false, max_result_chars: None });
    assert_eq!(value, before);
}

#[test]
fn a_long_result_is_cut_with_a_handle_to_the_rest() {
    let mut value = terminal_run();
    value["result"] = json!("x".repeat(500));
    apply(&mut value, Shape { brief: false, max_result_chars: Some(200) });
    assert_eq!(value["result"].as_str().unwrap().len(), 200);
    assert_eq!(value["result_truncated"], true);
    assert_eq!(value["result_chars"], 500);
    assert_eq!(value["more"], json!({"tool": "agent_transcript", "args": {"handle": "h1"}}));
    // Brief caps at 12000 by default, so a short result is untouched.
    let mut short = terminal_run();
    apply(&mut short, Shape { brief: true, max_result_chars: None });
    assert!(short.get("result_truncated").is_none() && short.get("more").is_none());
}

#[test]
fn wait_agents_lists_are_shaped_run_by_run() {
    let mut value = json!({"agents": [terminal_run(), terminal_run()], "reason": "completed", "waited_ms": 3});
    apply(&mut value, Shape { brief: true, max_result_chars: None });
    assert_eq!(value["agents"][1]["summary"], "all good");
    assert!(value["agents"][0].get("receipt").is_none());
    assert_eq!(value["reason"], "completed");
}

#[test]
fn the_arguments_are_parsed_and_removed() {
    let mut args = json!({"task": "t", "detail": "brief", "max_result_chars": 500});
    let shape = take_shape("run_agent", &mut args).unwrap().unwrap();
    assert_eq!(shape, Shape { brief: true, max_result_chars: Some(500) });
    assert_eq!(args, json!({"task": "t"}));
    assert!(take_shape("run_agent", &mut json!({"detail": "tiny"})).is_err());
    assert!(take_shape("run_agent", &mut json!({"max_result_chars": 5})).is_err());
    assert_eq!(take_shape("list_agents", &mut json!({"detail": "brief"})).unwrap(), None);
}

/// A chat run as the bridge answers it: the guarantees, the unverified list and the start of the answer said twice.
fn chat_run(answer: &str) -> Value {
    let mut run = terminal_run();
    run["result"] = json!(answer);
    run["verified_note"] = run["verified_reason"].clone();
    run["not_verified"] = json!(["no checks configured"]);
    run["permission_mode"] = json!({"id": "default", "name": "Default", "allows": "Asks first.", "offered": [{"id": "plan", "name": "Plan"}]});
    run["permission_change_pending"] = json!(false);
    run["effort"] = json!("low");
    run["lane_used"] = json!("acp");
    let summary: String = answer.chars().take(600).collect();
    run["receipt"] = json!({
        "backend": "claude", "read_only": "off", "checks": "none configured", "result_capture": "authoritative", "outcome": "completed_unchecked",
        "not_verified": ["no checks configured"], "guarantees": run["guarantees"], "lane_used": "acp", "fallback": null,
        "structured_result": {"summary": format!("{}…", summary.trim_end()), "files_changed": ["src/a.rs"], "checks_run": ["cargo test"], "open_questions": []},
    });
    run
}

#[test]
fn the_default_shape_says_each_thing_once_and_keeps_the_answer_whole() {
    let answer = format!("{} the end", "A long answer. ".repeat(2_000));
    for tool in ["run_agent", "followup_task", "inspect_agent", "answer_prompt", "send_agent"] {
        let mut value = chat_run(&answer);
        let before = value.to_string().len();
        let full = Shape { brief: false, max_result_chars: None };
        assert!(tidy(tool, &mut value, Some(full)));
        println!("{tool}: {} bytes said twice are gone", before - value.to_string().len());
        assert_eq!(value["result"], json!(answer), "{tool}: the answer is never cut by default");
        for gone in ["/verified_note", "/not_verified", "/receipt/guarantees", "/receipt/lane_used", "/receipt/structured_result/summary"] {
            assert!(value.pointer(gone).is_none(), "{tool}: {gone} is said twice");
        }
        for (path, want) in [
            ("/verified_reason", json!("No checks were configured.")),
            ("/receipt/not_verified/0", json!("no checks configured")),
            ("/receipt/outcome", json!("completed_unchecked")),
            ("/receipt/structured_result/files_changed/0", json!("src/a.rs")),
            ("/guarantees/checks/state", json!("none")),
            ("/permission_mode/offered/0/id", json!("plan")),
            ("/effort", json!("low")),
            ("/permission_change_pending", json!(false)),
        ] {
            assert_eq!(value.pointer(path), Some(&want), "{tool}: {path}");
        }
    }
}

#[test]
fn wait_agents_runs_are_tidied_one_by_one_and_a_copy_that_differs_stays() {
    let mut other = chat_run("short");
    other["verified_note"] = json!("something else");
    other["not_verified"] = json!(["another thing"]);
    other["receipt"]["structured_result"]["summary"] = json!("not the answer");
    let mut value = json!({ "agents": [chat_run("short"), other], "reason": "completed" });
    assert!(tidy("wait_agents", &mut value, None));
    assert!(value["agents"][0].get("verified_note").is_none());
    assert_eq!(value["agents"][1]["verified_note"], "something else");
    assert_eq!(value["agents"][1]["not_verified"][0], "another thing");
    assert_eq!(value["agents"][1]["receipt"]["structured_result"]["summary"], "not the answer");
}

#[test]
fn close_agent_answers_in_a_few_hundred_bytes_and_says_where_the_result_is() {
    // The average answer an agent closed on (5.5 KB with the run's own fields).
    let mut usual = chat_run(&"word ".repeat(700));
    let before = usual.to_string().len();
    tidy("close_agent", &mut usual, None);
    println!("close_agent: {before} -> {} bytes", usual.to_string().len());
    let mut value = chat_run(&"word ".repeat(4_000));
    value["status"] = json!("closed");
    value["pane_open"] = json!(false);
    value["receipt"]["worktree"] = json!({"branch": "pm/h1", "state": "unreviewed"});
    assert!(tidy("close_agent", &mut value, None));
    assert_eq!((value["handle"].as_str(), value["status"].as_str(), value["pane_open"].as_bool()), (Some("h1"), Some("closed"), Some(false)));
    assert_eq!(value["result_chars"], 20_000);
    assert_eq!(value["more"], json!({"tool": "inspect_agent", "args": {"handle": "h1"}}));
    assert_eq!(value["worktree"]["state"], "unreviewed", "a worktree left behind is still said");
    // What the output schema requires is there, `verified` also when it is null.
    for key in ["handle", "operation_id", "status", "verified", "revision"] {
        assert!(value.as_object().unwrap().contains_key(key), "{key}");
    }
    assert!(value.get("result").is_none() && value.get("receipt").is_none());
    assert!(value.to_string().len() < 700, "{} bytes: {value}", value.to_string().len());
}

#[test]
fn tools_that_return_no_run_are_left_alone() {
    let mut value = json!({ "receipt": {"not_verified": []}, "verified_note": null, "verified_reason": null });
    let before = value.clone();
    assert!(!tidy("quick_ask", &mut value, None));
    assert_eq!(value, before);
}
