//! ACP session events -> chat items (`ChatItem` v2). Pure: no I/O, no clock of its own (the caller passes the
//! time), so the golden tests feed it recorded traffic and compare the items.
//!
//! | ACP | chat item |
//! |---|---|
//! | `agent_message_chunk` | `Assistant`, one per message: chunks of the same message grow one item (same id) |
//! | `agent_thought_chunk` | `Thinking`, one per run of thoughts: chunks grow one item (same id), bounded like the text |
//! | `tool_call`, `tool_call_update` | `ToolCall` (title, kind, files, diff) and, once finished, `ToolResult` |
//! | `plan` | `Plan` (the whole list, `replace`), one per turn |
//! | `usage_update` | `Usage` (context in use / window) |
//! | `session_info_update` (title), `compaction_update`, `notice` | `Notice` |
//! | `config_option_update` (model) | `Session` |
//! | stop reason | `TurnEnd` with the duration, plus one `Notice` (kind `ending:<reason>`, see `ending.rs`) that says how the turn ended |
//! | `available_commands_update`, `current_mode_update` | nothing here: they are session state (`AcpChat::state`) |
//!
//! Ids are stable so an item sent again replaces its old copy: `u<turn>` (the person's message), `a<turn>.<n>`
//! (the n-th assistant message of the turn), `t:<call>` and `r:<call>` (a tool call and its result), `plan:<turn>`,
//! `end:<turn>`, `usage`, `session`, `title`. History replayed by `session/load` gets an `h` prefix on the
//! turn-based ids, so it never meets the live turns of the same pane. A replay is mapped only into an empty
//! chat: when the chat already has items the replay is the same conversation again and is dropped.

use std::collections::{BTreeSet, HashMap};
use std::time::Instant;

use serde_json::{json, Value};

use crate::acp::session::{SessionEvent, StartKind};
use crate::acp::chat::ending::{self, EndReason, TurnFacts};
use crate::acp::state::{ExitKind, ExitSummary, TurnSummary};
use crate::acp::types::{ContentChunk, SessionUpdate, ToolCall, ToolCallUpdate, ToolStatus};
use crate::session_chat::detail::{bound_input, cut_to, paths_from_input, PlanItem, PlanStatus, ToolDetail};
use crate::attach::ChatAttachment;
use crate::session_chat::model::{cut, ChatItem, TurnOutcome};

/// Longest assistant message kept, in characters. A runaway message is cut, not allowed to grow forever.
pub const MAX_TEXT_CHARS: usize = 200_000;
/// Longest one-line summary of a tool call.
const MAX_SUMMARY_CHARS: usize = 300;
/// The fallback reason for a turn closed because the chat was closed.
const CHAT_CLOSED: &str = "The chat was closed.";
const TRUNCATED: &str = "\n… (cut: the message was too long)";
/// Said once per turn when one message was cut at `MAX_TEXT_CHARS`.
const TOO_BIG_TO_SHOW: &str = "The agent sent one message that is too big to show.";
/// Most tool cards one turn puts in the chat. The rest are counted in one "more steps hidden" line.
pub const MAX_TURN_CARDS: usize = 400;

struct Segment {
    id: String,
    text: String,
    message_id: Option<String>,
    cut: bool,
}

#[derive(Debug, Clone, PartialEq)]
struct Diff {
    path: String,
    old: Option<String>,
    new: String,
    /// The file line the diff starts at, only when the agent's message makes it certain.
    line: Option<u64>,
}

struct Tool {
    call_id: String,
    kind: String,
    title: String,
    status: ToolStatus,
    paths: Vec<String>,
    raw_input: Option<Value>,
    diffs: Vec<Diff>,
    text: String,
    raw_output: Option<Value>,
    /// A `tool_call` (or the first sight of an update) showed it in the chat.
    shown: bool,
    /// A `ToolResult` was sent for it.
    resulted: bool,
}

impl Tool {
    fn changes_files(&self) -> bool {
        !self.diffs.is_empty() || matches!(self.kind.as_str(), "edit" | "delete" | "move")
    }

    fn new(call_id: &str) -> Self {
        Tool {
            call_id: call_id.to_string(),
            kind: "other".into(),
            title: String::new(),
            status: ToolStatus::Pending,
            paths: Vec::new(),
            raw_input: None,
            diffs: Vec::new(),
            text: String::new(),
            raw_output: None,
            shown: false,
            resulted: false,
        }
    }

    fn add_path(&mut self, path: &str) {
        let path = path.trim();
        if !path.is_empty() && !self.paths.iter().any(|known| known == path) {
            self.paths.push(path.to_string());
        }
    }

    fn absorb_locations(&mut self, locations: &[Value]) {
        for location in locations {
            if let Some(path) = location.get("path").and_then(Value::as_str) {
                self.add_path(path);
            }
        }
    }

    /// The content of a call or an update replaces what the call showed before: its text is the newest. The diff
    /// of an edit stays until another diff replaces it, so a refused or failed edit still shows what it proposed.
    ///
    /// `hunks` are the locations of a message that only refines a diff (claude-agent-acp sends one per hunk after the
    /// edit ran, with its start line). Without them a diff starts at line 1 when it holds a whole file: a new one (no
    /// old text), or one codex-acp marks with `_meta.kind`.
    fn absorb_content(&mut self, content: &[Value], hunks: &[Value]) {
        let mut diffs = Vec::new();
        self.text.clear();
        for block in content {
            match block.get("type").and_then(Value::as_str) {
                Some("diff") => {
                    let path = block.get("path").and_then(Value::as_str).unwrap_or_default().to_string();
                    let new = block.get("newText").and_then(Value::as_str).unwrap_or_default().to_string();
                    let old = block.get("oldText").and_then(Value::as_str).map(str::to_string);
                    self.add_path(&path);
                    let whole = old.is_none() || matches!(block.pointer("/_meta/kind").and_then(Value::as_str), Some("add" | "update" | "delete"));
                    diffs.push(Diff { path, old, new, line: whole.then_some(1) });
                }
                Some("content") => {
                    if let Some(text) = block.pointer("/content/text").and_then(Value::as_str) {
                        if !self.text.is_empty() {
                            self.text.push('\n');
                        }
                        self.text.push_str(text);
                    }
                }
                _ => {}
            }
        }
        // One location per diff, in order and for the same file; anything else could number the wrong lines.
        if hunks.len() == diffs.len() && hunks.iter().zip(&diffs).all(|(at, d)| at.get("path").and_then(Value::as_str) == Some(d.path.as_str())) {
            for (at, diff) in hunks.iter().zip(&mut diffs) {
                diff.line = at.get("line").and_then(Value::as_u64).filter(|n| *n > 0).or(diff.line);
            }
        }
        if !diffs.is_empty() {
            self.diffs = diffs;
        }
    }

