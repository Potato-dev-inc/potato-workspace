//! A connector that wants to steer a chat the person started: the card, the three answers, and what never works.

use super::config::{with_config, Config};
use super::consent::{self, CHOICE_ALWAYS, CHOICE_DENY, CHOICE_ONCE};
use super::gate::check_chat_control;
use crate::questions::{self, now_ms, Question, QuestionState};

const ASKING: Config = Config { ask_before_agent_control: true, agents_may_merge: false, ask_before_helpers_start: false };

fn id(tag: &str) -> String {
    format!("{tag}-{}", uuid::Uuid::new_v4())
}

fn ask(session: &str, chat: &str, op: &str, text: Option<&str>) -> Result<(), crate::operations::OperationError> {
    check_chat_control(session, chat, "Claude", Some("D:/work/site"), op, text)
}

fn card_of(error: &crate::operations::OperationError) -> Question {
    let id = error.context["consent_id"].as_str().expect("CONSENT_PENDING names its card");
    questions::store().get(id, now_ms()).expect("the card is in the store")
}

fn person_says(card: &str, choice: &str) {
    let resolution = questions::store().answer(card, Some(choice), None, "desktop", now_ms()).unwrap();
    consent::on_resolved(&resolution.question);
}

fn pending_for(chat: &str) -> Vec<Question> {
    questions::store().list_pending(now_ms()).into_iter().filter(|q| q.consent.as_ref().and_then(|c| c.pane_id.as_deref()) == Some(chat)).collect()
}

#[test]
fn a_connector_asks_first_and_the_card_says_what_it_wants() {
    let (agent, chat) = (id("chatgpt"), id("chat"));
    with_config(ASKING, || {
        let error = ask(&agent, &chat, "send", Some("Please also add tests")).unwrap_err();
        assert_eq!(error.code, "CONSENT_PENDING");
        assert!(error.recoverable);
        assert_eq!(error.retry_after_ms, Some(10_000));
        assert!(error.message.contains("A person has to say yes first"), "{}", error.message);
        let q = card_of(&error);
        assert_eq!(q.question, "Allow another agent to take control of this chat?");
        assert!(q.context.as_deref().unwrap().contains("Please also add tests"));
        let labels: Vec<&str> = q.choices.iter().map(|c| c.label.as_str()).collect();
        assert_eq!(labels, ["Allow once", "Allow for this chat", "Deny"], "no button that grants everything for good");
        let info = q.consent.expect("a consent card");
        assert_eq!((info.action.as_str(), info.op.as_deref(), info.text.as_deref(), info.folder.as_deref()), ("control_chat", Some("send"), Some("Please also add tests"), Some("D:/work/site")));
        // The same request again is the same card.
        assert_eq!(card_of(&ask(&agent, &chat, "send", Some("Please also add tests")).unwrap_err()).id, q.id);
        assert_eq!(pending_for(&chat).len(), 1);
    });
}

#[test]
fn allow_once_covers_that_exact_request_one_time() {
    let (agent, chat) = (id("s"), id("chat"));
    with_config(ASKING, || {
        let first = card_of(&ask(&agent, &chat, "send", Some("one")).unwrap_err());
        person_says(&first.id, CHOICE_ONCE);
        // A different message is not what was allowed.
        let other = card_of(&ask(&agent, &chat, "send", Some("two")).unwrap_err());
        assert_ne!(other.id, first.id);
        assert_eq!(pending_for(&chat).len(), 1, "the client has one card for this chat, not two");
        assert!(ask(&agent, &chat, "stop", None).is_err(), "stopping is not sending");
        // Back to the first request: its yes was replaced by the newer ask, so it asks again; answer the card on screen.
        person_says(&card_of(&ask(&agent, &chat, "stop", None).unwrap_err()).id, CHOICE_ONCE);
        ask(&agent, &chat, "stop", None).expect("the person allowed this stop");
        assert_eq!(ask(&agent, &chat, "stop", None).unwrap_err().code, "CONSENT_PENDING", "once means once");
    });
}

#[test]
fn allow_for_this_chat_covers_that_client_until_the_chat_closes() {
    let (agent, other_agent, chat, other_chat) = (id("s"), id("t"), id("chat"), id("chat"));
    with_config(ASKING, || {
        person_says(&card_of(&ask(&agent, &chat, "send", Some("hi")).unwrap_err()).id, CHOICE_ALWAYS);
        ask(&agent, &chat, "send", Some("hi")).expect("allowed for this chat");
        ask(&agent, &chat, "close", None).expect("any later request on this chat");
        assert_eq!(ask(&agent, &other_chat, "send", Some("hi")).unwrap_err().code, "CONSENT_PENDING", "another chat asks");
        assert_eq!(ask(&other_agent, &chat, "send", Some("hi")).unwrap_err().code, "CONSENT_PENDING", "another client asks");
        consent::forget_chat(&chat);
        assert_eq!(ask(&agent, &chat, "send", Some("hi")).unwrap_err().code, "CONSENT_PENDING", "the grant ended with the chat");
    });
}

