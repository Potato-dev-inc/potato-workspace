//! Force yes, Fences and Pins as a chat lives them (`crate::agent_rules` holds the rules and the saved settings).
//!
//! * Every new permission question (and, when a level is turned on, every card still waiting) goes through [`AcpChat::rule_for`]: a write inside a fence is
//!   answered "no" for the person; with Force yes on, a question the risk rules call low risk is answered "allow once".
//!   Anything else gets its card as before. The chat keeps one quiet line for each answer the app gave.
//! * The first message of a chat carries the fences and the pinned notes ([`AcpChat::wire_text`]).
//! * A new chat starts with the pins of its project and the Force yes of its agent ([`apply_at_start`]).
//!
//! Nothing here names an agent: what differs between agents is the options they offer, and the question's own words.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

use parking_lot::Mutex;
use serde_json::json;

use super::AcpChat;
use crate::acp::session::AnswerSource;
use crate::acp::record::YoloBar;
use crate::acp::state::PermissionWait;
use crate::agent_rules::{self, fence, force_yes};
use crate::questions::{self, QuestionState};

/// Per chat: the Force yes switch, whether the rules were said to the agent, and the line to show for each ask the app
/// answered (by ask number, until the session reports the ask closed).
#[derive(Default)]
pub struct ChatRules {
    force_yes: AtomicBool,
    yolo: AtomicBool,
    /// Why this chat does not follow the agent's Yolo switch (also saved with the conversation).
    yolo_bar: Mutex<Option<YoloBar>>,
    told: AtomicBool,
    /// The project a chat in a copy belongs to, until the copy is saved with the conversation.
    project_hint: Mutex<Option<String>>,
    answered: Mutex<BTreeMap<u64, String>>,
    /// Why Force yes left an ask to the person (a code the card turns into words), until the card is made.
    left: Mutex<BTreeMap<u64, &'static str>>,
}

/// What the rules decided for one question.
pub enum Ruled {
    /// Already decided (the answer is on its way): leave it alone.
    Already,
    /// Answered "no": with the agent's own reject option, or (none offered) "cancelled".
    Deny { ask_id: u64, option_id: Option<String> },
    /// Answered "allow once".
    Allow { ask_id: u64, option_id: String },
}

/// `/word` and then nothing or a space. A path (`/home/x is broken`) is a message.
fn is_command(text: &str) -> bool {
    text.strip_prefix('/').and_then(|rest| rest.split_whitespace().next().filter(|w| rest.starts_with(w))).is_some_and(|word| word.chars().all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | ':' | '.')))
}

#[test]
fn only_a_command_goes_without_the_rules() {
    assert!(is_command("/compact") && is_command("/plugin:add x/y"));
    assert!(!is_command("/home/me/app is broken") && !is_command("/ hi") && !is_command("/") && !is_command("hello /compact"));
}

impl AcpChat {
    /// Whether Force yes is on for this chat (Yolo from the agent's switch counts: Yolo is Force yes and more).
    pub fn force_yes(&self) -> bool {
        self.rules.force_yes.load(Ordering::SeqCst) || self.yolo_from_switch()
    }

    /// Yolo is on only because of the agent's switch in Settings. Read live, so the switch counts at once in every chat, warm
    /// and nested ones too. Never on a borrowed sign-in, on another computer, or in a chat that is barred ([`YoloBar`]).
    pub fn yolo_from_switch(&self) -> bool {
        agent_rules::store().yolo_for_agent(&self.agent_id)
            && !self.rules.yolo.load(Ordering::SeqCst)
            && self.rules.yolo_bar.lock().is_none()
            && !self.is_remote()
            && !self.session.is_read_only()
            && !self.on_borrowed_sign_in()
    }

    /// The account this chat signs in with, as saved with the conversation (`None`: the agent's own sign-in).
    pub fn account(&self) -> Option<String> {
        self.conversations.as_ref()?.record(&self.pane_id)?.account
    }

    fn on_borrowed_sign_in(&self) -> bool {
        self.account().is_some_and(|a| crate::capacity_proxy::is_borrowed(&a))
    }