    fn apply_call(&mut self, call: &ToolCall) {
        self.kind = call.kind.clone();
        if !call.title.is_empty() {
            self.title = call.title.clone();
        }
        self.status = call.status;
        self.absorb_locations(&call.locations);
        if !call.content.is_empty() {
            self.absorb_content(&call.content, &[]);
        }
        if call.raw_input.is_some() {
            self.raw_input = call.raw_input.clone();
        }
        if call.raw_output.is_some() {
            self.raw_output = call.raw_output.clone();
        }
    }

    fn apply_update(&mut self, update: &ToolCallUpdate) {
        if let Some(kind) = &update.kind {
            self.kind = kind.clone();
        }
        if let Some(title) = update.title.as_ref().filter(|t| !t.is_empty()) {
            self.title = title.clone();
        }
        if let Some(status) = update.status {
            self.status = status;
        }
        if let Some(locations) = &update.locations {
            self.absorb_locations(locations);
        }
        if let Some(content) = &update.content {
            // A call's first message also has locations, but their line is not promised to be where its diff starts.
            let refines = update.title.is_none() && update.kind.is_none() && update.status.is_none() && update.raw_input.is_none();
            let hunks = update.locations.as_deref().filter(|_| refines).unwrap_or_default();
            self.absorb_content(content, hunks);
        }
        if update.raw_input.is_some() {
            self.raw_input = update.raw_input.clone();
        }
        if update.raw_output.is_some() {
            self.raw_output = update.raw_output.clone();
        }
    }

    fn call_item(&self, at: &str) -> ChatItem {
        let mut paths = self.paths.clone();
        if let Some(input) = &self.raw_input {
            for path in paths_from_input(input) {
                if !paths.contains(&path) {
                    paths.push(path);
                }
            }
        }
        let input = if self.diffs.is_empty() { self.raw_input.as_ref().and_then(bound_input) } else { bound_input(&diff_input(&self.diffs)) };
        let mut summary = if self.title.trim().is_empty() { self.kind.clone() } else { cut_to(self.title.trim(), MAX_SUMMARY_CHARS) };
        let mut name = view_name(&self.kind);
        // Claude's adapter does not know its PowerShell tool (kind "other", titled "PowerShell"): it is a command like any other.
        if self.kind == "other" && summary == "PowerShell" {
            name = "run".to_string();
            if let Some(command) = self.raw_input.as_ref().and_then(crate::acp::ask_facts::command_in) {
                summary = cut_to(&command, MAX_SUMMARY_CHARS);
            }
        }
        ChatItem::ToolCall {
            id: format!("t:{}", self.call_id),
            at: Some(at.to_string()),
            call_id: self.call_id.clone(),
            name,
            summary,
            detail: ToolDetail { input, paths, writes: matches!(self.kind.as_str(), "edit" | "delete" | "move"), helper: false },
        }
    }

    fn result_item(&self, at: &str, ok: bool, output: String) -> ChatItem {
        ChatItem::ToolResult { id: format!("r:{}", self.call_id), at: Some(at.to_string()), call_id: self.call_id.clone(), ok, output: cut(&output) }
    }

    /// What the finished call reports: its text content, else its raw output.
    fn output_text(&self) -> String {
        let text = unfence(self.text.trim());
        if !text.is_empty() {
            return text;
        }
        match &self.raw_output {
            Some(Value::String(text)) => unfence(text.trim()),
            Some(Value::Null) | None => String::new(),
            Some(Value::Object(map)) => {
                const KEYS: [&str; 5] = ["stdout", "output", "formatted_output", "aggregated_output", "text"];
                if let Some(text) = KEYS.iter().find_map(|key| map.get(*key).and_then(Value::as_str).filter(|t| !t.trim().is_empty())) {
                    return text.trim().to_string();
                }
                // A command that printed nothing: the object only carries an empty output (and maybe an exit code).
                // Never show that object as raw JSON.
                let empty_output = KEYS.iter().any(|key| map.get(*key).is_some_and(Value::is_string));
                let only_status = map.keys().all(|key| KEYS.contains(&key.as_str()) || key == "exit_code");
                if empty_output && only_status {
                    return if map.get("exit_code").is_some_and(Value::is_null) { "The command didn't run.".to_string() } else { String::new() };
                }
                Value::Object(map.clone()).to_string()
            }
            Some(other) => other.to_string(),
        }
    }
}

/// An agent's tool kind in the words the chat view's tool table knows (`lib/chatToolKinds.ts`).
fn view_name(kind: &str) -> String {
    match kind {
        "execute" => "run".to_string(),
        "delete" | "move" => "edit".to_string(),
        "" => "tool".to_string(),
        other => other.to_string(),
    }
}

/// The most diffs one tool call shows. A call that edits more files shows the first ones and says how many it left
/// out, because the view's input limit (`bound_input`) would otherwise drop the whole diff.
pub const MAX_SHOWN_DIFFS: usize = 8;

/// The input an edit call carries so the view can draw its diff (`old_string` / `new_string`, or a list of them).
fn diff_input(diffs: &[Diff]) -> Value {
    let one = |diff: &Diff| {
        let mut input = json!({ "file_path": diff.path, "old_string": diff.old.clone().unwrap_or_default(), "new_string": diff.new });
        if let Some(line) = diff.line {
            input["line"] = json!(line);
        }
        input
    };
    match diffs {
        [single] => one(single),
        many => {
            let mut input = json!({ "edits": many.iter().take(MAX_SHOWN_DIFFS).map(one).collect::<Vec<_>>() });
            if many.len() > MAX_SHOWN_DIFFS {
                input["omitted_edits"] = json!(many.len() - MAX_SHOWN_DIFFS);
            }
            input
        }
    }
}

/// Text some adapters wrap in a code fence on its own lines: the fence is formatting, not output.
fn unfence(text: &str) -> String {
    let inner = text.strip_prefix("```").and_then(|rest| rest.strip_suffix("```"));
    match inner {
        Some(inner) => {
            let inner = inner.strip_prefix('\n').unwrap_or(inner);
            inner.strip_suffix('\n').unwrap_or(inner).to_string()
        }
        None => text.to_string(),
    }
}

/// The words of one content block as the chat shows them: text as it is, other blocks as a short mark.
fn chunk_words(chunk: &ContentChunk) -> Option<String> {
    if let Some(text) = chunk.text() {
        return Some(text.to_string());
    }
    match chunk.content.get("type").and_then(Value::as_str) {
        Some("image") => Some("[image]".into()),
        Some("audio") => Some("[audio]".into()),
        Some("resource_link") => Some(format!("[{}]", chunk.content.get("name").and_then(Value::as_str).unwrap_or("file"))),
        Some("resource") => Some("[attached file]".into()),
        _ => None,
    }
}