#[test]
fn deny_is_a_plain_refusal_and_stays_for_that_client() {
    let (agent, chat) = (id("s"), id("chat"));
    with_config(ASKING, || {
        person_says(&card_of(&ask(&agent, &chat, "send", Some("a")).unwrap_err()).id, CHOICE_DENY);
        for text in ["a", "b"] {
            let error = ask(&agent, &chat, "send", Some(text)).unwrap_err();
            assert_eq!(error.code, "CONSENT_DENIED");
            assert!(error.message.contains("The person said no"));
        }
        assert!(pending_for(&chat).is_empty(), "no new card after a no");
    });
}

#[test]
fn dismissing_the_card_is_a_no() {
    let (agent, chat) = (id("s"), id("chat"));
    with_config(ASKING, || {
        let q = card_of(&ask(&agent, &chat, "close", None).unwrap_err());
        let resolution = questions::store().dismiss(&q.id, now_ms()).unwrap();
        consent::on_resolved(&resolution.question);
        assert_eq!(ask(&agent, &chat, "close", None).unwrap_err().code, "CONSENT_DENIED");
    });
}

#[test]
fn an_unanswered_card_expires_and_the_next_call_asks_again() {
    let (agent, chat) = (id("s"), id("chat"));
    let request = super::consent::Ask {
        session: agent.clone(),
        subject: chat.clone(),
        pane_id: Some(chat.clone()),
        action: super::consent::Action::ControlChat,
        prompt_key: "stop\x1f".into(),
        requester: "ChatGPT".into(),
        target: "Claude".into(),
        risk: None,
        risk_headline: None,
        chat_request: Some(super::consent::ChatRequest::new("stop", None, None)),
    };
    let now = now_ms();
    let super::consent::Verdict::Pending(first) = consent::decide(&request, now) else { panic!("asks") };
    let later = now + 11 * 60 * 1000;
    let super::consent::Verdict::Pending(second) = consent::decide(&request, later) else { panic!("asks again after the card timed out") };
    assert_ne!(first, second);
    assert_eq!(questions::store().get(&first, later).map(|q| q.state), Some(QuestionState::TimedOut));
}

#[test]
fn a_connector_cannot_answer_its_own_card() {
    let (agent, chat) = (id("s"), id("chat"));
    with_config(ASKING, || {
        let q = card_of(&ask(&agent, &chat, "send", Some("x")).unwrap_err());
        let over_http = crate::questions::routes::handle("POST", &["questions", &q.id, "answer"], &serde_json::json!({ "choice_id": "allow_once" }), Some(&agent), false, &|| {}).unwrap();
        assert_eq!(over_http.unwrap_err().0, 403);
        assert_eq!(questions::store().get(&q.id, now_ms()).unwrap().state, QuestionState::Pending);
        assert_eq!(ask(&agent, &chat, "send", Some("x")).unwrap_err().code, "CONSENT_PENDING");
    });
}

#[test]
fn a_chat_on_another_computer_is_never_asked_about() {
    let (agent, chat) = (id("s"), id("far-chat"));
    pm_core::acp::chat::mark_remote_for_tests(&chat);
    with_config(ASKING, || {
        let error = ask(&agent, &chat, "send", Some("x")).unwrap_err();
        assert_eq!(error.code, "REMOTE_PANE");
        assert!(pending_for(&chat).is_empty());
    });
}

#[test]
fn two_clients_get_two_cards_that_name_who_asked() {
    let (a, b, chat) = (id("a"), id("b"), id("chat"));
    with_config(ASKING, || {
        let first = card_of(&ask(&a, &chat, "stop", None).unwrap_err());
        let second = card_of(&ask(&b, &chat, "stop", None).unwrap_err());
        assert_ne!(first.id, second.id);
        person_says(&first.id, CHOICE_ONCE);
        ask(&a, &chat, "stop", None).expect("a was allowed");
        assert_eq!(ask(&b, &chat, "stop", None).unwrap_err().code, "CONSENT_PENDING", "b is still waiting");
    });
}