    pub fn yolo_bar(&self) -> Option<YoloBar> {
        *self.rules.yolo_bar.lock()
    }

    /// This chat stops following the agent's Yolo switch. A stronger reason is never replaced by a weaker one.
    pub fn bar_yolo_switch(&self, why: YoloBar) {
        let mut bar = self.rules.yolo_bar.lock();
        if bar.is_none_or(|now| now < why) {
            *bar = Some(why);
            drop(bar);
            self.save_yolo_bar(Some(why));
        }
    }

    pub fn restore_yolo_bar(&self, bar: Option<YoloBar>) {
        *self.rules.yolo_bar.lock() = bar;
    }

    fn save_yolo_bar(&self, bar: Option<YoloBar>) {
        if let Some(conversations) = &self.conversations {
            conversations.update(&self.pane_id, |r| r.yolo_bar = bar);
        }
    }

    /// Forgets that an AGENT had turned Yolo off here; what the person said, and an excluded chat, stay.
    fn lift_agent_bar(&self) {
        let mut bar = self.rules.yolo_bar.lock();
        if *bar == Some(YoloBar::Agent) {
            *bar = None;
            drop(bar);
            self.save_yolo_bar(None);
        }
    }

    /// The person's own pick for this chat, which wins over the agent's Yolo switch from now on.
    pub fn set_level_by_hand(&self, on: bool, yolo: bool) {
        let from_switch = self.yolo_from_switch();
        if !(on && yolo) && (self.yolo() || agent_rules::store().yolo_for_agent(&self.agent_id)) {
            self.bar_yolo_switch(YoloBar::Person);
        }
        self.set_force_yes(on);
        self.set_yolo(on && yolo);
        if from_switch && !self.yolo() {
            self.note_yolo_off("You turned Yolo off in a chat session", crate::audit::Who::Desktop);
        }
    }

    /// An agent asked for a stricter mode: Yolo is off here at once, back to what a new chat starts with.
    pub fn agent_turns_yolo_off(&self) {
        if !self.yolo() {
            return;
        }
        self.bar_yolo_switch(YoloBar::Agent);
        self.rules.yolo.store(false, Ordering::SeqCst);
        self.init_rules();
        self.note_yolo_off("An agent turned Yolo off in a chat session", crate::audit::Who::Agent(self.started_by().unwrap_or_default()));
    }

    /// The person said yes to an agent's request on its card: Yolo in this one chat, like their own switch on the chat.
    pub fn allow_yolo(&self) {
        self.set_level_by_hand(true, true);
    }

    fn note_yolo_off(&self, summary: &str, who: crate::audit::Who) {
        crate::audit::record(crate::audit::Kind::AgentRules, who, summary, json!({ "event": "yolo_off", "pane_id": self.pane_id, "agent": self.agent_id }));
        self.host.state_changed(&self.pane_id, &self.state());
    }

    /// An agent asks for Yolo: is it on without a new yes? Only when it is on already, or the person's switch for this agent is
    /// on and it was an agent that had turned it off here.
    pub fn yolo_without_asking(&self) -> bool {
        if self.yolo() {
            return true;
        }
        if !agent_rules::store().yolo_for_agent(&self.agent_id) {
            return false;
        }
        self.lift_agent_bar();
        if self.yolo() {
            self.host.state_changed(&self.pane_id, &self.state());
            self.rule_open_cards();
        }
        self.yolo()
    }

    /// The person's switch (a Tauri command of the app's own window; no bridge route or MCP tool reaches it). It counts
    /// at once: turned on, it also answers a permission card that is already waiting (`rule_open_cards`).
    pub fn set_force_yes(&self, on: bool) {
        if self.rules.force_yes.swap(on, Ordering::SeqCst) == on {
            return;
        }
        crate::audit::record(
            crate::audit::Kind::AgentRules,
            crate::audit::Who::Desktop,
            if on { "You turned Force yes on in a chat session" } else { "You turned Force yes off in a chat session" },
            json!({ "event": if on { "force_yes_on" } else { "force_yes_off" }, "pane_id": self.pane_id, "agent": self.agent_id }),
        );
        // Force yes off ends Yolo with it.
        self.set_yolo(false);
        self.host.state_changed(&self.pane_id, &self.state());
        if on {
            self.rule_open_cards();
        }
    }