struct OpenTurn {
    n: u64,
    started: Instant,
}

pub struct Mapper {
    turn: Option<OpenTurn>,
    /// The number of the last live turn.
    turn_no: u64,
    /// Turn number of the replayed history (a count of replayed user messages).
    replay_turn: u64,
    seg_n: u32,
    assistant: Option<Segment>,
    /// The run of thoughts that is being built, and when it began.
    thinking: Option<(Segment, Instant)>,
    think_n: u32,
    /// The last assistant message of the turn, for its `final_answer` mark.
    last_assistant: Option<(ChatItem, u32)>,
    user: Option<Segment>,
    /// Files and pictures of the replayed user message that is being built.
    user_attachments: Vec<ChatAttachment>,
    tools: HashMap<String, Tool>,
    tool_order: Vec<String>,
    notice_n: u64,
    steer_n: u64,
    /// The person sent a message into the running turn. From then on the agent's words in this turn are shown in Summary
    /// like final answers: the person is talking to the agent and waits for each reply (a turn with a background task can
    /// stay open after its last message, so "the last message of the turn" would hide them all until the next message).
    steered: bool,
    ignore_replay: bool,
    /// This replay was already judged (kept or dropped); the next start report clears it.
    replay_judged: bool,
    emitted: bool,
    /// Something other than the session header was shown (a message, a tool card...).
    content: bool,
    model: Option<String>,
    agent_version: Option<String>,
    agent_label: Option<String>,
    /// The end of the last turn already reported, so an exit after it adds nothing.
    last_ended: Option<u64>,
    /// Turns that came from a journal (an earlier run of the app): live turn numbers start after them, so a new
    /// `u1` or `end:1` never replaces an item of the old chat.
    turn_offset: u64,
    /// Files this turn changed (edits, deletes, moves), for "Done · 3 files".
    turn_files: BTreeSet<String>,
    /// Why the last turn ended (for the right-size line, `right_size.rs`).
    last_reason: Option<EndReason>,
    /// How the chat said the last turn hit a usage limit.
    limit_words: Option<String>,
    /// The turn showed the person an answer or a tool call.
    turn_visible: bool,
    /// The quiet window, in minutes, for "No answer for 5 min".
    quiet_minutes: u64,
    /// A key-based add-on chat: endings show the agent's own message (see `TurnFacts::own_cause`).
    own_cause: bool,
    /// How a "needs credit" failure reads, from the agent's definition.
    credit: Option<crate::acp::config::DefaultModel>,
    /// This turn already told the person that one message was cut for size.
    cut_noted: bool,
    /// Tool cards shown in this turn, and the calls past `MAX_TURN_CARDS` that are not shown.
    turn_cards: usize,
    hidden_tools: BTreeSet<String>,
    /// The plain sentence an adapter exit gives to the turn it cut short (`exited` sets it for `finish_turn`).
    plain_end: Option<String>,
    /// The chat is being closed while the app stays open: a turn cut by it is not "the app closed".
    chat_closed: bool,
    /// Where a picture the agent sends inline is saved (the chat folder's attachments folder), `None`: it stays "[image]".
    image_dir: Option<std::path::PathBuf>,
}

impl Default for Mapper {
    fn default() -> Self {
        Self::new()
    }
}

impl Mapper {
    /// A picture the agent sends inline is saved under this chat folder (`images::folder_for`) and shown from there.
    pub fn set_image_folder(&mut self, folder: &std::path::Path) {
        self.image_dir = Some(super::images::folder_for(folder));
    }

    pub fn new() -> Self {
        Mapper {
            turn: None,
            turn_no: 0,
            replay_turn: 0,
            seg_n: 0,
            assistant: None,
            thinking: None,
            think_n: 0,
            last_assistant: None,
            user: None,
            user_attachments: Vec::new(),
            tools: HashMap::new(),
            tool_order: Vec::new(),
            notice_n: 0,
            steer_n: 0,
            steered: false,
            ignore_replay: false,
            replay_judged: false,
            emitted: false,
            content: false,
            model: None,
            agent_version: None,
            agent_label: None,
            last_ended: None,
            turn_offset: 0,
            turn_files: BTreeSet::new(),
            last_reason: None,
            limit_words: None,
            turn_visible: false,
            quiet_minutes: 5,
            own_cause: false,
            credit: None,
            cut_noted: false,
            turn_cards: 0,
            hidden_tools: BTreeSet::new(),
            plain_end: None,
            chat_closed: false,
            image_dir: None,
        }
    }

    pub fn with_quiet_secs(secs: u64) -> Self {
        let mut mapper = Self::new();
        mapper.set_quiet_secs(secs);
        mapper
    }

    /// A mapper for a session with this config: the quiet window, and whether the chat is a key-based add-on.
    pub fn for_config(cfg: &crate::acp::config::AgentConfig) -> Self {
        let mut mapper = Self::with_quiet_secs(cfg.timeouts.inactivity_secs);
        mapper.own_cause = !cfg.adapter_keys.is_empty();
        mapper.credit = cfg.default_model.clone();
        mapper
    }

    /// Marks the chat as a key-based add-on (tests; `for_config` does it from the config).
    pub fn set_own_cause(&mut self, on: bool) {
        self.own_cause = on;
    }

    /// The quiet window of the session, so an ending can say how long the agent was quiet.
    pub fn set_quiet_secs(&mut self, secs: u64) {
        self.quiet_minutes = (secs / 60).max(1);
    }

    /// The chat already has `items` from a journal (an earlier run of the app): the replay of the agent's own
    /// history is the same conversation again and is dropped, and new turns, notices and steers are numbered after
    /// the ones in `items`, so nothing of the old chat is replaced.
    pub fn resume_after(&mut self, items: &[ChatItem]) {
        if items.is_empty() {
            return;
        }
        self.emitted = true;
        self.content = true;
        // The agent replays its history while it restores the session, before it reports the start.
        self.ignore_replay = true;
        let number = |s: &str| -> Option<u64> {
            let digits: String = s.chars().take_while(char::is_ascii_digit).collect();
            digits.parse().ok()
        };
        for item in items {
            // The model the earlier run showed stands until the agent says another (a restored chat that shows
            // its saved settings must not rewrite the header item).
            if let ChatItem::Session { model, cli_version, .. } = item {
                self.model = model.clone();
                if self.agent_version.is_none() {
                    self.agent_version = cli_version.clone();
                }
            }
            let id = item.id();
            let found = if let Some(rest) = id.strip_prefix("end:").or_else(|| id.strip_prefix("plan:")) {
                number(rest).map(|n| (n, false))
            } else if let Some(rest) = id.strip_prefix("n:") {
                rest.rsplit(':').next().and_then(number).map(|n| (n, true))
            } else if let Some(rest) = id.strip_prefix('u').or_else(|| id.strip_prefix('a')) {
                number(rest).map(|n| (n, false))
            } else {
                None
            };
            match found {
                Some((n, true)) => self.notice_n = self.notice_n.max(n),
                Some((n, false)) => self.turn_offset = self.turn_offset.max(n),
                None => {}
            }
        }
        self.turn_no = self.turn_offset;
    }

