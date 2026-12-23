//! Helpers run as chats by default: the `auto` lane really starts a chat (it used to be refused by the gate and fall
//! back to the terminal every time), what falls back to the terminal and why, and what a chat run proves (its
//! receipt and checks). Fake agent, real processes and pipes; the agent facts come from a test lookup, so nothing
//! depends on the machine's settings.

use std::path::PathBuf;

use serde_json::{json, Value};

use super::lanes::LaneNote;
use super::surface::{self, intercept, intercept_noted_with, LaneLookup};
use pm_core::test_support::chat_rig::{agents, conversations_in, deps_for};
use super::{get, StartDeps};
use crate::acp::config::{AgentConfig, HostEnv};
use crate::acp::conversations::Conversations;
use crate::acp::lane::RunLane;
use crate::operations::OperationError;

type Outcome = (Option<Result<Value, OperationError>>, Option<LaneNote>);

/// The facts about the agent the lane decision asks for, set by each test. Nothing is saved on disk.
struct Lookup {
    dir: PathBuf,
    labs: bool,
    definition: bool,
    installed: bool,
    saved: Option<RunLane>,
    /// The installed OpenCode's major version; `opencode` then stands for the fake agent.
    major: Option<u32>,
    /// The fake agent's options (`acp::fake_agent`, plus `read_only=` of `workspace_tests::agents`).
    opts: String,
    /// The definition says the terminal is no way out (`chat_only`).
    chat_only: bool,
    /// Settings > Agents > Show terminals.
    terminals: bool,
}

impl Lookup {
    /// The fake agent's second id (`id=` in its options).
    fn alias(&self) -> Option<&str> {
        self.opts.split(';').find_map(|pair| pair.strip_prefix("id="))
    }
}

impl LaneLookup for Lookup {
    fn labs_on(&self) -> bool {
        self.labs
    }
    fn config_for(&self, agent: &str) -> Option<AgentConfig> {
        ((agent == "fake" || self.alias() == Some(agent) || (agent == "opencode" && self.major.is_some())) && self.definition).then(|| {
            let mut cfg = agents(&self.opts, &self.dir).0[self.alias().filter(|a| *a == agent).unwrap_or("fake")].as_ref().clone();
            cfg.chat_only = self.chat_only;
            cfg
        })
    }
    fn saved(&self, _: &str) -> Option<RunLane> {
        self.saved
    }
    fn adapter_installed(&self, _: &AgentConfig, _: &dyn HostEnv) -> bool {
        self.installed
    }
    fn opencode_major(&self) -> Option<u32> {
        self.major
    }
    fn terminals_shown(&self) -> bool {
        self.terminals
    }
}

struct Fx {
    dir: PathBuf,
    deps: StartDeps,
    lookup: Lookup,
    _conversations: Conversations,
}

impl Fx {
    fn new() -> Fx {
        Fx::with_opts("")
    }

