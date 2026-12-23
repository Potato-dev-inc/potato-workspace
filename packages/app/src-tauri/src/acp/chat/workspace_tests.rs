//! A4: a chat session is a saved conversation (restart, hand-over to a terminal and back), its settings, and what an
//! agent can do to it through the agent tools. Fake agent, real processes and pipes; no real agent.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde_json::{json, Value};

use pm_core::test_support::chat_rig::{agents, conversations_in, deps_for, Agents, Env};
use super::start::start;
use super::surface::{self, intercept};
use super::{get, on_pane_closed, AcpChat, AgentAnswerError, SendError, StartDeps, StartRequest};
use crate::acp::config::HostEnv;
use crate::acp::conversations::{AgentSource, Conversations};
use crate::acp::handover::{PaneActivity, PaneHost, TerminalStart};
use crate::acp::record::{LastState, RecordStore};
use crate::acp::supervisor::{Supervisor, SupervisorConfig};
use crate::audit::Who;
use crate::pty::PaneRegistry;
use crate::session_chat::PushedSource;

/// Terminal panes that exist only as a table.
#[derive(Default)]
struct Panes {
    state: Mutex<BTreeMap<String, PaneActivity>>,
    started: Mutex<Vec<TerminalStart>>,
}

impl PaneHost for Panes {
    fn start(&self, start: &TerminalStart) -> Result<String, String> {
        let mut state = self.state.lock();
        let id = format!("term-{}", state.len() + 1);
        state.insert(id.clone(), PaneActivity::Idle);
        self.started.lock().push(start.clone());
        Ok(id)
    }
    fn activity(&self, pane_id: &str) -> PaneActivity {
        self.state.lock().get(pane_id).copied().unwrap_or(PaneActivity::Gone)
    }
    fn stop(&self, pane_id: &str) -> Result<(), String> {
        self.state.lock().insert(pane_id.to_string(), PaneActivity::Gone);
        Ok(())
    }
}

struct Rig {
    dir: PathBuf,
    opts: String,
    conversations: Conversations,
    deps: StartDeps,
    chat: Arc<AcpChat>,
    panes: Panes,
    /// Held while the rig's agent process runs: at most 2 rigs start real processes at once.
    _gate: crate::test_support::wait::Permit<'static>,
}