    /// The title a tool call showed, for a card that names it.
    pub fn tool_title(&self, call_id: &str) -> Option<String> {
        self.tools.get(call_id).map(|t| t.title.clone()).filter(|t| !t.is_empty())
    }

    /// The command a tool call carried, for a question that only says "Run command" (Agy keeps the text in the call).
    pub fn tool_command(&self, call_id: &str) -> Option<String> {
        self.tools.get(call_id).and_then(|t| t.raw_input.as_ref()).and_then(crate::acp::ask_facts::command_in)
    }

    /// The kind and files of a tool call, for a card that names it.
    pub fn tool_brief(&self, call_id: &str) -> Option<(String, Vec<String>)> {
        self.tools.get(call_id).map(|t| (t.kind.clone(), t.paths.clone()))
    }

    /// What an earlier tool call proposed to change, for a question that does not repeat it.
    pub fn tool_change(&self, call_id: &str) -> Option<crate::acp::ask_facts::Change> {
        let tool = self.tools.get(call_id)?;
        let content: Vec<Value> = tool.diffs.iter().map(|d| json!({ "type": "diff", "path": d.path, "oldText": d.old, "newText": d.new })).collect();
        crate::acp::ask_facts::change_of(Some(&tool.kind), &content, tool.raw_input.as_ref())
    }

    /// A turn is open (started, not yet ended).
    pub fn turn_open(&self) -> bool {
        self.turn.is_some()
    }

    fn note(&mut self, items: Vec<ChatItem>) -> Vec<ChatItem> {
        if !items.is_empty() {
            self.emitted = true;
            if items.iter().any(|i| !matches!(i, ChatItem::Session { .. })) {
                self.content = true;
            }
        }
        items
    }

    /// `(id prefix, turn number)` of the turn an item belongs to.
    fn ctx(&self, replay: bool) -> (&'static str, u64) {
        if replay {
            ("h", self.replay_turn)
        } else {
            ("", self.turn.as_ref().map(|t| t.n).unwrap_or(self.turn_no))
        }
    }

    fn notice(&mut self, kind: &str, text: String, at: &str) -> ChatItem {
        self.notice_n += 1;
        ChatItem::Notice { id: format!("n:{}:{}", kind, self.notice_n), at: Some(at.to_string()), notice_kind: kind.to_string(), text, url: None }
    }

    // ---- the person's side ---------------------------------------------------------------------------------

    /// A turn starts. `user_text`: what the person sent, shown as their message.
    pub fn turn_started(&mut self, turn: u64, user_text: Option<&str>, now: Instant, at: &str) -> Vec<ChatItem> {
        self.turn_started_with(turn, user_text, &[], now, at)
    }

    /// `turn_started` with the files and pictures sent with the message.
    pub fn turn_started_with(&mut self, turn: u64, user_text: Option<&str>, attachments: &[ChatAttachment], now: Instant, at: &str) -> Vec<ChatItem> {
        let mut out = Vec::new();
        if self.turn.is_some() {
            // The last turn never reported its end: close it so the items stay consistent.
            out.extend(self.finish_turn(None, Some("The turn did not report an end."), now, at));
        }
        let turn = turn + self.turn_offset;
        self.turn = Some(OpenTurn { n: turn, started: now });
        self.turn_no = turn;
        self.seg_n = 0;
        self.think_n = 0;
        self.steer_n = 0;
        self.steered = false;
        self.assistant = None;
        self.thinking = None;
        self.last_assistant = None;
        self.turn_files.clear();
        self.turn_visible = false;
        self.cut_noted = false;
        self.turn_cards = 0;
        self.hidden_tools.clear();
        let text = user_text.unwrap_or_default();
        if !text.is_empty() || !attachments.is_empty() {
            out.push(ChatItem::User { id: format!("u{turn}"), at: Some(at.to_string()), text: text.to_string(), attachments: attachments.to_vec(), from: None });
        }
        self.note(out)
    }

    /// Text sent into the turn that runs (steering): shown as another message of the person, in the turn.
    pub fn steered(&mut self, text: &str, at: &str) -> Vec<ChatItem> {
        self.steered_with(text, &[], at)
    }

    /// `steered` with the files and pictures sent with the message.
    pub fn steered_with(&mut self, text: &str, attachments: &[ChatAttachment], at: &str) -> Vec<ChatItem> {
        let turn = self.turn.as_ref().map(|t| t.n).unwrap_or(self.turn_no);
        self.steer_n += 1;
        self.steered = true;
        // What the agent said before the message is part of the answer too: Summary keeps it (same id, so it replaces the earlier row).
        let mut out = Vec::new();
        if let Some((ChatItem::Assistant { id, at, text, model, .. }, _)) = self.last_assistant.take() {
            out.push(ChatItem::Assistant { id, at, text, model, final_answer: true });
        }
        // What the agent says next is a new message after the person's.
        self.assistant = None;
        self.thinking = None;
        out.push(ChatItem::User { id: format!("u{turn}.s{}", self.steer_n), at: Some(at.to_string()), text: text.to_string(), attachments: attachments.to_vec(), from: None });
        self.note(out)
    }

    // ---- permission asks -----------------------------------------------------------------------------------

    /// The notice that stands for a permission question in the chat: waiting, then what was answered.
    pub fn permission_notice(&mut self, ask_id: u64, text: String, at: &str) -> Vec<ChatItem> {
        self.assistant = None;
        self.thinking = None;
        self.note(vec![ChatItem::Notice { id: format!("perm:{ask_id}"), at: Some(at.to_string()), notice_kind: "permission".into(), text, url: None }])
    }

    /// How many files the turn changed and why it ended, once it has.
    pub fn last_turn_look(&self) -> (usize, Option<EndReason>) {
        (distinct_files(&self.turn_files), self.last_reason)
    }

    /// The words of a turn that just ended at a usage limit.
    pub fn limit_words(&self) -> Option<String> {
        self.limit_words.clone()
    }

