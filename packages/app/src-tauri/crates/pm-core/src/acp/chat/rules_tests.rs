//! Force yes, Fences and Pins in a real chat: the fake agent asks, the app answers or leaves the question to the person.
//! Each rig is its own project folder, so the saved rules (a global store) never touch another test.

use std::path::PathBuf;
use std::sync::Arc;

use serde_json::Value;

use super::start::start;
use crate::test_support::chat_rig::{agents, conversations_in, deps_for};
use super::{AcpChat, StartRequest};
use crate::agent_rules::{self, Pin};
use crate::test_support::wait::wait_until;

struct Rig {
    dir: PathBuf,
    chat: Arc<AcpChat>,
    _gate: crate::test_support::wait::Permit<'static>,
}

impl Rig {
    /// `before_start` runs with the project folder before the chat starts (pins and fences are read at the start).
    fn new(opts: &str, before_start: impl FnOnce(&str)) -> Rig {
        Rig::of("fake", opts, StartRequest::default(), before_start)
    }

    /// The fake agent under the id `agent` (the saved Yolo switches are one store for all tests, so each test has its own agent).
    fn of(agent: &str, opts: &str, request: StartRequest, before_start: impl FnOnce(&str)) -> Rig {
        let opts = &format!("id={agent};{opts}");
        let gate = crate::test_support::wait::process_permit();
        let dir = std::env::temp_dir().join(format!("pm-acp-rules-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        before_start(&dir.to_string_lossy());
        let conversations = conversations_in(&dir, opts);
        let deps = deps_for(&dir, &conversations);
        let cfg = agents(opts, &dir).0[agent].as_ref().clone();
        let chat = start(&deps, cfg, StartRequest { agent_id: agent.into(), folder: dir.clone(), explicit: true, ..request }).expect("the fake agent starts");
        Rig { dir, chat, _gate: gate }
    }

    fn project(&self) -> String {
        self.dir.to_string_lossy().into_owned()
    }

    /// Sends and waits for the turn to end.
    fn say(&self, text: &str) {
        self.chat.send(text).unwrap_or_else(|e| panic!("send {text:?}: {e:?}"));
        let turn = self.chat.session().snapshot().turn;
        assert!(wait_until(30, || self.chat.items().iter().any(|i| serde_json::to_value(i).unwrap()["id"] == format!("end:{turn}"))), "the turn did not end: {:?}", self.texts());
    }

    fn texts(&self) -> Vec<String> {
        self.chat.items().iter().filter_map(|i| serde_json::to_value(i).unwrap().get("text").and_then(Value::as_str).map(str::to_string)).collect()
    }

    fn said(&self, needle: &str) -> bool {
        self.texts().iter().any(|t| t.contains(needle))
    }

    fn asked(&self) -> bool {
        wait_until(30, || self.chat.state()["permissions"][0]["questionId"].is_string())
    }

    fn audit(&self, event: &str) -> usize {
        let id = self.chat.pane_id();
        crate::audit::global().recent(500).iter().filter(|e| e.kind == "agent_rules.event" && e.detail["event"] == event && e.detail["pane_id"] == id).count()
    }
}

impl Drop for Rig {
    fn drop(&mut self) {
        self.chat.retire();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

// ---- Force yes -------------------------------------------------------------------------------------------------

#[test]
fn force_yes_is_off_by_default_and_a_question_waits_for_the_person() {
    let rig = Rig::new("", |_| {});
    assert_eq!(rig.chat.state()["forceYes"], false);
    rig.chat.send("permwith execute cmd:git status").unwrap();
    assert!(rig.asked(), "with Force yes off the question is a card");
    assert!(!rig.said("Auto-allowed"));
}

#[test]
fn only_an_ask_with_a_card_waits_on_somebody() {
    let rig = Rig::new("", |_| {});
    rig.chat.send("permwith execute cmd:git status").unwrap();
    assert!(rig.asked());
    let mut snapshot = rig.chat.session().snapshot();
    assert!(rig.chat.waits_on_somebody(&snapshot), "the person has a card for it");
    // As seen in the moment before the app answers it itself: an ask that never got a card.
    snapshot.permission_waits[0].ask_id += 1000;
    assert!(!rig.chat.waits_on_somebody(&snapshot));
}

#[test]
fn force_yes_answers_a_low_risk_question_logs_it_and_leaves_a_quiet_line() {
    let rig = Rig::new("", |_| {});
    rig.chat.set_force_yes(true);
    assert_eq!(rig.chat.state()["forceYes"], true);
    rig.say("permwith execute cmd:git status");
    assert!(rig.said("asked:execute outcome:selected option:allow_once"), "answered with allow once, never allow always: {:?}", rig.texts());
    assert!(rig.said("Auto-allowed: Run git status"), "the quiet line: {:?}", rig.texts());
    assert_eq!(rig.chat.state()["permissions"].as_array().map(Vec::len), Some(0), "no card was raised");
    assert_eq!(rig.audit("auto_allowed"), 1, "the audit log has the answer");
    assert_eq!(rig.audit("force_yes_on"), 1, "and the switch");
    // The audit line holds the program and a hash, never the command text.
    let entries = crate::audit::global().recent(500);
    let line = entries.iter().find(|e| e.detail["event"] == "auto_allowed" && e.detail["pane_id"] == rig.chat.pane_id()).unwrap();
    assert_eq!(line.detail["command"]["program"], "git");
    assert!(!line.detail.to_string().contains("git status"));
}

#[test]
fn force_yes_answers_a_command_that_is_only_in_the_title_like_agy_does() {
    // Agy sends kind execute and the title `dir`, with no rawInput: the title is the command.
    let rig = Rig::new("", |_| {});
    rig.chat.set_force_yes(true);
    rig.say("permwith execute title:dir");
    assert!(rig.said("asked:execute outcome:selected option:allow_once"), "{:?}", rig.texts());
    assert_eq!(rig.chat.state()["permissions"].as_array().map(Vec::len), Some(0), "no card was raised");
    // The prefix some agents add does not matter either.
    let rig = Rig::new("", |_| {});
    rig.chat.set_force_yes(true);
    rig.say("permwith execute title:Run command: dir");
    assert!(rig.said("outcome:selected option:allow_once"), "{:?}", rig.texts());
}

#[test]
fn force_yes_reads_the_command_from_the_tool_call_when_the_question_only_says_run_command() {
    let rig = Rig::new("", |_| {});
    rig.chat.set_force_yes(true);
    rig.say("permwith execute prior:git status");
    assert!(rig.said("asked:execute outcome:selected option:allow_once"), "{:?}", rig.texts());
    assert_eq!(rig.chat.state()["permissions"].as_array().map(Vec::len), Some(0), "no card was raised");
    // The same way, a risky command still goes to the person.
    let rig = Rig::new("", |_| {});
    rig.chat.set_force_yes(true);
    rig.chat.send("permwith execute prior:rm -rf /").unwrap();
    assert!(rig.asked());
    assert!(!rig.said("Auto-allowed"), "{:?}", rig.texts());
}

#[test]
fn force_yes_judges_a_long_command_title_whole_not_the_300_characters_the_card_keeps() {
    // Agy puts a whole script in the title; the state cuts the title for the card (300 characters and an ellipsis).
    let rig = Rig::new("", |_| {});
    rig.chat.set_force_yes(true);
    rig.say(&format!("permwith execute title:echo {}", "a".repeat(500)));
    assert!(rig.said("asked:execute outcome:selected option:allow_once"), "{:?}", rig.texts());
    assert_eq!(rig.chat.state()["permissions"].as_array().map(Vec::len), Some(0), "no card was raised");
}

/// The words the card got for why Force yes left the question to the person.
fn left_line(rig: &Rig) -> String {
    let id = rig.chat.state()["permissions"][0]["questionId"].as_str().unwrap().to_string();
    crate::questions::store().get(&id, crate::questions::now_ms()).and_then(|q| q.context).unwrap_or_default()
}

#[test]
fn a_question_force_yes_leaves_to_the_person_carries_the_reason() {
    for (ask, code) in [("permwith execute title:Run the tests please", "risky"), ("permwith other title:Do a thing", "kind"), ("permwith execute title:cat .env", "secret")] {
        let rig = Rig::new("", |_| {});
        rig.chat.set_force_yes(true);
        rig.chat.send(ask).unwrap();
        assert!(rig.asked(), "{ask}");
        assert!(left_line(&rig).contains(&format!("Force yes asked: {code}")), "{ask}: {}", left_line(&rig));
    }
    // With Force yes off nothing is said.
    let rig = Rig::new("", |_| {});
    rig.chat.send("permwith execute title:Run the tests please").unwrap();
    assert!(rig.asked());
    assert!(!left_line(&rig).contains("Force yes asked"));
}

#[test]
fn a_risky_or_unknown_command_in_the_title_still_asks() {
    for ask in ["permwith execute title:rm -rf /", "permwith execute title:Run the tests please"] {
        let rig = Rig::new("", |_| {});
        rig.chat.set_force_yes(true);
        rig.chat.send(ask).unwrap();
        assert!(rig.asked(), "{ask} must come to the person");
        assert!(!rig.said("Auto-allowed"), "{ask}: {:?}", rig.texts());
    }
}

#[test]
fn titles_that_hide_a_command_inside_a_command_or_were_cut_still_ask() {
    let long = format!("{}; rm -rf ~", "dir ".repeat(600));
    let many = format!("{}rm -rf ~", "dir;".repeat(45));
    let cut = format!("{}…", "dir ".repeat(10));
    let dots = format!("{}...", "dir ".repeat(10));
    let asks = [
        "echo $(rm -rf ~)".to_string(),
        "ls `rm -rf ~`".to_string(),
        "git -c core.pager='rm -rf ~' log".to_string(),
        "cat <(rm -rf ~)".to_string(),
        many,
        long,
        cut,
        dots,
    ];
    for title in asks {
        let rig = Rig::new("", |_| {});
        rig.chat.set_force_yes(true);
        rig.chat.send(&format!("permwith execute title:{title}")).unwrap();
        assert!(rig.asked(), "{} must come to the person", title.chars().take(60).collect::<String>());
        assert!(!rig.said("Auto-allowed"), "{:?}", rig.texts());
    }
}

#[test]
fn a_risky_ask_still_reaches_the_person_with_force_yes_on() {
    let rig = Rig::new("", |_| {});
    rig.chat.set_force_yes(true);
    rig.chat.send("permwith execute cmd:rm -rf /").unwrap();
    assert!(rig.asked(), "a destructive command is a card even with Force yes on");
    assert!(!rig.said("Auto-allowed"), "{:?}", rig.texts());
    assert_eq!(rig.audit("auto_allowed"), 0);
    // The person says no through the card, as always.
    let state = rig.chat.state();
    let option = state["permissions"][0]["options"].as_array().unwrap().iter().find(|o| o["kind"] == "reject_once").unwrap()["id"].as_str().unwrap().to_string();
    let question = state["permissions"][0]["questionId"].as_str().unwrap().to_string();
    crate::questions::store().answer(&question, Some(&option), None, "person", crate::questions::now_ms()).unwrap();
    assert!(wait_until(30, || rig.said("option:reject_once")), "{:?}", rig.texts());
}

#[test]
fn force_yes_never_answers_deleting_moving_unknown_kinds_or_anything_that_looks_like_a_password() {
    for ask in ["permwith delete path:src/a.txt", "permwith move path:src/a.txt", "permwith other cmd:ls", "permwith read path:.env", "permwith execute cmd:echo $PASSWORD"] {
        let rig = Rig::new("", |_| {});
        rig.chat.set_force_yes(true);
        rig.chat.send(ask).unwrap();
        assert!(rig.asked(), "{ask} must come to the person");
        assert!(!rig.said("Auto-allowed"), "{ask}: {:?}", rig.texts());
    }
}

#[test]
fn yolo_answers_a_risky_ask_and_marks_the_audit_entry_but_not_a_secret_a_kind_or_a_fence() {
    let rig = Rig::new("", |_| {});
    rig.chat.set_yolo(true);
    assert_eq!(rig.chat.state()["yolo"], false, "yolo needs Force yes on");
    rig.chat.set_force_yes(true);
    rig.chat.set_yolo(true);
    assert_eq!(rig.chat.state()["yolo"], true);
    rig.say("permwith execute cmd:rm -rf /");
    assert!(rig.said("Auto-allowed"), "yolo answers a risky command: {:?}", rig.texts());
    let id = rig.chat.pane_id();
    let marked = crate::audit::global().recent(500).iter().filter(|e| e.detail["event"] == "auto_allowed" && e.detail["pane_id"] == id && e.detail["level"] == "yolo").count();
    assert_eq!(marked, 1);
    // Still the person's: a password, a kind that always asks.
    for ask in ["permwith execute cmd:echo $PASSWORD", "permwith delete path:src/a.txt", "permwith other cmd:ls"] {
        let rig = Rig::new("", |_| {});
        rig.chat.set_force_yes(true);
        rig.chat.set_yolo(true);
        rig.chat.send(ask).unwrap();
        assert!(rig.asked(), "{ask} must still come to the person");
        assert!(!rig.said("Auto-allowed"), "{ask}: {:?}", rig.texts());
    }
    // Force yes off ends yolo with it.
    rig.chat.set_force_yes(false);
    assert_eq!(rig.chat.state()["yolo"], false);
}

#[test]
fn yolo_does_not_cross_a_fence() {
    let rig = Rig::new("writes=1", |project| {
        agent_rules::store().add_fence(project, "secrets").unwrap();
    });
    rig.chat.set_force_yes(true);
    rig.chat.set_yolo(true);
    rig.say("hello");
    rig.say("permwith edit path:secrets/key.txt");
    assert!(rig.said("option:reject_once"), "{:?}", rig.texts());
    assert!(!rig.said("Auto-allowed"));
    rig.chat.send("permwith execute cmd:ls secrets").unwrap();
    assert!(rig.asked(), "a command naming a fenced path is still the person's");
}

// ---- turning a level on while a card waits ---------------------------------------------------------------------

fn open_card(rig: &Rig, ask: &str) -> String {
    rig.chat.send(ask).unwrap();
    assert!(rig.asked(), "{ask}");
    rig.chat.state()["permissions"][0]["questionId"].as_str().unwrap().to_string()
}

fn question(id: &str) -> crate::questions::Question {
    crate::questions::store().get(id, crate::questions::now_ms()).unwrap()
}

#[test]
fn turning_force_yes_on_answers_the_low_risk_card_that_is_already_waiting() {
    let rig = Rig::new("", |_| {});
    let id = open_card(&rig, "permwith execute cmd:git status");
    rig.chat.set_force_yes(true);
    assert!(wait_until(30, || rig.said("outcome:selected option:allow_once")), "{:?}", rig.texts());
    assert!(wait_until(30, || rig.said("Auto-allowed: Run git status")), "{:?}", rig.texts());
    assert_eq!(question(&id).state, crate::questions::QuestionState::Answered, "the card reads as answered, not dismissed");
    assert_eq!(question(&id).answer.unwrap().answered_by, "rules");
    assert_eq!(rig.audit("auto_allowed"), 1);
}

#[test]
fn a_risky_card_waits_under_force_yes_and_yolo_answers_it_at_once() {
    let rig = Rig::new("", |_| {});
    let id = open_card(&rig, "permwith execute cmd:rm -rf /");
    rig.chat.set_force_yes(true);
    assert_eq!(question(&id).state, crate::questions::QuestionState::Pending);
    rig.chat.set_yolo(true);
    assert!(wait_until(30, || rig.said("outcome:selected option:allow_once")), "{:?}", rig.texts());
    assert_eq!(question(&id).state, crate::questions::QuestionState::Answered);
}

#[test]
fn turning_yolo_on_leaves_the_waiting_cards_that_are_only_the_persons() {
    for ask in ["permwith execute cmd:echo $PASSWORD", "permwith read path:.env", "permwith delete path:src/a.txt", "permwith move path:src/a.txt", "permwith other cmd:ls", "permwith switch_mode title:Leave plan mode", "permwith execute cmd:ls secrets"] {
        let rig = Rig::new("", |project| {
            agent_rules::store().add_fence(project, "secrets").unwrap();
        });
        // The first message carries the fence note in front of it.
        rig.say("hello");
        let id = open_card(&rig, ask);
        rig.chat.set_force_yes(true);
        rig.chat.set_yolo(true);
        // Both switches decide before they return.
        assert_eq!(question(&id).state, crate::questions::QuestionState::Pending, "{ask}");
        assert_eq!(rig.audit("auto_allowed"), 0, "{ask}");
    }
}

#[test]
fn a_level_turned_on_or_off_while_a_turn_runs_counts_at_once() {
    let rig = Rig::new("", |_| {});
    // Right after the send, before or just after the agent asks: answered either way.
    rig.chat.send("permwith execute cmd:rm -rf /").unwrap();
    rig.chat.set_force_yes(true);
    rig.chat.set_yolo(true);
    assert!(wait_until(30, || rig.said("outcome:selected option:allow_once")), "{:?}", rig.texts());
    assert_eq!(rig.audit("auto_allowed"), 1);
    assert!(wait_until(30, || rig.chat.readiness() == super::Readiness::Ready));
    rig.chat.set_force_yes(false);
    open_card(&rig, "permwith execute cmd:git status");
    assert_eq!(rig.audit("auto_allowed"), 1, "off is off at once");
}

#[test]
fn a_helper_follows_its_own_switch_not_the_one_of_the_chat_that_started_it() {
    let parent = Rig::new("", |_| {});
    parent.chat.set_force_yes(true);
    parent.chat.set_yolo(true);
    let helper = Rig::new("", |_| {});
    helper.chat.set_nested_under(Some(parent.chat.pane_id()));
    let id = open_card(&helper, "permwith execute cmd:rm -rf /");
    assert_eq!(question(&id).state, crate::questions::QuestionState::Pending, "the parent's yolo is not the helper's");
    helper.chat.set_force_yes(true);
    helper.chat.set_yolo(true);
    assert!(wait_until(30, || helper.said("option:allow_once")), "{:?}", helper.texts());
}

// ---- Fences ----------------------------------------------------------------------------------------------------

#[test]
fn a_write_inside_a_fence_is_denied_with_a_note_and_nothing_is_written() {
    let rig = Rig::new("writes=1", |project| {
        agent_rules::store().add_fence(project, "secrets").unwrap();
    });
    rig.say("hello");
    assert!(rig.said("- secrets"), "the first message carries the fence: {:?}", rig.texts());
    rig.say("permwith edit path:secrets/key.txt");
    assert!(rig.said("asked:edit outcome:selected option:reject_once"), "the agent was told no: {:?}", rig.texts());
    assert!(rig.said("Blocked by a fence: secrets/key.txt is fenced (secrets)"), "{:?}", rig.texts());
    assert!(!rig.dir.join("permwith.txt").exists(), "the denied write did not happen");
    assert_eq!(rig.audit("fence_denied"), 1);
    assert_eq!(rig.chat.state()["permissions"].as_array().map(Vec::len), Some(0), "the person was not asked");
}

#[test]
fn the_fence_holds_when_force_yes_is_on_and_a_write_outside_it_is_left_alone() {
    let rig = Rig::new("writes=1", |project| {
        agent_rules::store().add_fence(project, "secrets").unwrap();
    });
    rig.chat.set_force_yes(true);
    rig.say("hello");
    rig.say("permwith edit path:secrets/key.txt");
    assert!(rig.said("option:reject_once"), "{:?}", rig.texts());
    assert!(!rig.said("Auto-allowed"));
    // Outside the fence Force yes answers as usual.
    rig.say("permwith edit path:src/ok.txt");
    assert!(rig.said("Auto-allowed: Touch src/ok.txt"), "{:?}", rig.texts());
    assert!(rig.dir.join("permwith.txt").exists());
}

#[test]
fn a_fence_added_after_the_chat_started_counts_at_once_and_a_command_that_names_it_asks_the_person() {
    let rig = Rig::new("", |_| {});
    rig.chat.set_force_yes(true);
    agent_rules::store().add_fence(&rig.project(), "secrets").unwrap();
    rig.say("hello");
    rig.chat.send("permwith execute cmd:ls secrets").unwrap();
    assert!(rig.asked(), "Force yes does not answer a command that names a fenced path");
}

// ---- Pins ------------------------------------------------------------------------------------------------------

#[test]
fn a_new_chat_starts_with_the_pins_of_its_project() {
    let rig = Rig::new("", |project| {
        agent_rules::store().set_pin(Some(project), Pin { force_yes: Some(true), notes: Some("Run the tests first.".into()), ..Default::default() }).unwrap();
    });
    assert_eq!(rig.chat.state()["forceYes"], true, "the pin turned Force yes on for a new agent");
    rig.say("hello");
    assert!(rig.said("Run the tests first."), "the pinned notes went with the first message: {:?}", rig.texts());
    // Said once: the second message is plain.
    rig.say("again");
    let echoes = rig.texts().iter().filter(|t| t.contains("Run the tests first.")).count();
    assert_eq!(echoes, 1, "{:?}", rig.texts());
}

#[test]
fn a_chat_in_another_project_does_not_pick_up_this_projects_pins() {
    let _ = Rig::new("", |project| {
        agent_rules::store().set_pin(Some(project), Pin { force_yes: Some(true), ..Default::default() }).unwrap();
    });
    let other = Rig::new("", |_| {});
    assert_eq!(other.chat.state()["forceYes"], false);
}

// ---- The agent's Yolo switch (Settings > Agents > the agent) --------------------------------------------------------

const RISKY: &str = "permwith execute cmd:rm -rf /";

/// What the Settings command does.
fn flip(agent: &str, on: bool) {
    agent_rules::store().set_yolo_for_agent(agent, on).unwrap();
    super::rules::yolo_switch_changed(agent, on);
}

fn agent_id() -> String {
    format!("yolo-{}", uuid::Uuid::new_v4().simple())
}

#[test]
fn the_agents_switch_runs_a_new_chat_without_a_question_from_its_first_turn_and_off_asks_again() {
    let agent = agent_id();
    flip(&agent, true);
    let rig = Rig::of(&agent, "", StartRequest::default(), |_| {});
    rig.say(RISKY);
    assert!(rig.said("option:allow_once"), "{:?}", rig.texts());
    let state = rig.chat.state();
    assert_eq!((state["yolo"].clone(), state["forceYes"].clone(), state["yoloFromSwitch"].clone()), (true.into(), true.into(), true.into()));
    flip(&agent, false);
    assert_eq!((rig.chat.state()["yolo"].clone(), rig.chat.state()["forceYes"].clone()), (false.into(), false.into()));
    let id = open_card(&rig, RISKY);
    // An open chat follows the switch, and what waits in it is answered.
    flip(&agent, true);
    assert_eq!(question(&id).state, crate::questions::QuestionState::Answered);
    flip(&agent, false);
}

#[test]
fn what_yolo_never_answers_still_asks_under_the_switch() {
    let agent = agent_id();
    flip(&agent, true);
    for ask in ["permwith execute cmd:echo $PASSWORD", "permwith delete path:src/a.txt", "permwith execute cmd:ls secrets", "permwith edit path:agent_rules.json"] {
        let rig = Rig::of(&agent, "", StartRequest::default(), |project| {
            agent_rules::store().add_fence(project, "secrets").unwrap();
        });
        rig.say("hello");
        open_card(&rig, ask);
        assert_eq!(rig.audit("auto_allowed"), 0, "{ask}");
    }
    flip(&agent, false);
}

#[test]
fn a_chat_the_person_set_by_hand_does_not_follow_the_switch() {
    let agent = agent_id();
    flip(&agent, true);
    let off = Rig::of(&agent, "", StartRequest::default(), |_| {});
    off.chat.set_level_by_hand(false, false);
    assert!(!off.chat.yolo() && !off.chat.force_yes());
    assert_eq!(off.audit("yolo_off"), 1);
    open_card(&off, RISKY);
    flip(&agent, false);
    flip(&agent, true);
    assert!(!off.chat.yolo(), "still off after the switch was turned on anew");
    assert!(!off.chat.yolo_without_asking(), "an agent cannot get it back without a card");
    // Kept with the conversation, so a restart does not turn it on again.
    let saved = off.chat.conversations.as_ref().unwrap().record(off.chat.pane_id()).unwrap();
    assert_eq!(saved.yolo_bar, Some(crate::acp::record::YoloBar::Person));

    let on = Rig::of(&agent, "", StartRequest::default(), |_| {});
    on.chat.set_level_by_hand(true, true);
    flip(&agent, false);
    assert!(on.chat.yolo() && !on.chat.yolo_from_switch(), "turned on by hand stays on");
}

#[test]
fn a_borrowed_a_read_only_a_far_and_another_persons_chat_never_follow_the_switch() {
    let agent = agent_id();
    flip(&agent, true);
    let lent = Rig::of(&agent, "", StartRequest::default(), |_| {});
    assert!(lent.chat.yolo());
    lent.chat.conversations.as_ref().unwrap().update(lent.chat.pane_id(), |r| r.account = Some("lend:g1".into()));
    assert!(!lent.chat.yolo() && !lent.chat.force_yes());
    open_card(&lent, RISKY);

    let reading = Rig::of(&agent, "read_only=ask", StartRequest::default(), |_| {});
    super::read_only::enable(&reading.chat).unwrap();
    assert!(!reading.chat.yolo());

    let theirs = {
        let _request = super::rules::StartBar::foreign();
        Rig::of(&agent, "", StartRequest::default(), |_| {})
    };
    open_card(&theirs, RISKY);
    let saved = theirs.chat.conversations.as_ref().unwrap().record(theirs.chat.pane_id()).unwrap();
    assert_eq!(saved.yolo_bar, Some(crate::acp::record::YoloBar::Excluded), "kept over a restart");
    // A helper it starts, and that helper's helper, are not the person's either.
    let helper = Rig::of(&agent, "", StartRequest { parent_pane: Some(theirs.chat.pane_id().into()), ..Default::default() }, |_| {});
    let nested = Rig::of(&agent, "", StartRequest { parent_pane: Some(helper.chat.pane_id().into()), ..Default::default() }, |_| {});
    assert!(!theirs.chat.yolo() && !helper.chat.yolo() && !nested.chat.yolo());
    // So is a helper of a borrowed chat, though it runs on the person's own sign-in.
    let of_lent = Rig::of(&agent, "", StartRequest { parent_pane: Some(lent.chat.pane_id().into()), ..Default::default() }, |_| {});
    assert!(!of_lent.chat.yolo());
    open_card(&of_lent, RISKY);
    let own = Rig::of(&agent, "", StartRequest::default(), |_| {});
    assert!(own.chat.yolo(), "the mark ends with the request");

    let host = crate::ssh::model::SshHost::parse("box", "Box", "me@box.test", None, None).unwrap();
    let params = crate::acp::session::SessionParams { key: "far".into(), cwd: own.dir.clone(), resume_session_id: None };
    let cfg = agents(&format!("id={agent}"), &own.dir).0[&agent].clone();
    let env = Arc::new(crate::test_support::chat_rig::Env { root: own.dir.clone() });
    let session = crate::acp::session::AcpSession::new_remote(cfg, env, params, host, "/srv".into());
    let far = AcpChat::build("far-yolo-test", "Far", session, Arc::new(super::QuietHost), None);
    assert!(!far.yolo() && !far.force_yes());
    flip(&agent, false);
}

#[test]
fn helpers_of_a_borrowed_terminal_or_of_a_caller_nobody_can_place_never_follow_the_switch() {
    use crate::pty::pane_parent::RequestCaller;
    let agent = agent_id();
    flip(&agent, true);
    let started_from = |caller: Option<&str>| {
        let _request = RequestCaller::enter(caller.map(str::to_string));
        Rig::of(&agent, "", StartRequest { is_helper: true, ..Default::default() }, |_| {}).chat.yolo()
    };
    let id = || format!("term-{}", uuid::Uuid::new_v4());
    assert!(started_from(Some(&id())), "the person's own terminal");
    assert!(!started_from(None), "a headless run");

    // A real spawn with a borrowed sign-in (it stops at the account, which this test program has none of).
    let lent = id();
    let args = crate::pty::SpawnPaneArgs { agent_type: "claude".into(), cwd: Some(std::env::current_dir().unwrap().to_string_lossy().into_owned()), cols: None, rows: None, extra_args: None, pane_id: Some(lent.clone()), read_only: false, account: Some("lend:g1".into()), guard_env: None };
    assert!(crate::pty::registry_spawn_pane(&Arc::new(parking_lot::Mutex::new(crate::pty::PaneRegistry::new())), args).is_err());
    assert!(!started_from(Some(&lent)));

    // The terminal of a run: its parent is the one saved with the run.
    let (own, mission, below_lent) = (id(), id(), id());
    super::rules::note_run_terminal(&own, Some(&id()));
    super::rules::note_run_terminal(&mission, None);
    super::rules::note_run_terminal(&below_lent, Some(&lent));
    assert_eq!([&own, &mission, &below_lent].map(|pane| started_from(Some(pane))), [true, false, false]);
    flip(&agent, false);
}