impl Rig {
    fn new(opts: &str) -> Rig {
        let gate = crate::test_support::wait::process_permit();
        let dir = std::env::temp_dir().join(format!("pm-acp-ws-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let conversations = conversations_in(&dir, opts);
        let deps = deps_for(&dir, &conversations);
        let cfg = agents(opts, &dir).0["fake"].as_ref().clone();
        let chat = start(&deps, cfg, StartRequest { agent_id: "fake".into(), folder: dir.clone(), explicit: true, account: None, ..Default::default() }).expect("the fake agent starts");
        Rig { dir, opts: opts.to_string(), conversations, deps, chat, panes: Panes::default(), _gate: gate }
    }

    fn id(&self) -> String {
        self.chat.pane_id().to_string()
    }

    fn say(&self, text: &str) {
        self.chat.send(text).unwrap_or_else(|e| panic!("send {text:?}: {e:?}"));
        let turn = self.chat.session().snapshot().turn;
        assert!(wait_until(30, || self.chat.items().iter().any(|i| serde_json::to_value(i).unwrap()["id"] == format!("end:{turn}"))), "the turn did not end: {:#?}", self.ids());
    }

    fn ids(&self) -> Vec<String> {
        self.chat.items().iter().map(|i| i.id().to_string()).collect()
    }

    fn texts(&self) -> Vec<String> {
        self.chat.items().iter().filter_map(|i| serde_json::to_value(i).unwrap().get("text").and_then(Value::as_str).map(str::to_string)).collect()
    }
}

impl Drop for Rig {
    fn drop(&mut self) {
        // Not `on_pane_closed`: that would mark the record closed; the registry entry is gone with the test.
        self.chat.retire();
        let _ = self.opts.len();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

use crate::test_support::wait::wait_until;

fn wait_for_ask(chat: &AcpChat) -> (String, Vec<String>) {
    assert!(wait_until(30, || chat.state()["permissions"][0]["questionId"].is_string() && chat.state()["permissions"][0]["options"].is_array()), "no permission question appeared (with its card)");
    let state = chat.state();
    let first = &state["permissions"][0];
    let options = first["options"].as_array().unwrap().iter().map(|o| o["id"].as_str().unwrap().to_string()).collect();
    (first["questionId"].as_str().unwrap().to_string(), options)
}

// ---- the conversation behind the pane ---------------------------------------------------------------------------

#[test]
fn a_chat_session_is_a_saved_conversation_with_the_panes_id() {
    let rig = Rig::new("");
    let id = rig.id();
    let record = rig.conversations.record(&id).expect("the conversation is saved");
    assert_eq!((record.agent.as_str(), record.last_known_state), ("fake", LastState::Live));
    let state = rig.chat.state();
    assert_eq!(state["conversation"], json!(id));
    assert_eq!(state["inTerminal"], Value::Null);
    assert_eq!(state["agentAnswering"], json!(false), "people answer by default");
    assert!(rig.deps.registry.lock().get(&id).is_some(), "the pane is in the registry under the conversation's id");
    rig.say("stream 2");
    assert!(rig.conversations.record(&id).unwrap().session_id.is_some());
}

#[test]
fn closing_the_pane_ends_the_conversation_but_keeps_its_record() {
    let rig = Rig::new("");
    let id = rig.id();
    on_pane_closed(&id);
    assert!(get(&id).is_none());
    assert_eq!(rig.conversations.record(&id).unwrap().last_known_state, LastState::Closed);
    assert!(rig.conversations.open_ids().is_empty(), "a closed conversation is not brought back");
}

#[test]
fn a_pane_that_goes_because_the_app_ends_keeps_its_conversation_restorable() {
    let rig = Rig::new("");
    let id = rig.id();
    rig.say("stream 2");
    // The app's exit kills every pane; each chat pane's close hook then runs with the app ending.
    super::on_pane_gone(&id, true);
    assert!(get(&id).is_none(), "the session stopped");
    assert_eq!(rig.conversations.record(&id).unwrap().last_known_state, LastState::Live, "the record is not marked closed");

    // The next start: a fresh Conversations from the same folder brings it back.
    let app = conversations_in(&rig.dir, &rig.opts);
    let report = app.restore_lazily(&rig.panes);
    assert_eq!(report.restored, vec![id.clone()]);
    assert_eq!(app.open_ids(), vec![id.clone()]);
    let deps = deps_for(&rig.dir, &app);
    assert_eq!(super::restore_panes(&deps), vec![id.clone()]);
    assert!(get(&id).is_some(), "the chat is back");
    on_pane_closed(&id);
}

#[test]
fn a_closed_chat_that_is_reopened_gets_its_chat_pane_back() {
    let rig = Rig::new("");
    let id = rig.id();
    on_pane_closed(&id);
    assert!(get(&id).is_none());
    assert_eq!(rig.conversations.closed_list().len(), 1);

    rig.conversations.reopen_closed(&id).unwrap();
    assert_eq!(super::restore_panes(&rig.deps), vec![id.clone()]);
    assert!(get(&id).is_some(), "the chat pane is back");
    assert!(rig.deps.registry.lock().get(&id).is_some(), "and listed in the registry");
    assert_eq!(rig.conversations.record(&id).unwrap().last_known_state, LastState::Live);
    assert!(rig.conversations.closed_list().is_empty());
    on_pane_closed(&id);
}

#[test]
fn a_failed_first_start_leaves_no_conversation_behind() {
    let dir = std::env::temp_dir().join(format!("pm-acp-ws-test-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let conversations = conversations_in(&dir, "auth=1");
    let deps = deps_for(&dir, &conversations);
    let cfg = agents("auth=1", &dir).0["fake"].as_ref().clone();
    let failed = start(&deps, cfg, StartRequest { agent_id: "fake".into(), folder: dir.clone(), explicit: true, account: None, ..Default::default() });
    assert!(failed.is_err());
    assert!(conversations.list().is_empty(), "{:?}", conversations.list());
    let _ = std::fs::remove_dir_all(&dir);
}

// ---- hand-over -------------------------------------------------------------------------------------------------

#[test]
fn open_in_terminal_pauses_the_chat_and_back_to_chat_rebuilds_it_from_the_agents_own_history() {
    let rig = Rig::new("");
    let id = rig.id();
    rig.say("stream 2");
    assert!(rig.ids().iter().any(|i| i == "u1"), "{:?}", rig.ids());

    let handed = rig.conversations.open_in_terminal(&id, false, &rig.panes).expect("opens in a terminal");
    let state = rig.chat.state();
    assert_eq!(state["inTerminal"]["paneId"], json!(handed.pane_id));
    assert_eq!(rig.panes.started.lock()[0].extra_args, vec!["resume".to_string(), rig.conversations.record(&id).unwrap().session_id.unwrap()]);
    match rig.chat.send("hello") {
        Err(SendError::Refused(why)) => assert!(why.contains("terminal"), "{why}"),
        other => panic!("a chat that is open in a terminal takes no message: {other:?}"),
    }
    // The terminal's pane knows the conversation it holds.
    assert_eq!(rig.conversations.of_terminal(&handed.pane_id).map(|v| v.id), Some(id.clone()));

    let back = rig.conversations.back_to_chat(&id, false, &rig.panes).expect("back to chat");
    assert_eq!(back.how, "loaded");
    // The chat started over from the replay: the agent's history is in, the first live items are not (they came back as history).
    assert!(wait_until(30, || rig.texts().iter().any(|t| t == "earlier question")), "{:?}", rig.texts());
    assert!(!rig.ids().iter().any(|i| i == "u1"), "the old live items were dropped: {:?}", rig.ids());
    assert_eq!(rig.chat.state()["inTerminal"], Value::Null);
    rig.say("stream 1");
    assert!(rig.of_texts_contain("w0"));
}

impl Rig {
    fn of_texts_contain(&self, needle: &str) -> bool {
        self.texts().iter().any(|t| t.contains(needle))
    }
}

// ---- restart ----------------------------------------------------------------------------------------------------

#[test]
fn after_a_restart_the_conversation_is_a_chat_pane_that_loads_when_it_is_read() {
    let rig = Rig::new("");
    let id = rig.id();
    rig.say("stream 2");
    assert!(rig.conversations.record(&id).unwrap().session_id.is_some());
    // The app ends: its sessions go; the records and the agent's own session files stay.
    rig.chat.retire();
    rig.conversations.forget_session(&id);
    // A chat saved by an older build has no journal: it is rebuilt from the agent's own session, as before.
    let _ = std::fs::remove_file(rig.conversations.journal_path(&id));

    let app = conversations_in(&rig.dir, &rig.opts);
    let report = app.restore_lazily(&rig.panes);
    assert_eq!(report.restored, vec![id.clone()]);
    let deps = deps_for(&rig.dir, &app);
    let panes = super::restore_panes(&deps);
    assert_eq!(panes, vec![id.clone()]);
    assert!(deps.registry.lock().get(&id).is_some(), "the chat is listed as a pane");

    let chat = get(&id).expect("the chat is back");
    assert!(chat.items().is_empty());
    assert!(!chat.session().is_live(), "nothing starts by itself");
    // A viewer reads it: the adapter starts and loads the conversation.
    let known = None;
    let mut waited = Instant::now();
    assert!(
        wait_until(30, || {
            let _ = chat.changes(known);
            waited = Instant::now();
            chat.items().iter().any(|i| matches!(i, crate::session_chat::ChatItem::User { text, .. } if text == "earlier question"))
        }),
        "the history was not replayed into the chat: {:?} ({waited:?})",
        chat.items().iter().map(|i| i.id().to_string()).collect::<Vec<_>>()
    );
    // And the conversation goes on in the same session.
    chat.send("stream 1").expect("a message goes in");
    assert!(wait_until(30, || chat.items().iter().any(|i| serde_json::to_value(i).unwrap()["text"].as_str().is_some_and(|t| t.contains("w0")))));
    chat.retire();
    app.forget_session(&id);
}

#[test]
fn a_helper_chat_keeps_its_starter_and_its_parent_pane_across_a_restart() {
    let rig = Rig::new("");
    let id = rig.id();
    rig.chat.set_started_by(Some("session-A"));
    rig.chat.persist_link(Some("session-A"), Some("pane-parent"));
    rig.chat.retire();
    rig.conversations.forget_session(&id);

    let app = conversations_in(&rig.dir, &rig.opts);
    app.restore_lazily(&rig.panes);
    let deps = deps_for(&rig.dir, &app);
    // The parent pane is live after the restart (a stub whose process is this test process).
    let mut parent = PaneRegistry::test_pane_stub("pane-parent");
    parent.info.pid = std::process::id();
    deps.registry.lock().panes.insert("pane-parent".to_string(), parent);
    super::restore_panes(&deps);

    let chat = get(&id).expect("the chat is back");
    assert_eq!(chat.started_by().as_deref(), Some("session-A"), "the starter keeps its owner-only control");
    assert_eq!(deps.registry.lock().panes[&id].info().parent_pane_id.as_deref(), Some("pane-parent"), "still nested under its parent");
}

#[test]
fn a_restored_chat_that_starts_later_is_still_found_as_the_parent_of_the_helpers_it_starts() {
    let rig = Rig::new("");
    let id = rig.id();
    rig.say("stream 2");
    rig.chat.retire();
    rig.conversations.forget_session(&id);
    let app = conversations_in(&rig.dir, &rig.opts);
    app.restore_lazily(&rig.panes);
    let deps = deps_for(&rig.dir, &app);
    super::restore_panes(&deps);
    let chat = get(&id).expect("the chat is back");
    assert_eq!(deps.registry.lock().panes[&id].info.pid, 0, "listed before its adapter started");
    assert!(crate::pty::pane_parent::claimed_pane(&deps.registry, &id).unwrap().roots.iter().all(|pid| *pid == 0));

    // The person opens it: the adapter starts, but the pane keeps the pid it was listed with.
    chat.send("stream 1").expect("a message goes in");
    assert!(wait_until(30, || chat.session().is_live()));
    let adapter = chat.session().connection().expect("running").pid();
    assert_eq!(deps.registry.lock().panes[&id].info.pid, 0);
    for roots in [
        crate::pty::pane_parent::claimed_pane(&deps.registry, &id).unwrap().roots,
        crate::companion::caller::live_panes(&deps.registry).into_iter().find(|p| p.id == id).unwrap().roots,
    ] {
        assert!(roots.contains(&adapter), "a process under the live adapter is placed in this chat, got {roots:?}");
    }
    chat.retire();
    app.forget_session(&id);
}

#[test]
fn after_a_restart_a_message_sent_before_anyone_reads_the_chat_is_not_doubled_or_lost() {
    let rig = Rig::new("");
    let id = rig.id();
    rig.say("stream 2");
    rig.chat.retire();
    rig.conversations.forget_session(&id);

    let app = conversations_in(&rig.dir, &rig.opts);
    app.restore_lazily(&rig.panes);
    let deps = deps_for(&rig.dir, &app);
    super::restore_panes(&deps);
    let chat = get(&id).expect("the chat is back");
    // The person types at once: the adapter starts for the message, loading the earlier conversation on the way.
    chat.send("stream 1").expect("a message goes in");
    assert!(wait_until(30, || chat.items().iter().any(|i| serde_json::to_value(i).unwrap()["kind"] == "turnEnd")));
    let users: Vec<String> = chat.items().iter().filter_map(|i| match i {
        crate::session_chat::ChatItem::User { text, .. } => Some(text.clone()),
        _ => None,
    }).collect();
    assert_eq!(users.iter().filter(|t| t.as_str() == "stream 1").count(), 1, "the new message shows once: {users:?}");
    assert!(users.iter().filter(|t| t.as_str() == "earlier question").count() <= 1, "the earlier message is never shown twice: {users:?}");
    let ids: Vec<String> = chat.items().iter().map(|i| i.id().to_string()).collect();
    let mut unique = ids.clone();
    unique.sort();
    unique.dedup();
    assert_eq!(unique.len(), ids.len(), "ids stay unique: {ids:?}");
    chat.retire();
    app.forget_session(&id);
}

// ---- settings and slash commands --------------------------------------------------------------------------------

#[test]
fn a_setting_is_changed_through_the_agent_not_typed_into_the_chat() {
    let rig = Rig::new("");
    let offered = rig.chat.state()["configOptions"].clone();
    assert_eq!(offered[0]["id"], "model");
    rig.chat.set_config("model", "b").expect("the agent takes it");
    assert_eq!(rig.chat.state()["configOptions"][0]["currentValue"], "b");
    assert!(rig.chat.set_config("model", "nope").is_err(), "a value the agent does not list is refused");
    assert!(rig.chat.set_config("colour", "b").is_err(), "so is an option it does not have");
    assert!(rig.chat.items().iter().all(|i| !matches!(i, crate::session_chat::ChatItem::User { .. })), "nothing was typed into the chat");
    // Not while a turn runs.
    rig.chat.send("slow").unwrap();
    assert!(wait_until(10, || rig.chat.state()["turnInFlight"] == json!(true)));
    assert_eq!(rig.chat.set_config("model", "a"), Err(crate::acp::error::AcpError::Busy));
    rig.chat.cancel().unwrap();
    assert!(wait_until(30, || rig.chat.state()["turnInFlight"] == json!(false)));
}

#[test]
fn the_agents_slash_commands_are_in_the_state() {
    let rig = Rig::new("");
    assert!(wait_until(10, || !rig.chat.state()["commands"].as_array().unwrap().is_empty()));
    assert_eq!(rig.chat.state()["commands"][0]["name"], "review");
}

// ---- answering questions: the person's switch ---------------------------------------------------------------------

#[test]
fn an_agent_cannot_answer_a_permission_question_unless_the_person_allowed_it() {
    let rig = Rig::new("");
    rig.chat.send("perm").unwrap();
    let (question, options) = wait_for_ask(&rig.chat);
    assert!(options.contains(&"reject_once".to_string()));
    assert_eq!(rig.chat.answer_for_agent(&question, "allow_once", Who::Local), Err(AgentAnswerError::NotAllowed));
    assert!(rig.chat.state()["permissions"].as_array().is_some_and(|p| p.len() == 1), "the question is still open");

    rig.chat.set_agent_answering(true);
    assert_eq!(rig.chat.state()["agentAnswering"], json!(true));
    assert_eq!(rig.chat.answer_for_agent("no-such-question", "reject_once", Who::Local), Err(AgentAnswerError::NoSuchQuestion));
    assert!(matches!(rig.chat.answer_for_agent(&question, "yes please", Who::Local), Err(AgentAnswerError::BadChoice(offered)) if offered.len() == 3));
    let name = rig.chat.answer_for_agent(&question, "reject_once", Who::Agent("session-1".into())).expect("allowed now");
    assert_eq!(name, "Reject");
    assert!(wait_until(30, || rig.of_texts_contain("chose:reject_once")), "the choice reached the agent: {:?}", rig.texts());
    assert_eq!(rig.chat.last_prompt_end().unwrap().reason, "answered_by_agent");
    // The question is closed; answering twice is not possible.
    assert_eq!(rig.chat.answer_for_agent(&question, "reject_once", Who::Local), Err(AgentAnswerError::NoSuchQuestion));
}

// ---- the agent tools ----------------------------------------------------------------------------------------------

fn call(rig: &Rig, method: &str, path: &str, body: Value, session: Option<&str>) -> Option<Result<Value, crate::operations::OperationError>> {
    let segments: Vec<&str> = path.trim_matches('/').split('/').collect();
    intercept(method, &segments, "", body.to_string().as_bytes(), &rig.deps, session)
}

#[test]
fn the_agent_tools_see_a_chat_by_its_handle_and_read_the_chat_not_a_screen() {
    let rig = Rig::new("");
    let id = rig.id();
    rig.say("stream 3");
    let inspected = call(&rig, "GET", &format!("agents/{id}"), Value::Null, None).expect("a chat handle is ours").unwrap();
    assert_eq!(inspected["status"], "completed");
    assert_eq!(inspected["lane"], "acp");
    assert_eq!(inspected["pane_id"], json!(id));
    assert_eq!(inspected["result"], "w0 w1 w2 ");
    assert_eq!(inspected["capabilities"]["terminal_screen"], json!(false));
    assert!(inspected["recent"].as_array().unwrap().iter().any(|r| r["kind"] == "assistant"));
    // Not ours: an ordinary handle falls through to the terminal runs.
    assert!(call(&rig, "GET", "agents/run-123", Value::Null, None).is_none());
    assert!(call(&rig, "POST", "agents/wait", json!({ "handles": ["run-123"] }), None).is_none());

    let waited = call(&rig, "POST", "agents/wait", json!({ "handles": [id], "wait_ms": crate::test_support::wait::slow_ms(2000) }), None).unwrap().unwrap();
    assert_eq!(waited["reason"], "matched_state");
    assert_eq!(waited["agents"][0]["status"], "completed");
    let mixed = call(&rig, "POST", "agents/wait", json!({ "handles": [id, "run-123"] }), None).unwrap();
    assert_eq!(mixed.unwrap_err().code, "MIXED_HANDLES");

    let transcript = call(&rig, "GET", &format!("agents/{id}/transcript"), Value::Null, None).unwrap().unwrap();
    assert!(transcript["items"].as_array().unwrap().iter().any(|i| i["kind"] == "user" && i["text"] == "stream 3"));
}

#[test]
fn followup_runs_the_next_turn_and_answer_prompt_needs_the_switch() {
    // The person's own switch is what this test is about: the helper-answers setting is off here.
    let _off = super::helper_answers::test_switch(false);
    let rig = Rig::new("");
    let id = rig.id();
    rig.chat.set_started_by(Some("session-A"));
    let done = call(&rig, "POST", "agents/followup", json!({ "handle": id, "task": "stream 2", "wait_ms": crate::test_support::wait::slow_ms(20000) }), Some("session-A")).unwrap().unwrap();
    assert_eq!(done["status"], "completed");
    assert_eq!(done["result"], "w0 w1 ");

    // A permission question: visible to the caller as a prompt with option ids, but not answerable.
    let asked = call(&rig, "POST", "agents/followup", json!({ "handle": id, "task": "perm", "wait_ms": crate::test_support::wait::slow_ms(20000) }), Some("session-A")).unwrap().unwrap();
    assert_eq!(asked["status"], "waiting_input");
    assert_eq!(asked["prompt"]["answerable_by_agent"], json!(false));
    let prompt = asked["prompt"]["prompt_id"].as_str().unwrap().to_string();
    let refused = call(&rig, "POST", "agents/answer", json!({ "handle": id, "prompt_id": prompt, "choice": "allow_once" }), Some("session-A")).unwrap();
    assert_eq!(refused.unwrap_err().code, "AGENT_ANSWER_NOT_ALLOWED");

    // The person flips the switch (the Settings window's command; no agent route does).
    rig.chat.set_agent_answering(true);
    let answered = call(&rig, "POST", "agents/answer", json!({ "handle": id, "prompt_id": prompt, "choice": "reject_once" }), Some("session-A")).unwrap().unwrap();
    assert_eq!(answered["answered"]["name"], "Reject");
    let finished = call(&rig, "POST", "agents/wait", json!({ "handles": [id], "wait_ms": crate::test_support::wait::slow_ms(20000) }), Some("session-A")).unwrap().unwrap();
    assert_eq!(finished["agents"][0]["status"], "completed");
}

#[test]
fn the_agent_that_started_a_helper_is_told_its_question_and_may_answer_a_safe_one() {
    let _on = super::helper_answers::test_switch(true);
    let rig = Rig::new("");
    let id = rig.id();
    rig.chat.set_started_by(Some("session-A"));
    // The wait ends early on the question and carries what it needs to answer (never a typed prompt).
    let asked = call(&rig, "POST", "agents/followup", json!({ "handle": id, "task": "perm", "wait_ms": crate::test_support::wait::slow_ms(20000) }), Some("session-A")).unwrap().unwrap();
    assert_eq!(asked["status"], "waiting_input");
    assert_eq!(asked["prompt"]["title"], "Write notes.txt");
    assert_eq!(asked["prompt"]["answerable_by_agent"], json!(true));
    assert_eq!(asked["prompt"]["agent_options"], json!(["allow_once", "reject_once"]), "never the always-allow option: {}", asked["prompt"]);
    let prompt = asked["prompt"]["prompt_id"].as_str().unwrap().to_string();
    assert!(asked["prompt"]["hint"].as_str().unwrap().contains("answer_prompt"), "{}", asked["prompt"]["hint"]);
    // The broad option stays with the person.
    let broad = call(&rig, "POST", "agents/answer", json!({ "handle": id, "prompt_id": prompt, "choice": "allow_always" }), Some("session-A")).unwrap();
    assert_eq!(broad.unwrap_err().code, "AGENT_ANSWER_NEEDS_PERSON");
    assert!(rig.chat.state()["permissions"].as_array().is_some_and(|p| p.len() == 1), "the question is still open for the person");
    // "Allow once" is the agent's to give.
    let answered = call(&rig, "POST", "agents/answer", json!({ "handle": id, "prompt_id": prompt, "choice": "allow_once" }), Some("session-A")).unwrap().unwrap();
    assert_eq!(answered["answered"]["name"], "Allow Once");
    let finished = call(&rig, "POST", "agents/wait", json!({ "handles": [id], "wait_ms": crate::test_support::wait::slow_ms(20000) }), Some("session-A")).unwrap().unwrap();
    assert_eq!(finished["agents"][0]["status"], "completed");
    assert!(wait_until(30, || rig.of_texts_contain("chose:allow_once")), "the choice reached the helper: {:?}", rig.texts());
}

#[test]
fn a_risky_question_of_a_helper_stays_with_the_person_but_the_agent_may_say_no() {
    let _on = super::helper_answers::test_switch(true);
    let rig = Rig::new("");
    let id = rig.id();
    rig.chat.set_started_by(Some("session-A"));
    let asked = call(&rig, "POST", "agents/followup", json!({ "handle": id, "task": "permwith execute cmd:git push origin main", "wait_ms": crate::test_support::wait::slow_ms(20000) }), Some("session-A")).unwrap().unwrap();
    assert_eq!(asked["status"], "waiting_input");
    assert_eq!(asked["prompt"]["agent_options"], json!(["reject_once"]), "only a no: {}", asked["prompt"]);
    let prompt = asked["prompt"]["prompt_id"].as_str().unwrap().to_string();
    let refused = call(&rig, "POST", "agents/answer", json!({ "handle": id, "prompt_id": prompt, "choice": "allow_once" }), Some("session-A")).unwrap();
    assert_eq!(refused.unwrap_err().code, "AGENT_ANSWER_NEEDS_PERSON");
    let no = call(&rig, "POST", "agents/answer", json!({ "handle": id, "prompt_id": prompt, "choice": "reject_once" }), Some("session-A")).unwrap().unwrap();
    assert_eq!(no["answered"]["name"], "Reject");
}

#[test]
fn with_the_setting_off_a_helpers_question_is_the_persons_alone() {
    let _off = super::helper_answers::test_switch(false);
    let rig = Rig::new("");
    let id = rig.id();
    rig.chat.set_started_by(Some("session-A"));
    let asked = call(&rig, "POST", "agents/followup", json!({ "handle": id, "task": "perm", "wait_ms": crate::test_support::wait::slow_ms(20000) }), Some("session-A")).unwrap().unwrap();
    assert_eq!(asked["prompt"]["answerable_by_agent"], json!(false));
    let prompt = asked["prompt"]["prompt_id"].as_str().unwrap().to_string();
    let refused = call(&rig, "POST", "agents/answer", json!({ "handle": id, "prompt_id": prompt, "choice": "reject_once" }), Some("session-A")).unwrap();
    assert_eq!(refused.unwrap_err().code, "AGENT_ANSWER_NOT_ALLOWED");
}

fn make_minion(rig: &Rig) {
    make_outside_minion(rig);
    rig.chat.set_nested_under(Some("parent-pane"));
}

/// A minion whose agent has no pane here (Codex or ChatGPT desktop calling `run_agent`).
fn make_outside_minion(rig: &Rig) {
    rig.chat.set_started_by(Some("session-A"));
    rig.chat.set_started(crate::agent_run_mode::StartedRecord { as_used: "minion".into(), as_reason: "requested".into(), started_as: Some("minion".into()), ..Default::default() });
}

/// The questions the person could see for this chat's pane (the quiet ones are not listed).
fn person_sees(rig: &Rig) -> Vec<crate::questions::Question> {
    crate::questions::store().list_pending(crate::questions::now_ms()).into_iter().filter(|q| q.pane_id.as_deref() == Some(rig.chat.pane_id())).collect()
}

#[test]
fn a_minions_ordinary_ask_goes_only_to_its_agent_and_raises_nothing_for_the_person() {
    let _on = super::helper_answers::test_switch(true);
    let rig = Rig::new("");
    let id = rig.id();
    make_minion(&rig);
    let asked = call(&rig, "POST", "agents/followup", json!({ "handle": id, "task": "perm", "wait_ms": crate::test_support::wait::slow_ms(20000) }), Some("session-A")).unwrap().unwrap();
    // The agent that started it is told, as for any helper.
    assert_eq!(asked["status"], "waiting_input");
    assert_eq!(asked["prompt"]["answerable_by_agent"], json!(true));
    // The person is not: the pane reads as working, and no card or Inbox question exists.
    assert_eq!(rig.chat.state()["status"], "running");
    assert!(person_sees(&rig).is_empty(), "no card for the person: {:?}", person_sees(&rig));
    assert_eq!(rig.chat.quiet_asks().len(), 1);
    let prompt = asked["prompt"]["prompt_id"].as_str().unwrap().to_string();
    let answered = call(&rig, "POST", "agents/answer", json!({ "handle": id, "prompt_id": prompt, "choice": "allow_once" }), Some("session-A")).unwrap().unwrap();
    assert_eq!(answered["answered"]["name"], "Allow Once");
    assert!(wait_until(30, || rig.of_texts_contain("chose:allow_once")), "the choice reached the minion: {:?}", rig.texts());
}

/// The founder's case: a PowerShell ask (tool kind `other`) of a helper started from outside had no card at all.
#[test]
fn the_ask_of_a_minion_with_no_agent_pane_here_is_a_card_the_person_can_answer() {
    let _on = super::helper_answers::test_switch(true);
    let rig = Rig::new("");
    let id = rig.id();
    make_outside_minion(&rig);
    let asked = call(&rig, "POST", "agents/followup", json!({ "handle": id, "task": "permwith other cmd:python -m pip install opencc-python-reimplemented", "wait_ms": crate::test_support::wait::slow_ms(20000) }), Some("session-A")).unwrap().unwrap();
    // The waiting agent is told it is blocked, and on what.
    assert_eq!(asked["status"], "waiting_input");
    assert!(asked["prompt"]["prompt_id"].is_string() && asked["prompt"]["options"].as_array().is_some_and(|o| !o.is_empty()), "{}", asked["prompt"]);
    // And the person is asked too, with Allow and Deny.
    assert_eq!(rig.chat.state()["status"], "waiting_input");
    let cards = person_sees(&rig);
    assert_eq!(cards.len(), 1, "{cards:?}");
    assert!(cards[0].choices.iter().any(|c| c.id == "allow_once") && cards[0].choices.iter().any(|c| c.id.starts_with("reject")), "{cards:?}");
    assert!(rig.chat.quiet_asks().is_empty());
}

#[test]
fn a_minions_risky_ask_is_a_card_for_the_person_and_the_agent_may_only_say_no() {
    let _on = super::helper_answers::test_switch(true);
    let rig = Rig::new("");
    let id = rig.id();
    make_minion(&rig);
    let asked = call(&rig, "POST", "agents/followup", json!({ "handle": id, "task": "permwith execute cmd:git push origin main", "wait_ms": crate::test_support::wait::slow_ms(20000) }), Some("session-A")).unwrap().unwrap();
    assert_eq!(asked["status"], "waiting_input");
    assert_eq!(rig.chat.state()["status"], "waiting_input", "the person is asked");
    let cards = person_sees(&rig);
    assert_eq!(cards.len(), 1, "{cards:?}");
    assert!(cards[0].question.starts_with("A minion ("), "{}", cards[0].question);
    assert!(rig.chat.quiet_asks().is_empty(), "the wake-up note is for ordinary asks only");
    let prompt = asked["prompt"]["prompt_id"].as_str().unwrap().to_string();
    let refused = call(&rig, "POST", "agents/answer", json!({ "handle": id, "prompt_id": prompt, "choice": "allow_once" }), Some("session-A")).unwrap();
    assert_eq!(refused.unwrap_err().code, "AGENT_ANSWER_NEEDS_PERSON");
}

#[test]
fn with_the_switch_off_a_minions_ask_is_refused_and_the_person_is_not_asked() {
    let rig = Rig::new("");
    let id = rig.id();
    make_minion(&rig);
    *rig.chat.switch_for_test.lock() = Some(false);
    let _ = call(&rig, "POST", "agents/followup", json!({ "handle": id, "task": "perm", "wait_ms": crate::test_support::wait::slow_ms(20000) }), Some("session-A"));
    rig.chat.reconcile_cards();
    assert!(person_sees(&rig).is_empty(), "no card");
    assert!(
        wait_until(30, || rig.chat.items().iter().any(|i| matches!(i, crate::session_chat::ChatItem::Notice { text, .. } if text.contains("minions' questions is off")))),
        "the chat says why the ask was refused: {:?}",
        rig.chat.items()
    );
}

#[test]
fn an_agent_may_steer_only_a_chat_it_started() {
    let rig = Rig::new("");
    let id = rig.id();
    // Started by the person: another agent reads it, and cannot change it until the person says yes on a card.
    for (path, body) in [
        ("agents/followup", json!({ "handle": id, "task": "stream 1" })),
        ("agents/send", json!({ "handle": id, "message": "hi" })),
        ("agents/interrupt", json!({ "handle": id })),
        ("agents/close", json!({ "handle": id })),
        ("agents/answer", json!({ "handle": id, "prompt_id": "x", "choice": "y" })),
    ] {
        let result = call(&rig, "POST", path, body.clone(), Some("session-B")).unwrap();
        assert_eq!(result.unwrap_err().code, "CONSENT_PENDING", "{path}");
        // With the setting off nothing is asked and nothing is allowed: the old plain refusal.
        crate::agent_authority::config::with_config(crate::agent_authority::config::Config { ask_before_agent_control: false, ..Default::default() }, || {
            let result = call(&rig, "POST", path, body, Some("session-B")).unwrap();
            assert_eq!(result.unwrap_err().code, "NOT_YOUR_CHAT", "{path}");
        });
    }
    assert!(call(&rig, "GET", &format!("agents/{id}"), Value::Null, Some("session-B")).unwrap().is_ok(), "reading is open");
    // Its own chat: allowed.
    rig.chat.set_started_by(Some("session-B"));
    assert!(call(&rig, "POST", "agents/interrupt", json!({ "handle": id }), Some("session-B")).unwrap().is_ok());
}

#[test]
fn a_caller_that_reconnected_with_its_token_still_steers_its_chat_and_a_stranger_gets_a_way_in() {
    let rig = Rig::new("");
    let id = rig.id();
    let before = format!("owner-{}", uuid::Uuid::new_v4());
    let identity = crate::mcp_sessions::session_identity(&before);
    rig.chat.set_started_by(Some(&before));
    let after = format!("restarted-{}", uuid::Uuid::new_v4());
    let stranger = call(&rig, "POST", "agents/interrupt", json!({ "handle": id }), Some(&after)).unwrap().unwrap_err();
    assert_eq!(stranger.code, "NOT_YOUR_CHAT");
    assert!(stranger.message.contains("attach_agents"), "the refusal says how to get the chat back: {}", stranger.message);
    assert!(stranger.context["try"].as_str().unwrap().contains("attach_agents"));
    crate::mcp_sessions::attach_coordinator(&after, Some(&identity.attach_token), None).unwrap();
    assert!(call(&rig, "POST", "agents/interrupt", json!({ "handle": id }), Some(&after)).unwrap().is_ok());
}

#[test]
fn lane_acp_with_the_labs_switch_off_is_acp_off_and_auto_and_a_missing_lane_run_in_the_terminal() {
    // The switch is off in the test process unless a test of the settings turned it on; this one needs it off.
    if crate::acp::chat_enabled() {
        return;
    }
    let rig = Rig::new("");
    let run = |lane: Option<&str>| {
        let mut body = json!({ "task": "do it", "agent_type": "codex", "project_path": rig.dir.to_string_lossy() });
        if let Some(lane) = lane {
            body["lane"] = json!(lane);
        }
        let segments = ["agents", "run"];
        surface::intercept_noted("POST", &segments, "", body.to_string().as_bytes(), &rig.deps, None)
    };
    let (answer, note) = run(Some("acp"));
    let error = answer.expect("ours").expect_err("refused");
    assert_eq!((error.code.as_str(), error.recoverable), ("ACP_OFF", false));
    assert_eq!(error.message, "Chat (ACP) is off. Turn on Settings > Labs > Chat (ACP), or leave out lane.");
    assert_eq!(error.context["try"]["tool"], "run_agent");
    assert!(note.is_none());
    // Auto and a missing lane: not ours, and the note says the terminal and why.
    for lane in [Some("auto"), None] {
        let (answer, note) = run(lane);
        assert!(answer.is_none(), "{lane:?}: the terminal runs it");
        let note = note.expect("the terminal run is explained");
        assert_eq!(note.used, "terminal");
        assert!(note.reason.contains("off in Labs"), "{}", note.reason);
    }
    let (answer, note) = run(Some("terminal"));
    assert!(answer.is_none() && note.is_some_and(|n| n.used == "terminal"));
    // A word that is not a lane is an error.
    let (answer, _) = run(Some("pty"));
    assert_eq!(answer.expect("ours").expect_err("bad lane").code, "INVALID_ARGUMENT");
}

#[test]
fn an_unregistered_agent_with_lane_acp_is_unknown_agent_listing_the_valid_ids() {
    let rig = Rig::new("");
    let body = json!({ "task": "x", "agent_type": "no_such_agent", "lane": "acp", "project_path": rig.dir.to_string_lossy() });
    let (answer, _) = surface::intercept_noted("POST", &["agents", "run"], "", body.to_string().as_bytes(), &rig.deps, None);
    let error = answer.expect("ours").expect_err("unknown");
    assert_eq!(error.code, "UNKNOWN_AGENT");
    assert!(error.context["valid"].as_array().is_some_and(|ids| ids.iter().any(|id| id == "claude")));
}

#[test]
fn a_chats_lane_note_shows_in_its_answers_and_is_saved_with_its_conversation() {
    let rig = Rig::new("");
    let id = rig.id();
    let note = json!({ "lane_used": "acp", "lane_reason": "auto: Chat (ACP) is on and the chat add-on is installed.", "account": "work" });
    rig.chat.set_lane_note(note.clone());
    let inspected = call(&rig, "GET", &format!("agents/{id}"), Value::Null, None).unwrap().unwrap();
    assert_eq!((inspected["lane_used"].as_str(), inspected["account"].as_str()), (Some("acp"), Some("work")));
    assert!(inspected["lane_reason"].as_str().unwrap().starts_with("auto:"));
    assert_eq!(rig.conversations.record(&id).unwrap().lane_note, Some(note), "kept with the conversation");
}

// ---- P-29: never lose a word --------------------------------------------------------------------------------------

fn journal_of(rig: &Rig) -> PathBuf {
    rig.conversations.journal_path(&rig.id())
}

/// The app starts again on the same data folder; the old run is gone (its adapter stopped). Returns the new chat.
fn next_run(rig: &Rig, opts: &str) -> (Conversations, Arc<AcpChat>) {
    rig.conversations.forget_session(&rig.id());
    let app = conversations_in(&rig.dir, opts);
    app.restore_lazily(&rig.panes);
    let deps = deps_for(&rig.dir, &app);
    super::restore_panes(&deps);
    let chat = get(&rig.id()).expect("the chat is back");
    (app, chat)
}

/// Waits until nothing more is written to the journal. `retire()` closes the session, and the closing can still add a
/// line (a turn end) or let a coalesced write land a moment later; a test that puts "what a killed process left" on
/// disk must do it after that, or the late write lands on top of its file.
fn wait_journal_quiet(rig: &Rig) {
    let quiet_for = crate::acp::journal::COALESCE * 3;
    let mut last = (std::fs::metadata(journal_of(rig)).map(|m| m.len()).unwrap_or(0), Instant::now());
    let deadline = Instant::now() + Duration::from_secs(crate::test_support::wait::slow_secs(10));
    while last.1.elapsed() < quiet_for && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(20));
        let now = std::fs::metadata(journal_of(rig)).map(|m| m.len()).unwrap_or(0);
        if now != last.0 {
            last = (now, Instant::now());
        }
    }
}

#[test]
fn a_kill_in_the_middle_of_a_turn_loses_nothing_and_offers_continue() {
    let rig = Rig::new("");
    let id = rig.id();
    rig.say("stream 2");
    // A long turn; kill the app once some of it is on screen.
    rig.chat.send("slow").expect("the turn starts");
    assert!(wait_until(30, || rig.texts().iter().any(|t| t.contains("s12 "))), "the turn did not get going");
    std::thread::sleep(Duration::from_millis(400));
    // What the disk holds at this moment is all a killed process leaves.
    let on_disk = std::fs::read(journal_of(&rig)).unwrap();
    let seen_before_kill = crate::acp::journal::load(&journal_of(&rig));
    rig.chat.retire();
    wait_journal_quiet(&rig);
    // The kill also cut the last line in half.
    let mut cut = on_disk.clone();
    cut.extend_from_slice(br#"{"v":1,"at":1,"item":{"kind":"assistant","id":"a2.1","te"#);
    std::fs::write(journal_of(&rig), cut).unwrap();

    let (app, chat) = next_run(&rig, "");
    let items = chat.items();
    // Every item the disk had is back, in order, before anything started.
    assert!(!chat.session().is_live(), "restoring starts nothing");
    let ids: Vec<String> = items.iter().map(|i| i.id().to_string()).collect();
    for item in &seen_before_kill.items {
        assert!(ids.contains(&item.id().to_string()), "{} is missing after the kill: {ids:?}", item.id());
    }
    let texts: Vec<String> = items.iter().filter_map(|i| serde_json::to_value(i).unwrap().get("text").and_then(Value::as_str).map(str::to_string)).collect();
    assert!(texts.contains(&"stream 2".to_string()) && texts.contains(&"slow".to_string()));
    assert!(texts.iter().any(|t| t.contains("s12 ")), "the words of the turn that was running are there: {texts:?}");
    // The turn is closed and says why.
    assert!(texts.contains(&crate::acp::chat::INTERRUPTED.to_string()), "{texts:?}");
    assert!(items.iter().any(|i| matches!(i, crate::session_chat::ChatItem::TurnEnd { id, outcome: crate::session_chat::TurnOutcome::Interrupted, .. } if id == "end:2")), "{ids:?}");
    assert_eq!(chat.state()["interruptedTurn"], true);
    // "Continue" can name what was asked, and the resting chat does not read as done.
    assert_eq!(chat.state()["interruptedRequest"], "slow");
    assert_eq!(chat.state()["lastTurn"], "interrupted");

    // "Continue" is the person's click: a normal message. The new turn is numbered after the old ones.
    chat.send("Continue where you left off.").expect("a message goes in");
    assert!(wait_until(30, || chat.items().iter().any(|i| i.id() == "end:3")), "{:?}", chat.items().iter().map(|i| i.id().to_string()).collect::<Vec<_>>());
    assert_eq!(chat.state()["interruptedTurn"], false);
    assert_eq!(chat.state()["lastTurn"], "completed");
    let after: Vec<String> = chat.items().iter().map(|i| i.id().to_string()).collect();
    for id in &ids {
        assert!(after.contains(id), "{id} was replaced by the new turn: {after:?}");
    }
    chat.retire();
    app.forget_session(&id);
}

#[test]
fn a_second_restart_keeps_the_interruption_and_the_continue_offer() {
    let rig = Rig::new("");
    rig.chat.send("slow").expect("the turn starts");
    assert!(wait_until(30, || rig.texts().iter().any(|t| t.contains("s5 "))));
    std::thread::sleep(Duration::from_millis(300));
    let on_disk = std::fs::read(journal_of(&rig)).unwrap();
    rig.chat.retire();
    // Closing can still write a turn end a moment later; wait for it, then put back what a killed process left.
    wait_journal_quiet(&rig);
    std::fs::write(journal_of(&rig), on_disk).unwrap();
    let (app, first) = next_run(&rig, "");
    assert_eq!(first.state()["interruptedTurn"], true);
    let n = first.items().len();
    first.retire();
    app.forget_session(&rig.id());
    let (app2, second) = next_run(&rig, "");
    assert_eq!(second.items().len(), n, "no interruption notice is added twice");
    assert_eq!(second.state()["interruptedTurn"], true);
    second.retire();
    app2.forget_session(&rig.id());
}

#[test]
fn a_failed_restart_keeps_the_history_the_record_and_the_journal() {
    let rig = Rig::new("");
    let id = rig.id();
    rig.say("stream 2");
    rig.chat.retire();
    let before_file = std::fs::read(journal_of(&rig)).unwrap();
    let record_before = rig.conversations.record(&id).unwrap();

    // The next run cannot start the agent at all.
    rig.conversations.forget_session(&id);
    let dir = rig.dir.clone();
    let mut cfg = agents("", &dir).0["fake"].as_ref().clone();
    cfg.command = "this-program-does-not-exist-p29".into();
    let broken: Arc<dyn AgentSource> = Arc::new(Agents(BTreeMap::from([("fake".to_string(), Arc::new(cfg))])));
    let env: Arc<dyn HostEnv> = Arc::new(Env { root: dir.clone() });
    let app = Conversations::new(RecordStore::at(dir.join("conversations.json")), Arc::new(Supervisor::new(SupervisorConfig::default())), env, broken);
    app.restore_lazily(&rig.panes);
    let deps = deps_for(&dir, &app);
    super::restore_panes(&deps);
    let chat = get(&id).expect("the chat is back");
    let shown = chat.items();
    assert!(!shown.is_empty(), "the history shows although the agent cannot start");

    for _ in 0..2 {
        let error = chat.restart().expect_err("the agent cannot start");
        assert!(!error.to_string().is_empty(), "the error is something the person can read");
        assert!(chat.items().starts_with(&shown), "a failed restart takes nothing out of the chat (it may add its error)");
    }
    assert!(std::fs::read(journal_of(&rig)).unwrap().starts_with(&before_file), "the journal only grew: nothing before the failure was changed or cut");
    let record_after = app.record(&id).unwrap();
    assert_eq!(record_after.session_id, record_before.session_id);
    assert_eq!(record_after.last_known_state, LastState::Live);
    chat.retire();
}

#[test]
fn when_the_agent_cannot_bring_the_conversation_back_the_words_stay_and_a_note_says_so() {
    let rig = Rig::new("");
    rig.say("stream 2");
    rig.chat.retire();
    let (app, chat) = next_run(&rig, "lose=1");
    let before = chat.items();
    assert!(before.iter().any(|i| matches!(i, crate::session_chat::ChatItem::User { text, .. } if text == "stream 2")));
    chat.send("stream 1").expect("a message goes in");
    assert!(wait_until(30, || chat.items().iter().any(|i| i.id() == "end:2")), "{:?}", chat.items().iter().map(|i| i.id().to_string()).collect::<Vec<_>>());
    let after = chat.items();
    for item in &before {
        if !matches!(item, crate::session_chat::ChatItem::Session { .. }) {
            assert!(after.contains(item) || after.iter().any(|a| a.id() == item.id()), "{} was lost", item.id());
        }
    }
    assert!(after.iter().any(|i| matches!(i, crate::session_chat::ChatItem::Notice { text, .. } if text.contains("could not be brought back"))));
    chat.retire();
    app.forget_session(&rig.id());
}

fn start_helper_of(rig: &Rig, parent: &str) -> String {
    let cfg = agents(&rig.opts, &rig.dir).0["fake"].as_ref().clone();
    let helper = start(&rig.deps, cfg, StartRequest { agent_id: "fake".into(), folder: rig.dir.clone(), explicit: true, account: None, ..Default::default() }).expect("the helper chat starts");
    let id = helper.pane_id().to_string();
    assert!(crate::pty::pane_parent::set_parent(&rig.deps.registry, &id, parent));
    id
}

#[test]
fn a_person_closing_a_chat_closes_its_helper_chat_and_marks_it_closed() {
    let rig = Rig::new("");
    let boss = rig.id();
    let helper = start_helper_of(&rig, &boss);
    crate::pty::registry::close_with_helpers(&rig.deps.registry, &boss, None, true, false).unwrap();
    let closed = |id: &str| rig.conversations.record(id).is_some_and(|r| r.last_known_state == LastState::Closed);
    assert!(wait_until(30, || get(&boss).is_none() && get(&helper).is_none() && closed(&boss) && closed(&helper)), "both sessions stop and both conversations are marked closed");
    assert_eq!(rig.conversations.record(&boss).unwrap().last_known_state, LastState::Closed);
    assert_eq!(rig.conversations.record(&helper).unwrap().last_known_state, LastState::Closed);
}

#[test]
fn when_the_app_ends_a_helper_chat_stays_restorable_and_is_not_closed_by_its_agent() {
    let rig = Rig::new("");
    let boss = rig.id();
    let helper = start_helper_of(&rig, &boss);
    // The exit path: no helper is closed one by one (see the registry tests); every chat pane's close hook runs with the app ending.
    super::on_pane_gone(&boss, true);
    super::on_pane_gone(&helper, true);
    assert_eq!(rig.conversations.record(&boss).unwrap().last_known_state, LastState::Live);
    assert_eq!(rig.conversations.record(&helper).unwrap().last_known_state, LastState::Live, "restorable at the next start");
    let app = conversations_in(&rig.dir, &rig.opts);
    app.restore_lazily(&rig.panes);
    let mut open = app.open_ids();
    open.sort();
    let mut want = vec![boss.clone(), helper.clone()];
    want.sort();
    assert_eq!(open, want);
}

#[test]
fn followup_on_a_closed_chat_reopens_it_and_loads_the_agents_session() {
    let rig = Rig::new("");
    let id = rig.id();
    rig.chat.set_started_by(Some("session-A"));
    rig.conversations.update(&id, |r| r.started_by = Some("session-A".into()));
    rig.say("stream 2");
    let session_id = rig.conversations.record(&id).unwrap().session_id.expect("the agent gave the chat a session id");

    on_pane_closed(&id);
    assert!(get(&id).is_none(), "the closed chat is not listed");

    // Another agent may not bring it back.
    let refused = call(&rig, "POST", "agents/followup", json!({ "handle": id, "task": "stream 1" }), Some("session-B")).unwrap();
    assert_eq!(refused.unwrap_err().code, "NOT_YOUR_CHAT");

    let done = call(&rig, "POST", "agents/followup", json!({ "handle": id, "task": "stream 3", "wait_ms": crate::test_support::wait::slow_ms(20000) }), Some("session-A")).unwrap().unwrap();
    assert_eq!(done["reopened"]["how"], "chat_reopened");
    assert_eq!(done["reopened"]["previous_handle"], json!(id));
    assert_eq!(done["status"], "completed");
    let chat = get(&id).expect("the chat is back");
    assert_eq!(chat.session().snapshot().session_id.as_deref(), Some(session_id.as_str()), "the agent's own session was loaded, not a new one");
    assert_eq!(rig.conversations.record(&id).unwrap().session_id.as_deref(), Some(session_id.as_str()));
    on_pane_closed(&id);
}

#[test]
fn run_agent_naming_a_closed_chat_reopens_it_on_the_asked_model_not_a_terminal_under_its_name() {
    let rig = Rig::new("");
    let id = rig.id();
    rig.say("stream 1");
    on_pane_closed(&id);
    let done = call(&rig, "POST", "agents/run", json!({ "worker_id": id, "task": "settings", "model": "b", "wait_ms": crate::test_support::wait::slow_ms(20000) }), None).expect("the chat takes it").unwrap();
    assert_eq!(done["reopened"]["how"], "chat_reopened");
    assert!(done["result"].as_str().is_some_and(|r| r.contains("model=b")), "{done}");
    on_pane_closed(&id);
}

#[test]
fn followup_on_a_closed_chat_without_a_session_id_says_so_instead_of_starting_fresh() {
    let rig = Rig::new("");
    let id = rig.id();
    on_pane_closed(&id);
    rig.conversations.update(&id, |r| r.session_id = None);
    let error = call(&rig, "POST", "agents/followup", json!({ "handle": id, "task": "stream 1" }), None).unwrap().unwrap_err();
    assert_eq!(error.code, "ACP_SESSION_UNKNOWN");
    assert!(error.context["recovery"].as_str().unwrap().contains("run_agent"));
    assert!(get(&id).is_none(), "nothing was started");
}

#[test]
fn an_agent_may_steer_a_chat_the_person_put_under_its_pane_and_loses_it_when_it_is_taken_back() {
    use crate::pty::pane_parent::RequestCaller;
    let rig = Rig::new("");
    let id = rig.id();
    rig.chat.adopt_under(Some("pane-boss"));
    assert_eq!(rig.conversations.record(&id).unwrap().parent_pane_id.as_deref(), Some("pane-boss"), "kept for a restart");
    // An agent in another pane, and one with no pane the app could place: still strangers.
    for caller in [Some("pane-other"), None] {
        let _scope = RequestCaller::enter(caller.map(str::to_string));
        let result = call(&rig, "POST", "agents/interrupt", json!({ "handle": id }), Some("session-B")).unwrap();
        // The person made this chat; another agent asks them (a card) instead of getting it.
        assert_eq!(result.unwrap_err().code, "CONSENT_PENDING", "{caller:?}");
    }
    // The agent in the parent pane may send it the next task and stop it.
    {
        let _scope = RequestCaller::enter(Some("pane-boss".into()));
        let done = call(&rig, "POST", "agents/followup", json!({ "handle": id, "task": "stream 1", "wait_ms": crate::test_support::wait::slow_ms(20000) }), Some("session-B")).unwrap().unwrap();
        assert_eq!(done["status"], "completed");
        assert!(call(&rig, "POST", "agents/interrupt", json!({ "handle": id }), Some("session-B")).unwrap().is_ok());
    }
    // "Make it a main agent again": the right goes with the link.
    rig.chat.adopt_under(None);
    assert_eq!(rig.conversations.record(&id).unwrap().parent_pane_id, None);
    let _scope = RequestCaller::enter(Some("pane-boss".into()));
    let result = call(&rig, "POST", "agents/interrupt", json!({ "handle": id }), Some("session-B")).unwrap();
    assert_eq!(result.unwrap_err().code, "CONSENT_PENDING");
}

// ---- spin-offs: message_parent, notes from the agent that spun one off, and what that agent may not do ----------------

fn two_types() -> crate::agent_run_mode::TestEnv {
    crate::agent_run_mode::TestEnv { started_agent_types: crate::agent_run_mode::StartedAgentTypes::Two, ..Default::default() }
}

/// A second chat under `rig`'s chat, started by session-A as a spin-off.
fn spin_off_of(rig: &Rig) -> Arc<AcpChat> {
    let id = start_helper_of(rig, &rig.id());
    let spin = get(&id).expect("the spin-off chat is open");
    spin.set_nested_under(Some(&rig.id()));
    spin.set_started_by(Some("session-A"));
    spin.set_started(crate::agent_run_mode::StartedRecord { as_used: "spin_off".into(), as_reason: "requested".into(), started_as: Some("spin_off".into()), ..Default::default() });
    spin
}

/// The messages of `chat` that came from another agent: `(text, from)`.
fn notes_in(chat: &AcpChat) -> Vec<(String, String)> {
    chat.items()
        .iter()
        .filter_map(|i| match i {
            crate::session_chat::ChatItem::User { text, from: Some(from), .. } => Some((text.clone(), from.clone())),
            _ => None,
        })
        .collect()
}

#[test]
fn a_spin_off_writes_to_the_agent_that_spun_it_off_and_the_note_says_so() {
    crate::agent_run_mode::with_test_env(two_types(), || {
        let rig = Rig::new("");
        let spin = spin_off_of(&rig);
        let reply = super::spin_off::message_parent(&rig.deps.registry, Some(spin.pane_id()), &json!({ "message": "stream 2" })).unwrap();
        assert_eq!(reply["delivered"], true);
        assert_eq!(reply["state"], "started_turn", "an idle agent takes it as a turn");
        assert!(wait_until(30, || notes_in(&rig.chat).iter().any(|(text, from)| text == "stream 2" && from.starts_with("spinoff:"))), "{:?}", notes_in(&rig.chat));
        spin.retire();
    });
}

#[test]
fn a_note_to_a_busy_agent_waits_for_the_end_of_its_turn() {
    crate::agent_run_mode::with_test_env(two_types(), || {
        let rig = Rig::new("");
        let spin = spin_off_of(&rig);
        rig.chat.send("stream 12").expect("a long turn starts");
        let reply = super::spin_off::message_parent(&rig.deps.registry, Some(spin.pane_id()), &json!({ "message": "stream 1" })).unwrap();
        assert_eq!(reply["state"], "queued");
        assert!(wait_until(60, || notes_in(&rig.chat).iter().any(|(text, from)| text == "stream 1" && from.starts_with("spinoff:"))), "it went in once the turn ended: {:?}", rig.texts());
        spin.retire();
    });
}

#[test]
fn message_parent_has_limits_and_refuses_what_is_not_a_spin_off() {
    crate::agent_run_mode::with_test_env(two_types(), || {
        let rig = Rig::new("");
        let spin = spin_off_of(&rig);
        let first = super::spin_off::message_parent(&rig.deps.registry, Some(spin.pane_id()), &json!({ "message": "stream 1", "idempotency_key": "k1" })).unwrap();
        assert_eq!(first["delivered"], true);
        let again = super::spin_off::message_parent(&rig.deps.registry, Some(spin.pane_id()), &json!({ "message": "stream 1", "idempotency_key": "k1" })).unwrap();
        assert_eq!(again["state"], "repeat");
        let soon = super::spin_off::message_parent(&rig.deps.registry, Some(spin.pane_id()), &json!({ "message": "stream 1" })).unwrap();
        assert_eq!(soon["state"], "deferred");
        assert_eq!(soon["delivered"], false);
        let long = "x".repeat(super::spin_off::MAX_CHARS + 1);
        assert_eq!(super::spin_off::message_parent(&rig.deps.registry, Some(spin.pane_id()), &json!({ "message": long })).unwrap_err().code, "MESSAGE_TOO_LONG");
        // The agent that spun it off cannot use it (it has no one above it), nor an agent in no chat.
        assert_eq!(super::spin_off::message_parent(&rig.deps.registry, Some(&rig.id()), &json!({ "message": "hi" })).unwrap_err().code, "NOT_A_SPIN_OFF");
        assert_eq!(super::spin_off::message_parent(&rig.deps.registry, None, &json!({ "message": "hi" })).unwrap_err().code, "NOT_A_SPIN_OFF");
        spin.retire();
    });
}

#[test]
fn message_parent_after_the_parent_closed_says_so() {
    crate::agent_run_mode::with_test_env(two_types(), || {
        let rig = Rig::new("");
        let spin = spin_off_of(&rig);
        on_pane_closed(&rig.id());
        let refused = super::spin_off::message_parent(&rig.deps.registry, Some(spin.pane_id()), &json!({ "message": "hello?" })).unwrap_err();
        assert_eq!(refused.code, "PARENT_CLOSED");
        assert!(!spin.is_closed(), "the spin-off itself lives on");
        spin.retire();
    });
}

#[test]
fn the_agent_that_spun_a_chat_off_may_leave_it_a_note_but_not_answer_drive_or_close_it() {
    crate::agent_run_mode::with_test_env(two_types(), || {
        let rig = Rig::new("");
        let spin = spin_off_of(&rig);
        let id = spin.pane_id().to_string();
        let followup = call(&rig, "POST", "agents/followup", json!({ "handle": id, "task": "stream 1" }), Some("session-A")).unwrap();
        assert_eq!(followup.unwrap_err().code, "SPIN_OFF_PERSON_DRIVES");
        let answer = call(&rig, "POST", "agents/answer", json!({ "handle": id, "prompt_id": "q1", "choice": "allow_once" }), Some("session-A")).unwrap();
        assert_eq!(answer.unwrap_err().code, "SPIN_OFF_ASKS_PERSON");
        let close = call(&rig, "POST", "agents/close", json!({ "handle": id }), Some("session-A")).unwrap();
        assert_eq!(close.unwrap_err().code, "SPIN_OFF_PERSON_OWNS");
        assert!(!spin.is_closed());
        // send_message is a visible note "from <the agent>" in the spin-off.
        let sent = call(&rig, "POST", "agents/send", json!({ "handle": id, "message": "stream 1" }), Some("session-A")).unwrap().unwrap();
        assert_eq!(sent["message"]["delivery"], "started_turn");
        assert!(wait_until(30, || notes_in(&spin).iter().any(|(text, from)| text == "stream 1" && from.starts_with("parent:"))), "{:?}", notes_in(&spin));
        // The person (no agent session) still drives it, once the note's turn is over.
        assert!(wait_until(30, || spin.readiness() == super::Readiness::Ready), "the note's turn ends");
        let person = call(&rig, "POST", "agents/followup", json!({ "handle": id, "task": "stream 1", "wait_ms": crate::test_support::wait::slow_ms(20000) }), None).unwrap();
        assert!(person.is_ok(), "{person:?}");
        spin.retire();
    });
}

#[test]
fn in_one_type_a_helper_is_driven_by_its_agent_as_before() {
    let rig = Rig::new("");
    let helper = start_helper_of(&rig, &rig.id());
    let chat = get(&helper).unwrap();
    chat.set_nested_under(Some(&rig.id()));
    chat.set_started_by(Some("session-A"));
    assert!(!chat.is_spin_off());
    let done = call(&rig, "POST", "agents/followup", json!({ "handle": helper, "task": "stream 1", "wait_ms": crate::test_support::wait::slow_ms(20000) }), Some("session-A")).unwrap().unwrap();
    assert_eq!(done["status"], "completed");
    chat.retire();
}
