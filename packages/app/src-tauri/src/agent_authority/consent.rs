//! The consent card: a question Potato Workspace asks the person on behalf of an agent that wants to
//! control a pane it did not start, or to answer a risky prompt in one.
//!
//! It is stored as an ordinary question (`questions::Question` with `consent` set), so the Inbox,
//! the phone's question list, the "Needs you" count and the push pipeline already know how to show
//! it. This module adds the part a question does not have: what the answer MEANS for the agent's
//! next call.
//!
//! * Allow once: the agent's next matching call goes through, once.
//! * Always for this pane (take-over only): that pane no longer asks THE AGENT THAT ASKED (its
//!   reconnects and the helpers the bridge linked to it, `mcp_sessions::grant_identity`), for as long
//!   as the app runs. Any other agent that wants the pane gets its own card.
//! * Deny, or dismissing the card: the agent's calls fail with `CONSENT_DENIED` while the card is
//!   remembered (ten minutes), then it may ask again.
//!
//! Answering a risky prompt on a pane that is not the agent's own is decided each time; there is no
//! "always" for it.

use crate::audit::{self, Kind, Who};
use crate::questions::{self, Choice, ConsentInfo, NewQuestion, Question, QuestionState};
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use std::collections::{HashMap, HashSet};

pub const CHOICE_ONCE: &str = "allow_once";
pub const CHOICE_ALWAYS: &str = "always";
pub const CHOICE_DENY: &str = "deny";

const ACTION_TAKE_OVER: &str = "take_over";
const ACTION_ANSWER: &str = "answer_prompt";
const ACTION_CONFIG: &str = "config_change";
const ACTION_BACKGROUND: &str = "background_command";
const ACTION_MODE: &str = "permission_mode";
/// The "mode" of a [`Action::PermissionMode`] card that asks for the app's own Yolo in one chat (no agent's mode is meant by it).
pub const YOLO: &str = "yolo";
const ACTION_CONTROL_CHAT: &str = "control_chat";
/// How long the agent's call can stay unanswered before the card expires.
const CARD_TIMEOUT_S: u64 = 600;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Action {
    TakeOver,
    AnswerPrompt,
    /// A shell command (curl, the CLI) in an agent pane changes the app (`shell_gate`).
    ConfigChange,
    /// An agent wants to start a command that keeps running in the background (`start_terminal`, `agent_terminals`).
    BackgroundCommand,
    /// An agent wants a helper in a permission mode looser than the person's default (`permission_mode`).
    PermissionMode,
    /// A connector (another app's agent) wants to steer, stop or close a chat the PERSON started (`gate::check_chat_control`).
    ControlChat,
}

impl Action {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::TakeOver => ACTION_TAKE_OVER,
            Self::AnswerPrompt => ACTION_ANSWER,
            Self::ConfigChange => ACTION_CONFIG,
            Self::BackgroundCommand => ACTION_BACKGROUND,
            Self::PermissionMode => ACTION_MODE,
            Self::ControlChat => ACTION_CONTROL_CHAT,
        }
    }
}

/// What the agent is asking for.
#[derive(Debug, Clone)]
pub struct Ask {
    /// The MCP connection that is asking.
    pub session: String,
    /// The pane id, or the run handle when there is no pane. What a grant or a remembered answer is keyed on.
    pub subject: String,
    pub pane_id: Option<String>,
    pub action: Action,
    /// For `answer_prompt`: the prompt's id, so "once" covers one prompt.
    pub prompt_key: String,
    /// Words for the card.
    pub requester: String,
    pub target: String,
    /// For `answer_prompt`: `medium` or `high`, and the plain headline ("Delete a folder").
    pub risk: Option<String>,
    pub risk_headline: Option<String>,
    /// For `control_chat`: what it wants to do and the exact message, if any.
    pub chat_request: Option<ChatRequest>,
}

/// What a connector wants to do to a chat: `send`, `follow_up`, `stop`, `mode`, `close` or `answer`, and its message text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatRequest {
    pub op: String,
    /// Only the start of the message (`SHOWN_TEXT_CHARS`): the whole text is never stored, the card is bound to it by hash (`gate::check_chat_control`).
    pub text: Option<String>,
    /// How many characters the whole message has.
    pub total_chars: usize,
    /// The chat's folder, for the card.
    pub folder: Option<String>,
}