    /// Whether Yolo (Force yes that also answers risky questions) is on: only ever on together with Force yes.
    pub fn yolo(&self) -> bool {
        self.rules.yolo.load(Ordering::SeqCst) || self.yolo_from_switch()
    }

    /// The person's Yolo switch, counting at once like Force yes. Needs Force yes on; a fence, a secret and a missing "allow once" still go to the person.
    pub fn set_yolo(&self, on: bool) {
        let on = on && self.force_yes();
        if self.rules.yolo.swap(on, Ordering::SeqCst) == on {
            return;
        }
        crate::audit::record(
            crate::audit::Kind::AgentRules,
            crate::audit::Who::Desktop,
            if on { "You turned Yolo on in a chat session" } else { "You turned Yolo off in a chat session" },
            json!({ "event": if on { "yolo_on" } else { "yolo_off" }, "pane_id": self.pane_id, "agent": self.agent_id }),
        );
        self.host.state_changed(&self.pane_id, &self.state());
        if on {
            self.rule_open_cards();
        }
    }

    /// The project this chat belongs to: the original folder of a copy, else the folder the agent works in.
    pub fn project(&self) -> String {
        if let Some(hint) = self.rules.project_hint.lock().clone() {
            return hint;
        }
        let copy = self.conversations.as_ref().and_then(|c| c.copy_of(&self.pane_id));
        match copy {
            Some(link) => link.origin,
            None => self.session.cwd().to_string_lossy().into_owned(),
        }
    }

    pub fn set_project_hint(&self, project: Option<&std::path::Path>) {
        *self.rules.project_hint.lock() = project.map(|p| p.to_string_lossy().into_owned());
    }

    /// The folders a path of this chat may be relative to or sit under: where the agent works, then the project.
    fn rule_roots(&self) -> Vec<PathBuf> {
        let mut roots = vec![self.session.cwd().to_path_buf()];
        let project = PathBuf::from(self.project());
        if !roots.contains(&project) {
            roots.push(project);
        }
        roots
    }

    /// The fences of this chat's project (read from the saved settings each time, so a change counts at once).
    pub fn fences(&self) -> Vec<String> {
        agent_rules::store().fences(&self.project())
    }

    /// Takes the starting Force yes of the agent and the project (a pin, or the agent's own switch).
    pub fn init_rules(&self) {
        let effective = agent_rules::store().effective(&self.agent_id, Some(&self.project()));
        self.rules.force_yes.store(effective.force_yes, Ordering::SeqCst);
    }

    /// What goes to the agent for `text`: the first message of the chat gets the rules in front of it, once.
    pub fn wire_text(&self, text: &str) -> String {
        // A note from another agent says who wrote it (and that it is not the person) in front of the words.
        let text = match self.wire_prefix.lock().take() {
            Some(prefix) => format!("{prefix}{text}"),
            None => text.to_string(),
        };
        let text = text.as_str();
        let effective = agent_rules::store().effective(&self.agent_id, Some(&self.project()));
        let Some(preamble) = agent_rules::notes::preamble(&effective.fences, effective.notes.as_deref()) else { return text.to_string() };
        // A command must stay first in the message to be one; the rules go with the next message.
        if is_command(text) {
            return text.to_string();
        }
        if self.rules.told.swap(true, Ordering::SeqCst) {
            return text.to_string();
        }
        format!("{preamble}{text}")
    }

    /// The first message did not go: the rules go again with the next one.
    pub fn rules_not_told(&self) {
        self.rules.told.store(false, Ordering::SeqCst);
    }

    /// The line the chat shows for an ask the app answered by a rule, once.
    pub fn take_rule_line(&self, ask_id: u64) -> Option<String> {
        self.rules.answered.lock().remove(&ask_id)
    }

