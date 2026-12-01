//! What the outbox keeps and shows: one message a person wrote for a pane's agent, and where it stands.

use crate::attach::ChatAttachment;
use serde::{Deserialize, Serialize};

/// Most messages waiting (queued or being sent) in one pane.
pub const MAX_WAITING: usize = 5;
/// Longest message, in characters.
pub const MAX_CHARS: usize = 8_000;

pub const TOO_MANY: &str = "Too many waiting messages.";
pub const EMPTY: &str = "Write a message first.";
pub const TOO_MANY_FILES: &str = "Too many files. The most is 20.";
pub const TOO_LONG: &str = "The message is too long. The most is 8000 characters.";
pub const NOT_AN_AGENT: &str = "Chat replies need an agent pane.";
pub const NO_SUCH_PANE: &str = "This pane is not open any more.";
pub const RUN_CONTROLS: &str = "An agent run controls this pane. Use Terminal, or wait until the run ends.";
pub const NOT_SUPPORTED: &str = "Chat replies are not available for this agent yet.";
pub const NO_SUCH_MESSAGE: &str = "That message is not waiting any more.";
pub const ALREADY_SENDING: &str = "It is already being sent.";
/// How long a message the person is editing is kept back. A window that closed mid-edit cannot block the queue for ever.
pub const HOLD_LIMIT: std::time::Duration = std::time::Duration::from_secs(10 * 60);

pub const WAIT_BUSY: &str = "The agent is working. Sends when the turn ends.";
/// Busy only because the chat is starting or coming back from its nap: no turn runs.
pub const WAIT_WAKING: &str = "The agent is waking up. Sends when it is ready.";
/// The pane is not working (idle, or waiting on a question) and shows no input box: a menu or a setup screen is up.
pub const WAIT_MENU: &str = "Waiting for the agent. If it asks something, answer it first.";
pub const WAIT_GATE: &str = "The agent asks something. Answer it first.";
pub const WAIT_DRAFT: &str = "The terminal box has text. Send or clear it there first.";
pub const WAIT_RUN: &str = "An agent run controls this pane. Sends when the run ends.";
pub const WAIT_TURN: &str = "Waits for the messages before it.";

pub const NOT_READY_BOX: &str = "The agent is not showing its input box. Check the pane.";

pub const FAIL_NOT_RUNNING: &str = "The agent is not running in this pane.";
pub const FAIL_CLOSED: &str = "The pane was closed.";
pub const FAIL_TOO_LONG: &str = "Waited too long. Not sent.";
pub const FAIL_STOPPED: &str = "Sending stopped unexpectedly. It may not have gone in. Send it again.";
/// A worker that kept stopping unexpectedly: the waiting message was not sent. The chat shows "Sending stopped" and Try again.
pub const FAIL_SENDING_STOPPED: &str = "Sending stopped. Try again.";
pub const FAIL_NOT_TAKEN: &str = "The agent did not take the message. Check the terminal.";
pub const FAIL_IN_BOX: &str = "The message may be in the terminal box, not sent. Check the terminal.";
pub const FAIL_WRITE: &str = "Could not type the message. Check the terminal.";
pub const FAIL_STUCK: &str = "The message is in the terminal box but was not sent. Press Enter there, or clear it.";

/// A message that was still waiting when the app ended: kept, and sent only when the person says so
/// (`PendingMessages` knows these two sentences).
pub const HELD_NOT_SENT: &str = "Not sent: the app closed first.";
pub const HELD_MAYBE_SENT: &str = "The app closed while sending this. Check the chat before you send it again.";

/// Where a message stands. Only `Queued` can be cancelled.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum State {
    Queued,
    Sending,
    Sent,
    Failed,
    Cancelled,
}

impl State {
    /// Waiting or being typed: still the outbox's to do.
    pub fn active(self) -> bool {
        matches!(self, State::Queued | State::Sending)
    }
}

/// One message, as the desktop and the phone see it (camelCase JSON).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboxMessage {
    pub id: String,
    pub text: String,
    /// The device that sent it (`device_identity` id). `None`: this PC.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    /// Milliseconds since the Unix epoch.
    pub created_at: u64,
    pub state: State,
    /// While queued: one plain sentence saying what it waits for.
    pub waiting_for: Option<String>,
    /// When failed: one plain sentence.
    pub error: Option<String>,
    /// Sent, but the chat showed nothing new for a while. Only a hint: nothing is stopped, and it goes away when a
    /// reply shows.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub no_answer: bool,
    /// Files and pictures sent with the message.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<ChatAttachment>,
}

/// A message with the clock readings the outbox itself needs (not shown).
#[derive(Debug, Clone)]
pub(super) struct Entry {
    pub message: OutboxMessage,
    pub created: std::time::Instant,
    /// When it reached a final state.
    pub finished: Option<std::time::Instant>,
    /// Since when the person has it open to edit: it (and so the queue behind it) is not sent meanwhile.
    pub held: Option<std::time::Instant>,
    /// After a send: the time it was handed over (restarted while the chat wakes up) and how many replies the chat
    /// had then. `None` when nothing is watched.
    pub watch: Option<Watch>,
}

#[derive(Debug, Clone, Copy)]
pub(super) struct Watch {
    pub since: std::time::Instant,
    pub replies: usize,
}

impl Entry {
    /// The person is editing it, and has not been at it for longer than `HOLD_LIMIT`.
    pub fn is_held(&self) -> bool {
        self.held.is_some_and(|at| at.elapsed() < HOLD_LIMIT)
    }

    pub fn finish(&mut self, state: State, error: Option<&str>) {
        self.message.state = state;
        self.message.waiting_for = None;
        self.message.error = error.map(str::to_string);
        self.finished = Some(std::time::Instant::now());
        self.held = None;
        if state != State::Sent {
            self.watch = None;
            self.message.no_answer = false;
        }
    }

    pub fn wait(&mut self, why: &str) {
        self.message.state = State::Queued;
        self.message.waiting_for = Some(why.to_string());
    }
}