impl ChatRequest {
    /// Keeps only what the card shows; the caller binds the full text by hash.
    pub fn new(op: &str, text: Option<&str>, folder: Option<&str>) -> Self {
        Self { op: op.to_string(), text: text.map(shown_text), total_chars: text.map_or(0, |t| t.chars().count()), folder: folder.map(str::to_string) }
    }
}

/// The card shows at most this much of a message (the whole text still decides which card it is, by hash).
const SHOWN_TEXT_CHARS: usize = 1500;
/// The Inbox line and the phone push carry a shorter start (a question's context is capped at 1000 characters).
const CONTEXT_TEXT_CHARS: usize = 300;
/// At most this many unanswered take-control cards per client, and in all: a flood never fills the store or hides other cards.
const MAX_CHAT_CARDS_PER_CLIENT: usize = 3;
#[cfg(not(test))]
const MAX_CHAT_CARDS: usize = 20;
/// The tests share one store and leave cards open, so the total cap is out of their way (the per-client cap is tested).
#[cfg(test)]
const MAX_CHAT_CARDS: usize = 100_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Basis {
    Once,
    Always,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    Allowed(Basis),
    /// A card is waiting for the person. The id is the question's.
    Pending(String),
    Denied(String),
    /// Too many requests are waiting for the person (or the store is full): this one was not even asked.
    TooMany,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct Key {
    session: String,
    subject: String,
    action: Action,
    prompt: String,
}

struct Slot {
    question_id: String,
    /// "Allow once" was used up by a call that went through.
    consumed: bool,
}

#[derive(Default)]
struct Ledger {
    slots: HashMap<Key, Slot>,
    /// (agent identity, pane) pairs the person allowed to take over without asking again. Keyed by
    /// the agent too: "always" was said to the agent on the card, not to every agent.
    always: HashSet<(String, String)>,
    /// Chats (their pane ids) where the person said "allow for this chat" to background commands.
    chats: HashSet<String>,
    /// (agent identity, chat) pairs the person allowed "for this chat" to control it: forgotten when the chat closes (`forget_chat`) or the app restarts.
    chat_grants: HashSet<(String, String)>,
}

static LEDGER: Lazy<Mutex<Ledger>> = Lazy::new(|| Mutex::new(Ledger::default()));

fn key_of(ask: &Ask) -> Key {
    Key { session: ask.session.clone(), subject: ask.subject.clone(), action: ask.action, prompt: ask.prompt_key.clone() }
}

#[cfg(test)]
/// Has the person said "always for this pane" to this agent (`session`, or its lineage)?
pub fn always_allowed(session: &str, subject: &str) -> bool {
    LEDGER.lock().always.contains(&grant_key(session, subject))
}

fn grant_key(session: &str, subject: &str) -> (String, String) {
    (crate::mcp_sessions::grant_identity(session), subject.to_string())
}

/// What the call may do now. Creates the card the first time; afterwards reads the person's answer.
pub fn decide(ask: &Ask, now: u64) -> Verdict {
    let key = key_of(ask);
    let grant = grant_key(&ask.session, &ask.subject);
    let mut guard = LEDGER.lock();
    // Plain `&mut Ledger`, so the slot and the grant set can be borrowed side by side.
    let ledger = &mut *guard;
    if ask.action == Action::TakeOver && ledger.always.contains(&grant) {
        return Verdict::Allowed(Basis::Always);
    }
    // "Allow for this chat": later background commands of that chat do not ask, unless one is dangerous (it has a risk).
    if ask.action == Action::BackgroundCommand && ask.risk.is_none() && ledger.chats.contains(&ask.subject) {
        return Verdict::Allowed(Basis::Always);
    }
    if ask.action == Action::ControlChat && ledger.chat_grants.contains(&grant) {
        return Verdict::Allowed(Basis::Always);
    }
    if let Some(slot) = ledger.slots.get_mut(&key) {
        if let Some(question) = questions::store().get(&slot.question_id, now) {
            match question.state {
                QuestionState::Pending => return Verdict::Pending(question.id),
                QuestionState::Cancelled => return Verdict::Denied(question.id),
                QuestionState::Answered => {
                    let choice = question.answer.as_ref().and_then(|a| a.choice_id.as_deref());
                    match choice {
                        Some(CHOICE_ALWAYS) if ask.action == Action::TakeOver => {
                            ledger.always.insert(grant);
                            return Verdict::Allowed(Basis::Always);
                        }
                        Some(CHOICE_ALWAYS) if ask.action == Action::ControlChat => {
                            ledger.chat_grants.insert(grant);
                            return Verdict::Allowed(Basis::Always);
                        }
                        Some(CHOICE_ALWAYS) if ask.action == Action::BackgroundCommand && ask.risk.is_none() => {
                            ledger.chats.insert(ask.subject.clone());
                            return Verdict::Allowed(Basis::Always);
                        }
                        Some(CHOICE_ONCE) | Some(CHOICE_ALWAYS) if !slot.consumed => {
                            slot.consumed = true;
                            return Verdict::Allowed(Basis::Once);
                        }
                        // "Once" already used, or a deny: a used-up permit asks again below.
                        Some(CHOICE_ONCE) | Some(CHOICE_ALWAYS) => {}
                        _ => return Verdict::Denied(question.id),
                    }
                }
                QuestionState::TimedOut => {}
            }
        }
        ledger.slots.remove(&key);
    }
    // One card per client and chat: a new request from the same client replaces its older unanswered card, so cards never stack.
    if ask.action == Action::ControlChat {
        let older: Vec<String> = ledger.slots.iter().filter(|(k, _)| k.session == key.session && k.subject == key.subject && k.action == key.action).map(|(_, slot)| slot.question_id.clone()).collect();
        for id in older {
            // A no stands for this client and chat, whatever it asks next (until the card is forgotten).
            if let Some(q) = questions::store().get(&id, now) {
                let said_no = q.state == QuestionState::Cancelled || (q.state == QuestionState::Answered && q.answer.as_ref().and_then(|a| a.choice_id.as_deref()) == Some(CHOICE_DENY));
                if said_no {
                    return Verdict::Denied(q.id);
                }
            }
            questions::store().expire(&id, now);
        }
        ledger.slots.retain(|k, _| !(k.session == key.session && k.subject == key.subject && k.action == key.action));
    }
    if ask.action == Action::ControlChat {
        let waiting: Vec<&Key> = ledger.slots.iter().filter(|(k, slot)| k.action == Action::ControlChat && questions::store().get(&slot.question_id, now).is_some_and(|q| q.state == QuestionState::Pending)).map(|(k, _)| k).collect();
        if waiting.len() >= MAX_CHAT_CARDS || waiting.iter().filter(|k| k.session == key.session).count() >= MAX_CHAT_CARDS_PER_CLIENT {
            return Verdict::TooMany;
        }
    }
    match raise(ask, now) {
        Some(id) => {
            ledger.slots.insert(key, Slot { question_id: id.clone(), consumed: false });
            Verdict::Pending(id)
        }
        // The store is full of unanswered questions: say "no" rather than let the call through.
        None => Verdict::TooMany,
    }
}

/// The mode id a looser-mode request for chat `pane` is waiting on the person for (its card is still open), if any.
pub fn pending_mode(pane: &str, now: u64) -> Option<String> {
    let ledger = LEDGER.lock();
    ledger.slots.iter().find(|(key, slot)| key.action == Action::PermissionMode && key.subject == pane && !slot.consumed && questions::store().get(&slot.question_id, now).is_some_and(|q| q.state == QuestionState::Pending)).map(|(key, _)| key.prompt.clone())
}

/// A chat ended: "allow for this chat" ends with it.
pub fn forget_chat(chat_pane: &str) {
    let mut ledger = LEDGER.lock();
    ledger.chats.remove(chat_pane);
    ledger.chat_grants.retain(|(_, chat)| chat != chat_pane);
    // The answered card must not re-grant it on the next call.
    ledger.slots.retain(|k, _| !(k.action == Action::ControlChat && k.subject == chat_pane));
}

/// What a card asks for when a program nobody could place starts or steers agents (setting "Ask me before other tools start agents" on).
pub const START_OR_STEER: &str = "start or steer agents";

/// "change your settings", or just "start or steer agents" (that target is already a verb phrase).
pub fn change_phrase(target: &str) -> String {
    if target == START_OR_STEER { target.to_string() } else { format!("change {target}") }
}

/// The requester's name inside a sentence: "Allow another agent to ..." rather than "Allow Another agent ...".
fn in_sentence(requester: &str) -> String {
    if requester == super::gate::UNKNOWN_REQUESTER {
        "another agent".to_string()
    } else {
        requester.to_string()
    }
}

/// Why a settings change is asked. From a shell command (it has a pane) it says so; from an MCP tool call (no pane) it
/// names the agent instead, since there is no command window.
fn config_change_reason(ask: &Ask) -> String {
    let source = if ask.pane_id.is_some() {
        "It asked from a command in its own window.".to_string()
    } else {
        format!("{} asked through its tools.", ask.requester)
    };
    match &ask.risk_headline {
        Some(detail) => format!("{detail}. {source}"),
        None => source,
    }
}

fn shown_text(text: &str) -> String {
    clip(text, SHOWN_TEXT_CHARS)
}

fn clip(text: &str, max: usize) -> String {
    if text.chars().count() > max {
        format!("{}…", text.chars().take(max).collect::<String>())
    } else {
        text.to_string()
    }
}

fn card_words(ask: &Ask) -> (String, String, Vec<Choice>) {
    let choice = |id: &str, label: &str| Choice { id: id.into(), label: label.into() };
    let who = in_sentence(&ask.requester);
    match ask.action {
        Action::TakeOver => (
            format!("Allow {who} to control {}?", ask.target),
            "It would type into the window and answer its questions. It did not start this window.".to_string(),
            vec![choice(CHOICE_ONCE, "Allow once"), choice(CHOICE_ALWAYS, "Always allow here"), choice(CHOICE_DENY, "Deny")],
        ),
        Action::ConfigChange => (
            format!("Allow {who} to {}?", change_phrase(&ask.target)),
            config_change_reason(ask),
            vec![choice(CHOICE_ONCE, "Allow once"), choice(CHOICE_DENY, "Deny")],
        ),
        Action::BackgroundCommand => {
            // Words for the Inbox; the app shows its own sentence from `consent.action` (`ConsentCard`).
            let mut choices = vec![choice(CHOICE_ONCE, "Allow once")];
            if ask.risk.is_none() {
                choices.push(choice(CHOICE_ALWAYS, "Allow for this chat"));
            }
            choices.push(choice(CHOICE_DENY, "No"));
            (
                format!("{who} wants to run a command in the background: {}", ask.target),
                ask.risk_headline.clone().unwrap_or_default(),
                choices,
            )
        }
        Action::PermissionMode if ask.prompt_key == YOLO => {
            let chat = ask.chat_request.as_ref().and_then(|r| r.text.as_deref()).unwrap_or("this chat");
            (
                format!("Allow {who} to turn on Yolo in {}?", clip(chat, 120)),
                format!("Yolo lets this one chat run commands and change or delete files without asking you, until you turn it off. {} is what the program that asks calls itself; it is not proof.", clip(&ask.requester, 100)),
                vec![choice(CHOICE_ONCE, "Allow"), choice(CHOICE_DENY, "Deny")],
            )
        }
        // Words for the Inbox and the phone; the app shows its own sentence from `consent.action` (`ConsentCard`).
        Action::PermissionMode => (
            format!("Allow {who} to switch this agent to \"{}\"?", ask.target),
            "That lets it do more without asking you than your usual setting. Allow only switches it right away; the task it asked with is not sent, so it has to ask again. Otherwise it stays as it is.".to_string(),
            vec![choice(CHOICE_ONCE, "Allow"), choice(CHOICE_DENY, "Deny")],
        ),
        Action::ControlChat => {
            let request = ask.chat_request.as_ref();
            let what = match request.map(|r| r.op.as_str()) {
                Some("send") => "send it a message",
                Some("follow_up") => "start its next turn with a message",
                Some("stop") => "stop what it is doing",
                Some("mode") => "change its permission mode",
                Some("close") => "close it",
                Some("answer") => "answer a question in it",
                _ => "control it",
            };
            let mut context = format!("Chat: {}. {} (the name is what that program says about itself; it is not proof) wants to {what}.", clip(&ask.target, 100), clip(&ask.requester, 100));
            if let Some(r) = request.filter(|r| r.text.is_some()) {
                let text = r.text.as_deref().unwrap_or_default();
                context.push_str(&format!(" Its message: \"{}\"", clip(text, CONTEXT_TEXT_CHARS)));
                if r.total_chars > CONTEXT_TEXT_CHARS {
                    context.push_str(&format!(" (message continues, {} characters in total)", r.total_chars));
                }
            }
            context.push_str(" It did not start this chat.");
            // A question's context is capped (1000): the card itself shows the message, so cut the line, never the card.
            let context = clip(&context, 990);
            (
                format!("Allow {who} to take control of this chat?"),
                context,
                vec![choice(CHOICE_ONCE, "Allow once"), choice(CHOICE_ALWAYS, "Allow for this chat"), choice(CHOICE_DENY, "Deny")],
            )
        }
        Action::AnswerPrompt => (
            format!("Allow {who} to answer a question in {}?", ask.target),
            ask.risk_headline
                .clone()
                .map(|headline| format!("{headline}. It did not start this window."))
                .unwrap_or_else(|| "It did not start this window.".to_string()),
            vec![choice(CHOICE_ONCE, "Allow once"), choice(CHOICE_DENY, "Deny")],
        ),
    }
}

fn raise(ask: &Ask, now: u64) -> Option<String> {
    let (text, context, choices) = card_words(ask);
    let created = questions::store()
        .create(
            NewQuestion {
                asker: None,
                // The push label: "Claude asks". The target is in the text.
                agent: Some(ask.requester.clone()),
                // Not the target pane's id: the pane is not the one waiting, the person is.
                pane_id: None,
                question: text,
                choices,
                allow_free_text: Some(false),
                context: Some(context),
                timeout_s: Some(CARD_TIMEOUT_S),
                urgency: Some("high".into()),
                kind: None,
                consent: Some(ConsentInfo {
                    action: ask.action.as_str().into(),
                    requester: ask.requester.clone(),
                    target: ask.target.clone(),
                    pane_id: ask.pane_id.clone(),
                    risk: ask.risk.clone(),
                    op: ask.chat_request.as_ref().map(|r| r.op.clone()),
                    text: ask.chat_request.as_ref().and_then(|r| r.text.clone()),
                    text_total: ask.chat_request.as_ref().filter(|r| r.total_chars > SHOWN_TEXT_CHARS).map(|r| r.total_chars),
                    folder: ask.chat_request.as_ref().and_then(|r| r.folder.clone()),
                }),
                limit: None,
            },
            now,
        )
        // Only a full store means "too many"; any other refusal is a bug that must not pose as one.
        .map_err(|e| {
            debug_assert!(e.code == "TOO_MANY_QUESTIONS", "consent card refused: {}", e.message);
            e
        })
        .ok()?;
    // A question's push has no buttons: it opens the app. That is the whole point.
    crate::push::notify_question(&created);
    // Tell the windows to re-read the list now instead of at the next poll. Not in unit tests:
    // reaching the app handle's event code links Tauri's window layer into the test binary, which
    // then fails to start on Windows (see docs/REPO_MAP.md, "Tests that touch Tauri window APIs").
    #[cfg(not(test))]
    if crate::bridge::live_app().is_some() {
        questions::routes::publish_changed();
    }
    Some(created.id)
}

/// The person said yes: switch that chat now, to exactly the mode on the card, once. Only the ledger says which (the
/// card's own words are never read back). A chat that cannot take it now (busy, gone) leaves the yes for the caller's next call.
fn apply_mode(question_id: &str) {
    let waiting = LEDGER.lock().slots.iter().find(|(key, slot)| key.action == Action::PermissionMode && slot.question_id == question_id && !slot.consumed).map(|(key, _)| key.clone());
    let Some(key) = waiting else { return };
    if key.prompt == YOLO {
        // Used up whether or not the chat is still there: this yes never waits for a later call.
        if let Some(slot) = LEDGER.lock().slots.get_mut(&key).filter(|slot| slot.question_id == question_id) {
            slot.consumed = true;
        }
        if let Some(chat) = crate::acp::chat::get(&key.subject).filter(|chat| !chat.is_closed()) {
            chat.allow_yolo();
        }
        return;
    }
    let chat = crate::acp::chat::get(&key.subject).filter(|chat| !chat.is_closed());
    let applied = chat.is_some_and(|chat| chat.permission_modes().is_some_and(|modes| chat.set_config(&modes.option_id, &key.prompt).is_ok()));
    // Used up only once it took: a caller's retry meanwhile finds the yes and sets the same mode, never a second card.
    if applied {
        if let Some(slot) = LEDGER.lock().slots.get_mut(&key).filter(|slot| slot.question_id == question_id) {
            slot.consumed = true;
        }
    }
}

/// Called by the questions store after a person answered or dismissed a card. Writes the audit line
/// and remembers "always".
pub fn on_resolved(question: &Question) {
    let Some(info) = &question.consent else { return };
    let by = question.answer.as_ref().map(|a| a.answered_by.as_str()).unwrap_or("desktop");
    let who = if by == "phone" { Who::Device(None) } else { Who::Desktop };
    let choice = question.answer.as_ref().and_then(|a| a.choice_id.as_deref());
    let decision = match (question.state, choice) {
        (QuestionState::Answered, Some(CHOICE_ONCE)) => "allow_once",
        (QuestionState::Answered, Some(CHOICE_ALWAYS)) => "always",
        (QuestionState::Answered, _) => "deny",
        (QuestionState::Cancelled, _) => "dismissed",
        _ => return,
    };
    if decision == "always" && (info.action == ACTION_TAKE_OVER || info.action == ACTION_CONTROL_CHAT) {
        // The grant goes to the agent whose call raised this card (its slot), never to the pane alone.
        let asked = LEDGER
            .lock()
            .slots
            .iter()
            .find(|(_, slot)| slot.question_id == question.id)
            .map(|(key, _)| (key.session.clone(), key.subject.clone()));
        if let Some((session, subject)) = asked {
            // Resolved outside the ledger lock: it reads the connection table.
            let grant = grant_key(&session, &subject);
            let mut ledger = LEDGER.lock();
            // "Allow for this chat" covers every later request of that client on that chat, whatever the message.
            if info.action == ACTION_CONTROL_CHAT { ledger.chat_grants.insert(grant) } else { ledger.always.insert(grant) };
        }
    }
    if decision == "allow_once" && info.action == ACTION_MODE {
        apply_mode(&question.id);
    }
    let who_asked = in_sentence(&info.requester);
    let (allowed, refused) = if info.action == ACTION_ANSWER {
        (
            format!("to answer a question in {}", info.target),
            format!("{who_asked} answering in {}", info.target),
        )
    } else if info.action == ACTION_CONFIG {
        (format!("to {}", change_phrase(&info.target)), if info.target == START_OR_STEER { format!("{who_asked} starting or steering agents") } else { format!("{who_asked} changing {}", info.target) })
    } else if info.action == ACTION_BACKGROUND {
        (format!("to run {} in the background", info.target), format!("{who_asked} running {} in the background", info.target))
    } else if info.action == ACTION_MODE {
        (format!("to switch an agent to {}", info.target), format!("{who_asked} switching an agent to {}", info.target))
    } else {
        (format!("to control {}", info.target), format!("{who_asked} controlling {}", info.target))
    };
    let summary = match decision {
        "allow_once" => format!("You allowed {who_asked} {allowed}, once"),
        "always" => format!("You allowed {who_asked} {allowed}, always here"),
        _ => format!("You said no to {refused}"),
    };
    audit::record(
        Kind::Consent,
        who,
        &summary,
        serde_json::json!({
            "action": info.action,
            "decision": decision,
            "pane_id": info.pane_id,
            "risk": info.risk,
            "question_id": question.id,
        }),
    );
}


#[cfg(test)]
mod reason_tests {
    use super::*;

    fn change(pane: Option<&str>, requester: &str) -> Ask {
        Ask {
            session: "s".into(),
            subject: "PUT /config".into(),
            pane_id: pane.map(String::from),
            action: Action::ConfigChange,
            prompt_key: String::new(),
            requester: requester.into(),
            target: "your settings".into(),
            risk: None,
            risk_headline: Some("It wants to change: language".into()),
            chat_request: None,
        }
    }

    #[test]
    fn a_tool_call_names_the_agent_and_has_no_command_window() {
        let (_, context, _) = card_words(&change(None, "Claude"));
        assert_eq!(context, "It wants to change: language. Claude asked through its tools.");
        assert!(!context.contains("command"));
        assert!(!context.contains("own window"));
    }

    #[test]
    fn a_shell_command_still_says_it_came_from_its_own_window() {
        let (_, context, _) = card_words(&change(Some("p1"), "Claude"));
        assert!(context.ends_with("It asked from a command in its own window."));
    }
}