    /// Why Force yes did not answer this ask, once: `Force yes asked: <code>` for the card's context.
    pub fn take_left_line(&self, ask_id: u64) -> Option<String> {
        self.rules.left.lock().remove(&ask_id).map(|code| format!("{LEFT_PREFIX}{code}"))
    }

    /// Decides one new question: a fence says no, Force yes says yes, anything else is left to the person (`None`).
    pub fn rule_for(&self, wait: &PermissionWait, kind: Option<&str>, title: Option<&str>, mapped_paths: &[String], mapped_command: Option<&str>) -> Option<Ruled> {
        if self.rules.answered.lock().contains_key(&wait.ask_id) {
            return Some(Ruled::Already);
        }
        let force = self.force_yes();
        let fences = self.fences();
        if !force && fences.is_empty() {
            return None;
        }
        let mut paths = wait.paths.clone();
        for path in mapped_paths {
            if !paths.contains(path) {
                paths.push(path.clone());
            }
        }
        let roots = self.rule_roots();
        let command = command_for_rules(kind, wait.command.as_deref().or(mapped_command), title);
        let option_of = |kinds: &[&str]| kinds.iter().find_map(|k| wait.options.iter().find(|o| o.kind == *k)).map(|o| o.id.clone());
        let what: String = title.map(str::trim).filter(|t| !t.is_empty()).or(kind).unwrap_or("a tool").chars().take(160).collect();
        // A fence first: it holds whatever Force yes says.
        if matches!(kind, Some("edit" | "delete" | "move")) {
            if let Some((path, fence)) = paths.iter().find_map(|p| fence::covering(&fences, &roots, p).map(|f| (p.as_str(), f))) {
                let shown: String = path.chars().take(120).collect();
                let line = format!("Blocked by a fence: {shown} is fenced ({fence}). The agent was told no.");
                self.rules.answered.lock().insert(wait.ask_id, line);
                crate::audit::record(
                    crate::audit::Kind::AgentRules,
                    crate::audit::Who::Desktop,
                    "A fence refused an agent's change in a chat session",
                    json!({ "event": "fence_denied", "pane_id": self.pane_id, "agent": self.agent_id, "kind": kind, "fence": fence }),
                );
                return Some(Ruled::Deny { ask_id: wait.ask_id, option_id: option_of(&["reject_once", "reject_always"]) });
            }
        }
        if !force {
            return None;
        }
        // A command that names a fenced path may touch it: the person decides.
        if kind == Some("execute") && command.as_deref().is_some_and(|c| fence::mentioned_in(&fences, c).is_some()) {
            self.rules.left.lock().insert(wait.ask_id, "fence");
            return None;
        }
        let ask = force_yes::Ask { kind, title, paths: &paths, command: command.as_deref(), roots: &roots };
        let offered: Vec<(&str, &str)> = wait.options.iter().map(|o| (o.id.as_str(), o.kind.as_str())).collect();
        let yolo = self.yolo();
        match force_yes::decide_with(&ask, &offered, yolo) {
            force_yes::Verdict::Allow { option_id } => {
                self.rules.answered.lock().insert(wait.ask_id, format!("Auto-allowed: {what}"));
                let mut detail = json!({ "event": "auto_allowed", "pane_id": self.pane_id, "agent": self.agent_id, "kind": kind });
                if yolo {
                    detail["level"] = json!("yolo");
                }
                if let Some(command) = command.as_deref() {
                    // The program and a short hash, never the text (the audit log keeps no command text).
                    detail["command"] = crate::audit::command_fingerprint(command);
                }
                crate::audit::record(crate::audit::Kind::AgentRules, crate::audit::Who::Desktop, if yolo { "Yolo allowed an agent's request in a chat session" } else { "Force yes allowed an agent's request in a chat session" }, detail);
                Some(Ruled::Allow { ask_id: wait.ask_id, option_id })
            }
            force_yes::Verdict::Ask(why) => {
                self.rules.left.lock().insert(wait.ask_id, why_code(&why));
                None
            }
        }
    }