    fn with_opts(opts: &str) -> Fx {
        let dir = std::env::temp_dir().join(format!("pm-acp-auto-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let conversations = conversations_in(&dir, opts);
        let deps = deps_for(&dir, &conversations);
        let lookup = Lookup { dir: dir.clone(), labs: true, definition: true, installed: true, saved: None, major: None, opts: opts.to_string(), chat_only: false, terminals: true };
        Fx { dir, deps, lookup, _conversations: conversations }
    }

    fn run(&self, extra: Value) -> Outcome {
        self.run_as(extra, None)
    }

    fn run_as(&self, extra: Value, session: Option<&str>) -> Outcome {
        let mut body = json!({ "task": "stream 2", "agent_type": "fake", "project_path": self.dir.to_string_lossy(), "wait_ms": 20000 });
        for (key, value) in extra.as_object().cloned().unwrap_or_default() {
            body[key] = value;
        }
        intercept_noted_with("POST", &["agents", "run"], "", body.to_string().as_bytes(), &self.deps, session, &self.lookup)
    }

    fn call(&self, method: &str, segments: &[&str], body: Value) -> Value {
        intercept(method, segments, "", body.to_string().as_bytes(), &self.deps, None).expect("a chat's route").expect("answered")
    }

    fn panes(&self) -> usize {
        self.deps.registry.lock().panes.len()
    }
}

impl Drop for Fx {
    fn drop(&mut self) {
        for pane in self.deps.registry.lock().panes.keys().cloned().collect::<Vec<_>>() {
            if let Some(chat) = get(&pane) {
                chat.retire();
            }
        }
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn answer(outcome: Outcome) -> Value {
    outcome.0.expect("a chat took it").expect("and answered")
}

#[test]
fn with_no_lane_and_nothing_saved_a_helper_runs_as_a_chat() {
    let fx = Fx::new();
    let (reply, note) = fx.run(json!({}));
    assert!(note.is_none(), "the terminal is not involved");
    let view = reply.expect("a chat took it").expect("and answered");
    assert_eq!(view["lane"], "acp");
    assert_eq!(view["lane_used"], "acp");
    assert!(view["lane_reason"].as_str().unwrap().starts_with("auto:"), "{view}");
    assert_eq!(view["status"], "completed");
    assert_eq!(view["result"], "w0 w1 ");
    assert!(get(view["handle"].as_str().unwrap()).is_some(), "the handle is a live chat");
}

#[test]
fn it_falls_back_to_the_terminal_and_says_why() {
    type Tweak = Box<dyn Fn(&mut Fx)>;
    let cases: Vec<(&str, Tweak, Value, &str)> = vec![
        ("no definition", Box::new(|fx| fx.lookup.definition = false), json!({}), "no chat (ACP) way"),
        ("add-on missing", Box::new(|fx| fx.lookup.installed = false), json!({}), "add-on"),
        ("labs off", Box::new(|fx| fx.lookup.labs = false), json!({}), "off in Labs"),
        ("headless", Box::new(|_| {}), json!({ "headless": true }), "background"),
        ("isolation", Box::new(|_| {}), json!({ "isolation": "worktree" }), "isolation"),
        ("saved terminal", Box::new(|fx| fx.lookup.saved = Some(RunLane::Terminal)), json!({}), "terminal"),
        ("explicit terminal", Box::new(|_| {}), json!({ "lane": "terminal" }), "terminal"),
    ];
    for (name, tweak, extra, reason) in cases {
        let mut fx = Fx::new();
        tweak(&mut fx);
        let (reply, note) = fx.run(extra);
        assert!(reply.is_none(), "{name}: the terminal runs it");
        let note = note.unwrap_or_else(|| panic!("{name}: the terminal run is explained"));
        assert_eq!(note.used, "terminal", "{name}");
        assert!(note.reason.contains(reason), "{name}: {}", note.reason);
        assert_eq!(fx.panes(), 0, "{name}: no chat was started");
    }
}

#[test]
fn with_show_terminals_off_nothing_falls_back_to_the_terminal() {
    let mut fx = Fx::new();
    fx.lookup.terminals = false;
    let view = answer(fx.run(json!({ "lane": "terminal" })));
    assert_eq!(view["lane_used"], "acp", "{view}");
    // A chat that cannot take the model is an error, not a terminal run; a missing add-on says why.
    let (reply, note) = fx.run(json!({ "model": "no-such-model-1017" }));
    assert!(note.is_none());
    assert_eq!(reply.expect("the chat answers").expect_err("an error").code, "UNKNOWN_MODEL");
    fx.lookup.installed = false;
    let (reply, note) = fx.run(json!({}));
    assert!(note.is_none());
    assert_eq!(reply.expect("refused").expect_err("an error").code, "TERMINALS_OFF");
}

#[test]
fn a_model_the_agent_does_not_offer_falls_back_unless_the_definition_says_chat_only() {
    let fx = Fx::new();
    let (reply, note) = fx.run(json!({ "model": "no-such-model-1017" }));
    assert!(reply.is_none() && note.is_some_and(|n| n.used == "terminal" && n.reason.contains("could not start")), "an ordinary agent still gets the terminal");
    let mut only = Fx::new();
    only.lookup.chat_only = true;
    let (reply, note) = only.run(json!({ "model": "no-such-model-1017" }));
    let error = reply.expect("the chat answers").expect_err("a plain error, not the terminal");
    assert!(note.is_none());
    assert_eq!(error.code, "UNKNOWN_MODEL");
    assert!(error.context.get("fallback").is_none(), "{:?}", error.context);
}

#[test]
fn a_stale_helper_default_model_is_dropped_with_a_note_and_the_chat_still_starts() {
    let mut fx = Fx::new();
    fx.lookup.chat_only = true;
    let view = answer(fx.run(json!({ "model": "no-such-model-1017", "model_from_helper_default": true })));
    assert_eq!(view["status"], "completed", "{view}");
    assert!(get(view["handle"].as_str().unwrap()).is_some());
}

#[test]
fn several_terminal_only_options_are_all_named_in_the_reason() {
    let fx = Fx::new();
    let (reply, note) = fx.run(json!({ "isolation": "worktree", "locks": ["file:a"], "budget_turns": 3, "allow_shell": true }));
    assert!(reply.is_none());
    let reason = note.unwrap().reason;
    for field in ["isolation", "locks", "budget_turns", "allow_shell"] {
        assert!(reason.contains(field), "{reason}");
    }
}

#[test]
fn asking_for_a_chat_with_a_terminal_only_option_is_chat_cannot_do_when_strict() {
    let fx = Fx::new();
    for (extra, field) in [
        (json!({ "read_only": true }), "read_only"),
        (json!({ "backup_agents": ["claude"] }), "backup_agents"),
        (json!({ "scope": "src only" }), "scope"),
        (json!({ "context_policy": "resume" }), "context_policy"),
    ] {
        let mut extra = extra;
        extra["lane"] = json!("acp");
        extra["strict"] = json!(true);
        let (reply, note) = fx.run(extra);
        let error = reply.expect("ours").expect_err("refused");
        assert_eq!(error.code, "CHAT_CANNOT_DO");
        assert!(!error.recoverable);
        assert!(error.message.contains(field), "{}", error.message);
        assert_eq!(error.context["try"]["tool"], "run_agent");
        assert_eq!(error.context["try"]["tool"], "run_agent");
        assert!(note.is_none());
    }
    assert_eq!(fx.panes(), 0, "nothing was started");
}

#[test]
fn asking_for_a_chat_with_a_terminal_only_option_runs_in_the_terminal_and_says_so() {
    let fx = Fx::new();
    for (extra, field) in [(json!({ "isolation": "worktree" }), "isolation"), (json!({ "backup_agents": ["claude"] }), "backup_agents")] {
        let mut extra = extra;
        extra["lane"] = json!("acp");
        let (reply, note) = fx.run(extra);
        assert!(reply.is_none(), "the terminal runs it");
        let note = note.expect("explained");
        assert_eq!(note.used, "terminal");
        let adjusted = &note.adjusted[0];
        assert_eq!((adjusted["field"].as_str(), adjusted["asked"].as_str(), adjusted["used"].as_str()), (Some("lane"), Some("acp"), Some("terminal")));
        assert!(adjusted["why"].as_str().unwrap().contains(field), "{adjusted}");
        assert_eq!(note.to_value()["adjusted"][0]["used"], "terminal");
    }
    assert_eq!(fx.panes(), 0);
}

#[test]
fn options_a_chat_honours_do_not_send_it_to_the_terminal() {
    let fx = Fx::new();
    let view = answer(fx.run(json!({ "role": "reviewer", "structured_result": true, "context_policy": "packet", "isolation": "none", "locks": [], "model": "b" })));
    assert_eq!(view["lane_used"], "acp");
    assert_eq!(view["model"], "b");
}

#[test]
fn a_chats_receipt_says_what_was_not_checked() {
    let fx = Fx::new();
    let view = answer(fx.run(json!({ "model": "b" })));
    let receipt = &view["receipt"];
    assert_eq!(receipt["backend"], "acp");
    assert_eq!(receipt["outcome"], "completed_unchecked");
    assert_eq!(receipt["checks"], "none configured");
    assert_eq!(receipt["read_only"], "off");
    assert_eq!(receipt["result_capture"], "authoritative");
    assert_eq!(receipt["model"], "b", "the model the agent confirmed");
    assert_eq!(receipt["lane_used"], "acp");
    assert_eq!(receipt["account_source"], "cli_login");
    assert!(receipt["build_id"].as_str().is_some_and(|b| !b.is_empty()));
    let unverified: Vec<&str> = receipt["not_verified"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
    // The test agent has no read-only way, so the receipt also says so from the start.
    assert_eq!(unverified[0], "no checks configured", "the confirmed model is not listed as unverified");
    assert!(unverified[1..].iter().all(|line| line.starts_with("read-only cannot be enforced")), "{unverified:?}");
    assert!(receipt.get("standby_used").is_none(), "no warm chat was used");
}

#[test]
fn a_passing_check_makes_the_outcome_passed_checks_and_a_failing_one_failed_checks() {
    let fx = Fx::new();
    let pass = answer(fx.run(json!({ "checks": [{ "type": "result_contains", "text": "w1" }] })));
    assert_eq!(pass["receipt"]["outcome"], "passed_checks");
    assert_eq!(pass["receipt"]["checks"], "1/1 passed");
    assert_eq!(pass["acceptance_status"], "passed");
    assert_eq!(pass["checks"][0]["passed"], true);
    assert_eq!(pass["status"], "completed");

    let fail = answer(fx.run(json!({ "checks": [{ "type": "result_contains", "text": "never said" }] })));
    assert_eq!(fail["receipt"]["outcome"], "failed_checks");
    assert_eq!(fail["receipt"]["checks"], "0/1 passed");
    assert_eq!(fail["acceptance_status"], "failed");
    assert_eq!(fail["status"], "failed", "a failing check fails the run like the terminal's");
    assert_eq!(fail["error"]["code"], "ACCEPTANCE_FAILED");
    assert_eq!(fail["result"], "w0 w1 ", "the reply is still there");
}

#[test]
fn checks_run_once_per_turn_and_a_followup_can_replace_them() {
    let fx = Fx::new();
    let marker = fx.dir.join("ran.txt");
    let script = format!("echo x >> {}", marker.to_string_lossy().replace('\\', "/"));
    let command: Vec<String> = if cfg!(windows) { vec!["cmd".into(), "/C".into(), script] } else { vec!["sh".into(), "-c".into(), script] };
    let first = answer(fx.run(json!({ "checks": [{ "type": "command_exits", "command": command }] })));
    assert_eq!(first["receipt"]["outcome"], "passed_checks", "{first}");
    let handle = first["handle"].as_str().unwrap().to_string();
    for _ in 0..3 {
        let waited = fx.call("POST", &["agents", "wait"], json!({ "handles": [handle], "wait_ms": 2000 }));
        assert_eq!(waited["agents"][0]["receipt"]["outcome"], "passed_checks");
        fx.call("GET", &["agents", &handle], Value::Null);
    }
    assert_eq!(std::fs::read_to_string(&marker).unwrap().lines().count(), 1, "the command ran once for the turn");

    let next = fx.call("POST", &["agents", "followup"], json!({ "handle": handle, "task": "stream 1", "wait_ms": 20000, "checks": [{ "type": "result_contains", "text": "nope" }] }));
    assert_eq!(next["receipt"]["outcome"], "failed_checks", "the new checks replaced the old: {next}");
    assert_eq!(std::fs::read_to_string(&marker).unwrap().lines().count(), 1, "the old command did not run again");
}

#[test]
fn a_bad_check_is_the_callers_mistake_not_a_reason_for_the_terminal() {
    let fx = Fx::new();
    let (reply, note) = fx.run(json!({ "checks": [{ "type": "file_exists", "path": "/etc/passwd" }] }));
    assert_eq!(reply.expect("ours").expect_err("refused").code, "INVALID_ARGUMENT");
    assert!(note.is_none());
    assert_eq!(fx.panes(), 0);
}

#[test]
fn the_same_idempotency_key_returns_the_chat_it_started() {
    let fx = Fx::new();
    let key = format!("key-{}", uuid::Uuid::new_v4());
    let first = answer(fx.run_as(json!({ "idempotency_key": key }), Some("session-K")));
    let again = answer(fx.run_as(json!({ "idempotency_key": key }), Some("session-K")));
    assert_eq!(first["handle"], again["handle"]);
    assert_eq!(fx.panes(), 1, "one chat, not two");
    // Another session with the same key is another caller.
    let other = answer(fx.run_as(json!({ "idempotency_key": key }), Some("session-L")));
    assert_ne!(first["handle"], other["handle"]);
}

#[test]
fn a_warm_chat_is_named_in_the_receipt() {
    let fx = Fx::new();
    let view = answer(fx.run(json!({})));
    let chat = get(view["handle"].as_str().unwrap()).unwrap();
    chat.set_warm_claimed(true);
    assert_eq!(surface::view(&chat)["receipt"]["standby_used"], true);
}

#[test]
fn the_receipt_lists_a_requested_model_the_agent_did_not_confirm() {
    use super::receipt::{build, ReceiptInputs};
    let no_facts = super::receipt::ResultFacts::default();
    let inputs = |requested, in_use| ReceiptInputs {
        status: "completed",
        final_turn: true,
        checks_total: 0,
        results: None,
        reply: Some("done"),
        requested_model: requested,
        model_in_use: in_use,
        account: None,
        account_source: None,
        lane_note: None,
        warm: false,
        read_only: false,
        read_only_enforcement: "permission_reject",
        read_only_proof: None,
        read_only_cannot: None,
        checks: &[],
        facts: &no_facts,
    };
    let unconfirmed = "model not confirmed".to_string();
    assert!(build(&inputs(Some("fast-1"), Some("slow-2"))).not_verified.contains(&unconfirmed));
    assert!(build(&inputs(Some("fast-1"), None)).not_verified.contains(&unconfirmed));
    assert!(!build(&inputs(Some("fast-1"), Some("Fast-1"))).not_verified.contains(&unconfirmed));
    assert!(!build(&inputs(None, Some("slow-2"))).not_verified.contains(&unconfirmed));
}

#[test]
fn the_structured_result_is_built_from_the_reply_and_the_facts() {
    use super::receipt::{build, ReceiptInputs, ResultFacts};
    let facts = ResultFacts { files_changed: vec!["a.rs".into()], commands: vec!["cargo test".into()], open_questions: vec![] };
    let receipt = build(&ReceiptInputs {
        status: "completed",
        final_turn: true,
        checks_total: 0,
        results: None,
        reply: Some("All done."),
        requested_model: None,
        model_in_use: None,
        account: Some("work"),
        account_source: Some("helper_default"),
        lane_note: None,
        warm: false,
        read_only: false,
        read_only_enforcement: "permission_reject",
        read_only_proof: None,
        read_only_cannot: None,
        checks: &[],
        facts: &facts,
    });
    assert_eq!(receipt.result_capture, "authoritative");
    let result = receipt.structured_result.unwrap();
    assert_eq!(result["summary"], "All done.");
    assert_eq!(result["files_changed"][0], "a.rs");
    assert_eq!(result["checks_run"][0], "cargo test");
    assert_eq!((receipt.account_used.as_deref(), receipt.account_source.as_str()), (Some("work"), "helper_default"));
}

#[test]
fn with_opencode_2_a_native_run_goes_to_the_opencode_chat_and_says_so() {
    let mut fx = Fx::new();
    fx.lookup.major = Some(2);
    let (reply, note) = fx.run(json!({ "agent_type": "opencode_native" }));
    assert!(note.is_none(), "the terminal is not involved");
    let view = reply.expect("a chat took it").expect("and answered");
    assert_eq!(view["lane_used"], "acp");
    assert!(view["lane_reason"].as_str().unwrap().contains("OpenCode 2.x has no native terminal agent"), "{view}");
}

#[test]
fn with_opencode_2_a_demanded_terminal_for_the_native_agent_is_a_clear_error_when_strict() {
    let mut fx = Fx::new();
    fx.lookup.major = Some(2);
    let (reply, _) = fx.run(json!({ "agent_type": "opencode_native", "lane": "terminal", "strict": true }));
    let error = reply.expect("answered").unwrap_err();
    assert_eq!(error.code, "OPENCODE_NATIVE_UNAVAILABLE");
    assert!(error.message.contains("not available with OpenCode 2.x"), "{}", error.message);
    assert_eq!(error.context["try"]["args"]["agent_type"], "opencode_native");
    assert!(error.context["try"]["args"].get("lane").is_none() || error.context["try"]["args"]["lane"] == "acp", "{}", error.context);
}

#[test]
fn with_opencode_2_a_demanded_terminal_for_the_native_agent_runs_as_a_chat_and_says_so() {
    let mut fx = Fx::new();
    fx.lookup.major = Some(2);
    let view = answer(fx.run(json!({ "agent_type": "opencode_native", "lane": "terminal" })));
    assert_eq!(view["lane_used"], "acp");
    assert_eq!(view["adjusted"][0]["asked"], "terminal");
    assert_eq!(view["adjusted"][0]["used"], "acp");
}

#[test]
fn with_opencode_1_the_native_agent_is_left_to_the_terminal_path() {
    let mut fx = Fx::new();
    fx.lookup.major = Some(1);
    let (reply, note) = fx.run(json!({ "agent_type": "opencode_native" }));
    assert!(reply.is_none() || note.is_some(), "untouched: no chat was started for opencode_native");
    assert_eq!(fx.panes(), 0);
}

// ---- read-only chats ------------------------------------------------------------------------------------------

fn handle_of(view: &Value) -> String {
    view["handle"].as_str().unwrap().to_string()
}

fn follow(fx: &Fx, handle: &str, task: &str) -> Value {
    fx.call("POST", &["agents", "followup"], json!({ "handle": handle, "task": task, "wait_ms": 20000 }))
}

#[test]
fn a_read_only_chat_rejects_edits_and_file_writes_allows_reads_and_the_receipt_says_enforced() {
    let fx = Fx::with_opts("modes=1;read_only=plan");
    let (reply, note) = fx.run(json!({ "read_only": true, "task": "mode" }));
    assert!(note.is_none(), "an agent with no terminal read-only runs read-only as a chat");
    let view = reply.expect("a chat took it").expect("and answered");
    assert_eq!(view["lane_used"], "acp");
    assert_eq!(view["result"], "mode:plan", "the agent's own read-only mode was picked before the first message");
    assert_eq!(view["receipt"]["read_only"], "enforced");
    let handle = handle_of(&view);

    // Every tool that is not a read is rejected by this app, without a question to anyone.
    for kind in ["edit", "delete", "move", "execute", "other", "switch_mode"] {
        let view = follow(&fx, &handle, &format!("permkind {kind}"));
        assert_eq!(view["status"], "completed", "{kind}: the agent was answered, not parked: {view}");
        assert_eq!(view["result"], format!("asked:{kind} outcome:selected option:reject_once"), "{kind}");
    }
    // A file write is never served.
    let view = follow(&fx, &handle, "fswrite");
    let result = view["result"].as_str().unwrap();
    assert!(result.starts_with("fs-error:-32601") && result.contains("read-only"), "{result}");
    // A read is not rejected: it is the normal question, open for an answer.
    let view = follow(&fx, &handle, "permkind read");
    assert_eq!(view["status"], "waiting_input", "{view}");
    assert_eq!(view["prompt"]["tool_kind"], "read");
    assert_eq!(view["receipt"]["read_only"], "enforced");
    let _ = fx.call("POST", &["agents", "cancel"], json!({ "handle": handle }));
}

#[test]
fn a_chat_that_is_not_read_only_still_parks_an_edit_question() {
    let fx = Fx::with_opts("read_only=plan_ask");
    let view = answer(fx.run(json!({ "task": "permkind edit", "wait_ms": 3000 })));
    assert_eq!(view["status"], "waiting_input", "{view}");
    assert_eq!(view["receipt"]["read_only"], "off");
    let _ = fx.call("POST", &["agents", "cancel"], json!({ "handle": handle_of(&view) }));
}

// ---- auto_approve: "reads" -------------------------------------------------------------------------------------

#[test]
fn auto_approve_reads_answers_reads_allow_once_and_logs_them_in_the_receipt() {
    let fx = Fx::with_opts("read_only=plan_ask");
    let view = answer(fx.run(json!({ "auto_approve": "reads", "task": "permkind read", "wait_ms": 20000 })));
    assert_eq!(view["status"], "completed", "a read did not park the turn: {view}");
    assert_eq!(view["result"], "asked:read outcome:selected option:allow_once");
    assert_eq!(view["auto_approve"], "reads");
    assert_eq!(view["receipt"]["auto_approved"][0]["kind"], "read", "{view}");
    let handle = handle_of(&view);
    for kind in ["search", "fetch", "think"] {
        let next = follow(&fx, &handle, &format!("permkind {kind}"));
        assert_eq!(next["result"], format!("asked:{kind} outcome:selected option:allow_once"), "{kind}");
    }
    assert_eq!(follow(&fx, &handle, "permkind read")["auto_approved"].as_array().unwrap().len(), 5);
}

#[test]
fn auto_approve_reads_never_answers_an_edit_or_a_command_they_still_park() {
    let fx = Fx::with_opts("read_only=plan_ask");
    for kind in ["edit", "execute", "delete", "move", "other"] {
        let view = answer(fx.run(json!({ "auto_approve": "reads", "task": format!("permkind {kind}"), "wait_ms": 3000 })));
        assert_eq!(view["status"], "waiting_input", "{kind} must wait for a person: {view}");
        assert_eq!(view["prompt"]["tool_kind"], kind);
        assert_eq!(view["auto_approved"], json!([]));
        let _ = fx.call("POST", &["agents", "cancel"], json!({ "handle": handle_of(&view) }));
    }
}

#[test]
fn without_auto_approve_a_read_still_parks_and_a_bigger_ask_is_refused() {
    let fx = Fx::with_opts("read_only=plan_ask");
    let view = answer(fx.run(json!({ "task": "permkind read", "wait_ms": 3000 })));
    assert_eq!(view["status"], "waiting_input", "{view}");
    assert_eq!(view["auto_approve"], "ask");
    let _ = fx.call("POST", &["agents", "cancel"], json!({ "handle": handle_of(&view) }));
    let fx = Fx::with_opts("read_only=plan_ask");
    let (reply, _) = fx.run(json!({ "auto_approve": "project_edits", "task": "hi" }));
    let error = reply.expect("ours").expect_err("refused");
    assert_eq!(error.code, "INVALID_ARGUMENT");
    assert_eq!(fx.panes(), 0, "nothing was started");
}

#[test]
fn a_read_only_chat_with_auto_approve_reads_still_rejects_edits() {
    let fx = Fx::with_opts("read_only=ask");
    let view = answer(fx.run(json!({ "read_only": true, "auto_approve": "reads", "task": "permkind execute" })));
    assert_eq!(view["result"], "asked:execute outcome:selected option:reject_once");
}

#[test]
fn the_agents_session_modes_are_used_when_it_has_no_mode_setting() {
    let fx = Fx::with_opts("modes=2;read_only=plan");
    let view = answer(fx.run(json!({ "read_only": true, "task": "mode" })));
    assert_eq!(view["result"], "mode:plan");
    assert_eq!(view["receipt"]["read_only"], "enforced");
}

#[test]
fn an_agent_that_runs_tools_unasked_and_has_no_read_only_mode_is_refused_and_nothing_starts() {
    // Needs its own mode (it does not ask before every tool), and the fake offers none.
    let fx = Fx::with_opts("read_only=plan");
    let (reply, _) = fx.run(json!({ "read_only": true }));
    let error = reply.expect("ours").expect_err("refused");
    assert_eq!(error.code, "READ_ONLY_UNSUPPORTED");
    assert!(error.message.contains("nothing was started"), "{}", error.message);
    assert_eq!(fx.panes(), 0);
    // An agent that asks before every tool is guarded by the permission rejection alone.
    let fx = Fx::with_opts("read_only=ask");
    let view = answer(fx.run(json!({ "read_only": true, "task": "permkind execute" })));
    assert_eq!(view["receipt"]["read_only"], "enforced");
    assert_eq!(view["result"], "asked:execute outcome:selected option:reject_once");
}

#[test]
fn an_agent_with_no_read_only_chat_is_never_started_read_only_and_the_refusal_says_what_works() {
    let fx = Fx::new();
    let (reply, _) = fx.run(json!({ "read_only": true, "lane": "acp", "strict": true }));
    let error = reply.expect("ours").expect_err("refused");
    assert_eq!(error.code, "CHAT_CANNOT_DO");
    assert!(error.message.contains("cannot enforce read_only") && error.message.contains("list_agents"), "{}", error.message);
    // The only call that starts it drops read_only, and says it weakens the run.
    assert_eq!(error.context["try"]["weakens"], json!(["read_only"]), "{}", error.context);
    assert!(error.context["try"]["args"].get("read_only").is_none());
    assert_eq!(fx.panes(), 0);
    // Without strict, nothing can run it read-only: NO_LANE_FITS names what blocks each way.
    let (reply, _) = fx.run(json!({ "read_only": true, "lane": "acp" }));
    let error = reply.expect("ours").expect_err("refused");
    assert_eq!(error.code, "NO_LANE_FITS");
    assert_eq!(error.context["tried"].as_array().unwrap().len(), 2, "{}", error.context);
    assert_eq!(fx.panes(), 0);
}

#[test]
fn a_chat_an_agent_closed_can_still_be_inspected_with_its_whole_result() {
    let fx = Fx::new();
    let view = answer(fx.run(json!({})));
    let handle = handle_of(&view);
    let closed = fx.call("POST", &["agents", "close"], json!({ "handle": handle }));
    assert_eq!(closed["pane_open"], false);
    assert!(get(&handle).is_none(), "the chat itself is gone");
    let read = fx.call("GET", &["agents", &handle], json!({}));
    assert_eq!((read["result"].clone(), read["pane_open"].clone()), (view["result"].clone(), json!(false)));
    assert!(read["result"].as_str().is_some_and(|text| !text.is_empty()), "{read}");
}

#[test]
fn verified_is_true_only_when_a_check_passed_and_otherwise_says_why() {
    let fx = Fx::new();
    let view = answer(fx.run(json!({})));
    assert_eq!(view["verified"], Value::Null, "no checks ran, so nothing was verified: not false");
    assert!(view["verified_reason"].as_str().unwrap().contains("No checks were configured"), "{view}");
    assert_eq!(view["verified_note"], view["verified_reason"]);
    assert_eq!(view["guarantees"]["checks"]["state"], "none");
    assert_eq!(view["not_verified"][0], "no checks configured");
    let checked = answer(fx.run(json!({ "checks": [{ "type": "result_contains", "text": "w1" }] })));
    assert_eq!(checked["verified"], true, "{checked}");
    assert_eq!(checked["verified_reason"], Value::Null);
    assert_eq!(checked["guarantees"]["checks"]["state"], "passed");
    let failed = answer(fx.run(json!({ "checks": [{ "type": "result_contains", "text": "nope" }] })));
    assert_eq!(failed["verified"], false);
    assert!(failed["verified_reason"].as_str().unwrap().contains("did not pass"));
}

#[test]
fn the_receipt_says_from_the_start_when_read_only_cannot_be_enforced_for_the_agent() {
    use super::receipt::{build, ReceiptInputs};
    let no_facts = super::receipt::ResultFacts::default();
    let inputs = |read_only, cannot| ReceiptInputs {
        status: "running",
        final_turn: false,
        checks_total: 0,
        results: None,
        reply: None,
        requested_model: None,
        model_in_use: None,
        account: None,
        account_source: None,
        lane_note: None,
        warm: false,
        read_only,
        read_only_enforcement: "permission_reject",
        read_only_proof: None,
        read_only_cannot: cannot,
        checks: &[],
        facts: &no_facts,
    };
    let said = |r: &crate::agent_runs::RunReceipt| r.not_verified.iter().any(|line| line.contains("read-only cannot be enforced for opencode"));
    assert!(said(&build(&inputs(false, Some("opencode")))), "before anything finished");
    assert!(!said(&build(&inputs(false, None))), "an agent that can enforce it says nothing");
    assert!(!said(&build(&inputs(true, Some("opencode")))), "guards on: nothing to warn about");
}

#[test]
fn a_minion_started_with_keep_pane_false_closes_when_finished_and_nothing_else_does() {
    let minion = json!({ "started_as": "minion", "as_used": "minion", "as_reason": "requested" });
    let spin_off = json!({ "started_as": "spin_off", "as_used": "spin_off", "as_reason": "requested" });
    // A minion with keep_pane: false: the pane is closed when the answer comes back, and the answer says so.
    let fx = Fx::new();
    let view = answer(fx.run(json!({ "keep_pane": false, "started": minion })));
    assert_eq!(view["status"], "completed");
    assert_eq!(view["pane_open"], false, "{view}");
    assert_eq!(view["pane_policy"], "closed_when_done");
    // keep_pane: true (or left out, which the app turns into the setting's answer): it stays.
    let view = answer(fx.run(json!({ "keep_pane": true, "started": minion })));
    assert_eq!(view["pane_open"], true, "{view}");
    assert_eq!(view["pane_policy"], "stays_open_until_you_close_it");
    // A spin-off is the person's own chat: it never closes by itself.
    let view = answer(fx.run(json!({ "keep_pane": false, "started": spin_off })));
    assert_eq!(view["pane_open"], true, "{view}");
    // Adopting an existing chat (a task for its handle) never closes it.
    let handle = view["handle"].as_str().expect("a handle").to_string();
    let view = answer(fx.run(json!({ "handle": handle, "keep_pane": false, "started": minion })));
    assert_eq!(view["pane_open"], true, "{view}");
    // A standby's own chat never closes (the rule on its own, since a seat needs a whole pool to set up).
    assert!(!super::surface::closes_when_done(&json!({ "keep_pane": false, "started": minion }), true));
    assert!(super::surface::closes_when_done(&json!({ "keep_pane": false, "started": minion }), false));
}

// ---- permission_mode: an agent may tighten, only the person loosens --------------------------------------------

fn error(outcome: Outcome) -> OperationError {
    outcome.0.expect("a chat took it").expect_err("refused")
}

fn follow_as(fx: &Fx, body: Value) -> Result<Value, OperationError> {
    intercept("POST", &["agents", "followup"], "", body.to_string().as_bytes(), &fx.deps, Some("session-A")).expect("a chat's route")
}

fn mode_cards(pane: &str) -> Vec<crate::questions::Question> {
    let now = crate::questions::now_ms();
    crate::questions::store().list_pending(now).into_iter().filter(|q| q.consent.as_ref().is_some_and(|c| c.action == "permission_mode" && c.pane_id.as_deref() == Some(pane))).collect()
}

fn person_says(question: &str, choice: &str) {
    let resolution = crate::questions::store().answer(question, Some(choice), None, "desktop", crate::questions::now_ms()).unwrap();
    // What the app's answer hook does (`engine_hooks`).
    crate::agent_authority::consent::on_resolved(&resolution.question);
}

#[test]
fn a_stricter_mode_applies_at_once_and_an_unknown_one_lists_what_there_is() {
    let fx = Fx::with_opts("modes=1");
    let view = answer(fx.run_as(json!({ "permission_mode": "plan", "task": "mode" }), Some("session-A")));
    assert_eq!(view["result"], "mode:plan", "set before the task ran: {view}");
    assert_eq!((view["permission_mode"]["id"].as_str(), view["permission_mode"]["name"].as_str()), (Some("plan"), Some("Plan")));
    let handle = handle_of(&view);
    // Back to the person's default, and the name the picker shows works too. No task: only the mode changes.
    let back = follow_as(&fx, json!({ "handle": handle, "permission_mode": "Default" })).unwrap();
    assert_eq!(back["permission_mode"]["id"], "default");
    assert_eq!(back["turn"], view["turn"], "no turn was started");
    assert!(mode_cards(&handle).is_empty());

    let unknown = follow_as(&fx, json!({ "handle": handle, "task": "mode", "permission_mode": "god" })).unwrap_err();
    assert_eq!(unknown.code, "UNKNOWN_PERMISSION_MODE");
    assert_eq!(unknown.context["available"][2]["id"], "bypassPermissions", "{unknown:?}");
    let panes = fx.panes();
    assert_eq!(error(fx.run_as(json!({ "permission_mode": "god" }), Some("session-A"))).code, "UNKNOWN_PERMISSION_MODE");
    assert_eq!(fx.panes(), panes, "no chat is left behind by a mode that does not exist");
    assert_eq!(error(fx.run_as(json!({ "permission_mode": "plan", "read_only": true }), Some("session-A"))).code, "INVALID_ARGUMENT");
    let none = Fx::new();
    assert_eq!(error(none.run_as(json!({ "permission_mode": "plan", "lane": "acp" }), Some("session-A"))).code, "PERMISSION_MODE_UNSUPPORTED");
}

#[test]
fn a_looser_mode_waits_for_the_person_and_runs_nothing_meanwhile() {
    let fx = Fx::with_opts("modes=1");
    let body = json!({ "permission_mode": "bypassPermissions", "task": "mode", "idempotency_key": "loose-1" });
    let waiting = error(fx.run_as(body.clone(), Some("session-A")));
    assert_eq!(waiting.code, "CONSENT_PENDING", "{waiting:?}");
    assert!(waiting.message.contains("Waiting for the person"), "{}", waiting.message);
    assert_eq!(waiting.context["permission_mode"], json!({ "requested": "bypassPermissions", "in_effect": "default" }));
    let handle = waiting.context["handle"].as_str().unwrap().to_string();
    let chat = get(&handle).expect("the chat stays: the card is in it");
    assert_eq!(chat.session().snapshot().turn, 0, "no task ran");
    assert_eq!(chat.permission_modes().unwrap().current, "default");
    let cards = mode_cards(&handle);
    assert_eq!(cards.len(), 1);
    assert_eq!(cards[0].consent.as_ref().unwrap().target, "Bypass permissions");

    // The caller cannot answer it: not with answer_prompt (the person's switch on or off), not over the bridge.
    chat.set_agent_answering(true);
    let own = intercept("POST", &["agents", "answer"], "", json!({ "handle": handle, "prompt_id": cards[0].id, "choice": "allow_once" }).to_string().as_bytes(), &fx.deps, Some("session-A")).unwrap();
    assert_eq!(own.unwrap_err().code, "AGENT_ANSWER_NEEDS_PERSON");
    let http = crate::questions::routes::handle("POST", &["questions", &cards[0].id, "answer"], &json!({ "choice_id": "allow_once" }), Some("session-A"), false, &|| {}).unwrap();
    assert_eq!(http.unwrap_err().0, 403);
    // Neither can Always allow or Yolo, turned on in that very chat while the card waits.
    chat.set_force_yes(true);
    chat.set_yolo(true);
    assert_eq!((mode_cards(&handle).len(), chat.permission_modes().unwrap().current.as_str()), (1, "default"));
    chat.set_force_yes(false);
    // Asking again is the same card, still nothing.
    assert_eq!(follow_as(&fx, json!({ "handle": handle, "task": "mode", "permission_mode": "bypassPermissions" })).unwrap_err().code, "CONSENT_PENDING");
    assert_eq!((mode_cards(&handle).len(), chat.session().snapshot().turn), (1, 0));

    person_says(&cards[0].id, "allow_once");
    assert_eq!((chat.permission_modes().unwrap().current.as_str(), chat.session().snapshot().turn), ("bypassPermissions", 0), "Allow switches it at once and starts nothing");
    // The very same call again goes on in the chat it started.
    let panes = fx.panes();
    let view = answer(fx.run_as(body, Some("session-A")));
    assert_eq!((view["handle"].as_str(), fx.panes()), (Some(handle.as_str()), panes));
    assert_eq!(view["result"], "mode:bypassPermissions", "{view}");
    assert_eq!(view["permission_mode"]["id"], "bypassPermissions");

    // That yes was for one switch: after tightening, loosening asks again. A no leaves the mode as it was.
    follow_as(&fx, json!({ "handle": handle, "permission_mode": "plan" })).unwrap();
    let again = follow_as(&fx, json!({ "handle": handle, "permission_mode": "bypassPermissions" })).unwrap_err();
    assert_eq!(again.code, "CONSENT_PENDING");
    person_says(again.context["consent_id"].as_str().unwrap(), "deny");
    assert_eq!(follow_as(&fx, json!({ "handle": handle, "task": "mode", "permission_mode": "bypassPermissions" })).unwrap_err().code, "CONSENT_DENIED");
    assert_eq!(chat.permission_modes().unwrap().current, "plan");
}

#[test]
fn every_entry_reads_back_the_live_mode_and_says_when_a_looser_one_waits_for_the_person() {
    let fx = Fx::with_opts("modes=1");
    let view = answer(fx.run_as(json!({ "permission_mode": "plan", "task": "mode" }), Some("session-A")));
    let handle = handle_of(&view);
    let chat = get(&handle).unwrap();
    let mode = &view["permission_mode"];
    assert_eq!((mode["id"].as_str(), mode["name"].as_str()), (Some("plan"), Some("Plan")));
    assert!(mode["allows"].as_str().unwrap().contains("changes nothing"), "{mode}");
    assert_eq!(mode["offered"][2]["id"], "bypassPermissions");
    assert_eq!(view["permission_change_pending"], false);
    assert!(view.get("effort").is_some() && view.get("model").is_some(), "{view}");

    // The person switches it in the app's picker: the next read says so (no cached copy).
    chat.set_config(&chat.permission_modes().unwrap().option_id, "default").unwrap();
    assert_eq!(super::surface::view(&chat)["permission_mode"]["id"], "default");
    // A list entry and a run entry get the same live fields from the pane id.
    let mut list = json!({ "workers": [{ "worker_id": handle, "handle": handle, "pane_id": handle, "model": "stale" }] });
    super::mode_report::add_to_result(&mut list);
    assert_eq!(list["workers"][0]["permission_mode"]["id"], "default");
    assert_ne!(list["workers"][0]["model"], "stale", "the live model wins when the agent reports one");

    // A looser request waits for the person: pending says which mode, until they answer.
    let waiting = follow_as(&fx, json!({ "handle": handle, "permission_mode": "bypassPermissions" })).unwrap_err();
    assert_eq!(waiting.code, "CONSENT_PENDING");
    let shown = super::surface::view(&chat);
    assert_eq!(shown["permission_change_pending"], true, "{shown}");
    assert_eq!(shown["permission_change_requested"]["id"], "bypassPermissions");
    assert_eq!(shown["permission_mode"]["id"], "default", "still the old mode while it waits");
    person_says(waiting.context["consent_id"].as_str().unwrap(), "allow_once");
    let after = super::surface::view(&chat);
    assert_eq!((after["permission_change_pending"].clone(), after["permission_mode"]["id"].clone()), (json!(false), json!("bypassPermissions")));
    assert!(after.get("permission_change_requested").is_none());
}

#[test]
fn an_agent_that_is_not_a_chat_says_plainly_that_no_mode_applies() {
    let mut run = json!({ "handle": "terminal-1", "pane_id": "terminal-1", "status": "running", "model": "m" });
    super::mode_report::add_to_result(&mut run);
    assert_eq!(run["permission_mode"]["id"], Value::Null);
    assert!(run["permission_mode"]["note"].as_str().unwrap().contains("No permission mode applies"), "{run}");
    assert_eq!((run["permission_change_pending"].clone(), run["model"].clone()), (json!(false), json!("m")));
}

#[test]
fn no_agent_can_answer_its_way_into_a_looser_mode() {
    let fx = Fx::new();
    let view = answer(fx.run_as(json!({ "task": "permkind switch_mode", "wait_ms": 20000 }), Some("session-A")));
    assert_eq!(view["status"], "waiting_input", "{view}");
    assert_eq!(view["prompt"]["agent_options"], json!(["reject_once"]), "{view}");
    let handle = handle_of(&view);
    // Even with "let agents answer" on for this chat.
    get(&handle).unwrap().set_agent_answering(true);
    let reply = |choice: &str| intercept("POST", &["agents", "answer"], "", json!({ "handle": handle, "prompt_id": view["prompt"]["prompt_id"], "choice": choice }).to_string().as_bytes(), &fx.deps, Some("session-A")).unwrap();
    assert_eq!(reply("allow_once").unwrap_err().code, "AGENT_ANSWER_NEEDS_PERSON");
    reply("reject_once").expect("a no is always the agent's");
}

#[test]
fn the_same_key_twice_at_once_starts_one_chat() {
    let fx = Fx::new();
    let (a, b) = std::thread::scope(|s| {
        let first = s.spawn(|| answer(fx.run_as(json!({ "idempotency_key": "dup-k", "background": true }), Some("sess"))));
        let second = s.spawn(|| answer(fx.run_as(json!({ "idempotency_key": "dup-k", "background": true }), Some("sess"))));
        (first.join().unwrap(), second.join().unwrap())
    });
    assert_eq!(fx.panes(), 1, "a retry that arrives while the chat is starting must not start another");
    assert_eq!(a["handle"], b["handle"]);
}

#[test]
fn a_retry_after_the_chat_closed_itself_says_so_and_starts_nothing() {
    let fx = Fx::new();
    let first = answer(fx.run_as(json!({ "idempotency_key": "done-k", "keep_pane": false }), Some("sess")));
    assert_eq!(first["pane_open"], false, "the run closed its pane when it finished: {first}");
    let again = answer(fx.run_as(json!({ "idempotency_key": "done-k", "keep_pane": false }), Some("sess")));
    assert_eq!(again["handle"], first["handle"]);
    assert_eq!(again["status"], "closed");
    assert_eq!(fx.panes(), 0, "no second chat");
}

// ---- the watch page sees a connector's chat ----------------------------------------------------------------------

struct NoSink;
impl pm_core::session_chat::watch::Sink for NoSink {
    fn send(&self, _: &str, _: Vec<pm_core::session_chat::ChatItem>, _: bool) {}
}

/// What the app serves, minus the Tauri handle: the whitelist and the feed builder of `watch_page`, over this test's registry.
struct ChatSource {
    registry: std::sync::Arc<parking_lot::Mutex<crate::pty::PaneRegistry>>,
    watchers: pm_core::session_chat::watch::Watchers,
}

impl crate::watch_page::serve::Source for ChatSource {
    fn known_pane(&self, id: &str) -> bool {
        crate::watch_page::is_watchable(id)
    }
    fn feed(&self, pane: &str, since: Option<u64>, lang: pm_core::session_chat::watch_feed::Lang) -> Value {
        crate::watch_page::feed_with(&self.registry, &self.watchers, pane, since, lang)
    }
}

struct SameUser;
impl crate::watch_page::owner::SameUser for SameUser {
    fn verdict(&self, _: &crate::companion::peer::Peer) -> crate::watch_page::owner::Verdict {
        crate::watch_page::owner::Verdict::Same
    }
}

fn http_get(port: u16, path: &str, language: &str) -> (u16, String) {
    use std::io::{Read, Write};
    let mut stream = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
    stream.set_read_timeout(Some(std::time::Duration::from_secs(10))).unwrap();
    write!(stream, "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAccept-Language: {language}\r\nConnection: close\r\n\r\n").unwrap();
    let mut text = String::new();
    let _ = stream.read_to_string(&mut text);
    let status = text.split(' ').nth(1).and_then(|s| s.parse().ok()).unwrap_or(0);
    (status, text.split_once("\r\n\r\n").map(|(_, b)| b.to_string()).unwrap_or_default())
}

#[test]
fn a_chat_the_connector_started_is_watched_through_the_real_listener_until_it_closes() {
    use crate::watch_page::{serve, guard};
    crate::engine_hooks::install();
    let fx = Fx::new();
    let panes = std::sync::Arc::new(crate::commands::session_chat::RegistryPanes(fx.deps.registry.clone()));
    let source = ChatSource { registry: fx.deps.registry.clone(), watchers: pm_core::session_chat::watch::Watchers::new(std::sync::Arc::new(NoSink), panes) };
    let listener = serve::Listener::start(serve::Config { port: 0, dist: None, source: std::sync::Arc::new(source), owner: std::sync::Arc::new(SameUser) }).unwrap();
    let port = listener.port();
    // "The setting is on": the app's address is this listener.
    crate::watch_page::TEST_BASE.with(|b| *b.borrow_mut() = Some(format!("http://127.0.0.1:{port}")));

    // A chat the person started in the app is never watchable and has no link.
    let mine = answer(fx.run_as(json!({}), None));
    assert!(mine.get("watch_url").is_none(), "{mine}");
    let mine_id = mine["handle"].as_str().unwrap().to_string();
    assert_eq!(http_get(port, &format!("/watch/{mine_id}"), "en").0, 404);

    // A chat the connector started carries the link, in the first answer and in a follow-up.
    let started = answer(fx.run_as(json!({ "task": "stream 2 password=hunter2hunter2" }), Some("session-watch")));
    let handle = started["handle"].as_str().unwrap().to_string();
    let url = format!("http://127.0.0.1:{port}/watch/{handle}");
    assert_eq!(started["watch_url"], json!(url));
    let again = fx.call("POST", &["agents", "followup"], json!({ "handle": handle, "task": "stream 1", "wait_ms": 20000 }));
    assert_eq!(again["watch_url"], json!(url));

    let (status, page) = http_get(port, &format!("/watch/{handle}"), "en");
    assert_eq!((status, page.contains("<div id=\"root\">")), (200, true), "{page}");
    // The feed is the chat's items, read by the same reader the phone uses, and redacted.
    let mut feed = Value::Null;
    for _ in 0..50 {
        let (status, body) = http_get(port, &format!("/watch/{handle}/feed"), "en");
        assert_eq!(status, 200);
        assert!(!body.contains("hunter2hunter2"), "a secret left the app: {body}");
        feed = serde_json::from_str(&body).unwrap();
        if feed["items"].as_array().is_some_and(|i| i.len() >= 2) {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    assert_eq!(feed["available"], true, "{feed}");
    assert!(feed["items"].as_array().unwrap().iter().any(|i| i["text"].as_str().is_some_and(|t| t.contains("stream 2") && t.contains("[REDACTED]"))), "{feed}");

    // Closed: no link, and the same plain 404 as for an id nobody ever had.
    crate::pty::registry_kill_pane_and_wait(&fx.deps.registry, &handle, Some("test")).unwrap();
    assert_eq!(crate::watch_page::url_for(&handle), None);
    let (status, body) = http_get(port, &format!("/watch/{handle}"), "en");
    assert_eq!((status, body.as_str()), (404, guard::NOT_AVAILABLE_EN));
    assert_eq!(http_get(port, &format!("/watch/{handle}/feed"), "zh-TW").1, guard::NOT_AVAILABLE_ZH);
    let (_, never) = http_get(port, "/watch/00000000-0000-0000-0000-000000000000", "en");
    assert_eq!(never, guard::NOT_AVAILABLE_EN);
    drop(listener);
}

// ---- Yolo: the person's switch for an agent, and an agent asking for it ---------------------------------------------

const RISKY: &str = "permwith execute cmd:rm -rf /";

/// An agent id of its own per test: the saved switches are one store.
fn yolo_fx(opts: &str) -> (Fx, String) {
    let agent = format!("yolo-{}", uuid::Uuid::new_v4().simple());
    (Fx::with_opts(&format!("id={agent};{opts}")), agent)
}

#[test]
fn the_agents_yolo_switch_covers_helpers_and_their_helpers_but_not_a_read_only_run() {
    use crate::pty::pane_parent::RequestCaller;
    let (fx, agent) = yolo_fx("modes=1;read_only=ask");
    crate::commands::agent_rules_set_yolo_agent(agent.clone(), true).unwrap();
    let helper = answer(fx.run_as(json!({ "agent_type": agent, "task": RISKY }), Some("session-A")));
    assert!(helper["result"].as_str().unwrap().contains("option:allow_once"), "{helper}");
    assert_eq!((helper["permission_mode"]["id"].clone(), helper["permission_mode"]["source"].clone(), helper["permission_mode"]["agent_mode"].clone()), (json!("yolo"), json!("agent_setting"), json!("default")));
    let nested = {
        let _caller = RequestCaller::enter(Some(handle_of(&helper)));
        answer(fx.run_as(json!({ "agent_type": agent, "task": RISKY }), Some("session-B")))
    };
    assert!(nested["result"].as_str().unwrap().contains("option:allow_once"), "{nested}");

    let reading = answer(fx.run_as(json!({ "agent_type": agent, "task": "stream 1", "read_only": true }), Some("session-A")));
    assert!(!get(&handle_of(&reading)).unwrap().yolo());

    // An agent may tighten at once, and take the person's own setting up again, with no card.
    let handle = handle_of(&helper);
    let strict = follow_as(&fx, json!({ "handle": handle, "permission_mode": "default" })).unwrap();
    assert_eq!(strict["permission_mode"]["id"], "default");
    assert!(!get(&handle).unwrap().yolo());
    assert_eq!(follow_as(&fx, json!({ "handle": handle, "permission_mode": "yolo" })).unwrap()["permission_mode"]["id"], "yolo");
    assert!(mode_cards(&handle).is_empty());
    crate::commands::agent_rules_set_yolo_agent(agent, false).unwrap();
    assert!(!get(&handle).unwrap().yolo());
}

#[test]
fn run_agent_with_yolo_works_normally_until_the_person_allows_that_one_chat() {
    // An agent with no modes of its own.
    let fx = Fx::new();
    let view = answer(fx.run_as(json!({ "permission_mode": "yolo", "task": RISKY, "lane": "acp" }), Some("session-A")));
    assert_eq!((view["status"].clone(), view["permission_change_pending"].clone(), view["permission_change_requested"]["id"].clone()), (json!("waiting_input"), json!(true), json!("yolo")), "{view}");
    let handle = handle_of(&view);
    let chat = get(&handle).unwrap();
    assert!(!chat.yolo() && !chat.force_yes());
    let other = get(&handle_of(&answer(fx.run_as(json!({ "task": "stream 1" }), Some("session-A"))))).unwrap();

    let cards = mode_cards(&handle);
    assert_eq!(cards.len(), 1);
    let (card, info) = (&cards[0], cards[0].consent.as_ref().unwrap());
    assert_eq!((info.op.as_deref(), info.target.as_str(), info.risk.as_deref()), (Some("yolo"), "Yolo", Some("high")));
    assert!(info.text.as_deref().unwrap().contains("Fake agent") && info.folder.is_some(), "{info:?}");
    assert!(card.question.contains("Yolo") && card.context.as_deref().unwrap().contains("not proof"), "{card:?}");
    assert_eq!(card.choices.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["allow_once", "deny"], "there is no always");
    assert!(crate::questions::store().answer(&card.id, Some("always"), None, "desktop", crate::questions::now_ms()).is_err());

    // No agent can answer it.
    chat.set_agent_answering(true);
    let own = intercept("POST", &["agents", "answer"], "", json!({ "handle": handle, "prompt_id": card.id, "choice": "allow_once" }).to_string().as_bytes(), &fx.deps, Some("session-A")).unwrap();
    assert_eq!(own.unwrap_err().code, "AGENT_ANSWER_NEEDS_PERSON");
    let http = crate::questions::routes::handle("POST", &["questions", &card.id, "answer"], &json!({ "choice_id": "allow_once" }), Some("session-A"), false, &|| {}).unwrap();
    assert_eq!(http.unwrap_err().0, 403);
    assert!(!chat.yolo());

    person_says(&card.id, "allow_once");
    assert!(chat.yolo() && !other.yolo(), "that one chat only");
    assert!(crate::test_support::wait::wait_until(30, || chat.readiness() == super::Readiness::Ready), "the question that waited is answered");
    let shown = super::surface::view(&chat);
    assert_eq!((shown["permission_mode"]["id"].clone(), shown["permission_mode"]["source"].clone(), shown["permission_change_pending"].clone()), (json!("yolo"), json!("this_chat"), json!(false)));
    // Off at once with no card; on again needs a new yes.
    follow_as(&fx, json!({ "handle": handle, "permission_mode": "default" })).unwrap();
    assert!(!chat.yolo() && !chat.force_yes());
    assert_eq!(follow_as(&fx, json!({ "handle": handle, "permission_mode": "yolo" })).unwrap()["permission_change_pending"], true);
    assert!(!chat.yolo());
}

#[test]
fn followup_with_yolo_changes_nothing_on_no_answer_a_no_or_a_card_that_ran_out() {
    let fx = Fx::with_opts("modes=1");
    let handle = handle_of(&answer(fx.run_as(json!({ "task": "stream 1" }), Some("session-A"))));
    let chat = get(&handle).unwrap();
    let asked = follow_as(&fx, json!({ "handle": handle, "permission_mode": "Yolo", "task": "mode" })).unwrap();
    assert_eq!((asked["result"].clone(), asked["permission_mode"]["id"].clone(), asked["permission_change_pending"].clone()), (json!("mode:default"), json!("default"), json!(true)), "{asked}");
    follow_as(&fx, json!({ "handle": handle, "permission_mode": "yolo" })).unwrap();
    assert_eq!(mode_cards(&handle).len(), 1, "asking again is the same card");

    // Ran out: no yes is left behind, and the next ask is a new card.
    let first = mode_cards(&handle)[0].id.clone();
    crate::questions::store().expire(&first, crate::questions::now_ms());
    assert!(!chat.yolo());
    follow_as(&fx, json!({ "handle": handle, "permission_mode": "yolo" })).unwrap();
    let second = mode_cards(&handle)[0].id.clone();
    assert_ne!(first, second);
    person_says(&second, "deny");
    assert_eq!(follow_as(&fx, json!({ "handle": handle, "permission_mode": "yolo", "task": "mode" })).unwrap_err().code, "CONSENT_DENIED");
    assert!(!chat.yolo() && mode_cards(&handle).is_empty());

    // Dismissed is a no too.
    let handle = handle_of(&answer(fx.run_as(json!({ "task": "stream 1", "permission_mode": "yolo" }), Some("session-A"))));
    let gone = crate::questions::store().dismiss(&mode_cards(&handle)[0].id, crate::questions::now_ms()).unwrap();
    crate::agent_authority::consent::on_resolved(&gone.question);
    assert_eq!(follow_as(&fx, json!({ "handle": handle, "permission_mode": "yolo" })).unwrap_err().code, "CONSENT_DENIED");
    assert!(!get(&handle).unwrap().yolo());
}

#[test]
fn no_agent_route_names_the_saved_yolo_switch() {
    fn scan(dir: &std::path::Path, found: &mut Vec<String>) {
        for entry in std::fs::read_dir(dir).unwrap().flatten() {
            let path = entry.path();
            if path.is_dir() {
                scan(&path, found);
            } else if path.extension().is_some_and(|e| e == "rs") && !path.to_string_lossy().contains("tests") {
                let text = std::fs::read_to_string(&path).unwrap();
                if ["yolo_agent", "yolo_for_agent", "yolo_switch_changed"].iter().any(|word| text.contains(word)) {
                    found.push(path.strip_prefix(env!("CARGO_MANIFEST_DIR")).unwrap().to_string_lossy().replace('\\', "/"));
                }
            }
        }
    }
    let mut found = Vec::new();
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    scan(&root.join("src"), &mut found);
    scan(&root.join("crates"), &mut found);
    found.sort();
    // The chat that reads it, the store, a host test (in its file's test module), the window's command and its registration: no bridge route, tool or far row.
    assert_eq!(found, [
        "crates/pm-core/src/acp/chat/rules.rs",
        "crates/pm-core/src/agent_rules/data.rs",
        "crates/potato-host/src/services/chat.rs",
        "src/commands/agent_rules.rs",
        "src/lib.rs",
    ]);
    assert!(!crate::commands::agent_rules_effective("claude".into(), None).to_string().contains("yolo"));
}

#[test]
fn a_respawned_helper_keeps_read_only_the_account_and_what_kept_yolo_off() {
    use super::stall_support::{respawn_body, respawn_with};
    use pm_core::acp::record::YoloBar;
    let (fx, agent) = yolo_fx("read_only=ask");
    crate::commands::agent_rules_set_yolo_agent(agent.clone(), true).unwrap();
    let start = |read_only: bool| get(&handle_of(&answer(fx.run_as(json!({ "agent_type": agent, "task": "stream 1", "read_only": read_only }), Some("session-A"))))).unwrap();
    let again = |old: &super::AcpChat| get(&respawn_with(old.pane_id(), "", &fx.deps, &fx.lookup).unwrap()).unwrap();

    let reading = again(&start(true));
    assert!(reading.session().is_read_only() && !reading.yolo());

    let by_hand = start(false);
    by_hand.set_level_by_hand(false, false);
    let by_hand = again(&by_hand);
    assert_eq!((by_hand.yolo(), by_hand.yolo_bar()), (false, Some(YoloBar::Person)));

    let barred = start(false);
    barred.bar_yolo_switch(YoloBar::Excluded);
    assert!(!again(&barred).yolo());
    assert!(again(&start(false)).yolo(), "one the switch reached still follows it");

    // A borrowed one asks for the same account again (this test program has no lend to start it with, so nothing starts instead).
    let lent = start(false);
    fx._conversations.update(lent.pane_id(), |r| r.account = Some("lend:g1".into()));
    assert_eq!(respawn_body(lent.pane_id(), "").unwrap()["account"], "lend:g1");
    assert!(respawn_with(lent.pane_id(), "", &fx.deps, &fx.lookup).is_err());
    assert!(!lent.is_closed(), "the stuck one is kept when no fresh one could start");
    crate::commands::agent_rules_set_yolo_agent(agent, false).unwrap();
}