#[test]
fn the_setting_is_on_for_a_profile_that_never_chose() {
    assert!(super::DEFAULT_ASK_BEFORE_AGENT_CONTROL);
    assert!(super::config::parse("").ask_before_agent_control, "no file: asks");
    assert!(super::config::parse(r#"{"agents_may_merge":true}"#).ask_before_agent_control, "a file without the key: asks");
    assert!(!super::config::parse(r#"{"ask_before_agent_control":false}"#).ask_before_agent_control, "a saved choice stays");
}

#[test]
fn allow_for_this_chat_covers_a_different_message_without_retrying_the_first() {
    let (agent, chat) = (id("s"), id("chat"));
    with_config(ASKING, || {
        person_says(&card_of(&ask(&agent, &chat, "send", Some("first")).unwrap_err()).id, CHOICE_ALWAYS);
        ask(&agent, &chat, "send", Some("something else")).expect("a different message passes at once");
        ask(&agent, &chat, "stop", None).expect("so does another kind of request");
        assert!(pending_for(&chat).is_empty(), "no new card");
    });
}

#[test]
fn two_connections_with_one_name_get_cards_with_different_labels() {
    let (a, b) = (id("a"), id("b"));
    crate::mcp_sessions::note_session_client(&a, "ChatGPT");
    crate::mcp_sessions::note_session_client(&b, "ChatGPT");
    let (first, second) = (crate::mcp_sessions::session_client_label(&a).unwrap(), crate::mcp_sessions::session_client_label(&b).unwrap());
    assert_ne!(first, second);
    assert!(second.starts_with("ChatGPT (connection "), "{second}");
}

fn long(n: usize, tail: char) -> String {
    let mut text = "word ".repeat(n / 5);
    text.push(tail);
    text
}

#[test]
fn a_long_message_still_raises_a_card_and_shows_only_its_start() {
    let agent = id("s");
    with_config(ASKING, || {
        for n in [900, 5_000, 200_000] {
            let chat = id("chat");
            let text = long(n, 'x');
            let error = ask(&agent, &chat, "send", Some(&text)).unwrap_err();
            assert_eq!(error.code, "CONSENT_PENDING", "{n} characters");
            let q = card_of(&error);
            let info = q.consent.expect("consent");
            assert!(info.text.as_deref().unwrap().chars().count() <= 1501, "the stored text is capped");
            assert_eq!(info.text_total.is_some(), n > 1500);
            if n > 1500 {
                assert_eq!(info.text_total, Some(text.chars().count()));
            }
            assert!(q.context.as_deref().unwrap().chars().count() <= 1000);
        }
    });
}

#[test]
fn allow_once_covers_exactly_the_whole_long_text() {
    let (agent, chat) = (id("s"), id("chat"));
    let (a, b) = (long(200_000, 'a'), long(200_000, 'b'));
    with_config(ASKING, || {
        person_says(&card_of(&ask(&agent, &chat, "send", Some(&a)).unwrap_err()).id, CHOICE_ONCE);
        // Same first 1500 characters, different end: not what was allowed.
        assert_eq!(ask(&agent, &chat, "send", Some(&b)).unwrap_err().code, "CONSENT_PENDING");
        person_says(&card_of(&ask(&agent, &chat, "send", Some(&a)).unwrap_err()).id, CHOICE_ONCE);
        ask(&agent, &chat, "send", Some(&a)).expect("the identical text goes through");
        assert_eq!(ask(&agent, &chat, "send", Some(&a)).unwrap_err().code, "CONSENT_PENDING", "once means once");
    });
}

#[test]
fn a_flood_from_one_client_is_bounded_and_says_so() {
    let (agent, other) = (id("flood"), id("calm"));
    with_config(ASKING, || {
        let chats: Vec<String> = (0..10).map(|_| id("chat")).collect();
        let mut codes = Vec::new();
        for chat in &chats {
            codes.push(ask(&agent, chat, "send", Some(&long(5_000, 'z'))).unwrap_err());
        }
        assert_eq!(codes.iter().filter(|e| e.code == "CONSENT_PENDING").count(), 3);
        let refused = codes.last().unwrap();
        assert_eq!(refused.code, "CONSENT_DENIED");
        assert!(refused.message.contains("Too many requests"), "{}", refused.message);
        // Another client is not pushed out.
        assert_eq!(ask(&other, &chats[0], "send", Some("hi")).unwrap_err().code, "CONSENT_PENDING");
    });
}

#[test]
fn a_long_request_cannot_be_approved_by_its_sender() {
    let (agent, chat) = (id("s"), id("chat"));
    with_config(ASKING, || {
        let q = card_of(&ask(&agent, &chat, "send", Some(&long(5_000, 'q'))).unwrap_err());
        let over_http = crate::questions::routes::handle("POST", &["questions", &q.id, "answer"], &serde_json::json!({ "choice_id": "allow_once" }), Some(&agent), false, &|| {}).unwrap();
        assert_eq!(over_http.unwrap_err().0, 403);
        assert_eq!(ask(&agent, &chat, "send", Some(&long(5_000, 'q'))).unwrap_err().code, "CONSENT_PENDING");
    });
}