    /// A level was just turned on: the agent's permission questions that already have a card are judged as a new one
    /// would be. Only the session's own waits: the app's other cards (consent, ask_user) are never looked at.
    fn rule_open_cards(&self) {
        // First, so a wait with no card (or a timed-out one) is not missed.
        self.reconcile_cards();
        let now = questions::now_ms();
        let waits = self.session.pending_permissions();
        let mut ruled = Vec::new();
        {
            let cards = self.cards.lock();
            for wait in &waits {
                let Some(card) = cards.get(&wait.ask_id).filter(|c| !c.resolved) else { continue };
                // The person got there first: their answer is on its way.
                if !questions::store().get(&card.question_id, now).is_some_and(|q| q.state == QuestionState::Pending) {
                    continue;
                }
                let (title, kind, paths, command) = self.ask_context(wait);
                let decision = self.rule_for(wait, kind.as_deref(), title.as_deref(), &paths, command.as_deref());
                // The card is already drawn, so a "why it was left to you" line has nowhere to go.
                self.rules.left.lock().remove(&wait.ask_id);
                if let Some(decision) = decision {
                    ruled.push((decision, card.question_id.clone(), card.options.clone()));
                }
            }
        }
        for (decision, question_id, options) in ruled {
            let (ask_id, option_id) = match &decision {
                Ruled::Already => continue,
                Ruled::Allow { ask_id, option_id } => (*ask_id, Some(option_id)),
                Ruled::Deny { ask_id, option_id } => (*ask_id, option_id.as_ref()),
            };
            let Some(choice) = option_id.and_then(|id| options.iter().find(|o| &o.option_id == id)) else {
                self.send_ruled(decision);
                continue;
            };
            // Through the question store, like a click: the first answer wins and the card reads as answered.
            let sent = questions::store().answer(&question_id, Some(&choice.choice_id), None, ANSWERED_BY_RULES, questions::now_ms());
            if !sent.is_ok_and(|r| r.accepted) {
                self.rules.answered.lock().remove(&ask_id);
            }
        }
    }

    /// Sends the answer a rule chose. A failed send forgets the line, so the next look decides again.
    pub fn send_ruled(&self, ruled: Ruled) {
        let (ask_id, sent) = match ruled {
            Ruled::Already => return,
            Ruled::Allow { ask_id, option_id } => (ask_id, self.session.answer_permission(ask_id, &option_id, AnswerSource::Person)),
            Ruled::Deny { ask_id, option_id: Some(option_id) } => (ask_id, self.session.answer_permission(ask_id, &option_id, AnswerSource::Person)),
            Ruled::Deny { ask_id, option_id: None } => (ask_id, self.session.cancel_permission(ask_id)),
        };
        if sent.is_err() {
            self.rules.answered.lock().remove(&ask_id);
        }
    }
}

/// The person flipped the Yolo switch of `agent`: its open chats show it at once, and turned on it also answers what waits there.
pub fn yolo_switch_changed(agent: &str, on: bool) {
    let chats: Vec<_> = super::CHATS.lock().values().filter(|c| c.agent_id.eq_ignore_ascii_case(agent.trim())).cloned().collect();
    for chat in chats {
        if on {
            chat.lift_agent_bar();
        }
        chat.host.state_changed(&chat.pane_id, &chat.state());
        if chat.yolo_from_switch() {
            chat.rule_open_cards();
        }
    }
}

thread_local! {
    static START_BAR: std::cell::Cell<Option<YoloBar>> = const { std::cell::Cell::new(None) };
}

/// Terminal panes the switches do not reach (another person's computer opened them, a borrowed sign-in, or a caller nobody could
/// place); a helper started from one is excluded too.
/// shortcut: in memory, enough while a terminal does not outlive the app; save it with the pane if one ever does.
static FOREIGN_PANES: once_cell::sync::Lazy<Mutex<std::collections::HashSet<String>>> = once_cell::sync::Lazy::new(Default::default);

/// While alive, every chat this thread starts begins with this bar, before its first turn.
pub struct StartBar(Option<YoloBar>);