    /// Files the running turn has changed or is changing now.
    pub fn editing_files(&self) -> usize {
        let mut files = self.turn_files.clone();
        for tool in self.tools.values().filter(|t| !t.resulted && t.changes_files()) {
            files.extend(tool.paths.iter().cloned());
            files.extend(tool.diffs.iter().map(|d| d.path.clone()));
        }
        distinct_files(&files)
    }

    /// A line with a fixed id: said again, it replaces itself instead of piling up. For things a person did that
    /// the chat could not act on ("Already answered.", "Still working on the last message.").
    pub fn side_notice(&mut self, id: &str, text: &str, at: &str) -> Vec<ChatItem> {
        self.assistant = None;
        self.thinking = None;
        self.note(vec![ChatItem::Notice { id: id.to_string(), at: Some(at.to_string()), notice_kind: "note".into(), text: text.to_string(), url: None }])
    }

    /// A permission request the app had to refuse before it could become a prompt.
    pub fn permission_refused(&mut self, reason: &str, at: &str) -> Vec<ChatItem> {
        self.assistant = None;
        self.thinking = None;
        let text = format!("A permission request was refused: {reason}.");
        self.note(vec![ChatItem::Notice { id: "perm:refused".into(), at: Some(at.to_string()), notice_kind: "permission_refused".into(), text, url: None }])
    }

    // ---- events --------------------------------------------------------------------------------------------

    pub fn on_event(&mut self, event: &SessionEvent, now: Instant, at: &str) -> Vec<ChatItem> {
        match event {
            SessionEvent::Started { how, caps } => {
                // A restored session replays its history: into an empty chat it is the chat, otherwise it is a copy.
                self.ignore_replay = self.emitted;
                self.replay_judged = false;
                self.agent_version = caps.agent_version.clone();
                self.agent_label = caps.agent_title.clone().or_else(|| caps.agent_name.clone());
                let mut out = vec![self.session_item(at)];
                if *how == StartKind::HistoryLost {
                    out.push(self.notice("note", "The earlier conversation could not be brought back. This is a new one.".into(), at));
                }
                self.note(out)
            }
            SessionEvent::Update { update, replay } => {
                let out = self.update(update, *replay, at, now);
                self.note(out)
            }
            // The adapter went away under the turn: its exit report follows at once and says why, in one sentence.
            SessionEvent::TurnEnded(summary) if self.turn.is_some() && summary.error.as_deref() == Some(crate::acp::session::ADAPTER_GONE) => Vec::new(),
            SessionEvent::TurnEnded(summary) => {
                let out = self.finish_turn(Some(summary), None, now, at);
                self.note(out)
            }
            SessionEvent::Exited(exit) => {
                let out = self.exited(exit, now, at);
                self.note(out)
            }
            SessionEvent::AutoRestarted => {
                let line = self.notice("restarted", "The agent stopped, so it was restarted once.".into(), at);
                self.note(vec![line])
            }
            SessionEvent::Snapshot(_)
            | SessionEvent::HistoryLost(_)
            | SessionEvent::UpdateUnparsed { .. }
            | SessionEvent::Extension { .. }
            | SessionEvent::PermissionRequested(_)
            | SessionEvent::PermissionResolved { .. }
            | SessionEvent::PermissionRefused { .. }
            | SessionEvent::TurnStarted { .. }
            | SessionEvent::Slept => Vec::new(),
        }
    }

    fn session_item(&self, at: &str) -> ChatItem {
        ChatItem::Session { id: "session".into(), at: Some(at.to_string()), model: self.model.clone(), cli_version: self.agent_version.clone() }
    }

