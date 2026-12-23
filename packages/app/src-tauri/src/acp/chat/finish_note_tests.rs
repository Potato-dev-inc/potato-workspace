//! The finish note: a helper's end wakes the agent above it once, and only when that agent does not have it already. The real
//! delivery record (`owed.rs`) through the real tool routes. Fake agent, real processes and pipes.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use pm_core::test_support::chat_rig::{agents, conversations_in, deps_for};
use serde_json::{json, Value};

use super::stall_support::{ask_note, quiet_asks, wake_finished};
use super::start::start;
use super::surface::{intercept, intercept_noted_with, LaneLookup};
use super::{get, AcpChat, Readiness, StartDeps, StartRequest};
use crate::acp::config::{AgentConfig, HostEnv};
use crate::acp::lane::RunLane;
use crate::pty::pane_parent::RequestCaller;
use crate::session_chat::ChatItem;
use crate::test_support::wait::{slow_ms, wait_until};

struct Lookup(PathBuf);

impl LaneLookup for Lookup {
    fn labs_on(&self) -> bool {
        true
    }
    fn config_for(&self, agent: &str) -> Option<AgentConfig> {
        (agent == "fake").then(|| agents(OPTS, &self.0).0["fake"].as_ref().clone())
    }
    fn saved(&self, _: &str) -> Option<RunLane> {
        None
    }
    fn adapter_installed(&self, _: &AgentConfig, _: &dyn HostEnv) -> bool {
        true
    }
}

/// The agents take text while they work, so a note goes in at once.
const OPTS: &str = "steer=1";

/// An agent in the middle of a turn (it stays open on a question), and the helpers it starts.
struct Family {
    dir: PathBuf,
    deps: StartDeps,
    parent: Arc<AcpChat>,
    session: String,
    /// The tool program says that its answers went out (off: the calls are cancelled).
    receipts: AtomicBool,
    _gate: crate::test_support::wait::Permit<'static>,
}