impl StartBar {
    pub fn enter(bar: Option<YoloBar>) -> Self {
        StartBar(START_BAR.with(|b| b.replace(bar)))
    }

    /// This thread serves a request of a computer that is not the person's own.
    pub fn foreign() -> Self {
        Self::enter(Some(YoloBar::Excluded))
    }
}

impl Drop for StartBar {
    fn drop(&mut self) {
        START_BAR.with(|b| b.set(self.0));
    }
}

/// Do the Yolo switches stay away from what this pane starts? It is excluded itself, or uses a borrowed sign-in.
fn excluded_pane(pane: &str) -> bool {
    FOREIGN_PANES.lock().contains(pane) || super::get(pane).is_some_and(|c| c.yolo_bar() == Some(YoloBar::Excluded) || c.on_borrowed_sign_in())
}

/// The same for what this thread starts now. An agent's request nobody could place in a pane counts: it cannot be shown to be the
/// person's own (a pane the caller only claims to be in, `parent`, is no proof).
fn foreign(parent: Option<&str>) -> bool {
    START_BAR.with(std::cell::Cell::get) == Some(YoloBar::Excluded)
        || crate::pty::pane_parent::request_caller_unknown()
        || parent.is_some_and(excluded_pane)
        || crate::pty::pane_parent::request_caller().is_some_and(|p| excluded_pane(&p))
}

pub fn bar_at_start(chat: &AcpChat, parent: Option<&str>) {
    let bar = if foreign(parent) { Some(YoloBar::Excluded) } else { START_BAR.with(std::cell::Cell::get) };
    if let Some(bar) = bar {
        chat.bar_yolo_switch(bar);
    }
}

/// A terminal pane was opened on this thread; `borrowed`: with a borrowed sign-in.
pub fn note_terminal(pane_id: &str, borrowed: bool) {
    if borrowed || foreign(None) {
        FOREIGN_PANES.lock().insert(pane_id.to_string());
    }
}

/// A run got this terminal. It is opened on a worker thread, so `parent` is the pane saved with the run. A run with none (a headless
/// caller, a mission) cannot be shown to be the person's own.
pub fn note_run_terminal(pane_id: &str, parent: Option<&str>) {
    if parent.is_none_or(excluded_pane) {
        FOREIGN_PANES.lock().insert(pane_id.to_string());
    }
}

/// `answered_by` of a waiting card that a fence or Force yes answered (not the person's own click).
pub const ANSWERED_BY_RULES: &str = "rules";

/// The start of the context line the card reads (`packages/app/src/lib/decisionCard.ts` has the same words).
pub const LEFT_PREFIX: &str = "Force yes asked: ";

fn why_code(why: &force_yes::Why) -> &'static str {
    use force_yes::Why::*;
    match why {
        NoAllowOnce => "no_allow_once",
        KindAlwaysAsks => "kind",
        LooksSecret => "secret",
        Risky(_) => "risky",
        NothingToJudge => "nothing",
    }
}

/// The command a rule judges: the one the question carried, else (Agy puts a command only in the title) the title.
fn command_for_rules(kind: Option<&str>, raw: Option<&str>, title: Option<&str>) -> Option<String> {
    if let Some(raw) = raw.map(str::trim).filter(|c| !c.is_empty()) {
        return Some(raw.to_string());
    }
    crate::acp::ask_facts::title_command(kind, title?)
}

/// Right after a chat started: the pinned model and mode of its project (best effort: an agent that does not offer
/// them keeps its own), and the starting Force yes. `model_asked`: the caller named a model, which always wins.
pub fn apply_at_start(chat: &AcpChat, model_asked: bool) {
    chat.init_rules();
    let effective = agent_rules::store().effective(chat.agent_id(), Some(&chat.project()));
    if !model_asked {
        if let Some(model) = effective.model.as_deref() {
            if let Err(error) = chat.set_config("model", model) {
                chat.set_choice_warnings(vec![format!("The pinned model {model} could not be set: {error}")]);
            }
        }
    }
    if let Some(mode) = effective.mode.as_deref() {
        let _ = chat.set_config("mode", mode);
    }
}