    fn update(&mut self, update: &SessionUpdate, replay: bool, at: &str, now: Instant) -> Vec<ChatItem> {
        if replay {
            // A replay comes before the start report. Judge it once, at its first update: the chat already shows
            // something (the adapter came back mid-run), so it is the same conversation again and is dropped.
            if !self.replay_judged {
                self.replay_judged = true;
                self.ignore_replay |= self.content;
            }
            if self.ignore_replay {
                return Vec::new();
            }
        }
        // In a replay, anything but the person's words ends the person's message.
        if replay && !matches!(update, SessionUpdate::UserMessageChunk(_)) {
            self.user = None;
        }
        match update {
            SessionUpdate::UserMessageChunk(chunk) if replay => self.user_chunk(chunk, at),
            // A live agent does not echo the person's message; one that does is not shown twice.
            SessionUpdate::UserMessageChunk(_) => Vec::new(),
            SessionUpdate::AgentMessageChunk(chunk) => self.agent_chunk(chunk, replay, at),
            SessionUpdate::AgentThoughtChunk(chunk) => self.thought_chunk(chunk, replay, at, now),
            SessionUpdate::ToolCall(call) => self.tool_call(call, at),
            SessionUpdate::ToolCallUpdate(update) => self.tool_update(update, at),
            SessionUpdate::Plan(plan) => self.plan(&plan.entries, replay, at),
            SessionUpdate::UsageUpdate(usage) => {
                vec![ChatItem::Usage { id: "usage".into(), at: Some(at.to_string()), input_tokens: usage.used, output_tokens: 0, context_window: Some(usage.size).filter(|s| *s > 0) }]
            }
            SessionUpdate::SessionInfoUpdate(info) => match info.title.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
                Some(title) => vec![ChatItem::Notice { id: "title".into(), at: Some(at.to_string()), notice_kind: "title".into(), text: cut_to(title, 200), url: None }],
                None => Vec::new(),
            },
            SessionUpdate::ConfigOptionUpdate(update) => self.config_options(&update.config_options, at),
            SessionUpdate::CurrentModeUpdate(_) | SessionUpdate::AvailableCommandsUpdate(_) => Vec::new(),
            SessionUpdate::Notice(raw) => match notice_words(raw) {
                Some(text) => {
                    self.assistant = None;
        self.thinking = None;
                    vec![self.notice("note", text, at)]
                }
                None => Vec::new(),
            },
            SessionUpdate::CompactionUpdate(_) => {
                self.assistant = None;
        self.thinking = None;
                vec![ChatItem::Notice { id: "n:compacted".into(), at: Some(at.to_string()), notice_kind: "compacted".into(), text: "The conversation was compacted to save room.".into(), url: None }]
            }
            SessionUpdate::CompactionSummaryChunk(_) => Vec::new(),
            SessionUpdate::AsyncTaskSpawned(_) | SessionUpdate::AsyncTaskProgress(_) | SessionUpdate::AsyncTaskStateUpdate(_) => Vec::new(),
        }
    }

    /// The settings the agent offers, as the session knows them (from `session/new`, `session/load` and what the
    /// person changed): the chat's header names the model from them, also before any `config_option_update`.
    pub fn observe_config_options(&mut self, options: &[Value], at: &str) -> Vec<ChatItem> {
        let items = self.config_options(options, at);
        self.note(items)
    }

    /// The model the agent says it uses now, from its config options (`category: "model"`).
    fn config_options(&mut self, options: &[Value], at: &str) -> Vec<ChatItem> {
        let model = options.iter().find(|o| o.get("category").and_then(Value::as_str) == Some("model")).and_then(|o| {
            let current = o.get("currentValue").and_then(Value::as_str)?;
            // The option's own name for the value, when it lists one.
            let named = o
                .get("options")
                .and_then(Value::as_array)
                .and_then(|list| list.iter().find(|v| v.get("value").and_then(Value::as_str) == Some(current)))
                .and_then(|v| v.get("name").and_then(Value::as_str));
            Some(named.unwrap_or(current).to_string())
        });
        match model {
            Some(model) if self.model.as_deref() != Some(model.as_str()) => {
                self.model = Some(model);
                vec![self.session_item(at)]
            }
            _ => Vec::new(),
        }
    }

    fn user_chunk(&mut self, chunk: &ContentChunk, at: &str) -> Vec<ChatItem> {
        let attachment = crate::attach::blocks::attachment_of_block(&chunk.content);
        let words = match &attachment {
            Some(_) => Some(String::new()),
            None => chunk_words(chunk),
        };
        let Some(words) = words else { return Vec::new() };
        // A replayed user message after the agent's reply is a new turn of the history.
        if self.user.is_none() {
            self.user_attachments.clear();
            self.replay_turn += 1;
            self.seg_n = 0;
        self.think_n = 0;
            self.assistant = None;
        self.thinking = None;
            self.user = Some(Segment { id: format!("hu{}", self.replay_turn), text: String::new(), message_id: None, cut: false });
        }
        let Some(seg) = self.user.as_mut() else { return Vec::new() };
        push_text(seg, &words);
        self.user_attachments.extend(attachment);
        vec![ChatItem::User { id: seg.id.clone(), at: Some(at.to_string()), text: seg.text.clone(), attachments: self.user_attachments.clone(), from: None }]
    }

    fn thought_chunk(&mut self, chunk: &ContentChunk, replay: bool, at: &str, now: Instant) -> Vec<ChatItem> {
        let Some(words) = chunk_words(chunk) else { return Vec::new() };
        if words.is_empty() {
            return Vec::new();
        }
        if replay {
            self.user = None;
        }
        // Words after the thoughts are a new message, below them.
        self.assistant = None;
        let (prefix, n) = self.ctx(replay);
        if self.thinking.is_none() {
            self.think_n += 1;
            self.thinking = Some((Segment { id: format!("{prefix}th{n}.{}", self.think_n), text: String::new(), message_id: None, cut: false }, now));
        }
        let Some((seg, began)) = self.thinking.as_mut() else { return Vec::new() };
        push_thought(seg, &words);
        if seg.text.trim().is_empty() {
            return Vec::new();
        }
        let duration_ms = if replay { None } else { now.checked_duration_since(*began).map(|d| d.as_millis() as u64) };
        vec![ChatItem::Thinking { id: seg.id.clone(), at: Some(at.to_string()), text: seg.text.clone(), duration_ms }]
    }

    fn agent_chunk(&mut self, chunk: &ContentChunk, replay: bool, at: &str) -> Vec<ChatItem> {
        let picture = super::images::markdown_for(&chunk.content, self.image_dir.as_deref());
        let Some(words) = (match &picture {
            Some(line) => Some(line.clone()),
            None => chunk_words(chunk),
        }) else {
            return Vec::new();
        };
        if words.is_empty() {
            return Vec::new();
        }
        self.thinking = None;
        if replay {
            // The agent's reply ends the replayed user message.
            self.user = None;
        }
        let (prefix, n) = self.ctx(replay);
        let new_message = match &self.assistant {
            None => true,
            Some(seg) => chunk.message_id.is_some() && seg.message_id.is_some() && chunk.message_id != seg.message_id,
        };
        if new_message {
            self.seg_n += 1;
            self.assistant = Some(Segment { id: format!("{prefix}a{n}.{}", self.seg_n), text: String::new(), message_id: chunk.message_id.clone(), cut: false });
        }
        let seg_n = self.seg_n;
        let Some(seg) = self.assistant.as_mut() else { return Vec::new() };
        if seg.message_id.is_none() {
            seg.message_id = chunk.message_id.clone();
        }
        if picture.is_some() {
            // A picture is a paragraph of its own: apart from the words before and after it.
            let apart = if seg.text.is_empty() || seg.text.ends_with("\n\n") {
                ""
            } else if seg.text.ends_with('\n') {
                "\n"
            } else {
                "\n\n"
            };
            push_text(seg, &format!("{apart}{words}\n\n"));
        } else {
            push_text(seg, &words);
        }
        // Control tokens a model leaked are not part of the answer.
        let shown = ending::strip_leaked_markup(&seg.text);
        if shown.trim().is_empty() {
            return Vec::new();
        }
        if !replay {
            self.turn_visible = true;
        }
        let cut = seg.cut;
        let item = ChatItem::Assistant { id: seg.id.clone(), at: Some(at.to_string()), text: shown, model: self.model.clone(), final_answer: self.steered && !replay };
        self.last_assistant = Some((item.clone(), seg_n));
        let mut out = vec![item];
        if cut && !replay && !self.cut_noted {
            self.cut_noted = true;
            out.push(self.notice("note", TOO_BIG_TO_SHOW.to_string(), at));
        }
        out
    }

    /// A tool call past the card limit of the turn is counted, not shown. `Some` (maybe empty) when the call is
    /// hidden: the "more steps hidden" line to show or refresh (same id every time, so the chat holds one).
    fn hide_tool(&mut self, id: &str, at: &str) -> Option<Vec<ChatItem>> {
        if self.turn.is_none() || self.tools.contains_key(id) {
            return None;
        }
        if !self.hidden_tools.contains(id) {
            if self.turn_cards < MAX_TURN_CARDS {
                return None;
            }
            self.hidden_tools.insert(id.to_string());
            let n = self.hidden_tools.len();
            if n == 1 || n % 500 == 0 {
                return Some(vec![self.hidden_line(at)]);
            }
        }
        Some(Vec::new())
    }

    fn hidden_line(&self, at: &str) -> ChatItem {
        let n = self.hidden_tools.len();
        let text = if n == 1 { "1 more step hidden".to_string() } else { format!("{n} more steps hidden") };
        ChatItem::Notice { id: format!("hidden:{}", self.turn_no), at: Some(at.to_string()), notice_kind: "note".into(), text, url: None }
    }

    fn tool_call(&mut self, call: &ToolCall, at: &str) -> Vec<ChatItem> {
        if let Some(out) = self.hide_tool(&call.tool_call_id, at) {
            return out;
        }
        self.assistant = None;
        self.thinking = None;
        let mut tool = self.tools.remove(&call.tool_call_id).unwrap_or_else(|| Tool::new(&call.tool_call_id));
        tool.apply_call(call);
        self.finish_tool_update(tool, at)
    }

    fn tool_update(&mut self, update: &ToolCallUpdate, at: &str) -> Vec<ChatItem> {
        if let Some(out) = self.hide_tool(&update.tool_call_id, at) {
            return out;
        }
        let first_sight = !self.tools.contains_key(&update.tool_call_id);
        if first_sight {
            self.assistant = None;
        self.thinking = None;
        }
        let mut tool = self.tools.remove(&update.tool_call_id).unwrap_or_else(|| Tool::new(&update.tool_call_id));
        tool.apply_update(update);
        self.finish_tool_update(tool, at)
    }

    /// Puts the tool back and tells what changed: its call (always: it may have a title now), and its result once
    /// it is finished.
    fn finish_tool_update(&mut self, mut tool: Tool, at: &str) -> Vec<ChatItem> {
        if self.turn.is_some() {
            self.turn_visible = true;
            if tool.changes_files() && tool.status == ToolStatus::Completed {
                for path in &tool.paths {
                    self.turn_files.insert(path.clone());
                }
                for diff in &tool.diffs {
                    self.turn_files.insert(diff.path.clone());
                }
            }
        }
        let mut out = vec![tool.call_item(at)];
        if !tool.shown {
            tool.shown = true;
            self.turn_cards += 1;
            if !self.tool_order.contains(&tool.call_id) {
                self.tool_order.push(tool.call_id.clone());
            }
        }
        if tool.status.is_finished() {
            tool.resulted = true;
            out.push(tool.result_item(at, tool.status == ToolStatus::Completed, tool.output_text()));
        }
        self.tools.insert(tool.call_id.clone(), tool);
        out
    }

    fn plan(&mut self, entries: &[Value], replay: bool, at: &str) -> Vec<ChatItem> {
        self.assistant = None;
        self.thinking = None;
        let (prefix, n) = self.ctx(replay);
        let items = entries
            .iter()
            .filter_map(|entry| {
                let text = entry.get("content").and_then(Value::as_str)?.trim().to_string();
                if text.is_empty() {
                    return None;
                }
                let status = entry.get("status").and_then(Value::as_str).and_then(PlanStatus::parse).unwrap_or(PlanStatus::Pending);
                Some(PlanItem { text, status: Some(status), task_id: None })
            })
            .collect::<Vec<_>>();
        vec![ChatItem::Plan { id: format!("{prefix}plan:{n}"), at: Some(at.to_string()), items, replace: true }]
    }

    // ---- the end of a turn -----------------------------------------------------------------------------------

    /// The person (or a setting) is closing this chat; the app itself stays open.
    pub(crate) fn closed_by_choice(&mut self) {
        self.chat_closed = true;
    }

    /// Ends the open turn: closes the text, settles tools still open, marks the final answer, and says how it
    /// ended. `summary`: what the session reported; `None` when the turn is closed without a report (`fallback`
    /// is then the reason).
    fn finish_turn(&mut self, summary: Option<&TurnSummary>, fallback: Option<&str>, now: Instant, at: &str) -> Vec<ChatItem> {
        let Some(turn) = self.turn.take() else {
            // No turn is open: a second report of an end already shown changes nothing.
            return Vec::new();
        };
        self.assistant = None;
        self.thinking = None;
        self.user = None;
        let mut out = Vec::new();
        if !self.hidden_tools.is_empty() {
            out.push(self.hidden_line(at));
            self.hidden_tools.clear();
        }
        let duration_ms = now.checked_duration_since(turn.started).map(|d| d.as_millis() as u64);
        let facts = TurnFacts { files: distinct_files(&self.turn_files), visible: self.turn_visible, duration_ms, agent: self.agent_label.as_deref(), quiet_minutes: self.quiet_minutes, own_cause: self.own_cause, credit: self.credit.as_ref(), model: self.model.as_deref(), chat_closed: self.chat_closed };
        let end = match summary {
            Some(s) => ending::ending_of(s, &facts),
            None if fallback == Some(CHAT_CLOSED) => ending::Ending { reason: EndReason::Stopped, text: "The chat was closed".to_string() },
            None if self.plain_end.is_some() => ending::Ending { reason: EndReason::Failed, text: self.plain_end.take().unwrap_or_default() },
            None => ending::ending_without_report(fallback.unwrap_or("The turn ended."), &facts),
        };
        let outcome = outcome_of(end.reason);
        self.last_reason = Some(end.reason);
        self.limit_words = (end.reason == EndReason::UsageLimit).then(|| end.text.clone());
        // Tools the agent never finished: closed, so nothing looks like it still runs.
        let leftover: Vec<String> = self.tool_order.iter().filter(|id| self.tools.get(*id).is_some_and(|t| !t.resulted)).cloned().collect();
        for id in leftover {
            if let Some(tool) = self.tools.get_mut(&id) {
                tool.resulted = true;
                let (ok, output) = if outcome == TurnOutcome::Completed { (true, String::new()) } else { (false, "Stopped before it finished.".to_string()) };
                out.push(tool.result_item(at, ok, output));
            }
        }
        // Tools of this turn are finished business: forget them so the table stays small.
        self.tools.retain(|_, tool| !tool.resulted);
        self.tool_order.retain(|id| self.tools.contains_key(id));
        if outcome == TurnOutcome::Completed {
            if let Some((ChatItem::Assistant { id, at, text, model, .. }, _)) = self.last_assistant.take() {
                out.push(ChatItem::Assistant { id, at, text, model, final_answer: true });
            }
        }
        self.last_assistant = None;
        self.steered = false;
        // One grey line says how the turn ended; the view puts the buttons that fit it next to the words.
        out.push(self.notice(&end.reason.notice_kind(), end.text, at));
        out.push(ChatItem::TurnEnd { id: format!("end:{}", turn.n), at: Some(at.to_string()), outcome, duration_ms });
        self.last_ended = Some(turn.n);
        out
    }

    /// The adapter went away. A turn it left open ends as failed; the notice says what happened.
    fn exited(&mut self, exit: &ExitSummary, now: Instant, at: &str) -> Vec<ChatItem> {
        let reason = match exit.kind {
            ExitKind::Closed => return self.finish_turn(None, Some(CHAT_CLOSED), now, at),
            ExitKind::Crashed => match exit.code {
                // A "clean" exit in the middle of a turn is not a finished answer: say what the agent last said.
                Some(0) => ending::quit_with_words(&exit.stderr_tail).unwrap_or_else(|| "The agent stopped unexpectedly.".to_string()),
                Some(code) => ending::crash_with_words(&exit.stderr_tail, code),
                None => "The agent stopped unexpectedly.".to_string(),
            },
            ExitKind::Hung => "The agent stopped answering and was stopped.".to_string(),
            ExitKind::WriteStalled => "The agent stopped reading its input and was stopped.".to_string(),
            ExitKind::StartFailed => exit.reason.clone().unwrap_or_else(|| "The agent could not start.".to_string()),
        };
        let had_turn = self.turn.is_some();
        self.plain_end = Some(reason.clone());
        let mut out = self.finish_turn(None, Some(&reason), now, at);
        self.plain_end = None;
        // An idle agent that went away (an update, an idle kill) is started again by the next message: nothing to say.
        let quiet = !had_turn && matches!(exit.kind, ExitKind::Crashed);
        if !had_turn && !quiet {
            // Nothing was running: the notice is the only trace.
            out.push(self.notice("error", reason, at));
        }
        out
    }
}

