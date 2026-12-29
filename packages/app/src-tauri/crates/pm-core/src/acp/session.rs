//! `AcpSession`: one conversation with one agent, over one adapter process at a time.
//!
//! Callers (A2 and later) use five things:
//!
//! * [`AcpSession::prompt`] starts a turn (and starts or restores the adapter first if it is not running);
//! * [`AcpSession::cancel`] stops it, on the priority write path;
//! * [`AcpSession::answer_permission`] answers an agent's question with one of the options it offered;
//! * [`AcpSession::snapshot`] / [`AcpSession::wait_for`] read the state (`state.rs`);
//! * [`AcpSession::add_sink`] receives every [`SessionEvent`] in order, pushed.
//!
//! **Permissions are never answered by this module.** A `session/request_permission` is parked in the
//! session (and in the snapshot, so a viewer that connects later sees it) with no timeout, until
//! `answer_permission` picks one of the offered option ids, or `cancel` answers every open question
//! with "cancelled" as the protocol requires. The timers pause while a question is open.
//!
//! Locking: one mutex (`core`) guards the state. Nothing blocks while holding it: requests go out after it
//! is released, and events reach sinks through an ordered outbox drained outside the lock, so a sink may
//! call back into the session.

use std::collections::{BTreeMap, VecDeque};
use std::path::PathBuf;
use std::sync::{mpsc, Arc, Weak};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use parking_lot::{Condvar, Mutex, RwLock};
use serde::Serialize;
use serde_json::{json, Value};

use super::config::{self, AgentConfig, HistoryLostPolicy, HostEnv, ResumePreference};
use super::conn::{cancelled_outcome, selected_outcome, AcpConnection, ConnEvent, ConnHandler, ExitCause, ExitInfo};
use super::error::{AcpError, RPC_AUTH_REQUIRED, RPC_METHOD_NOT_FOUND};
use super::handshake::{self, AgentCaps, SessionInfo};
use super::pin;
use super::state::{
    ExitKind, ExitSummary, HistoryLost, PermissionWait, Phase, SessionState, Snapshot, TurnOutcome, TurnSummary,
    MAX_PERMISSION_WAITS,
};
use crate::attach::ChatAttachment;
use super::timers::{self, TurnClock, Verdict};
use super::types::{RequestPermissionRequest, SessionNotification, SessionUpdate, StopReason};

/// How often, and how many times, a cancel is sent again while the turn has not ended.
const CANCEL_REPEAT_EVERY: Duration = Duration::from_millis(250);
const CANCEL_REPEATS: usize = 480;

/// Open questions kept at once; one more is refused ("cancelled") rather than queued without bound.
const MAX_PARKED: usize = MAX_PERMISSION_WAITS * 2;

#[derive(Debug, Clone)]
pub struct SessionParams {
    /// A stable name for this session in the app (a pane id, a run handle).
    pub key: String,
    /// An absolute folder: the agent works there.
    pub cwd: PathBuf,
    /// The agent's own session id to bring back at the first start.
    pub resume_session_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Resolution {
    Selected(String),
    Cancelled,
    /// The adapter went away (or the turn ended) with the question still open.
    AgentGone,
}

/// Who chose the answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AnswerSource {
    Person,
    Agent,
}

/// Why an open permission prompt ended. Recorded with the resolution so a caller can tell a real
/// answer from a turn or session that went away.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PromptEndReason {
    AnsweredByPerson,
    AnsweredByAgent,
    Cancelled,
    TurnEnded,
    SessionEnded,
    Refused,
}