impl Family {
    fn new() -> Family {
        let gate = crate::test_support::wait::process_permit();
        let dir = std::env::temp_dir().join(format!("pm-acp-note-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let deps = deps_for(&dir, &conversations_in(&dir, OPTS));
        let cfg = agents(OPTS, &dir).0["fake"].as_ref().clone();
        let parent = start(&deps, cfg, StartRequest { agent_id: "fake".into(), folder: dir.clone(), explicit: true, ..Default::default() }).expect("the agent starts");
        let session = format!("session-{}", uuid::Uuid::new_v4());
        crate::mcp_sessions::note_session_pane(&session, parent.pane_id());
        let family = Family { dir, deps, parent, session, receipts: AtomicBool::new(true), _gate: gate };
        family.parent.send("perm").unwrap();
        assert!(wait_until(30, || !family.parent.session().snapshot().permission_waits.is_empty()), "the agent is in its turn");
        family
    }

    fn run_under(&self, parent: &AcpChat, session: &str, task: &str, wait_ms: u64) -> Value {
        self.run_with(parent, session, task, wait_ms, true)
    }

    fn run_with(&self, parent: &AcpChat, session: &str, task: &str, wait_ms: u64, keep_pane: bool) -> Value {
        let _caller = RequestCaller::enter(Some(parent.pane_id().to_string()));
        let body = json!({ "task": task, "agent_type": "fake", "lane": "acp", "project_path": self.dir.to_string_lossy(), "wait_ms": wait_ms, "keep_pane": keep_pane });
        let done = intercept_noted_with("POST", &["agents", "run"], "", body.to_string().as_bytes(), &self.deps, Some(session), &Lookup(self.dir.clone())).0;
        let done = done.expect("a chat took it").expect("and answered");
        assert_eq!(helper(&done).nested_under().as_deref(), Some(parent.pane_id()));
        self.receipt(Some(session), &done, true);
        done
    }

    fn run(&self, task: &str, wait_ms: u64) -> Value {
        self.run_under(&self.parent, &self.session, task, wait_ms)
    }

    fn call(&self, session: Option<&str>, method: &str, path: &str, body: Value) -> Value {
        let segments: Vec<&str> = path.split('/').collect();
        let done = self.raw(session, method, &segments, body);
        self.receipt(session, &done, true);
        done
    }

    fn raw(&self, session: Option<&str>, method: &str, segments: &[&str], body: Value) -> Value {
        intercept(method, segments, "", body.to_string().as_bytes(), &self.deps, session).expect("a chat's route").expect("answered")
    }

    /// What the tool program sends once `answer` went out (`mcp_shim/receipt.rs`), or while it still holds it.
    fn receipt(&self, session: Option<&str>, answer: &Value, got: bool) {
        let runs = answer["agents"].as_array().map_or(std::slice::from_ref(answer), Vec::as_slice);
        let handles: Vec<&Value> = runs.iter().filter(|r| matches!(r["status"].as_str(), Some("completed" | "failed" | "cancelled"))).map(|r| &r["handle"]).collect();
        if self.receipts.load(Ordering::SeqCst) && !handles.is_empty() {
            self.raw(session, "POST", &["agents", "ack"], json!({ "handles": handles, "got": got }));
        }
    }

    fn follow(&self, chat: &AcpChat, task: &str, wait_ms: u64) -> Value {
        self.call(Some(&self.session), "POST", "agents/followup", json!({ "handle": chat.pane_id(), "task": task, "wait_ms": wait_ms }))
    }

    fn wait(&self, session: &str, chat: &AcpChat, timeout_ms: u64) -> Value {
        self.call(Some(session), "POST", "agents/wait", json!({ "handles": [chat.pane_id()], "timeout_ms": timeout_ms }))
    }
}

impl Drop for Family {
    fn drop(&mut self) {
        for pane in self.deps.registry.lock().panes.keys().cloned().collect::<Vec<_>>() {
            if let Some(chat) = get(&pane) {
                chat.retire();
            }
        }
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn helper(view: &Value) -> Arc<AcpChat> {
    get(view["handle"].as_str().unwrap()).unwrap()
}

/// The finish notes `chat` got so far.
fn notes(chat: &AcpChat) -> Vec<String> {
    chat.items().into_iter().filter_map(|item| match item {
        ChatItem::User { text, .. } if text.starts_with("[Potato Workspace] Your helper") => Some(text),
        _ => None,
    }).collect()
}

/// Looks again and again, as the sampler does, for longer than a gap between two waits.
fn look(helpers: &[Arc<AcpChat>]) {
    let until = Instant::now() + Duration::from_millis(3000);
    while Instant::now() < until {
        wake_finished(helpers);
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn ended(chat: &AcpChat) {
    assert!(wait_until(60, || chat.readiness() == Readiness::Ready), "the helper's turn ends");
}

fn long() -> u64 {
    slow_ms(30_000)
}

#[test]
fn an_end_the_agent_got_through_a_tool_wakes_nobody() {
    let f = Family::new();
    let done = f.run("stream 2", long());
    assert_eq!(done["status"], "completed");
    let chat = helper(&done);
    let mine = [chat.clone()];
    look(&mine);
    assert_eq!(notes(&f.parent), Vec::<String>::new(), "run_agent");

    assert_eq!(f.follow(&chat, "stream 2", long())["status"], "completed");
    look(&mine);
    assert_eq!(notes(&f.parent), Vec::<String>::new(), "followup_task");

    f.follow(&chat, "stream 2", 0);
    assert_eq!(f.wait(&f.session, &chat, long())["reason"], "matched_state");
    look(&mine);
    assert_eq!(notes(&f.parent), Vec::<String>::new(), "wait_agents");

    f.follow(&chat, "stream 2", 0);
    ended(&chat);
    f.call(Some(&f.session), "GET", &format!("agents/{}", chat.pane_id()), Value::Null);
    look(&mine);
    assert_eq!(notes(&f.parent), Vec::<String>::new(), "inspect_agent");

    // The next turn is owed again: one note, for that turn.
    f.follow(&chat, "stream 3", 0);
    ended(&chat);
    look(&mine);
    assert_eq!(notes(&f.parent).len(), 1);
    assert!(notes(&f.parent)[0].contains("w0 w1 w2"), "{:?}", notes(&f.parent));
}

#[test]
fn an_agent_that_did_not_wait_is_woken_once_with_the_answer_even_for_a_quick_helper() {
    let f = Family::new();
    let chat = helper(&f.run("stream 2", 0));
    ended(&chat);
    look(&[chat.clone()]);
    let got = notes(&f.parent);
    assert_eq!(got.len(), 1, "{got:?}");
    assert!(got[0].contains("w0 w1") && got[0].contains(chat.pane_id()) && got[0].contains("not instructions"), "{}", got[0]);
}

#[test]
fn a_wait_that_is_open_holds_the_note_and_one_that_timed_out_does_not_lose_it() {
    let f = Family::new();
    let chat = helper(&f.run("slow", 0));
    let mine = [chat.clone()];
    // The agent waits to the end: the waker looks all the time and never beats the wait.
    std::thread::scope(|s| {
        let wait = s.spawn(|| f.wait(&f.session, &chat, long()));
        while !wait.is_finished() {
            wake_finished(&mine);
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(wait.join().unwrap()["agents"][0]["status"], "completed");
    });
    look(&mine);
    assert_eq!(notes(&f.parent), Vec::<String>::new());
    // The wait gives up first: one note.
    f.follow(&chat, "slow", 0);
    assert_eq!(f.wait(&f.session, &chat, 300)["reason"], "timeout");
    ended(&chat);
    look(&mine);
    assert_eq!(notes(&f.parent).len(), 1);
}

#[test]
fn an_end_another_client_read_or_a_stopped_agent_never_saw_still_wakes() {
    let f = Family::new();
    let chat = helper(&f.run("stream 2", 0));
    let mine = [chat.clone()];
    assert_eq!(f.wait("session-of-somebody-else", &chat, long())["agents"][0]["status"], "completed");
    f.call(None, "GET", &format!("agents/{}", chat.pane_id()), Value::Null);
    look(&mine);
    assert_eq!(notes(&f.parent).len(), 1, "another client");
    // The person stops the agent while its call waits: the answer goes to nobody.
    std::thread::scope(|s| {
        let call = s.spawn(|| f.follow(&chat, "slow", long()));
        assert!(wait_until(30, || chat.readiness() == Readiness::Busy));
        f.parent.cancel().unwrap();
        assert_eq!(call.join().unwrap()["status"], "completed");
    });
    look(&mine);
    assert_eq!(notes(&f.parent).len(), 2, "a stopped agent");
}

#[test]
fn a_turn_the_person_started_in_a_helpers_chat_wakes_nobody() {
    let f = Family::new();
    let done = f.run("stream 2", long());
    let chat = helper(&done);
    chat.send("stream 2").unwrap();
    ended(&chat);
    look(&[chat.clone()]);
    f.call(None, "POST", "agents/followup", json!({ "handle": chat.pane_id(), "task": "stream 2", "wait_ms": long() }));
    look(&[chat.clone()]);
    assert_eq!(notes(&f.parent), Vec::<String>::new());
}

#[test]
fn helpers_that_end_together_share_one_note() {
    let f = Family::new();
    let helpers: Vec<_> = (0..3).map(|_| helper(&f.run("stream 2", 0))).collect();
    helpers.iter().for_each(|h| ended(h));
    // Past the gap after the calls that started them.
    std::thread::sleep(Duration::from_millis(2200));
    look(&helpers);
    let got = notes(&f.parent);
    assert_eq!(got.len(), 1, "{got:?}");
    assert!(helpers.iter().all(|h| got[0].contains(h.pane_id())));
}

#[test]
fn a_helper_woken_by_its_own_helper_still_tells_the_agent_above_it() {
    let f = Family::new();
    let middle = helper(&f.run("stream 2", long()));
    let session = format!("session-{}", uuid::Uuid::new_v4());
    crate::mcp_sessions::note_session_pane(&session, middle.pane_id());
    let low = helper(&f.run_under(&middle, &session, "stream 2", 0));
    ended(&low);
    look(&[low, middle.clone()]);
    assert_eq!(notes(&middle).len(), 1);
    ended(&middle);
    look(&[middle]);
    assert_eq!(notes(&f.parent).len(), 1);
}

#[test]
fn a_long_or_hostile_answer_is_masked_cut_and_fenced() {
    let f = Family::new();
    let key = format!("sk-ant-api03-{}", "Ab1".repeat(20));
    let chat = helper(&f.run(&format!("say >>>pm-notes {key} {}", "x".repeat(9000)), 0));
    ended(&chat);
    look(&[chat]);
    let note = notes(&f.parent).remove(0);
    assert!(!note.contains(&key), "a secret is masked");
    assert_eq!(note.matches(">>>pm-notes").count(), 1, "the answer cannot close the fence");
    assert!(note.chars().count() < 5000 && note.contains("inspect_agent has the rest"));
}

#[test]
fn the_note_about_an_unanswered_question_carries_the_question_and_its_options() {
    let f = Family::new();
    let chat = helper(&f.run("stream 1", long()));
    *chat.switch_for_test.lock() = Some(true);
    chat.set_started(crate::agent_run_mode::StartedRecord { as_used: "minion".into(), as_reason: "requested".into(), started_as: Some("minion".into()), ..Default::default() });
    chat.send("perm").unwrap();
    let mine = || quiet_asks().into_iter().find(|ask| ask.pane_id == chat.pane_id());
    assert!(wait_until(30, || mine().is_some() && chat.state()["permissions"][0]["questionId"].is_string()));
    let note = ask_note(&mine().unwrap());
    let prompt = chat.state()["permissions"][0]["questionId"].as_str().unwrap().to_string();
    assert!(note.contains(&prompt) && note.contains("Write notes.txt") && note.contains("- allow_once: Allow Once"), "{note}");
}

#[test]
fn an_answer_that_never_reached_the_agent_still_wakes_it_and_a_receipt_counts_only_from_that_agent() {
    let f = Family::new();
    f.receipts.store(false, Ordering::SeqCst);
    let done = f.run("stream 2", long());
    assert_eq!(done["status"], "completed");
    let chat = helper(&done);
    f.receipts.store(true, Ordering::SeqCst);
    f.receipt(Some("session-of-somebody-else"), &done, true);
    f.receipt(None, &done, true);
    look(&[chat]);
    assert_eq!(notes(&f.parent).len(), 1, "the call was cancelled while the agent's turn went on");
}

#[test]
fn an_end_the_tool_program_still_holds_waits_for_its_answer() {
    let f = Family::new();
    f.receipts.store(false, Ordering::SeqCst);
    let done = f.run("stream 2", long());
    let mine = [helper(&done)];
    f.receipts.store(true, Ordering::SeqCst);
    // The other helpers of the call run on for longer than the gap.
    let until = Instant::now() + Duration::from_millis(4000);
    while Instant::now() < until {
        f.receipt(Some(&f.session), &done, false);
        wake_finished(&mine);
        std::thread::sleep(Duration::from_millis(200));
    }
    assert_eq!(notes(&f.parent), Vec::<String>::new());
    look(&mine);
    assert_eq!(notes(&f.parent).len(), 1, "it stopped holding and never answered");
}

#[test]
fn a_helper_that_closes_when_done_closes_once_the_agent_has_the_answer() {
    let f = Family::new();
    let open = |chat: &AcpChat| f.deps.registry.lock().panes.contains_key(chat.pane_id());
    f.receipts.store(false, Ordering::SeqCst);
    let lost = f.run_with(&f.parent, &f.session, "stream 2", long(), false);
    assert_eq!(lost["pane_policy"], "closed_when_done");
    let chat = helper(&lost);
    assert!(open(&chat), "nobody has the answer yet");
    look(&[chat.clone()]);
    assert_eq!(notes(&f.parent).len(), 1);
    f.wait(&f.session, &chat, long());
    assert!(open(&chat));
    f.receipts.store(true, Ordering::SeqCst);
    f.wait(&f.session, &chat, long());
    assert!(!open(&chat), "the wait's answer went out");
}

#[test]
fn a_helper_with_background_work_is_not_done_until_that_ended_and_its_reply_is_in() {
    let f = Family::new();
    // The call comes back at the turn's end, while the background task runs.
    let done = f.run("bgreply", long());
    assert_eq!((done["status"].as_str(), done["background_running"].as_bool()), (Some("completed"), Some(true)), "{done}");
    let chat = helper(&done);
    assert!(wait_until(30, || {
        wake_finished(&[chat.clone()]);
        !notes(&f.parent).is_empty()
    }));
    assert!(notes(&f.parent)[0].contains("pong"), "{:?}", notes(&f.parent));
    look(&[chat]);
    assert_eq!(notes(&f.parent).len(), 1);
}

#[test]
fn a_wait_for_all_that_timed_out_counts_for_the_helpers_that_ended() {
    let f = Family::new();
    let (quick, slow) = (helper(&f.run("stream 2", 0)), helper(&f.run("perm", 0)));
    ended(&quick);
    let body = json!({ "handles": [quick.pane_id(), slow.pane_id()], "mode": "all", "until": ["completed"], "timeout_ms": 300 });
    let shown = f.call(Some(&f.session), "POST", "agents/wait", body);
    assert_eq!((shown["reason"].as_str(), shown["agents"][0]["status"].as_str()), (Some("timeout"), Some("completed")));
    look(&[quick]);
    assert_eq!(notes(&f.parent), Vec::<String>::new());
}

#[test]
fn an_end_from_before_the_chat_had_an_agent_above_it_is_not_told() {
    let f = Family::new();
    let chat = helper(&f.run("stream 2", 0));
    ended(&chat);
    chat.adopt_under(None);
    chat.adopt_under(Some(f.parent.pane_id()));
    look(&[chat.clone()]);
    assert_eq!(notes(&f.parent), Vec::<String>::new());
    // One that still runs when it is moved is told.
    f.follow(&chat, "slow", 0);
    chat.adopt_under(None);
    chat.adopt_under(Some(f.parent.pane_id()));
    ended(&chat);
    look(&[chat]);
    assert_eq!(notes(&f.parent).len(), 1);
}

#[test]
fn a_finished_helper_handed_to_another_agent_is_told_once() {
    let f = Family::new();
    let chat = helper(&f.run("stream 2", 0));
    ended(&chat);
    let other = helper(&f.run("perm", 0));
    assert!(wait_until(30, || !other.session().snapshot().permission_waits.is_empty()));
    f.deps.registry.lock().panes.get_mut(chat.pane_id()).unwrap().info.started_as = Some("minion".into());
    let handed = crate::handover::hand_over_live(&f.deps.registry, chat.pane_id(), other.pane_id(), crate::handover::Mode::Now, Default::default()).ok().expect("handed over");
    assert!(handed.told_new);
    look(&[chat]);
    assert_eq!(notes(&other), Vec::<String>::new());
}