/// The chat outcome an ending counts as.
fn outcome_of(reason: EndReason) -> TurnOutcome {
    match reason {
        EndReason::Done | EndReason::CutShort => TurnOutcome::Completed,
        EndReason::Stopped | EndReason::SaidNo => TurnOutcome::Interrupted,
        EndReason::UsageLimit | EndReason::NoAnswer | EndReason::SignedOut | EndReason::KeyRefused | EndReason::Empty | EndReason::Declined | EndReason::Failed => TurnOutcome::Failed,
    }
}

fn push_text(seg: &mut Segment, words: &str) {
    if seg.cut {
        return;
    }
    seg.text.push_str(words);
    if seg.text.chars().count() > MAX_TEXT_CHARS {
        let end = seg.text.char_indices().nth(MAX_TEXT_CHARS).map(|(i, _)| i).unwrap_or(seg.text.len());
        seg.text.truncate(end);
        seg.text.push_str(TRUNCATED);
        seg.cut = true;
    }
}

/// How many different files a set of paths names: an agent spells one file as "u1.txt" in one place and as the full path in another, and it is one file.
/// A loose spelling (relative, "file:///u1.txt" or one name under "/") folds into the full path it ends (same rule as `samePath.ts` in the app).
fn distinct_files(paths: &BTreeSet<String>) -> usize {
    let norm = |p: &str| p.trim_start_matches("file://").replace('\\', "/").trim_start_matches("./").to_string();
    let absolute = |p: &str| p.starts_with('/') || p.as_bytes().get(1) == Some(&b':');
    let loose = |p: &str| !absolute(p) || (p.starts_with('/') && !p[1..].contains('/'));
    let all: Vec<String> = paths.iter().map(|p| norm(p)).collect();
    let mut seen = BTreeSet::new();
    for p in &all {
        let tail = format!("/{}", p.trim_start_matches('/'));
        let home = if loose(p) { all.iter().find(|a| !loose(a) && a.ends_with(&tail)) } else { None };
        seen.insert(home.unwrap_or(p).clone());
    }
    seen.len()
}