impl PromptEndReason {
    pub fn as_str(self) -> &'static str {
        match self {
            PromptEndReason::AnsweredByPerson => "answered_by_person",
            PromptEndReason::AnsweredByAgent => "answered_by_agent",
            PromptEndReason::Cancelled => "cancelled",
            PromptEndReason::TurnEnded => "turn_ended",
            PromptEndReason::SessionEnded => "session_ended",
            PromptEndReason::Refused => "refused",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartKind {
    New,
    Resumed,
    Loaded,
    /// The agent could not restore the session: a new one was made.
    HistoryLost,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Readiness {
    AlreadyRunning,
    Started(StartKind),
}

/// What the agent did with text sent into a running turn.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SteerOutcome {
    /// The running turn took it.
    Injected,
    /// No turn was running (it ended meanwhile): send it as a normal prompt.
    PromptRequired,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TickAction {
    Nothing,
    /// A window ran out: the agent was asked to stop.
    StopAsked,
    /// It did not stop in time: killed.
    Killed,
    /// Idle long enough: the adapter was stopped, the session can be brought back.
    Slept,
    /// The agent has been quiet for the inactivity window: the person is asked (Stop or Keep waiting). Nothing was stopped.
    QuietAsked,
}

/// What a turn failed with when the adapter went away under it. The chat view waits for the exit report to say why.
pub const ADAPTER_GONE: &str = "the adapter exited before the turn finished";
/// What a turn failed with when the session was closed under it (the app quit while it ran).
pub const SESSION_CLOSED: &str = "the session was closed";

#[derive(Debug, Clone)]
pub enum SessionEvent {
    /// The snapshot changed (revision moved).
    Snapshot(Box<Snapshot>),
    Started { how: StartKind, caps: Box<AgentCaps> },
    Update { update: Box<SessionUpdate>, replay: bool },
    /// An update this build cannot type (a new kind, or a different shape). Kept raw so nothing is lost.
    UpdateUnparsed { kind: String, raw: Value, replay: bool },
    /// A notification that is not `session/update` (the adapters' own `_session/...` messages).
    Extension { method: String, params: Value },
    PermissionRequested(PermissionWait),
    PermissionResolved { ask_id: u64, how: Resolution, reason: PromptEndReason },
    /// A permission request was turned away before it became a prompt (malformed, foreign, or too
    /// many open). The agent was answered "cancelled"; nothing was shown to the person.
    PermissionRefused { reason: String },
    TurnStarted { turn: u64 },
    TurnEnded(TurnSummary),
    HistoryLost(HistoryLost),
    Exited(ExitSummary),
    /// The app is starting a crashed agent again by itself (once, see `AUTO_RESTART_WINDOW`).
    AutoRestarted,
    Slept,
}

pub type Sink = Arc<dyn Fn(&SessionEvent) + Send + Sync>;

/// Where one adapter start spent its time (milliseconds). Logged once per start and kept as `SessionStats::last_start`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct StartTiming {
    /// The pin check (version and hash of the adapter file).
    pub pin_ms: u64,
    /// `config::resolve_spawn`: the environment, program lookups and the tool-server listing.
    pub resolve_ms: u64,
    /// Starting the adapter process.
    pub spawn_ms: u64,
    /// The `initialize` call.
    pub initialize_ms: u64,
    /// `session/new`, or the restore call (resume/load) when the conversation already had a session.
    pub open_ms: u64,
    /// The whole `ensure_running` start, retries included.
    pub total_ms: u64,
    /// The session was restored (not new).
    pub restored: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SessionStats {
    pub foreign_updates: u64,
    pub stale_events: u64,
    pub unparsed_updates: u64,
    pub unsupported_requests: u64,
    pub refused_questions: u64,
    pub starts: u64,
    /// The stage times of the latest successful start.
    pub last_start: Option<StartTiming>,
}

struct Turn {
    id: u64,
    clock: TurnClock,
}

/// A question the app answered "allow once" for the caller (`auto_approve: "reads"`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AutoApproved {
    /// The tool kind the agent named (`read`, `search`, `fetch`, `think`).
    pub kind: String,
    /// The agent's own words for the tool call, cut short.
    pub what: String,
}

/// At most this many auto-approvals are kept for the receipt.
const MAX_AUTO_APPROVED: usize = 50;

/// A crashed agent is started again by itself at most once per this window: a second crash inside it is shown.
const AUTO_RESTART_WINDOW: Duration = Duration::from_secs(60);
/// The short pause before the automatic start.
const AUTO_RESTART_BACKOFF: Duration = Duration::from_secs(2);

/// Whether a crashed agent may be started again by itself: no automatic start happened within the window before `now`.
fn auto_restart_allowed(last: Option<Instant>, now: Instant) -> bool {
    match last {
        None => true,
        Some(at) => now.saturating_duration_since(at) >= AUTO_RESTART_WINDOW,
    }
}

struct Parked {
    rpc_id: Value,
    options: Vec<String>,
}

struct Core {
    state: SessionState,
    conn: Option<AcpConnection>,
    caps: Option<AgentCaps>,
    starting: bool,
    closed: bool,
    /// `session/load` is replaying history: updates are not live work.
    loading: bool,
    /// The next start restores with `session/load` (replays the history) before `session/resume`.
    replay_next: bool,
    /// Why this conversation may not start an adapter (another writer has it). Set by `hold`.
    held: Option<String>,
    parked: BTreeMap<u64, Parked>,
    turn: Option<Turn>,
    desired_config: BTreeMap<String, Value>,
    /// A session mode picked with `session/set_mode` (put back after a restart, like `desired_config`).
    desired_mode: Option<String>,
    /// The permission mode the agent itself opened a fresh session in, before anything was put back or picked.
    start_mode: Option<String>,
    /// Read-only chat: every permission question that is not a read is rejected here, and no file write is served.
    read_only: bool,
    /// A permission question whose tool is a read, search, fetch or think is answered "allow once" here (the caller
    /// asked for `auto_approve: "reads"`). Nothing else is ever answered by this module.
    auto_approve_reads: bool,
    /// What was answered that way, oldest first (capped).
    auto_approved: Vec<AutoApproved>,
    idle_since: Option<Instant>,
    stats: SessionStats,
    /// The app itself answered a question "cancelled" in this turn (`cancel_permission`, a question that could not be
    /// shown, a read-only reject with no reject option). A turn that then ends "cancelled" is a Cancelled turn, not
    /// one the agent stopped on its own. Reset when a prompt is sent.
    app_cancelled: bool,
    /// The person's latest answer to a question was a no: an agent that then ends "cancelled" stopped over it.
    said_no: bool,
    /// What this turn showed, for the capability table (`agent_caps::record_seen`).
    seen: crate::agent_caps::live::TurnSeen,
    /// When the app last started a crashed agent again by itself (see `AUTO_RESTART_WINDOW`).
    auto_restart_at: Option<Instant>,
}

impl Core {
    fn is_running(&self) -> bool {
        // The OS is asked too: the reader thread can lag a moment behind a process that was killed from outside.
        self.conn.as_ref().is_some_and(|c| c.is_alive() && crate::proc_util::pid_alive(c.pid()))
            && !matches!(self.state.phase(), Phase::Dormant | Phase::Exited | Phase::Starting | Phase::Resuming)
    }
}

#[derive(Default)]
struct Outbox {
    queue: VecDeque<SessionEvent>,
    draining: bool,
}

struct StartError {
    error: AcpError,
    /// The error text plus the adapter's last stderr lines: what the retry rules look at.
    hint: String,
}

pub struct AcpSession {
    me: Weak<AcpSession>,
    cfg: Arc<AgentConfig>,
    host: Arc<dyn HostEnv>,
    key: String,
    /// Marks this session's tool server (`acp::leak`); only used by an agent with `shared_server_images`.
    marker: String,
    /// The key or provider the running adapter was started with (`config::way_mark`).
    way: Mutex<Option<u64>>,
    cwd: PathBuf,
    /// The chat runs on this SSH machine (`ssh::acp`), in `cwd` on THAT machine. `None`: on this PC.
    remote: Option<crate::ssh::model::SshHost>,
    /// The folder ON the SSH machine (`cwd` then holds a marker that is no path on this PC, see `ssh::acp::pane_folder`).
    remote_folder: String,
    core: Mutex<Core>,
    changed: Condvar,
    outbox: Mutex<Outbox>,
    sinks: RwLock<Vec<Sink>>,
    /// While `Some`, every event is also kept here and handed to a sink added later (a warm session starts before the
    /// chat that will own it exists). `stop_buffering` ends it.
    buffered: Mutex<Option<Vec<SessionEvent>>>,
    /// Told the stage of a start as it goes (a standby's row says "Opening session", not just "Starting").
    stage_sink: Mutex<Option<StageSink>>,
}

/// What a start tells its owner: `starting program`, `connecting`, `opening session`.
pub type StageSink = Arc<dyn Fn(&'static str) + Send + Sync>;

/// Most events a warm session keeps for its future owner.
const MAX_BUFFERED_EVENTS: usize = 512;

struct Handler {
    session: Weak<AcpSession>,
    epoch: u64,
}

impl ConnHandler for Handler {
    fn on_event(&self, event: ConnEvent) {
        if let Some(session) = self.session.upgrade() {
            session.on_conn_event(self.epoch, event);
        }
    }
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// The chat's project folder was moved or deleted: nothing about the agent is broken.
pub const FOLDER_GONE: &str = "this folder no longer exists";

impl AcpSession {
    pub fn new(cfg: Arc<AgentConfig>, host: Arc<dyn HostEnv>, params: SessionParams) -> Arc<AcpSession> {
        Self::new_on(cfg, host, params, None)
    }

    /// A session whose adapter runs on an SSH machine. `cfg` must come from `config::for_remote`, and `params.cwd` is a
    /// folder of that machine (it is never checked, created or read on this PC).
    pub fn new_remote(cfg: Arc<AgentConfig>, host: Arc<dyn HostEnv>, params: SessionParams, ssh: crate::ssh::model::SshHost, folder: String) -> Arc<AcpSession> {
        Self::new_on(cfg, host, params, Some((ssh, folder)))
    }

    /// The plain sentence of the latest failed start or exit, if there is one.
    pub fn last_exit_reason(&self) -> Option<String> {
        self.snapshot().exit.and_then(|e| e.reason)
    }

    /// The SSH machine this chat runs on, if any.
    pub fn remote_host(&self) -> Option<&crate::ssh::model::SshHost> {
        self.remote.as_ref()
    }

    /// The folder ON the SSH machine this chat works in (`None` for a chat on this PC).
    pub fn remote_folder(&self) -> Option<&str> {
        self.remote.as_ref().map(|_| self.remote_folder.as_str())
    }

    fn new_on(cfg: Arc<AgentConfig>, host: Arc<dyn HostEnv>, params: SessionParams, remote: Option<(crate::ssh::model::SshHost, String)>) -> Arc<AcpSession> {
        // A new chat on this PC gets the tested adapter the person switched to (if any); a running chat keeps what it started with.
        let cfg = if remote.is_none() { super::adapter_update::apply_active(cfg, &*host, super::adapter_update::PUBKEY_B64) } else { cfg };
        let (remote, remote_folder) = match remote {
            Some((h, f)) => (Some(h), f),
            None => (None, String::new()),
        };
        let mut state = SessionState::new();
        state.set_cancel_reports_end_turn(cfg.quirks.cancel_reports_end_turn);
        if let Some(id) = &params.resume_session_id {
            state.adopt_session_id(id);
            state.commit();
        }
        Arc::new_cyclic(|me| AcpSession {
            me: me.clone(),
            cfg,
            host,
            key: params.key,
            marker: super::leak::new_marker(),
            way: Mutex::new(None),
            cwd: params.cwd,
            remote,
            remote_folder,
            core: Mutex::new(Core {
                state,
                conn: None,
                caps: None,
                starting: false,
                closed: false,
                loading: false,
                replay_next: false,
                held: None,
                parked: BTreeMap::new(),
                turn: None,
                desired_config: BTreeMap::new(),
                desired_mode: None,
                start_mode: None,
                read_only: false,
                auto_approve_reads: false,
                auto_approved: Vec::new(),
                idle_since: None,
                stats: SessionStats::default(),
                app_cancelled: false,
                said_no: false,
                seen: Default::default(),
                auto_restart_at: None,
            }),
            changed: Condvar::new(),
            outbox: Mutex::new(Outbox::default()),
            sinks: RwLock::new(Vec::new()),
            buffered: Mutex::new(None),
            stage_sink: Mutex::new(None),
        })
    }

    /// Who is told the stages of a start (`StageSink`). Set before `ensure_running`.
    pub fn on_stage(&self, sink: StageSink) {
        *self.stage_sink.lock() = Some(sink);
    }

    fn stage(&self, stage: &'static str) {
        let sink = self.stage_sink.lock().clone();
        if let Some(sink) = sink {
            sink(stage);
        }
    }

    /// This session's marker (`acp::leak`), for the real-app proof test.
    #[cfg(test)]
    pub(crate) fn marker_for_proof(&self) -> String {
        self.marker.clone()
    }

    pub fn key(&self) -> &str {
        &self.key
    }

    /// The settings the agent last offered for this conversation (saved with it), shown before the adapter has
    /// started again. The next start replaces them with what the agent answers.
    pub fn seed_config_options(&self, options: Vec<Value>) {
        if options.is_empty() {
            return;
        }
        self.with_core(|core, _| {
            core.state.set_config_options(options);
            core.state.commit();
        });
    }

    pub fn agent_id(&self) -> &str {
        &self.cfg.id
    }

    /// What this chat works on when it is not the agent's login (`config::works_on`). Never for a chat on another computer.
    pub fn works_on(&self) -> Option<&'static str> {
        if self.remote.is_some() { None } else { config::works_on(&self.cfg, &*self.host) }
    }

    pub fn config(&self) -> &AgentConfig {
        &self.cfg
    }

    // ---- reading ---------------------------------------------------------------------------------------

    pub fn snapshot(&self) -> Snapshot {
        self.core.lock().state.snapshot().clone()
    }

    pub fn caps(&self) -> Option<AgentCaps> {
        self.core.lock().caps.clone()
    }

    pub fn stats(&self) -> SessionStats {
        self.core.lock().stats
    }

    /// The live adapter connection, if any (diagnostics and tests).
    pub fn connection(&self) -> Option<AcpConnection> {
        self.core.lock().conn.clone()
    }

    /// True while an adapter process is up.
    pub fn is_live(&self) -> bool {
        self.core.lock().conn.as_ref().is_some_and(AcpConnection::is_alive)
    }

    /// An adapter is up with its session open and ready for a prompt.
    pub fn is_ready(&self) -> bool {
        let core = self.core.lock();
        !core.closed && core.held.is_none() && core.is_running()
    }

    pub fn idle_since(&self) -> Option<Instant> {
        self.core.lock().idle_since
    }

    /// Open permission questions, for a viewer that connects late.
    pub fn pending_permissions(&self) -> Vec<PermissionWait> {
        self.core.lock().state.snapshot().permission_waits.clone()
    }

    /// Blocks until `predicate` holds for the snapshot, or `timeout`. Returns the snapshot that satisfied it.
    pub fn wait_for(&self, predicate: impl Fn(&Snapshot) -> bool, timeout: Duration) -> Option<Snapshot> {
        let deadline = Instant::now() + timeout;
        let mut core = self.core.lock();
        loop {
            let snap = core.state.snapshot();
            if predicate(snap) {
                return Some(snap.clone());
            }
            if self.changed.wait_until(&mut core, deadline).timed_out() {
                let snap = core.state.snapshot();
                return predicate(snap).then(|| snap.clone());
            }
        }
    }

    /// Receives every event from now on, in order, on whichever thread caused it.
    pub fn add_sink(&self, sink: Sink) {
        let mut seen = 0usize;
        loop {
            let pending: Vec<SessionEvent> = {
                let guard = self.buffered.lock();
                match guard.as_ref() {
                    // Nothing (more) to hand over. `drain` takes its sink list under this same lock, so from here on
                    // the sink gets every event itself and none twice.
                    Some(kept) if kept.len() > seen => kept[seen..].to_vec(),
                    _ => {
                        self.sinks.write().push(sink);
                        return;
                    }
                }
            };
            seen += pending.len();
            for event in &pending {
                if std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| sink(event))).is_err() {
                    tracing::error!(session = %self.key, "acp: an event sink panicked");
                }
            }
        }
    }

    /// Keeps the events from now on for a sink added later (see `add_sink`). For a session that starts before its owner.
    pub fn start_buffering(&self) {
        let mut guard = self.buffered.lock();
        if guard.is_none() {
            *guard = Some(Vec::new());
        }
    }

    /// The owner has taken over: nothing more is kept. Also restarts the idle clock, so the time spent waiting to be
    /// claimed does not count against the session.
    pub fn stop_buffering(&self) {
        *self.buffered.lock() = None;
        self.core.lock().idle_since = Some(Instant::now());
    }

    // ---- the one place state changes -------------------------------------------------------------------

    fn with_core<R>(&self, f: impl FnOnce(&mut Core, &mut Vec<SessionEvent>) -> R) -> R {
        let mut core = self.core.lock();
        let mut events = Vec::new();
        let result = f(&mut core, &mut events);
        if core.state.commit() {
            events.push(SessionEvent::Snapshot(Box::new(core.state.snapshot().clone())));
        }
        if !events.is_empty() {
            self.outbox.lock().queue.extend(events);
        }
        drop(core);
        self.changed.notify_all();
        self.drain();
        result
    }

    /// Delivers queued events to the sinks, in order, by one thread at a time.
    fn drain(&self) {
        let mut mine = false;
        loop {
            let batch: Vec<SessionEvent> = {
                let mut outbox = self.outbox.lock();
                if !mine {
                    if outbox.draining {
                        return;
                    }
                    outbox.draining = true;
                    mine = true;
                }
                if outbox.queue.is_empty() {
                    outbox.draining = false;
                    return;
                }
                outbox.queue.drain(..).collect()
            };
            let sinks: Vec<Sink> = {
                let mut kept = self.buffered.lock();
                if let Some(kept) = kept.as_mut() {
                    let room = MAX_BUFFERED_EVENTS.saturating_sub(kept.len());
                    kept.extend(batch.iter().take(room).cloned());
                }
                self.sinks.read().clone()
            };
            for event in &batch {
                for sink in &sinks {
                    let sink = sink.clone();
                    if std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| sink(event))).is_err() {
                        tracing::error!(session = %self.key, "acp: an event sink panicked");
                    }
                }
            }
        }
    }

    // ---- starting --------------------------------------------------------------------------------------

    /// Makes sure an adapter is running with the session open: starts it, or brings the session back.
    pub fn ensure_running(&self) -> Result<Readiness, AcpError> {
        {
            let mut core = self.core.lock();
            loop {
                if core.closed {
                    return Err(AcpError::SessionClosed);
                }
                if let Some(why) = &core.held {
                    return Err(AcpError::Held(why.clone()));
                }
                if core.is_running() {
                    return Ok(Readiness::AlreadyRunning);
                }
                if core.starting {
                    self.changed.wait(&mut core);
                    continue;
                }
                core.starting = true;
                break;
            }
        }
        let result = self.start_with_retries();
        self.core.lock().starting = false;
        self.changed.notify_all();
        result.map(Readiness::Started)
    }

    fn start_with_retries(&self) -> Result<StartKind, AcpError> {
        let begun = Instant::now();
        pin::enforce(&self.cfg, &*self.host)?;
        let pin_ms = begun.elapsed().as_millis() as u64;
        let mut attempt = 0usize;
        loop {
            match self.start_once() {
                Ok(kind) => {
                    let total_ms = begun.elapsed().as_millis() as u64;
                    let timing = self.with_core(|core, _| {
                        let timing = core.stats.last_start.as_mut()?;
                        timing.pin_ms = pin_ms;
                        timing.total_ms = total_ms;
                        Some(*timing)
                    });
                    if let Some(t) = timing {
                        tracing::info!(
                            session = %self.key, agent = %self.cfg.id, restored = t.restored, attempts = attempt + 1,
                            "acp: adapter started in {} ms (pin {} ms, resolve {} ms, spawn {} ms, initialize {} ms, session {} ms)",
                            t.total_ms, t.pin_ms, t.resolve_ms, t.spawn_ms, t.initialize_ms, t.open_ms
                        );
                    }
                    return Ok(kind);
                }
                Err(failure) if matches!(failure.error, AcpError::SessionClosed) => return Err(failure.error.clone()),
                Err(failure) => match self.retry_delay(&failure.hint, attempt) {
                    Some(delay) => {
                        attempt += 1;
                        tracing::info!(session = %self.key, attempt, "acp: start failed, trying again in {:?}", delay);
                        thread::sleep(delay);
                    }
                    None => return Err(failure.error.clone()),
                },
            }
        }
    }

    fn retry_delay(&self, hint: &str, attempt: usize) -> Option<Duration> {
        let retry = self.cfg.start_retry.as_ref()?;
        let hint = hint.to_lowercase();
        if !retry.patterns.iter().any(|p| hint.contains(&p.to_lowercase())) {
            return None;
        }
        retry.delays_ms.get(attempt).map(|ms| Duration::from_millis(*ms))
    }

    fn start_once(&self) -> Result<StartKind, Box<StartError>> {
        let begun = self.with_core(|core, ev| {
            // A close() that landed while this start was waiting (or retrying) ends it: no new adapter.
            if core.closed {
                return None;
            }
            let resume_id = core.state.session_id().map(str::to_string);
            // Defensive: a start replaces the adapter, so any prompt parked on the old one can no
            // longer be answered. Today starts are gated while a prompt is open; record it anyway
            // so a future caller cannot lose one silently.
            for ask_id in std::mem::take(&mut core.parked).into_keys() {
                core.state.on_permission_resolved(ask_id);
                ev.push(SessionEvent::PermissionResolved { ask_id, how: Resolution::AgentGone, reason: PromptEndReason::SessionEnded });
            }
            core.state.begin_epoch(resume_id.is_some());
            core.conn = None;
            core.caps = None;
            core.loading = false;
            core.stats.starts += 1;
            Some((core.state.epoch(), resume_id))
        });
        let Some((epoch, resume_id)) = begun else {
            return Err(Box::new(StartError { error: AcpError::SessionClosed, hint: String::new() }));
        };
        match self.connect_and_open(epoch, resume_id.as_deref()) {
            Ok(kind) => Ok(kind),
            Err(error) => {
                let (hint, summary_tail) = self.with_core(|core, _| {
                    // The adapter may already be gone (its exit was noticed first): its last words are then
                    // in the exit summary, otherwise still in the connection's ring.
                    let tail = match core.conn.as_ref() {
                        Some(conn) => conn.stderr_tail(20),
                        None => core.state.snapshot().exit.as_ref().map(|e| e.stderr_tail.clone()).unwrap_or_default(),
                    };
                    (format!("{error} {}", tail.join(" ")), tail)
                });
                self.fail_start(epoch, &error, summary_tail);
                Err(Box::new(StartError { error, hint }))
            }
        }
    }

    fn fail_start(&self, epoch: u64, error: &AcpError, stderr_tail: Vec<String>) {
        let conn = self.with_core(|core, ev| {
            // A closed session keeps its Closed exit; a close() also moved the epoch on.
            if core.closed || core.state.epoch() != epoch {
                return None;
            }
            // One plain sentence with one thing to do, the same one the first start gives (no raw system text).
            // A program that is gone from disk closes at once when started through a shell: say it is missing, not "closed right away".
            let gone = self.remote.is_none() && matches!(error, AcpError::Closed) && { let p = std::path::Path::new(&self.cfg.command); p.is_absolute() && !p.exists() };
            let remote_reason = self.remote.as_ref().and_then(|ssh| match error {
                // A refusal made on this PC already carries its own plain sentence.
                AcpError::Spawn(why) => Some(why.clone()),
                _ => crate::hooks::get().ssh_chat_failure_sentence(&ssh.name, self.cfg.remote_command.first().map(String::as_str).unwrap_or(""), &stderr_tail),
            });
            let reason = if let Some(r) = remote_reason { r } else if gone { crate::hooks::get().chat_start_failure_sentence(&self.cfg.label, &AcpError::Spawn("program missing".into())) } else { crate::hooks::get().chat_start_failure_sentence(&self.cfg.label, error) };
            let summary = ExitSummary { kind: ExitKind::StartFailed, code: None, stderr_tail, reason: Some(reason) };
            core.state.on_exit(summary.clone());
            ev.push(SessionEvent::Exited(summary));
            core.conn.take()
        });
        if let Some(conn) = conn {
            conn.kill();
        }
    }

    fn connect_and_open(&self, epoch: u64, resume_id: Option<&str>) -> Result<StartKind, AcpError> {
        let cfg = &self.cfg;
        self.stage("starting program");
        let t0 = Instant::now();
        let spec = match &self.remote {
            Some(ssh) => crate::hooks::get().ssh_chat_spawn(cfg, &*self.host, ssh, &self.remote_folder)?,
            None => {
                if !self.cwd.as_os_str().is_empty() && !self.cwd.exists() {
                    return Err(AcpError::Spawn(format!("{FOLDER_GONE}: {}", self.cwd.display())));
                }
                *self.way.lock() = Some(config::way_mark(cfg, &*self.host));
                config::resolve_spawn(cfg, &*self.host, &self.cwd)?
            }
        };
        let resolve_ms = t0.elapsed().as_millis() as u64;
        let handler = Arc::new(Handler { session: self.me.clone(), epoch });
        let t1 = Instant::now();
        let conn = AcpConnection::spawn(spec, cfg.timeouts.conn_limits(), handler)?;
        let spawn_ms = t1.elapsed().as_millis() as u64;
        // Stored under the lock only while this start is still the live one: a close() in the
        // meantime has already run, so nobody would ever kill this adapter.
        let stored = self.with_core(|core, _| {
            if core.closed || core.state.epoch() != epoch {
                return false;
            }
            core.conn = Some(conn.clone());
            true
        });
        if !stored {
            conn.kill();
            return Err(AcpError::SessionClosed);
        }

        self.stage("connecting");
        let t2 = Instant::now();
        let init = conn.request("initialize", handshake::initialize_params("potato-workspace", crate::app_version::app_version()), cfg.timeouts.request())?;
        let caps = handshake::parse_initialize(&init)?;
        // A borrowed sign-in has no login of its own, only a placeholder key in the environment: the adapter is told to
        // use that method before it opens a session.
        if let Some(method) = &cfg.authenticate_with {
            conn.request("authenticate", json!({ "methodId": method }), cfg.timeouts.request())?;
        }
        self.with_core(|core, _| core.caps = Some(caps.clone()));
        let initialize_ms = t2.elapsed().as_millis() as u64;

        self.stage("opening session");
        let t3 = Instant::now();
        let (session_id, kind, info) = self.open_session(&conn, &caps, resume_id)?;
        let open_ms = t3.elapsed().as_millis() as u64;

        let reapply = self.with_core(|core, ev| {
            if core.closed || core.state.epoch() != epoch {
                return None;
            }
            core.state.on_ready(&session_id, &info, matches!(kind, StartKind::Resumed | StartKind::Loaded));
            core.idle_since = Some(Instant::now());
            // A restored session may report a mode picked earlier, so only a fresh one says what the default is.
            if matches!(kind, StartKind::New) && core.start_mode.is_none() {
                core.start_mode = super::chat::permission_mode::modes_in(core.state.config_options()).map(|m| m.current);
            }
            core.stats.last_start = Some(StartTiming { resolve_ms, spawn_ms, initialize_ms, open_ms, restored: matches!(kind, StartKind::Resumed | StartKind::Loaded), ..StartTiming::default() });
            ev.push(SessionEvent::Started { how: kind, caps: Box::new(caps.clone()) });
            Some((core.desired_config.clone(), core.desired_mode.clone()))
        });
        let Some((desired, desired_mode)) = reapply else {
            // Closed (or replaced) while the handshake ran: the adapter must not outlive that.
            conn.kill();
            return Err(AcpError::SessionClosed);
        };
        let mut restored = self.reapply_config(&conn, &session_id, &desired);
        if let Some(mode) = desired_mode {
            if let Err(e) = conn.request("session/set_mode", json!({ "sessionId": session_id, "modeId": mode }), self.cfg.timeouts.request()) {
                tracing::warn!(session = %self.key, error = %e, "acp: could not restore the session mode after restart");
                restored = false;
            }
        }
        // A read-only chat whose guard could not be put back must not run: the receipt would say read-only while the agent can edit.
        if !restored && self.with_core(|core, _| core.read_only) {
            conn.kill();
            return Err(AcpError::Protocol("the read-only setting of this chat could not be restored, so it was not started".into()));
        }
        Ok(kind)
    }

    /// Settings saved with the conversation, put back at the next start (what `set_config_option` does within one app run).
    pub fn seed_desired_config(&self, saved: &BTreeMap<String, Value>) {
        self.with_core(|core, _| {
            for (k, v) in saved {
                core.desired_config.entry(k.clone()).or_insert_with(|| v.clone());
            }
        });
    }

    /// The tool servers for the session calls. For an agent with a shared server, our own entry carries this
    /// session's marker (`acp::leak`), so what that server leaves behind can be proven ours.
    fn marked_servers(&self) -> Vec<Value> {
        let mut servers = config::session_mcp_servers(&self.cfg);
        // An agent told to start only the servers named here would miss them; the others read them from their own settings.
        if self.remote.is_none() && self.cfg.mcp_config.mode == config::McpMode::SessionMeta {
            servers.extend(crate::hooks::get().chat_shared_tools(&self.cwd));
        }
        if self.cfg.shared_server_images.is_empty() {
            return servers;
        }
        super::leak::mark_own_server(servers, crate::mcp_install::MCP_SERVER_NAME, &self.marker)
    }

    fn session_params(&self, mut base: Value) -> Value {
        if let (Some(meta), Some(map)) = (config::session_meta(&self.cfg), base.as_object_mut()) {
            map.insert("_meta".into(), meta);
        }
        base
    }

    fn open_session(&self, conn: &AcpConnection, caps: &AgentCaps, resume_id: Option<&str>) -> Result<(String, StartKind, SessionInfo), AcpError> {
        let cwd = if self.remote.is_some() { self.remote_folder.clone() } else { self.cwd.to_string_lossy().into_owned() };
        let replay = self.with_core(|core, _| std::mem::take(&mut core.replay_next));
        let mcp_servers = self.marked_servers();
        let new_params = self.session_params(json!({ "cwd": cwd, "mcpServers": mcp_servers }));
        let Some(old_id) = resume_id else {
            let (id, info) = self.session_new(conn, caps, new_params)?;
            return Ok((id, StartKind::New, info));
        };

        let mut reason = "the agent cannot restore a session".to_string();
        let preference = if replay { ResumePreference::PreferLoad } else { self.cfg.resume };
        for method in restore_order(preference, caps) {
            let params = self.session_params(json!({ "sessionId": old_id, "cwd": cwd, "mcpServers": mcp_servers }));
            match self.restore(conn, method, params) {
                Ok(info) => return Ok((old_id.to_string(), if method == Restore::Resume { StartKind::Resumed } else { StartKind::Loaded }, info)),
                // Slow, dead or not yet started: the id is still good, try again later.
                Err(e) if e.is_transient() => return Err(e),
                Err(e) if is_auth_error(&e) => return Err(auth_required(caps, e)),
                Err(e) if !self.looks_like_unknown_session(&e) => return Err(e),
                Err(e) => reason = e.to_string(),
            }
        }
        // Nothing could bring the conversation back: start a fresh one and say so.
        let (new_id, info) = self.session_new(conn, caps, new_params)?;
        let lost = HistoryLost { old_session_id: old_id.to_string(), new_session_id: new_id.clone(), reason };
        self.with_core(|core, ev| {
            core.state.on_history_lost(lost.clone());
            ev.push(SessionEvent::HistoryLost(lost));
        });
        Ok((new_id, StartKind::HistoryLost, info))
    }

    fn looks_like_unknown_session(&self, error: &AcpError) -> bool {
        let patterns = &self.cfg.unknown_session_patterns;
        if patterns.is_empty() {
            return true;
        }
        let text = error.to_string().to_lowercase();
        patterns.iter().any(|p| text.contains(&p.to_lowercase()))
    }

    fn session_new(&self, conn: &AcpConnection, caps: &AgentCaps, params: Value) -> Result<(String, SessionInfo), AcpError> {
        let result = self
            .call_in_order(conn, "session/new", params, self.cfg.timeouts.new_session(), |session, outcome| {
                // In order with the updates that follow: from here on updates have a session to belong to.
                if let Ok(value) = outcome {
                    if let Some(id) = handshake::parse_session_info(value).session_id {
                        session.with_core(|core, _| core.state.adopt_session_id(&id));
                    }
                }
            })
            .map_err(|e| if is_auth_error(&e) { auth_required(caps, e) } else { e })?;
        let info = handshake::parse_session_info(&result);
        let id = info.session_id.clone().ok_or_else(|| AcpError::Protocol("session/new did not return a session id".into()))?;
        Ok((id, info))
    }

    fn restore(&self, conn: &AcpConnection, method: Restore, params: Value) -> Result<SessionInfo, AcpError> {
        let (name, timeout) = match method {
            Restore::Resume => ("session/resume", self.cfg.timeouts.request()),
            Restore::Load => ("session/load", self.cfg.timeouts.load()),
        };
        if method == Restore::Load {
            self.with_core(|core, _| core.loading = true);
        }
        let result = self.call_in_order(conn, name, params, timeout, move |session, _| {
            if method == Restore::Load {
                session.with_core(|core, _| core.loading = false);
            }
        });
        if method == Restore::Load && result.is_err() {
            self.with_core(|core, _| core.loading = false);
        }
        result.map(|value| handshake::parse_session_info(&value))
    }

    /// A request whose answer is applied on the dispatcher thread, in order with the updates around it,
    /// and then handed to this thread.
    fn call_in_order(
        &self,
        conn: &AcpConnection,
        method: &str,
        params: Value,
        timeout: Duration,
        apply: impl FnOnce(&AcpSession, &Result<Value, AcpError>) + Send + 'static,
    ) -> Result<Value, AcpError> {
        let (tx, rx) = mpsc::sync_channel(1);
        let weak = self.me.clone();
        conn.request_with(
            method,
            params,
            Box::new(move |outcome| {
                if let Some(session) = weak.upgrade() {
                    apply(&session, &outcome);
                }
                let _ = tx.send(outcome);
            }),
        )?;
        match rx.recv_timeout(timeout) {
            Ok(outcome) => outcome,
            Err(mpsc::RecvTimeoutError::Timeout) => Err(AcpError::Timeout { method: method.to_string(), secs: timeout.as_secs() }),
            Err(mpsc::RecvTimeoutError::Disconnected) => Err(AcpError::Closed),
        }
    }

    /// After a restart the agent forgets what the person picked (model, mode): put it back.
    fn reapply_config(&self, conn: &AcpConnection, session_id: &str, desired: &BTreeMap<String, Value>) -> bool {
        let mut all = true;
        for (id, value) in desired {
            let current = self.with_core(|core, _| {
                core.state.config_options().iter().find(|o| o.get("id").and_then(Value::as_str) == Some(id)).and_then(|o| o.get("currentValue").cloned())
            });
            if current.as_ref() == Some(value) {
                continue;
            }
            if let (true, Some(model)) = (id == "model", value.as_str()) {
                super::chat::choice::wait_for_provider(self, model);
            }
            let params = json!({ "sessionId": session_id, "configId": id, "value": value });
            match conn.request("session/set_config_option", params, self.cfg.timeouts.request()) {
                Ok(answer) => {
                    let options = handshake::parse_session_info(&answer).config_options;
                    if !options.is_empty() {
                        self.with_core(|core, _| core.state.set_config_options(options));
                    }
                }
                Err(e) => {
                    tracing::warn!(session = %self.key, config = %id, error = %e, "acp: could not restore a setting after restart");
                    all = false;
                }
            }
        }
        all
    }

    // ---- turns -----------------------------------------------------------------------------------------

    /// Starts a turn. The turn's events arrive through the sinks; `TurnEnded` closes it.
    pub fn prompt(&self, content: Vec<Value>) -> Result<u64, AcpError> {
        if content.is_empty() {
            return Err(AcpError::Unsupported("a prompt needs at least one content block".into()));
        }
        {
            let core = self.core.lock();
            if core.closed {
                return Err(AcpError::SessionClosed);
            }
            if core.turn.is_some() {
                return Err(AcpError::Busy);
            }
        }
        // An API key saved, changed or removed while the chat was open: the agent starts again with it, same conversation.
        if self.remote.is_none() && self.way.lock().is_some_and(|m| m != config::way_mark(&self.cfg, &*self.host)) {
            let _ = self.sleep();
        }
        let readiness = self.ensure_running()?;
        if readiness == Readiness::Started(StartKind::HistoryLost) && self.cfg.history_lost == HistoryLostPolicy::Refuse {
            return Err(AcpError::HistoryLost);
        }
        let (conn, params, turn_id, epoch) = self.with_core(|core, ev| {
            if core.turn.is_some() {
                return Err(AcpError::Busy);
            }
            let conn = core.conn.clone().filter(AcpConnection::is_alive).ok_or(AcpError::Closed)?;
            let session_id = core.state.session_id().map(str::to_string).ok_or_else(|| AcpError::Protocol("no session id".into()))?;
            let turn_id = core.state.on_prompt_sent();
            core.app_cancelled = false;
            core.said_no = false;
            core.seen.reset();
            core.turn = Some(Turn { id: turn_id, clock: TurnClock::new(Instant::now()) });
            core.idle_since = None;
            ev.push(SessionEvent::TurnStarted { turn: turn_id });
            Ok((conn, json!({ "sessionId": session_id, "prompt": content }), turn_id, core.state.epoch()))
        })?;
        let weak = self.me.clone();
        let sent = conn.request_with(
            "session/prompt",
            params,
            Box::new(move |outcome| {
                if let Some(session) = weak.upgrade() {
                    session.on_prompt_done(epoch, turn_id, outcome);
                }
            }),
        );
        if let Err(error) = sent {
            self.on_prompt_done(epoch, turn_id, Err(error.clone()));
            return Err(error);
        }
        Ok(turn_id)
    }

    pub fn prompt_text(&self, text: &str) -> Result<u64, AcpError> {
        self.prompt(vec![json!({ "type": "text", "text": text })])
    }

    /// The content blocks of a message with files and pictures, by what the agent takes (`AgentCaps`).
    fn message_blocks(&self, text: &str, attachments: &[ChatAttachment]) -> Vec<Value> {
        let caps = self.caps();
        let (images, embedded) = caps.as_ref().map_or((false, false), |c| (c.image_prompts, c.embedded_context));
        crate::attach::blocks::prompt_blocks(text, attachments, images, embedded)
    }

    /// `prompt_text` with files and pictures.
    pub fn prompt_message(&self, text: &str, attachments: &[ChatAttachment]) -> Result<u64, AcpError> {
        self.prompt(self.message_blocks(text, attachments))
    }

    /// `steer` with files and pictures.
    pub fn steer_message(&self, text: &str, attachments: &[ChatAttachment]) -> Result<SteerOutcome, AcpError> {
        self.steer(self.message_blocks(text, attachments))
    }

    fn on_prompt_done(&self, epoch: u64, turn_id: u64, outcome: Result<Value, AcpError>) {
        self.with_core(|core, ev| {
            if core.state.epoch() != epoch || core.turn.as_ref().map(|t| t.id) != Some(turn_id) {
                core.stats.stale_events += 1;
                return;
            }
            core.turn = None;
            let outcome = match outcome {
                Ok(value) => match value.get("stopReason").and_then(Value::as_str) {
                    Some(word) => match StopReason::parse(word) {
                        Some(reason) => TurnOutcome::Stop(reason),
                        None => TurnOutcome::Failed { message: format!("the agent ended the turn with a stop reason this app does not know: {word}"), code: None },
                    },
                    None => TurnOutcome::Failed { message: "the agent ended the turn without a stop reason".into(), code: None },
                },
                Err(AcpError::Rpc { code, message, .. }) => TurnOutcome::Failed { message, code: Some(code) },
                Err(AcpError::Closed) => TurnOutcome::Failed { message: ADAPTER_GONE.into(), code: None },
                Err(other) => TurnOutcome::Failed { message: other.to_string(), code: None },
            };
            // The person said no and the agent ended its turn over it: their doing, in plain words.
            let said_no = core.said_no && !core.state.cancel_was_requested() && matches!(outcome, TurnOutcome::Stop(StopReason::Cancelled));
            // `cancelled` is what an agent answers to our stop request. If we never sent one, the agent stopped on its own
            // (a crashed tool, a closed window of its own): the person must not read that as a finished answer.
            let outcome = match outcome {
                TurnOutcome::Stop(StopReason::Cancelled) if !core.state.cancel_was_requested() && !core.app_cancelled && !said_no => TurnOutcome::Failed {
                    message: "The agent stopped before it finished, and nobody asked it to. Send your message again.".into(),
                    code: None,
                },
                other => other,
            };
            let mut summary = core.state.on_turn_end(outcome);
            summary.said_no = said_no;
            // Questions still open belong to a turn that is over: nobody is waiting for the answer.
            let leftover: Vec<u64> = core.parked.keys().copied().collect();
            core.parked.clear();
            for ask_id in leftover {
                core.state.on_permission_resolved(ask_id);
                ev.push(SessionEvent::PermissionResolved { ask_id, how: Resolution::AgentGone, reason: PromptEndReason::TurnEnded });
            }
            core.idle_since = Some(Instant::now());
            ev.push(SessionEvent::TurnEnded(summary));
        });
    }

    /// Asks the agent to stop the turn. Goes out on the priority path, and answers every open permission
    /// question with "cancelled". Returns false when no turn is running.
    pub fn cancel(&self) -> Result<bool, AcpError> {
        let plan = self.with_core(|core, ev| {
            core.turn.as_ref()?;
            let conn = core.conn.clone()?;
            let session_id = core.state.session_id()?.to_string();
            let now = Instant::now();
            if let Some(turn) = core.turn.as_mut() {
                turn.clock.stop_asked_at.get_or_insert(now);
                turn.clock.paused = false;
            }
            core.said_no = false;
            core.state.on_cancel_requested();
            let open: Vec<(u64, Value)> = core.parked.iter().map(|(id, p)| (*id, p.rpc_id.clone())).collect();
            core.parked.clear();
            for (ask_id, _) in &open {
                core.state.on_permission_resolved(*ask_id);
                ev.push(SessionEvent::PermissionResolved { ask_id: *ask_id, how: Resolution::Cancelled, reason: PromptEndReason::Cancelled });
            }
            Some((conn, session_id, open, core.turn.as_ref().map(|t| t.id)?, core.state.epoch()))
        });
        let Some((conn, session_id, open, turn_id, epoch)) = plan else { return Ok(false) };
        conn.notify_priority("session/cancel", json!({ "sessionId": session_id }))?;
        for (_, rpc_id) in open {
            conn.respond(&rpc_id, cancelled_outcome())?;
        }
        self.repeat_cancel(conn, session_id, turn_id, epoch);
        Ok(true)
    }

    /// A cancel is a notification: nothing says it arrived or that the agent had the turn registered yet.
    /// The first one can overtake its own prompt (it travels on the priority lane) or reach the adapter
    /// a moment before the adapter has set the turn up, and is then lost. So it is sent again every
    /// quarter of a second until the turn ends; a duplicate is harmless. The turn id is checked under the
    /// session lock together with the write to the queue, so a repeat can never land in the next turn.
    fn repeat_cancel(&self, conn: AcpConnection, session_id: String, turn_id: u64, epoch: u64) {
        let weak = self.me.clone();
        let spawned = thread::Builder::new().name("acp-cancel".into()).spawn(move || {
            for _ in 0..CANCEL_REPEATS {
                thread::sleep(CANCEL_REPEAT_EVERY);
                let Some(session) = weak.upgrade() else { return };
                let core = session.core.lock();
                let still = core.state.epoch() == epoch && core.turn.as_ref().map(|t| t.id) == Some(turn_id);
                if !still || !conn.is_alive() {
                    return;
                }
                if conn.notify_priority("session/cancel", json!({ "sessionId": session_id })).is_err() {
                    return;
                }
            }
        });
        if let Err(e) = spawned {
            tracing::warn!(session = %self.key, error = %e, "acp: could not start the cancel repeater");
        }
    }

    /// "Keep waiting": the person looked at the quiet agent and chose to wait. The quiet window starts again.
    /// False when no turn is running.
    pub fn keep_waiting(&self) -> bool {
        self.with_core(|core, _| {
            let Some(turn) = core.turn.as_mut() else { return false };
            turn.clock.keep_waiting(Instant::now());
            core.state.set_quiet(None);
            true
        })
    }

    /// Answers an open question with one of the options the agent offered.
    pub fn answer_permission(&self, ask_id: u64, option_id: &str, by: AnswerSource) -> Result<(), AcpError> {
        let (conn, rpc_id) = self.with_core(|core, ev| {
            let parked = core.parked.get(&ask_id).ok_or(AcpError::NoSuchAsk)?;
            if !parked.options.iter().any(|o| o == option_id) {
                return Err(AcpError::BadOption(option_id.to_string()));
            }
            let conn = core.conn.clone().filter(AcpConnection::is_alive).ok_or(AcpError::Closed)?;
            let parked = core.parked.remove(&ask_id).ok_or(AcpError::NoSuchAsk)?;
            core.state.on_permission_resolved(ask_id);
            if core.parked.is_empty() {
                if let Some(turn) = core.turn.as_mut() {
                    turn.clock.resume(Instant::now());
                }
            }
            let reason = match by {
                AnswerSource::Agent => PromptEndReason::AnsweredByAgent,
                AnswerSource::Person => PromptEndReason::AnsweredByPerson,
            };
            ev.push(SessionEvent::PermissionResolved { ask_id, how: Resolution::Selected(option_id.to_string()), reason });
            Ok((conn, parked.rpc_id))
        })?;
        conn.respond(&rpc_id, selected_outcome(option_id))
    }

    /// Whether the person's own latest answer was a no. Call it before the answer goes to the agent.
    pub fn person_answered(&self, said_no: bool) {
        self.core.lock().said_no = said_no;
    }

    /// Answers one open question "cancelled" without ending the turn: the agent is told no for this one thing. Used
    /// when a question cannot be shown to the person, so the agent never hangs on it.
    pub fn cancel_permission(&self, ask_id: u64) -> Result<(), AcpError> {
        let (conn, rpc_id) = self.with_core(|core, ev| {
            let conn = core.conn.clone().filter(AcpConnection::is_alive).ok_or(AcpError::Closed)?;
            let parked = core.parked.remove(&ask_id).ok_or(AcpError::NoSuchAsk)?;
            core.state.on_permission_resolved(ask_id);
            core.app_cancelled = true;
            if core.parked.is_empty() {
                if let Some(turn) = core.turn.as_mut() {
                    turn.clock.resume(Instant::now());
                }
            }
            ev.push(SessionEvent::PermissionResolved { ask_id, how: Resolution::Cancelled, reason: PromptEndReason::Cancelled });
            Ok::<_, AcpError>((conn, parked.rpc_id))
        })?;
        conn.respond(&rpc_id, cancelled_outcome())
    }

    /// Sends text into the turn that runs, when the agent takes that (`AgentCaps::steering`, the adapters' own
    /// `_session/steering`). The answer tells whether the turn took it; with no turn running the answer is
    /// `PromptRequired` and nothing was sent. An agent that does not take it gets `Unsupported`: the caller
    /// queues the text instead.
    pub fn steer(&self, content: Vec<Value>) -> Result<SteerOutcome, AcpError> {
        if content.is_empty() {
            return Err(AcpError::Unsupported("a message needs at least one content block".into()));
        }
        let planned = self.with_core(|core, _| {
            if core.closed {
                return Err(AcpError::SessionClosed);
            }
            if core.turn.is_none() {
                return Ok(None);
            }
            if !core.caps.as_ref().is_some_and(|caps| caps.steering) {
                return Err(AcpError::Unsupported("the agent does not take text while it works".into()));
            }
            let conn = core.conn.clone().filter(AcpConnection::is_alive).ok_or(AcpError::Closed)?;
            let session_id = core.state.session_id().ok_or_else(|| AcpError::Protocol("no session id".into()))?.to_string();
            Ok(Some((conn, session_id)))
        })?;
        let Some((conn, session_id)) = planned else { return Ok(SteerOutcome::PromptRequired) };
        let answer = conn.request(
            "_session/steering",
            json!({ "sessionId": session_id, "prompt": content, "_meta": { "steering": { "idleBehavior": "promptRequired" } } }),
            Duration::from_secs(10),
        )?;
        match answer.get("outcome").and_then(Value::as_str) {
            Some("injected") => Ok(SteerOutcome::Injected),
            Some("promptRequired") => Ok(SteerOutcome::PromptRequired),
            other => Err(AcpError::Protocol(format!("unexpected steering answer: {other:?}"))),
        }
    }

    /// The next start brings the conversation back with `session/load`, which replays it (including turns
    /// somebody else added to the agent's own session file meanwhile), instead of the cheaper
    /// `session/resume`. Used after a hand-over and after an app restart, when the viewer has no history.
    pub fn replay_on_next_start(&self) {
        self.with_core(|core, _| core.replay_next = true);
    }

    /// The person has seen the "history lost" notice.
    pub fn acknowledge_history_lost(&self) {
        self.with_core(|core, _| core.state.clear_history_lost());
    }

    // ---- settings --------------------------------------------------------------------------------------

    /// Changes a setting the agent exposes (model, mode, effort) with `session/set_config_option`. Never
    /// typed into the chat as a command. Refused while a turn runs.
    pub fn set_config_option(&self, config_id: &str, value: Value) -> Result<(), AcpError> {
        self.ensure_running()?;
        let (conn, session_id, source) = self.with_core(|core, _| {
            if core.turn.is_some() {
                return Err(AcpError::Busy);
            }
            let conn = core.conn.clone().filter(AcpConnection::is_alive).ok_or(AcpError::Closed)?;
            let session_id = core.state.session_id().ok_or_else(|| AcpError::Protocol("no session id".into()))?.to_string();
            let source = core
                .state
                .config_options()
                .iter()
                .find(|o| o.get("id").and_then(Value::as_str) == Some(config_id))
                .and_then(|o| handshake::synthesized_source(o).map(str::to_string));
            Ok((conn, session_id, source))
        })?;
        if let Some(source) = source {
            return self.set_republished(&conn, &session_id, config_id, &source, value);
        }
        let answer = conn.request("session/set_config_option", json!({ "sessionId": session_id, "configId": config_id, "value": value }), self.cfg.timeouts.request())?;
        let options = handshake::parse_session_info(&answer).config_options;
        self.with_core(|core, _| {
            core.desired_config.insert(config_id.to_string(), value);
            if !options.is_empty() {
                core.state.set_config_options(options);
            }
        });
        Ok(())
    }

    /// An option this app built from the agent's `models` / `modes` (`handshake::synthesized_source`): the agent knows it
    /// as `session/set_model` / `session/set_mode`, not as a config option. The shown option follows the pick.
    fn set_republished(&self, conn: &AcpConnection, session_id: &str, config_id: &str, source: &str, value: Value) -> Result<(), AcpError> {
        let picked = value.as_str().ok_or_else(|| AcpError::Unsupported("the value of this setting must be text".into()))?.to_string();
        let (method, key) = if source == handshake::SYNTH_MODES { ("session/set_mode", "modeId") } else { ("session/set_model", "modelId") };
        conn.request(method, json!({ "sessionId": session_id, key: picked }), self.cfg.timeouts.request())?;
        self.with_core(|core, _| {
            let mut options = core.state.config_options().to_vec();
            if let Some(option) = options.iter_mut().find(|o| o.get("id").and_then(Value::as_str) == Some(config_id)) {
                option["currentValue"] = json!(picked);
            }
            core.state.set_config_options(options);
            if source == handshake::SYNTH_MODES {
                core.desired_mode = Some(picked);
            }
        });
        Ok(())
    }

    /// Makes this chat read-only (or not): from now on each permission question whose tool is not a read, search, fetch or
    /// think is answered "reject" here, and file writes and commands are never served (this client offers neither).
    /// This is the app's half of the guard; the agent's own read-only mode is picked with [`AcpSession::set_session_mode`].
    pub fn set_read_only(&self, on: bool) {
        self.with_core(|core, _| core.read_only = on);
    }

    /// Answers every read, search, fetch or think permission question "allow once" from now on, and nothing else. An
    /// edit, a command or a question that names no kind still parks as a question for the person.
    pub fn set_auto_approve_reads(&self, on: bool) {
        self.with_core(|core, _| core.auto_approve_reads = on);
    }

    pub fn auto_approve_reads(&self) -> bool {
        self.with_core(|core, _| core.auto_approve_reads)
    }

    /// What was answered by `auto_approve_reads`, oldest first.
    pub fn auto_approved(&self) -> Vec<AutoApproved> {
        self.with_core(|core, _| core.auto_approved.clone())
    }

    /// The folder the agent works in.
    pub fn cwd(&self) -> &std::path::Path {
        &self.cwd
    }

    pub fn start_mode(&self) -> Option<String> {
        self.with_core(|core, _| core.start_mode.clone())
    }

    pub fn is_read_only(&self) -> bool {
        self.with_core(|core, _| core.read_only)
    }

    /// Picks a session mode with `session/set_mode` (the agent lists them in `modes.availableModes`). Refused while a turn
    /// runs. The pick is put back after a restart.
    pub fn set_session_mode(&self, mode_id: &str) -> Result<(), AcpError> {
        self.ensure_running()?;
        let (conn, session_id) = self.with_core(|core, _| {
            if core.turn.is_some() {
                return Err(AcpError::Busy);
            }
            let conn = core.conn.clone().filter(AcpConnection::is_alive).ok_or(AcpError::Closed)?;
            let session_id = core.state.session_id().ok_or_else(|| AcpError::Protocol("no session id".into()))?.to_string();
            Ok((conn, session_id))
        })?;
        conn.request("session/set_mode", json!({ "sessionId": session_id, "modeId": mode_id }), self.cfg.timeouts.request())?;
        self.with_core(|core, _| core.desired_mode = Some(mode_id.to_string()));
        Ok(())
    }

    // ---- stopping --------------------------------------------------------------------------------------

    /// Stops the adapter to free its memory. The conversation stays and comes back on the next prompt.
    /// Refused while a turn runs or a question is open.
    pub fn sleep(&self) -> Result<bool, AcpError> {
        let conn = self.with_core(|core, ev| {
            if core.turn.is_some() || !core.parked.is_empty() || core.starting {
                return Err(AcpError::Busy);
            }
            let Some(conn) = core.conn.take() else { return Ok(None) };
            core.state.on_dormant();
            core.idle_since = None;
            ev.push(SessionEvent::Slept);
            Ok(Some(conn))
        })?;
        match conn {
            Some(conn) => {
                conn.kill();
                Ok(true)
            }
            None => Ok(false),
        }
    }

    /// Stops the adapter (like [`AcpSession::sleep`]) and refuses to start one again until
    /// [`AcpSession::release_hold`]: another writer (the terminal) has the conversation. Refused with
    /// `Busy` while a turn runs, a question is open, or a start is under way. Returns once the adapter's
    /// processes are gone (a short wait), so the next writer does not meet its file locks.
    pub fn hold(&self, why: &str) -> Result<(), AcpError> {
        let conn = self.with_core(|core, ev| {
            if core.closed {
                return Err(AcpError::SessionClosed);
            }
            if core.turn.is_some() || !core.parked.is_empty() || core.starting {
                return Err(AcpError::Busy);
            }
            core.held = Some(why.to_string());
            let Some(conn) = core.conn.take() else { return Ok(None) };
            core.state.on_dormant();
            core.idle_since = None;
            ev.push(SessionEvent::Slept);
            Ok(Some(conn))
        })?;
        if let Some(conn) = conn {
            let pid = conn.pid();
            conn.kill();
            let deadline = Instant::now() + Duration::from_secs(3);
            while pid != 0 && crate::proc_util::pid_alive(pid) && Instant::now() < deadline {
                thread::sleep(Duration::from_millis(25));
            }
        }
        Ok(())
    }

    /// Lets the adapter start again (the other writer is gone).
    pub fn release_hold(&self) {
        self.with_core(|core, _| core.held = None);
    }

    /// Why the conversation may not start an adapter, if it may not.
    pub fn held_by(&self) -> Option<String> {
        self.core.lock().held.clone()
    }

    /// Ends the session for good: the adapter and everything under it are killed.
    pub fn close(&self) {
        let closing = self.with_core(|core, _| (core.state.session_id().map(str::to_string), core.caps.as_ref().map_or(false, |c| c.close)));
        let conn = self.with_core(|core, ev| {
            core.closed = true;
            // Moves the epoch on so a start that is still in flight (its handler, its handshake)
            // sees it is stale and tears its own adapter down instead of storing it.
            core.state.begin_epoch(true);
            if let Some(turn) = core.turn.take() {
                let _ = turn;
                let summary = core.state.on_turn_end(TurnOutcome::Failed { message: SESSION_CLOSED.into(), code: None });
                ev.push(SessionEvent::TurnEnded(summary));
            }
            for ask_id in std::mem::take(&mut core.parked).into_keys() {
                core.state.on_permission_resolved(ask_id);
                ev.push(SessionEvent::PermissionResolved { ask_id, how: Resolution::AgentGone, reason: PromptEndReason::SessionEnded });
            }
            let summary = ExitSummary { kind: ExitKind::Closed, code: None, stderr_tail: Vec::new(), reason: None };
            core.state.on_exit(summary.clone());
            ev.push(SessionEvent::Exited(summary));
            core.conn.take()
        });
        if let Some(conn) = conn {
            self.end_adapter_and_tool_servers(conn, closing.0, closing.1);
        }
    }

    /// An agent with a shared server keeps this session's tool servers alive after `session/close`: ask it to close
    /// (when it can), end the adapter, then end the tool servers that carry this session's marker (by pid, proven by
    /// the marker and the parent chain: `acp::leak`). Other agents: just end the adapter.
    fn end_adapter_and_tool_servers(&self, conn: AcpConnection, session_id: Option<String>, can_close: bool) {
        let images = &self.cfg.shared_server_images;
        if images.is_empty() {
            conn.kill();
            return;
        }
        if let (Some(id), true) = (session_id, can_close) {
            let _ = conn.request("session/close", json!({ "sessionId": id }), Duration::from_millis(1500));
        }
        conn.kill();
        let (marker, images) = (self.marker.clone(), images.clone());
        if crate::hooks::get().chat_app_is_shutting_down() {
            // The process ends right after: no time for a thread.
            super::leak::sweep_session(&marker, &images);
        } else {
            thread::spawn(move || {
                super::leak::sweep_session(&marker, &images);
            });
        }
    }

    // ---- supervision -----------------------------------------------------------------------------------

    /// Looks at the clocks. Called by the supervisor about every few seconds; `now` is a parameter so a
    /// test can move time without waiting.
    pub fn tick(&self, now: Instant) -> TickAction {
        enum Plan {
            Nothing,
            AskStop(AcpConnection, String, u64, u64),
            QuietAsked,
            Kill(AcpConnection),
            Sleep,
        }
        let plan = self.with_core(|core, ev| {
            if core.closed || core.starting {
                return Plan::Nothing;
            }
            let timeouts = &self.cfg.timeouts;
            if let Some(turn) = core.turn.as_mut() {
                turn.clock.paused = !core.parked.is_empty();
                if turn.clock.paused {
                    turn.clock.quiet_asked = false;
                }
                if !turn.clock.quiet_asked {
                    // Something was heard (or a question opened) since the person was asked: the question is over.
                    core.state.set_quiet(None);
                }
                let Some(conn) = core.conn.clone().filter(AcpConnection::is_alive) else { return Plan::Nothing };
                return match timers::verdict(&turn.clock, timeouts, now) {
                    Verdict::Healthy | Verdict::Paused | Verdict::Stopping => Plan::Nothing,
                    Verdict::Quiet => {
                        // Silence is the person's call: Stop, or Keep waiting. The progress window below still ends a
                        // turn that never does real work.
                        if turn.clock.quiet_asked {
                            return Plan::Nothing;
                        }
                        turn.clock.quiet_asked = true;
                        core.state.set_quiet(Some(timeouts.inactivity_secs));
                        Plan::QuietAsked
                    }
                    Verdict::Stalled => {
                        turn.clock.stop_asked_at = Some(now);
                        let Some(session_id) = core.state.session_id().map(str::to_string) else { return Plan::Nothing };
                        core.state.on_cancel_requested();
                        Plan::AskStop(conn, session_id, turn.id, core.state.epoch())
                    }
                    Verdict::GraceOver => {
                        core.turn = None;
                        let summary = core.state.on_turn_end(TurnOutcome::Hung);
                        ev.push(SessionEvent::TurnEnded(summary));
                        for ask_id in std::mem::take(&mut core.parked).into_keys() {
                            core.state.on_permission_resolved(ask_id);
                            ev.push(SessionEvent::PermissionResolved { ask_id, how: Resolution::AgentGone, reason: PromptEndReason::SessionEnded });
                        }
                        let exit = ExitSummary {
                            kind: ExitKind::Hung,
                            code: None,
                            stderr_tail: conn.stderr_tail(20),
                            reason: Some("the agent did not stop when asked".into()),
                        };
                        core.state.on_exit(exit.clone());
                        ev.push(SessionEvent::Exited(exit));
                        core.conn = None;
                        Plan::Kill(conn)
                    }
                };
            }
            let idle = core.state.phase() == Phase::Idle && core.parked.is_empty();
            match (idle, core.idle_since) {
                (true, Some(since)) if core.conn.is_some() && timers::idle_expired(since, timeouts, now) => Plan::Sleep,
                _ => Plan::Nothing,
            }
        });
        match plan {
            Plan::Nothing => TickAction::Nothing,
            Plan::QuietAsked => TickAction::QuietAsked,
            Plan::AskStop(conn, session_id, turn_id, epoch) => {
                let _ = conn.notify_priority("session/cancel", json!({ "sessionId": session_id }));
                self.repeat_cancel(conn, session_id, turn_id, epoch);
                TickAction::StopAsked
            }
            Plan::Kill(conn) => {
                conn.kill();
                TickAction::Killed
            }
            Plan::Sleep => match self.sleep() {
                Ok(true) => TickAction::Slept,
                _ => TickAction::Nothing,
            },
        }
    }

    // ---- what the adapter says ---------------------------------------------------------------------------

    fn on_conn_event(&self, epoch: u64, event: ConnEvent) {
        match event {
            ConnEvent::Notification { method, params } if method == "session/update" => self.on_session_update(epoch, params),
            ConnEvent::Notification { method, params } => {
                self.with_core(|core, ev| {
                    if core.state.epoch() != epoch {
                        core.stats.stale_events += 1;
                        return;
                    }
                    if let Some(turn) = core.turn.as_mut() {
                        turn.clock.frame(Instant::now(), false);
                    }
                    ev.push(SessionEvent::Extension { method, params });
                });
            }
            ConnEvent::AgentRequest { id, method, params } if method == "session/request_permission" => self.on_permission_request(epoch, id, params),
            ConnEvent::AgentRequest { id, method, .. } => self.reject_request(epoch, &id, &method),
            ConnEvent::Exited(info) => self.on_exited(epoch, info),
        }
    }

    fn on_session_update(&self, epoch: u64, params: Value) {
        let parsed = serde_json::from_value::<SessionNotification>(params.clone());
        let seen = self.with_core(|core, ev| {
            let mut seen = Vec::new();
            if core.state.epoch() != epoch {
                core.stats.stale_events += 1;
                return seen;
            }
            let now = Instant::now();
            let replay = core.loading;
            match parsed {
                Ok(note) => {
                    // One session per adapter process. Until `session/new` has answered there is no id to compare.
                    if core.state.session_id().is_some_and(|mine| mine != note.session_id) {
                        core.stats.foreign_updates += 1;
                        return seen;
                    }
                    let effect = core.state.on_update(&note.update, replay);
                    if !replay && core.turn.is_some() {
                        seen = core.seen.on_update(&note.update);
                    }
                    if !replay {
                        if let Some(turn) = core.turn.as_mut() {
                            turn.clock.frame(now, effect.progress);
                        }
                    }
                    ev.push(SessionEvent::Update { update: Box::new(note.update), replay });
                }
                Err(_) => {
                    core.stats.unparsed_updates += 1;
                    let kind = params.pointer("/update/sessionUpdate").and_then(Value::as_str).unwrap_or("?").to_string();
                    if !replay {
                        if let Some(turn) = core.turn.as_mut() {
                            // A kind we do not know counts as work: better to wait than to stop a turn over it.
                            turn.clock.frame(now, true);
                        }
                    }
                    ev.push(SessionEvent::UpdateUnparsed { kind, raw: params, replay });
                }
            }
            seen
        });
        // After the session lock is released: a store write must not hold up the chat.
        for fact in seen {
            let _ = crate::agent_caps::record_seen(&self.cfg.id, fact);
        }
    }

    fn on_permission_request(&self, epoch: u64, rpc_id: Value, params: Value) {
        enum Decision {
            Parked,
            Refuse(Option<AcpConnection>),
            /// Read-only chat: answered "reject" here, with the option the agent offered for it (if any).
            Reject(Option<AcpConnection>, Option<String>),
            /// `auto_approve: "reads"`: a read-type tool, answered "allow once".
            Allow(Option<AcpConnection>, String),
            Ignore,
        }
        let parsed = serde_json::from_value::<RequestPermissionRequest>(params);
        let decision = self.with_core(|core, ev| {
            if core.state.epoch() != epoch {
                core.stats.stale_events += 1;
                return Decision::Ignore;
            }
            let conn = core.conn.clone();
            let Ok(request) = parsed else {
                core.stats.refused_questions += 1;
                core.app_cancelled = true;
                ev.push(SessionEvent::PermissionRefused { reason: "the request could not be read".into() });
                return Decision::Refuse(conn);
            };
            let foreign = core.state.session_id().is_some_and(|mine| mine != request.session_id);
            if foreign || core.parked.len() >= MAX_PARKED {
                core.stats.refused_questions += 1;
                core.app_cancelled = true;
                let reason = if foreign {
                    "it named another session"
                } else {
                    "too many prompts were already open"
                };
                ev.push(SessionEvent::PermissionRefused { reason: reason.into() });
                return Decision::Refuse(conn);
            }
            if core.read_only && !read_only_allows(request.tool_call.kind.as_deref()) {
                core.stats.refused_questions += 1;
                if let Some(turn) = core.turn.as_mut() {
                    turn.clock.frame(Instant::now(), false);
                }
                let kind = request.tool_call.kind.as_deref().unwrap_or("other");
                ev.push(SessionEvent::PermissionRefused { reason: format!("this chat is read-only, so a request to use a tool of kind \"{kind}\" was rejected") });
                let option = request.options.iter().find(|o| o.kind == "reject_once").or_else(|| request.options.iter().find(|o| o.kind == "reject_always")).map(|o| o.option_id.clone());
                // No reject option: the agent is answered "cancelled", and that is the app's doing.
                core.app_cancelled |= option.is_none();
                return Decision::Reject(conn, option);
            }
            if core.auto_approve_reads && read_only_allows(request.tool_call.kind.as_deref()) {
                if let Some(option) = super::auto_approve::read_option(&request) {
                    if let Some(turn) = core.turn.as_mut() {
                        turn.clock.frame(Instant::now(), false);
                    }
                    let what: String = request.tool_call.title.clone().unwrap_or_default().chars().take(120).collect();
                    if core.auto_approved.len() >= MAX_AUTO_APPROVED {
                        core.auto_approved.remove(0);
                    }
                    core.auto_approved.push(AutoApproved { kind: request.tool_call.kind.clone().unwrap_or_default(), what });
                    return Decision::Allow(conn, option);
                }
            }
            core.seen.asked(&request.tool_call.tool_call_id);
            let ask_id = core.state.on_permission_request(&request, now_ms());
            core.parked.insert(ask_id, Parked { rpc_id: rpc_id.clone(), options: request.options.iter().map(|o| o.option_id.clone()).collect() });
            if let Some(turn) = core.turn.as_mut() {
                turn.clock.paused = true;
            }
            if let Some(wait) = core.state.pending_wait(ask_id) {
                ev.push(SessionEvent::PermissionRequested(wait));
            }
            Decision::Parked
        });
        // A question that cannot be shown is answered "cancelled": the agent never proceeds on a guess.
        match decision {
            Decision::Refuse(Some(conn)) => {
                let _ = conn.respond(&rpc_id, cancelled_outcome());
            }
            Decision::Reject(Some(conn), option) => {
                let _ = conn.respond(&rpc_id, option.as_deref().map(selected_outcome).unwrap_or_else(cancelled_outcome));
            }
            Decision::Allow(Some(conn), option) => {
                super::auto_approve::respond(&conn, &rpc_id, &option);
            }
            _ => {}
        }
    }

    fn reject_request(&self, epoch: u64, id: &Value, method: &str) {
        let (conn, read_only) = self.with_core(|core, _| {
            if core.state.epoch() != epoch {
                return (None, false);
            }
            core.stats.unsupported_requests += 1;
            if let Some(turn) = core.turn.as_mut() {
                turn.clock.frame(Instant::now(), false);
            }
            (core.conn.clone(), core.read_only)
        });
        if let Some(conn) = conn {
            // We offered no file access and no terminal (writes least of all): say so instead of leaving the agent waiting.
            let why = if read_only { format!("this chat is read-only and this client does not support {method}") } else { format!("this client does not support {method}") };
            let _ = conn.respond_error(id, RPC_METHOD_NOT_FOUND, &why);
        }
    }

    fn on_exited(&self, epoch: u64, info: ExitInfo) {
        let retry = self.with_core(|core, ev| {
            if core.state.epoch() != epoch || matches!(core.state.phase(), Phase::Dormant | Phase::Exited) {
                return false;
            }
            core.conn = None;
            if let Some(turn) = core.turn.take() {
                let _ = turn;
                let summary = core.state.on_turn_end(TurnOutcome::Failed { message: ADAPTER_GONE.into(), code: None });
                ev.push(SessionEvent::TurnEnded(summary));
            }
            for ask_id in std::mem::take(&mut core.parked).into_keys() {
                core.state.on_permission_resolved(ask_id);
                ev.push(SessionEvent::PermissionResolved { ask_id, how: Resolution::AgentGone, reason: PromptEndReason::SessionEnded });
            }
            let kind = match info.cause {
                ExitCause::WriteStalled => ExitKind::WriteStalled,
                ExitCause::Killed => ExitKind::Closed,
                ExitCause::Exited | ExitCause::StdoutClosed => ExitKind::Crashed,
            };
            let summary = ExitSummary { kind, code: info.code, stderr_tail: info.stderr_tail, reason: None };
            core.state.on_exit(summary.clone());
            ev.push(SessionEvent::Exited(summary));
            // A crash the person did not ask for (not a close, not a hold) is retried once, keeping the conversation.
            let now = Instant::now();
            let retry = kind == ExitKind::Crashed && !core.closed && core.held.is_none() && auto_restart_allowed(core.auto_restart_at, now);
            if retry {
                core.auto_restart_at = Some(now);
            }
            retry
        });
        if retry {
            if let Some(me) = self.me.upgrade() {
                let _ = thread::Builder::new().name("acp-auto-restart".into()).spawn(move || {
                    thread::sleep(AUTO_RESTART_BACKOFF);
                    me.start_after_crash(epoch);
                });
            }
        }
    }

    /// The automatic start after the crash of `epoch`'s agent: only when nothing else started the agent meanwhile, even one
    /// that has crashed again since. The start's own errors are reported as any other start's.
    fn start_after_crash(&self, epoch: u64) {
        let go = self.with_core(|core, ev| {
            // A moved epoch means a message already started another agent. `starting` covers a start that has not moved it yet.
            if core.closed || core.held.is_some() || core.starting || core.state.epoch() != epoch {
                return false;
            }
            ev.push(SessionEvent::AutoRestarted);
            true
        });
        if go {
            let _ = self.ensure_running();
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Restore {
    Resume,
    Load,
}

fn restore_order(preference: ResumePreference, caps: &AgentCaps) -> Vec<Restore> {
    let mut order = Vec::new();
    let resume = caps.resume.then_some(Restore::Resume);
    let load = caps.load_session.then_some(Restore::Load);
    match preference {
        ResumePreference::PreferResume => order.extend(resume.into_iter().chain(load)),
        ResumePreference::PreferLoad => order.extend(load.into_iter().chain(resume)),
    }
    order
}

/// The tool kinds a read-only chat may use. Anything else (edit, delete, move, execute, switch_mode, other, or a request
/// that names no kind) is rejected.
fn read_only_allows(kind: Option<&str>) -> bool {
    matches!(kind, Some("read" | "search" | "fetch" | "think"))
}

fn is_auth_error(error: &AcpError) -> bool {
    match error {
        AcpError::Rpc { code, message, .. } => *code == RPC_AUTH_REQUIRED && message.to_lowercase().contains("auth"),
        _ => false,
    }
}

fn auth_required(caps: &AgentCaps, _cause: AcpError) -> AcpError {
    AcpError::AuthRequired { methods: caps.auth_methods.iter().map(|m| m.id.clone()).collect() }
}

#[cfg(test)]
pub(super) fn restore_order_for_tests(preference: ResumePreference, caps: &AgentCaps) -> Vec<&'static str> {
    restore_order(preference, caps).into_iter().map(|r| if r == Restore::Resume { "resume" } else { "load" }).collect()
}

#[cfg(test)]
mod auto_restart_tests {
    use super::*;

    #[test]
    fn a_crash_is_retried_once_and_a_second_one_inside_the_window_is_shown() {
        let first = Instant::now();
        // No earlier automatic start: the first crash is retried.
        assert!(auto_restart_allowed(None, first));
        // The retry crashes again 59 s later: it is not retried, the error is shown.
        assert!(!auto_restart_allowed(Some(first), first + Duration::from_secs(59)));
        // Exactly at the window's end a new crash is a fresh first crash.
        assert!(auto_restart_allowed(Some(first), first + AUTO_RESTART_WINDOW));
    }
}

#[cfg(test)]
mod close_race_tests {
    use super::*;
    use crate::acp::config::HostEnv;
    use crate::acp::state::ExitKind;
    use std::path::PathBuf;

    struct Host {
        root: PathBuf,
    }

    impl HostEnv for Host {
        fn var(&self, name: &str) -> Option<std::ffi::OsString> {
            std::env::var_os(name)
        }
        fn which(&self, _: &str) -> Option<PathBuf> {
            None
        }
        fn adapters_dir(&self) -> PathBuf {
            self.root.join("adapters")
        }
        fn homes_dir(&self) -> PathBuf {
            self.root.join("homes")
        }
    }

    fn session_for(opts: &str, key: &str) -> (Arc<AcpSession>, PathBuf) {
        session_with_id(opts, key, "fake")
    }

    fn session_with_id(opts: &str, key: &str, id: &str) -> (Arc<AcpSession>, PathBuf) {
        let dir = std::env::temp_dir().join(format!("pm-acp-close-race-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut cfg = crate::acp::fake_agent::agent_config(opts, &dir.join("store"));
        cfg.id = id.into();
        let host: Arc<dyn HostEnv> = Arc::new(Host { root: dir.clone() });
        let session = AcpSession::new(Arc::new(cfg), host, SessionParams { key: key.into(), cwd: dir.clone(), resume_session_id: None });
        (session, dir)
    }

    /// A close() that lands while the adapter is still being started must leave no adapter behind
    /// and must not turn the session's Closed exit into a start failure.
    #[test]
    fn closing_during_a_start_leaves_no_adapter_and_keeps_the_closed_exit() {
        // The agent answers `initialize`, then goes deaf for 4 s: the start is parked in session/new.
        let (session, dir) = session_for("deaf_ms=4000", "t-close-during-start");
        let starter = {
            let session = session.clone();
            thread::spawn(move || session.ensure_running())
        };
        let deadline = Instant::now() + Duration::from_secs(20);
        let pid = loop {
            if let Some(conn) = session.connection() {
                break conn.pid();
            }
            assert!(Instant::now() < deadline, "the adapter never started");
            thread::sleep(Duration::from_millis(10));
        };
        thread::sleep(Duration::from_millis(500));
        session.close();
        let outcome = starter.join().expect("starter thread");
        assert!(outcome.is_err(), "a start that was closed must not report success");
        assert!(session.connection().is_none(), "no connection may be kept after close");
        let exit = session.snapshot().exit.expect("an exit is recorded");
        assert_eq!(exit.kind, ExitKind::Closed, "the start failure must not overwrite Closed");
        let gone = Instant::now() + Duration::from_secs(5);
        while pid != 0 && crate::proc_util::pid_alive(pid) && Instant::now() < gone {
            thread::sleep(Duration::from_millis(25));
        }
        assert!(pid == 0 || !crate::proc_util::pid_alive(pid), "the adapter process must be gone");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_closed_session_refuses_to_start_again() {
        let (session, dir) = session_for("", "t-closed");
        session.close();
        assert!(matches!(session.ensure_running(), Err(AcpError::SessionClosed)));
        assert!(session.connection().is_none());
        let _ = std::fs::remove_dir_all(dir);
    }
    /// Runs the fake agent's "perm" turn up to its question and returns the events log and the question.
    fn ask_one_question(session: &Arc<AcpSession>) -> (Arc<parking_lot::Mutex<Vec<SessionEvent>>>, u64, String) {
        let log = Arc::new(parking_lot::Mutex::new(Vec::new()));
        let sink = log.clone();
        session.add_sink(Arc::new(move |event| sink.lock().push(event.clone())));
        session.prompt_text("perm").unwrap();
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            let asked = log.lock().iter().find_map(|e| match e {
                SessionEvent::PermissionRequested(wait) => Some((wait.ask_id, wait.options.first().map(|o| o.id.clone()).unwrap_or_default())),
                _ => None,
            });
            if let Some((ask_id, first)) = asked {
                return (log, ask_id, first);
            }
            assert!(Instant::now() < deadline, "the agent never asked");
            thread::sleep(Duration::from_millis(10));
        }
    }

    fn turn_end(log: &Arc<parking_lot::Mutex<Vec<SessionEvent>>>) -> crate::acp::state::TurnSummary {
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            let ended = log.lock().iter().find_map(|e| match e {
                SessionEvent::TurnEnded(summary) => Some(summary.clone()),
                _ => None,
            });
            if let Some(summary) = ended {
                return summary;
            }
            assert!(Instant::now() < deadline, "the turn never ended");
            thread::sleep(Duration::from_millis(10));
        }
    }

    /// The app answers one question "cancelled" (`cancel_permission`); the agent then ends the turn "cancelled".
    /// That is the app's own doing, so the turn reads Cancelled, not "stopped and nobody asked it to".
    #[test]
    fn app_cancelled_permission_is_cancelled_not_error() {
        use crate::acp::state::StopKind;
        let (session, dir) = session_with_id("", "t-app-cancel", "appcancel");
        let (log, ask_id, _) = ask_one_question(&session);
        session.cancel_permission(ask_id).unwrap();
        let summary = turn_end(&log);
        assert_eq!(summary.stop, StopKind::Cancelled, "{summary:?}");
        assert!(summary.error.is_none(), "{summary:?}");
        session.close();
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A turn the agent ends "cancelled" on its own is still an error (the hardening rule stays).
    #[test]
    fn the_flag_is_per_turn() {
        use crate::acp::state::StopKind;
        let (session, dir) = session_with_id("", "t-flag-per-turn", "flagturn");
        let (log, ask_id, _) = ask_one_question(&session);
        session.cancel_permission(ask_id).unwrap();
        assert_eq!(turn_end(&log).stop, StopKind::Cancelled);
        assert!(session.core.lock().app_cancelled, "the app cancelled that question");
        session.prompt_text("hi").unwrap();
        assert!(!session.core.lock().app_cancelled, "a new prompt starts clean");
        session.close();
        let _ = std::fs::remove_dir_all(dir);
    }

    /// OpenCode answers a no by ending the turn "cancelled": the person's no is not a failure, and nothing else is excused.
    #[test]
    fn a_stop_after_the_persons_no_is_not_a_failure() {
        use crate::acp::state::StopKind;
        for (said_no, stop) in [(true, StopKind::Cancelled), (false, StopKind::Failed)] {
            let (session, dir) = session_with_id("reject_stops=1", "t-said-no", "saidnofake");
            let (log, ask_id, _) = ask_one_question(&session);
            session.person_answered(said_no);
            session.answer_permission(ask_id, "reject_once", AnswerSource::Person).unwrap();
            let summary = turn_end(&log);
            assert_eq!((summary.stop, summary.said_no), (stop, said_no), "{summary:?}");
            session.close();
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    /// A turn that asks, edits and ends leaves its facts in the capability store: the edit finished, and it asked.
    #[test]
    fn a_turn_records_what_it_showed() {
        let (session, dir) = session_with_id("", "t-record-seen", "seenfake");
        let (log, ask_id, first) = ask_one_question(&session);
        session.answer_permission(ask_id, &first, AnswerSource::Person).unwrap();
        turn_end(&log);
        let caps = crate::agent_caps::for_agent("seenfake");
        assert_eq!(caps.shows_steps.value, crate::agent_caps::Tri::Yes, "{caps:?}");
        assert_eq!(caps.edits_files.value, crate::agent_caps::Tri::Yes, "{caps:?}");
        assert_eq!((caps.asks_before_edit.value, caps.asks_before_edit.source), (crate::agent_caps::Tri::Yes, crate::agent_caps::Source::Seen));
        session.close();
        crate::agent_caps::forget("seenfake");
        let _ = std::fs::remove_dir_all(dir);
    }
}
