//! What a helper chat still owes the agent it is nested under: the end of a turn that an agent (not the person) started.
//! The finish note goes out only for a turn that is still owed, so an end the agent already got through a tool, and a turn
//! the person started in the helper's chat, never wake it. In memory: a restarted app owes nothing.

use std::time::{Duration, Instant};

use super::super::state::Phase;
use super::AcpChat;

/// The tool program asks for a long wait as many short ones: for this long after one ended, the next may be on its way.
const READ_GAP: Duration = Duration::from_secs(2);

#[derive(Debug, Default)]
pub struct Owed {
    turn: Option<u64>,
    /// Tool calls of the agent above that wait on this chat right now, and when the last one ended.
    readers: usize,
    last_read: Option<Instant>,
    /// The end the agent above was last shown: the turn, and the agent's own turn it asked from. Not delivered until its tool
    /// program says the answer went out.
    shown: Option<(u64, u64)>,
    /// Background work was seen: the item count of the last look. The turn's answer may still grow.
    settling: Option<usize>,
}

impl AcpChat {
    /// The turn that was just started (or steered) was not the person's: its end is owed to the agent above.
    pub fn owe_turn(&self) {
        let turn = self.session.snapshot().turn;
        self.owed.lock().turn = Some(turn);
    }

    /// The agent above has the end of `turn`.
    pub fn turn_delivered(&self, turn: u64) {
        let mut owed = self.owed.lock();
        if owed.turn.is_some_and(|t| t <= turn) {
            owed.turn = None;
        }
    }

    pub fn turn_shown(&self, turn: u64, reader_turn: u64) {
        self.owed.lock().shown = Some((turn, reader_turn));
    }

    pub fn shown_turn(&self) -> Option<(u64, u64)> {
        self.owed.lock().shown
    }

    /// One look for a note: background tasks run, or their follow-up may still be arriving, so the turn is not over yet.
    // shortcut: background work that starts and ends between two looks is not seen, keep its end time in the session if it matters.
    pub fn background_unsettled(&self) -> bool {
        let running = self.session.snapshot().background_tasks.iter().any(|t| t.is_running());
        let items = self.item_count();
        let mut owed = self.owed.lock();
        if running {
            owed.settling = Some(usize::MAX);
        } else if owed.settling.is_some_and(|seen| seen != items) {
            owed.settling = Some(items);
        } else {
            return false;
        }
        owed.last_read = Some(Instant::now());
        true
    }

    /// A chat that had no agent above it gets one: an end from before that is nobody's news.
    pub(super) fn forget_settled(&self) {
        let snapshot = self.session.snapshot();
        let settled = matches!(snapshot.phase, Phase::Idle | Phase::Dormant | Phase::Exited);
        if settled && !snapshot.background_tasks.iter().any(|t| t.is_running()) {
            self.owed.lock().turn = None;
        }
    }

    pub fn reader_opened(&self) {
        self.owed.lock().readers += 1;
    }

    pub fn reader_closed(&self) {
        let mut owed = self.owed.lock();
        owed.readers = owed.readers.saturating_sub(1);
        owed.last_read = Some(Instant::now());
    }

    /// Takes the owed turn for a note, unless the agent above is waiting for it itself. Taken once: `owe_again` puts it back.
    pub fn take_owed(&self) -> Option<u64> {
        let mut owed = self.owed.lock();
        if owed.readers > 0 || owed.last_read.is_some_and(|at| at.elapsed() < READ_GAP) {
            return None;
        }
        owed.turn.take()
    }

    /// The note for `turn` could not go out (a newer turn that is owed meanwhile stays).
    pub fn owe_again(&self, turn: u64) {
        self.owed.lock().turn.get_or_insert(turn);
    }
}