#[cfg(test)]
mod distinct_files_tests {
    use super::*;

    fn set(items: &[&str]) -> BTreeSet<String> {
        items.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn one_file_spelled_two_ways_counts_once() {
        assert_eq!(distinct_files(&set(&["u1.txt", "/home/me/gp1/u1.txt"])), 1);
        assert_eq!(distinct_files(&set(&["file:///u1.txt", "/home/me/gp1/u1.txt"])), 1);
        assert_eq!(distinct_files(&set(&["u1.txt", "/home/me/gp1/u2.txt"])), 2);
        assert_eq!(distinct_files(&set(&["/a/x/u1.txt", "/b/x/u1.txt"])), 2);
    }
}

/// Longest run of thoughts kept, in characters.
pub const MAX_THOUGHT_CHARS: usize = 20_000;

fn push_thought(seg: &mut Segment, words: &str) {
    if seg.cut {
        return;
    }
    seg.text.push_str(words);
    if seg.text.chars().count() > MAX_THOUGHT_CHARS {
        let end = seg.text.char_indices().nth(MAX_THOUGHT_CHARS).map(|(i, _)| i).unwrap_or(seg.text.len());
        seg.text.truncate(end);
        seg.text.push_str("
…");
        seg.cut = true;
    }
}

/// A line for the person from a `notice` update, whatever shape the agent gave it.
fn notice_words(raw: &Value) -> Option<String> {
    if let Some(text) = raw.as_str() {
        return Some(cut_to(text.trim(), 300)).filter(|t| !t.is_empty());
    }
    ["message", "text", "title"].iter().find_map(|key| raw.get(*key).and_then(Value::as_str)).map(|t| cut_to(t.trim(), 300)).filter(|t| !t.is_empty())
}

#[cfg(test)]
mod editing_files_tests {
    use super::*;
    use crate::acp::types::{ToolCall, ToolStatus};

    /// The shape the founder's journal holds.
    #[test]
    fn claudes_powershell_call_reads_as_the_command_it_runs() {
        let mut tool = Tool::new("p");
        tool.title = "PowerShell".into();
        tool.raw_input = Some(serde_json::json!({ "command": "python -m pip install x", "description": "Install x" }));
        let ChatItem::ToolCall { name, summary, .. } = tool.call_item("t") else { panic!("a call") };
        assert_eq!((name.as_str(), summary.as_str()), ("run", "python -m pip install x"));
    }

    #[test]
    fn counts_the_files_the_running_turn_edits_once_each() {
        let mut mapper = Mapper::new();
        mapper.turn_started(1, Some("fix it"), Instant::now(), "t");
        for (id, kind, path, status) in [("a", "edit", "/p/a.rs", ToolStatus::Completed), ("b", "edit", "/p/b.rs", ToolStatus::InProgress), ("c", "edit", "/p/a.rs", ToolStatus::InProgress), ("d", "read", "/p/d.rs", ToolStatus::InProgress)] {
            let call = ToolCall { tool_call_id: id.into(), kind: kind.into(), status, locations: vec![serde_json::json!({ "path": path })], ..Default::default() };
            mapper.tool_call(&call, "t");
        }
        assert_eq!(mapper.editing_files(), 2);
        mapper.turn_started(2, Some("again"), Instant::now(), "t");
        assert!(mapper.turn_files.is_empty());
    }
}
