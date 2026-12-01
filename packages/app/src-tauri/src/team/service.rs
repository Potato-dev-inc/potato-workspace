//! Live wiring of the Team feature: config, keys, the roster, the transport, the push watcher, the
//! GitHub poller, the queue runner and what the cockpit commands call. The decisions live in the
//! sibling modules (and are tested there); this file connects them to the running app.
//!
//! Threads (only while Team is on in Settings and this app is on a team, or waiting to join one):
//! - `team-inbound`: reads envelopes from the transport, opens them (`secure::Session::open`:
//!   roster, signature, key, replay, role), and only then `store::ingest`s; saves; tells the cockpit;
//! - `team-runtime`: watches the repositories of open panes (and `team.json` projects) for pushes,
//!   which become **drafts** ("Tell the team?"); polls GitHub for facts; keeps the roster and keys
//!   current; picks up join requests (admin) or the admin's yes (joiner); moves queued updates.
//!
//! A push to a feature branch is sent only on a click (`send`). War Room (the instant path): a push
//! to the default branch, and a pushed branch's PR once `gh` finds it open, are facts GitHub will
//! show anyway, so they go to the team at once (`auto_send`), each at most once
//! (`TeamStore::mark_sent`). A teammate's event never runs anything.

use super::actions::{self, LocalFacts, Refusal};
use super::config::{self, TeamConfig};
use super::event::{self, EventSource, ProjectRef, Subject, TeamEvent, TeamEventKind, Tier};
use super::invite::{self, InviteLink};
use super::keystore::KeyStore;
use super::mcp::{self, McpError};
use super::membership;
use super::merge_green;
use super::presence;
use super::project_key;
use super::roster::{Role, Roster, SignedOp};
use super::secure::{Opened, Payload, Session, Verified};
use super::sources::git_refs::{self, PaneFacts, PushFact, RepoWatch};
use super::sources::github::{self, Gh, GhCli, RepoPoll};
use super::sources::pr::{GhCli as PrGh, PrLookup, RETRY_AFTER_MS};
use super::store::{apply_claim, ingest, Card, CardState, Draft, Ingested, Job, JobState, TeamStore};
use super::transport::{self, folder::FolderTransport, relay::RelayTransport, Inbound, TeamTransport};
use crate::audit::{self, Kind, Who};
use crate::pty::PaneRegistry;
use notify::{RecursiveMode, Watcher};
use parking_lot::Mutex;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

type Registry = Arc<Mutex<PaneRegistry>>;

const TICK: Duration = Duration::from_millis(1000);
/// Ref snapshots are re-read at least this often even if the watcher stayed quiet.
const REF_RESCAN_MS: u64 = 15_000;
/// How often the roster and keys are re-read without a nudge.
const ROSTER_REFRESH_MS: u64 = 60_000;
/// How often the roster is read again while the relay refuses this device.
const REFUSED_REFRESH_MS: u64 = 3_000;
/// Before sending, the roster and keys are read again if the last look is older than this, so a
/// member who missed the admin's nudge doesn't keep sealing with a removed member's key for a
/// whole refresh period (security review L6).
const SEND_FRESH_MS: u64 = 10_000;
/// How often join requests (admin) or the admin's answer (joiner) are looked for.
const JOIN_POLL_MS: u64 = 4_000;

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

struct Inner {
    config: TeamConfig,
    /// `team.json` exists but could not be read; Team stays off until it is saved again.
    read_error: Option<String>,
    store: TeamStore,
    session: Option<Session>,
    transport: Option<Arc<dyn TeamTransport>>,
    /// Bumped on every (re)start so old reader threads stop.
    generation: u64,
    error: Option<String>,
    watches: HashMap<PathBuf, RepoWatch>,
    keys: HashMap<PathBuf, Option<String>>,
    github: HashMap<String, RepoPoll>,
    needs_refresh: bool,
    last_refresh_ms: u64,
    last_join_poll_ms: u64,
    /// The roster or the relay says this device is no longer on the team (`team_*` tools: `NOT_A_MEMBER`).
    removed: bool,
    /// How the last roster look failed (a plain kind word), for "Why am I seeing this?". None when it worked.
    last_refresh_kind: Option<&'static str>,
    /// Red-default-branch banners raised in the attention list (`team_ci:<card id>`).
    raised: HashSet<String>,
    /// Teammates' presence (memory only: never saved, never a card).
    presence: presence::Table,
    /// The last facts the cockpit reported about me, and when.
    report: Option<(presence::Report, u64)>,
    /// What this PC last sent as presence, so a beat only goes when something changed or a minute passed.
    last_beat: Option<presence::Sent>,
}

pub struct Service {
    /// Never dropped: the service lives as long as the process, and dropping an `AppHandle` in a unit
    /// test would link the whole window layer into the test binary.
    app: std::mem::ManuallyDrop<Option<tauri::AppHandle>>,
    registry: Registry,
    dir: PathBuf,
    keystore: KeyStore,
    gh: Arc<dyn Gh>,
    inner: Mutex<Inner>,
    wake: Mutex<Option<std::sync::mpsc::Sender<()>>>,
}

static SERVICE: OnceLock<Arc<Service>> = OnceLock::new();

fn service() -> Result<&'static Arc<Service>, String> {
    SERVICE.get().ok_or_else(|| "Team isn't ready yet.".to_string())
}

/// Start the Team service (one line in `lib.rs` setup). Does nothing visible until Team is turned
/// on in Settings.
pub fn init(app: tauri::AppHandle, registry: Registry) {
    let dir = crate::app_paths::app_data_dir().join("team");
    start(app, registry, dir, KeyStore::app(), Arc::new(GhCli));
}

/// Make the one Team service of this process and start its threads. False when one already runs.
fn start(app: tauri::AppHandle, registry: Registry, dir: PathBuf, keystore: KeyStore, gh: Arc<dyn Gh>) -> bool {
    let svc = Arc::new(Service::new(Some(app), registry, dir, keystore, gh));
    if SERVICE.set(svc.clone()).is_err() {
        return false;
    }
    // Only for a team that is on and saved on this domain: a switch that was never finished serves nothing.
    let own_relay_on = {
        let config = &svc.inner.lock().config;
        config.own_relay && config.enabled && super::own_relay::is_own(&config.relay)
    };
    super::own_relay::start_if_enabled(own_relay_on, &svc.dir);
    svc.restart();
    let runtime = svc.clone();
    let _ = std::thread::Builder::new().name("team-runtime".into()).spawn(move || runtime.runtime_loop());
    true
}

// ---------------------------------------------------------------------- end-to-end test hooks
//
// Dev only (`dev-fake-tui`, `src/fake_tui/team.rs`): the two-person end-to-end test runs two
// Potato Workspace processes, each with its own service. These are the only differences from the app:
// the keys go to an in-memory store (never the OS credential store), there is no `gh`, and a test
// can look at, and hand the inbound path, what a person's app would not show.

/// Start this process's Team service with `keystore` (an in-memory one: the OS credential store is
/// never touched) and no `gh`. Team data lives in this process's own app-data folder.
#[cfg(feature = "dev-fake-tui")]
pub fn init_for_e2e(app: tauri::AppHandle, registry: Registry, keystore: KeyStore) -> bool {
    struct NoGh;
    impl Gh for NoGh {
        fn api(&self, _path: &str, _etag: Option<&str>) -> Result<github::GhResponse, String> {
            Err("gh isn't available in this test".into())
        }
        fn run(&self, _args: &[&str]) -> Result<String, String> {
            Err("gh isn't available in this test".into())
        }
    }
    let dir = crate::app_paths::app_data_dir().join("team");
    start(app, registry, dir, keystore, Arc::new(NoGh))
}

/// The repositories this app already watches for pushes (a push is announced only once its
/// repository has a baseline, so a test waits for this before its agent pushes).
#[cfg(feature = "dev-fake-tui")]
pub fn e2e_watched() -> Result<Vec<PathBuf>, String> {
    Ok(service()?.inner.lock().watches.keys().cloned().collect())
}

/// This app's session (its roster and keys), for a test that builds envelopes the way a teammate's
/// app would.
#[cfg(feature = "dev-fake-tui")]
pub fn e2e_session() -> Result<Session, String> {
    service()?.inner.lock().session.clone().ok_or_else(|| "This computer isn't on a team.".to_string())
}

/// Hand `envelope` to the inbound path as if the relay had delivered it (a relay is untrusted: it
/// can deliver anything), exactly as `team-inbound` does. Returns which check refuses it, asked
/// with a copy of the replay guard so the real one is only touched by the delivery itself; `"accepted"` when none does.
#[cfg(feature = "dev-fake-tui")]
pub fn e2e_inject(envelope: pm_relay_protocol::Envelope) -> Result<String, String> {
    let svc = service()?;
    let (session, mut tracker) = {
        let inner = svc.inner.lock();
        (inner.session.clone().ok_or("This computer isn't on a team.")?, inner.store.seq.clone())
    };
    let verdict = match session.open(&envelope, &mut tracker, now_ms()) {
        Ok(_) => "accepted".to_string(),
        Err(reject) => reject.as_str().to_string(),
    };
    svc.receive(Inbound { envelope, received_at_ms: now_ms(), cursor: 0, reset: false });
    Ok(verdict)
}

fn roster_path(dir: &Path) -> PathBuf {
    dir.join("roster.json")
}

fn load_roster(dir: &Path, config: &TeamConfig) -> Option<Roster> {
    if !config.has_team() || config.join.is_some() {
        return None;
    }
    let bytes = std::fs::read(roster_path(dir)).ok()?;
    let ops: Vec<SignedOp> = serde_json::from_slice(&bytes).ok()?;
    match Roster::verify(&config.team, &ops) {
        Ok(roster) if roster.root == config.root => Some(roster),
        Ok(_) => None,
        Err(error) => {
            tracing::warn!(%error, "team: the saved team list does not check out");
            None
        }
    }
}

fn save_roster(dir: &Path, roster: &Roster) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_vec_pretty(&roster.ops).map_err(|e| e.to_string())?;
    let path = roster_path(dir);
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

fn make_transport(config: &TeamConfig, team: &str, keys: &KeyStore) -> Result<Arc<dyn TeamTransport>, String> {
    if !config.relay.trim().is_empty() {
        let dial = super::own_relay::dial_for(&config.relay);
        Ok(Arc::new(RelayTransport::new(&dial, team, keys.device_sign()?)?.shown_as(&config.relay)))
    } else if !config.folder.trim().is_empty() {
        Ok(Arc::new(FolderTransport::new(config.folder.clone())))
    } else {
        Err("Pick a relay or a shared folder first.".into())
    }
}

fn short_id(id: &str) -> String {
    id.chars().take(8).collect()
}

/// `team.json` and why it couldn't be used, if so (Settings shows "couldn't be read").
pub(crate) fn load_config(dir: &Path) -> (TeamConfig, Option<String>) {
    match config::load_checked(&config::path_in(dir)) {
        Ok(config) => (config, None),
        Err(error) => {
            tracing::warn!(%error, "team: team.json could not be read; Team stays off");
            (TeamConfig::default(), Some(error))
        }
    }
}

/// This PC's device is on the saved team list (so it was on the team once).
pub(crate) fn device_on_roster(config: &TeamConfig, roster: Option<&Roster>) -> bool {
    config.has_team() && !config.device.is_empty() && roster.is_some_and(|r| r.device(&config.device).is_some())
}

/// The removal message is the current error (not a stale flag), on a PC that was on this team.
fn shows_removed(inner: &Inner) -> bool {
    removed_showing(inner.error.as_deref(), &inner.config) && !stale_removal(inner)
}

/// The removal message is still the error but nothing says removed any more (a join or a new team came after it, and the
/// stopped link never looked again): the refusal is stale, so the line and the banner go.
fn stale_removal(inner: &Inner) -> bool {
    inner.error.as_deref() == Some(REMOVED_MSG) && !inner.removed && !inner.transport.as_ref().is_some_and(|t| t.lost_access())
}

/// The error line the screens show.
fn visible_error(inner: &Inner) -> Option<String> {
    inner.error.clone().filter(|_| !stale_removal(inner))
}

fn removed_showing(error: Option<&str>, config: &TeamConfig) -> bool {
    error == Some(REMOVED_MSG) && config.was_on_team && config.has_team()
}

const REMOVED_MSG: &str = "You're no longer on this team. The admin removed this computer.";

/// The error line after a roster look: the "removed" sentence only for a PC that was on a team, and gone again once it is not removed.
pub(crate) fn removed_error(old: Option<String>, removed: bool, config: &TeamConfig) -> Option<String> {
    if removed && config.was_on_team && config.has_team() {
        return Some(REMOVED_MSG.into());
    }
    old.filter(|e| e != REMOVED_MSG)
}

/// The roster and keys should be read again: nudged (a `RosterChanged`, or a message under a key
/// I don't have), or the last look is older than `max_age_ms`.
pub(crate) fn roster_due(nudged: bool, last_refresh_ms: u64, now: u64, max_age_ms: u64) -> bool {
    nudged || now.saturating_sub(last_refresh_ms) >= max_age_ms
}

/// What one inbound envelope did.
#[derive(Debug, Default)]
pub(crate) struct Received {
    /// A card was added or updated: (card id, sender member, kind).
    pub card: Option<(String, String, TeamEventKind)>,
    /// The roster or keys should be re-read.
    pub refresh: bool,
    /// A Share-an-agent item for some device (`crate::capacity_proxy` opens it, or ignores one for another device).
    pub capacity: Option<super::secure::CapacityIn>,
    /// A pass-a-task item for some device of the team (`super::direct` opens it, or ignores one for another device).
    pub direct: Option<super::secure::DirectIn>,
    /// A teammate's presence beat: (sender member, what they share, when they sent it). Never a card.
    pub presence: Option<(String, presence::Shared, u64)>,
    /// A teammate's shelf event (a suggestion for me, or the ids they have). Never a card.
    pub shelf: Option<super::shelf::inbound::Read>,
}

/// Open an envelope with every check (`Session::open`), then `ingest` what passed. The relay
/// cursor moves on either way (back, too, when the relay's counter went back). Pure apart from
/// logging.
pub(crate) fn open_and_ingest(session: &Session, store: &mut TeamStore, config: &TeamConfig, inbound: &Inbound) -> Received {
    let mut out = Received::default();
    if inbound.reset || inbound.cursor > store.cursor {
        store.cursor = inbound.cursor;
    }
    match session.open(&inbound.envelope, &mut store.seq, inbound.received_at_ms) {
        Ok(Opened::Event(verified)) => {
            let member = verified.member().unwrap_or_default().to_string();
            let kind = verified.event().kind;
            if kind == TeamEventKind::Presence {
                // Presence is read here and goes no further: it is not stored, not remembered as seen and never a card.
                out.presence = read_presence(config, &member, verified.into_event(), inbound.received_at_ms);
                return out;
            }
            if matches!(kind, TeamEventKind::ShelfSuggest | TeamEventKind::ShelfHave) {
                // Shelf events are read here and go no further: not stored as events, not a card, not in `team_events`.
                out.shelf = super::shelf::inbound::read(config, &member, verified.into_event(), inbound.received_at_ms);
                return out;
            }
            match ingest(store, config, verified, inbound.received_at_ms) {
                Ingested::Card(id) => out.card = Some((id, member, kind)),
                Ingested::Ignored(why) => tracing::debug!(why, "team: event not shown"),
            }
        }
        Ok(Opened::RosterChanged(_)) => out.refresh = true,
        Ok(Opened::Capacity(item)) => out.capacity = Some(item),
        Ok(Opened::Direct(item)) => out.direct = Some(item),
        Ok(Opened::Mine) => {}
        Err(reject) => {
            tracing::debug!(why = reject.as_str(), from = %short_id(&inbound.envelope.from), "team: envelope refused");
            out.refresh = matches!(reject, super::secure::Reject::NoKey | super::secure::Reject::UnknownDevice);
        }
    }
    out
}

/// A teammate's presence beat that passed every check: from a verified member other than me, for this team, in the
/// schema's limits. The sender is the signed member, never a name the event claims.
pub(crate) fn read_presence(config: &TeamConfig, member: &str, event: TeamEvent, now: u64) -> Option<(String, presence::Shared, u64)> {
    let event = event::validate_inbound(event, now).ok()?;
    if event.team != config.team || member.is_empty() || (!config.me.id.is_empty() && member == config.me.id) {
        return None;
    }
    Some((member.to_string(), presence::read_event(&event)?, event.at_ms))
}

/// `team.received` in the audit log.
pub(crate) fn audit_received(card: &(String, String, TeamEventKind)) {
    let (id, member, kind) = card;
    audit::record(
        Kind::TeamReceived,
        Who::Teammate(member.clone()),
        &format!("A teammate's update arrived: {}", kind.as_str().replace('_', " ")),
        json!({ "event": id, "kind": kind.as_str() }),
    );
}

impl Service {
    fn new(app: Option<tauri::AppHandle>, registry: Registry, dir: PathBuf, keystore: KeyStore, gh: Arc<dyn Gh>) -> Self {
        Self::make(std::mem::ManuallyDrop::new(app), registry, dir, keystore, gh)
    }

    /// `new` without an `AppHandle` parameter: a unit test builds its service here, so no drop glue
    /// for the Tauri runtime is linked into the test binary (see `changed`).
    fn make(app: std::mem::ManuallyDrop<Option<tauri::AppHandle>>, registry: Registry, dir: PathBuf, keystore: KeyStore, gh: Arc<dyn Gh>) -> Self {
        let (mut config, read_error) = load_config(&dir);
        let store = TeamStore::load(&dir.join("state.json"));
        let session = load_roster(&dir, &config).map(|r| Session::new(r, keystore.clone()));
        // A team saved before the marker existed: this PC's own device is on the saved roster, so it was on the team.
        // A team file and roster that never listed this device (copied, or a fresh PC) say nothing: no "removed" message.
        config.was_on_team |= device_on_roster(&config, session.as_ref().map(|s| &s.roster));
        Self {
            app,
            registry,
            dir,
            keystore,
            gh,
            inner: Mutex::new(Inner {
                config,
                read_error,
                store,
                session,
                transport: None,
                generation: 0,
                error: None,
                watches: HashMap::new(),
                keys: HashMap::new(),
                github: HashMap::new(),
                needs_refresh: true,
                last_refresh_ms: 0,
                last_join_poll_ms: 0,
                removed: false,
                last_refresh_kind: None,
                raised: HashSet::new(),
                presence: presence::Table::default(),
                report: None,
                last_beat: None,
            }),
            wake: Mutex::new(None),
        }
    }

    fn state_path(&self) -> PathBuf {
        self.dir.join("state.json")
    }

    fn save(&self, inner: &Inner) {
        if let Err(error) = inner.store.save(&self.state_path()) {
            tracing::warn!(%error, "team: could not save state");
        }
    }

    fn changed(&self) {
        // Not in unit tests: a test that reaches the Tauri runtime's `emit` links the whole window
        // layer and the test binary no longer loads (docs/REPO_MAP.md, "Tests that touch Tauri window APIs").
        #[cfg(not(test))]
        if let Some(app) = &*self.app {
            use tauri::Emitter;
            let _ = app.emit("team://changed", ());
        }
    }

    /// The cockpit shows a new "Tell the team?" card (toast and Inbox).
    fn announce_draft(&self, draft: &Draft) {
        #[cfg(not(test))]
        if let Some(app) = &*self.app {
            use tauri::Emitter;
            let _ = app.emit("team://draft", draft);
        }
        #[cfg(test)]
        let _ = draft;
    }

    fn poke(&self) {
        if let Some(wake) = self.wake.lock().as_ref() {
            let _ = wake.send(());
        }
    }

    /// Stop the transport and start it again from the current config.
    fn restart(self: &Arc<Self>) {
        let (transport, generation, cursor, subscribe) = {
            let mut inner = self.inner.lock();
            if let Some(old) = inner.transport.take() {
                old.stop();
            }
            inner.generation += 1;
            inner.error = None;
            inner.watches.clear();
            inner.github.clear();
            inner.needs_refresh = true;
            let joining = inner.config.join.is_some();
            if !(inner.config.enabled && (inner.config.is_active() || joining)) {
                drop(inner);
                self.changed();
                return;
            }
            if !joining && inner.session.is_none() {
                inner.error = Some("The saved team list doesn't check out. Join the team again.".into());
                drop(inner);
                self.changed();
                return;
            }
            let team = inner.config.team.clone();
            let transport = match make_transport(&inner.config, &team, &self.keystore) {
                Ok(t) => t,
                Err(error) => {
                    inner.error = Some(error);
                    drop(inner);
                    self.changed();
                    return;
                }
            };
            inner.transport = Some(transport.clone());
            (transport, inner.generation, inner.store.cursor, !joining)
        };
        if subscribe {
            match transport.subscribe(cursor) {
                Ok(rx) => {
                    let svc = self.clone();
                    let _ = std::thread::Builder::new().name("team-inbound".into()).spawn(move || {
                        for inbound in rx {
                            if svc.inner.lock().generation != generation {
                                break;
                            }
                            svc.receive(inbound);
                        }
                    });
                }
                Err(error) => self.inner.lock().error = Some(error.0),
            }
        }
        self.poke();
        self.changed();
    }

    /// One envelope from the wire: open it (every check), then ingest what it carries.
    fn receive(&self, inbound: Inbound) {
        let outcome = {
            let mut inner = self.inner.lock();
            let Some(session) = inner.session.clone() else { return };
            let config = inner.config.clone();
            let outcome = open_and_ingest(&session, &mut inner.store, &config, &inbound);
            if outcome.refresh {
                inner.needs_refresh = true;
            }
            self.save(&inner);
            outcome
        };
        if let Some(card) = &outcome.card {
            tracing::info!(card = %card.0, "team.received");
            audit_received(card);
            self.changed();
        }
        if outcome.refresh {
            self.poke();
        }
        if let Some(item) = outcome.capacity {
            crate::capacity_proxy::on_team_item(item);
        }
        if let Some(item) = outcome.direct {
            super::direct::on_team_item(item);
        }
        if let Some((member, shared, at_ms)) = outcome.presence {
            self.inner.lock().presence.apply(&member, shared, at_ms, now_ms());
            self.changed();
        }
        if let Some(read) = outcome.shelf {
            let file = self.dir.join(super::shelf::FILE);
            if super::shelf::apply_inbound(&file, read, now_ms()) {
                self.changed();
            }
        }
    }

    /// A GitHub fact this app found itself.
    fn receive_fact(&self, event: TeamEvent) {
        let Some(verified) = Verified::local_fact(event) else { return };
        let outcome = {
            let mut inner = self.inner.lock();
            let config = inner.config.clone();
            let outcome = ingest(&mut inner.store, &config, verified, now_ms());
            self.save(&inner);
            outcome
        };
        if let Ingested::Card(id) = outcome {
            tracing::info!(card = %id, "team: GitHub fact");
            self.changed();
        }
    }

    // ------------------------------------------------------------------ panes and repositories

    fn pane_facts(&self) -> Vec<(String, PaneFacts)> {
        let infos = self.registry.lock().list();
        let labels: HashMap<String, String> =
            crate::tui::descriptors().into_iter().map(|d| (d.id.to_string(), d.label)).collect();
        infos
            .into_iter()
            .map(|info| {
                let last = crate::turn_summary::tracker().summaries(&info.id).into_iter().last();
                let facts = PaneFacts {
                    label: labels.get(&info.agent_type).cloned().unwrap_or_else(|| info.agent_type.clone()),
                    is_agent: crate::tui::is_agent_backend(&info.agent_type),
                    status: info.status.clone(),
                    cwd: info.cwd.clone(),
                    last_turn_end_ms: last.map(|s| s.ended_at_ms),
                };
                (info.id, facts)
            })
            .collect()
    }

    /// Top-level folders of the repositories this app knows: `team.json` projects and the folders
    /// of open panes (a separate copy counts as its origin project).
    fn known_repos(&self, config: &TeamConfig) -> Vec<PathBuf> {
        let mut dirs: Vec<String> = config.projects.clone();
        for info in self.registry.lock().list() {
            dirs.push(crate::worktrees::origin_of_cwd(&info.cwd).unwrap_or(info.cwd));
        }
        let mut seen = HashSet::new();
        dirs.into_iter()
            .filter_map(|d| super::git::toplevel(Path::new(&d)))
            .filter(|top| seen.insert(crate::project_path::comparable_project_path(top)))
            .collect()
    }

    fn key_of(&self, repo: &Path) -> Option<String> {
        if let Some(found) = self.inner.lock().keys.get(repo) {
            return found.clone();
        }
        let key = project_key::project_key_of(repo);
        self.inner.lock().keys.insert(repo.to_path_buf(), key.clone());
        key
    }

    /// My local repository for a teammate's project key.
    fn repo_for_key(&self, config: &TeamConfig, key: &str) -> Option<PathBuf> {
        self.known_repos(config).into_iter().find(|repo| self.key_of(repo).as_deref() == Some(key))
    }

    // ------------------------------------------------------------------ the runtime loop

    fn runtime_loop(self: Arc<Self>) {
        let (wake_tx, wake_rx) = std::sync::mpsc::channel::<()>();
        *self.wake.lock() = Some(wake_tx.clone());
        let ref_wake = wake_tx.clone();
        let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            if let Ok(event) = res {
                let relevant = event.paths.iter().any(|p| {
                    let text = p.to_string_lossy().replace('\\', "/");
                    text.contains("refs/remotes") || text.ends_with("packed-refs")
                });
                if relevant {
                    let _ = ref_wake.send(());
                }
            }
        })
        .ok();
        let mut watched: HashSet<PathBuf> = HashSet::new();
        let mut last_scan = 0u64;
        loop {
            let woke = match wake_rx.recv_timeout(TICK) {
                Ok(()) => {
                    std::thread::sleep(Duration::from_millis(150));
                    while wake_rx.try_recv().is_ok() {}
                    true
                }
                Err(_) => false,
            };
            let config = self.inner.lock().config.clone();
            self.sync_red_banners();
            if !config.enabled {
                continue;
            }
            let now = now_ms();
            if config.join.is_some() {
                self.poll_join_answer(now);
                continue;
            }
            if !config.is_active() {
                continue;
            }
            self.keep_roster_current(now);
            self.poll_join_requests(now);
            if woke || now.saturating_sub(last_scan) >= REF_RESCAN_MS || self.inner.lock().watches.is_empty() {
                last_scan = now;
                self.scan_pushes(&config, &mut watcher, &mut watched);
            }
            self.poll_github(&config, now);
            self.advance_jobs();
            self.beat_presence(&config, now);
            self.beat_shelf(&config, now);
        }
    }

    /// The red-default-branch banner counts toward the Inbox badge (and the tray and phone) while
    /// nobody has claimed it: one attention item per unclaimed red card, `team_ci:<card id>`, the
    /// same id `lib/attention.ts` derives from the Team state.
    fn sync_red_banners(&self) {
        let mut inner = self.inner.lock();
        let on = inner.config.enabled && inner.config.is_active();
        let want: HashMap<String, String> = inner
            .store
            .cards
            .iter()
            .filter(|c| on && is_red_banner(c) && c.claim.is_none())
            .map(|c| (format!("team_ci:{}", c.id), red_banner_text(&c.event)))
            .collect();
        let stale: Vec<String> = inner.raised.iter().filter(|k| !want.contains_key(*k)).cloned().collect();
        for key in stale {
            crate::attention::clear(&key, None);
            inner.raised.remove(&key);
        }
        for (key, title) in want {
            if inner.raised.insert(key.clone()) {
                crate::attention::raise(crate::attention::model::Raised {
                    key,
                    kind: crate::attention::model::Kind::Setup,
                    pane_id: None,
                    title,
                    sentence: Some("Claim it in the Inbox so the team knows someone is on it.".into()),
                    expires_at_ms: None,
                    actions: Vec::new(),
                });
            }
        }
    }

    /// Member and admin: re-read the roster and keys when nudged, and now and then.
    fn keep_roster_current(self: &Arc<Self>, now: u64) {
        // The relay says this device is not on the team (the admin removed it): look now, and
        // again every few seconds while that stays so, not once a minute.
        let refused = self.inner.lock().transport.as_ref().is_some_and(|t| t.lost_access());
        self.keep_roster_fresh(now, if refused { REFUSED_REFRESH_MS } else { ROSTER_REFRESH_MS });
    }

    /// Re-read the roster and keys when nudged or when the last look is older than `max_age_ms`.
    fn keep_roster_fresh(self: &Arc<Self>, now: u64, max_age_ms: u64) {
        let (due, session, transport) = {
            let inner = self.inner.lock();
            let due = roster_due(inner.needs_refresh, inner.last_refresh_ms, now, max_age_ms);
            (due, inner.session.clone(), inner.transport.clone())
        };
        let (true, Some(mut session), Some(transport)) = (due, session, transport) else { return };
        {
            let mut inner = self.inner.lock();
            inner.needs_refresh = false;
            inner.last_refresh_ms = now;
        }
        let am_admin = session.my_member().is_ok_and(|m| session.roster.is_admin(&m));
        if am_admin {
            // My copy is the source. Its one chore: a fresh team key every 30 days.
            if now.saturating_sub(membership::key_made_at(&session.roster)) >= membership::ROTATE_EVERY_MS {
                match membership::rotate(&mut session.roster, &self.keystore, transport.as_ref(), now) {
                    Ok(epoch) => {
                        let _ = save_roster(&self.dir, &session.roster);
                        self.inner.lock().session = Some(session.clone());
                        let seq = next_seq(self);
                        let _ = membership::announce(&session, seq, transport.as_ref(), now);
                        audit::record(Kind::TeamKeyRotated, Who::Desktop, "The team key was replaced (every 30 days)", json!({ "epoch": epoch }));
                        self.changed();
                    }
                    Err(error) => tracing::warn!(%error, "team: couldn't replace the team key"),
                }
            }
            return;
        }
        match membership::refresh(&mut session.roster, &self.keystore, transport.as_ref()) {
            Ok(found) => {
                if found.roster_changed {
                    let _ = save_roster(&self.dir, &session.roster);
                }
                let mut inner = self.inner.lock();
                inner.removed = found.removed;
                inner.last_refresh_kind = None;
                if !found.removed {
                    inner.config.was_on_team |= inner.config.has_team();
                }
                inner.error = removed_error(inner.error.take(), found.removed, &inner.config);
                if found.removed {
                    if let Some(t) = inner.transport.take() {
                        t.stop();
                    }
                }
                if found.roster_changed || found.new_epoch {
                    tracing::info!(epoch = session.roster.epoch, "team: team list updated");
                }
                inner.session = Some(session);
                drop(inner);
                if found.roster_changed || found.new_epoch || found.removed {
                    self.changed();
                }
            }
            Err(error) => {
                tracing::debug!(%error, "team: couldn't refresh the team list");
                self.inner.lock().last_refresh_kind = Some(transport::problem_kind(&transport::TransportError::new(error)));
            }
        }
    }

    /// Admin: look for join requests for my open invites.
    fn poll_join_requests(&self, now: u64) {
        let (open, transport) = {
            let mut inner = self.inner.lock();
            if now.saturating_sub(inner.last_join_poll_ms) < JOIN_POLL_MS {
                return;
            }
            inner.last_join_poll_ms = now;
            // Closed invites leave state, and their codes leave the credential store.
            let closed: Vec<String> = inner.store.invites.iter().filter(|i| !i.is_open(now)).map(|i| i.id.clone()).collect();
            if !closed.is_empty() {
                let team = inner.config.team.clone();
                for id in &closed {
                    let _ = self.keystore.forget_invite(&team, id);
                }
                inner.store.invites.retain(|i| i.is_open(now));
            }
            let open: Vec<invite::Invite> = inner.store.invites.iter().filter(|i| i.is_open(now)).cloned().collect();
            let before = inner.store.processed_joins.len();
            inner.store.prune_processed_joins(!open.is_empty());
            if !closed.is_empty() || inner.store.processed_joins.len() != before {
                self.save(&inner);
            }
            (open, inner.transport.clone())
        };
        let (false, Some(transport)) = (open.is_empty(), transport) else { return };
        let Ok(boxes) = transport.joins() else { return };
        let Ok(kem) = self.keystore.device_kem() else { return };
        let team = self.inner.lock().config.team.clone();
        let mut found = false;
        for join in boxes {
            let digest = pm_relay_protocol::hex(&pm_relay_protocol::sha256(&[join.ct.as_bytes()]));
            if self.inner.lock().store.processed_joins.contains(&digest) {
                continue;
            }
            let Some(inv) = open.iter().find(|i| i.id == join.invite) else { continue };
            self.inner.lock().store.processed_joins.insert(digest);
            let Some(request) = invite::open_join(&kem, &join) else { continue };
            let Ok(Some(code)) = self.keystore.invite_code(&team, &inv.id) else { continue };
            let mut inner = self.inner.lock();
            match invite::check_join(&team, &request, &code) {
                Ok(()) => {
                    if inner.store.add_join_request(&inv.id, request, now) {
                        found = true;
                    }
                }
                Err(why) => {
                    tracing::info!(why, "team: a join request was refused");
                    if let Some(i) = inner.store.invites.iter_mut().find(|i| i.id == inv.id) {
                        i.attempts += 1;
                    }
                }
            }
            self.save(&inner);
        }
        if found {
            self.changed();
        }
    }

    /// Joiner: has the admin let me in?
    fn poll_join_answer(self: &Arc<Self>, now: u64) {
        let (link, transport) = {
            let mut inner = self.inner.lock();
            if now.saturating_sub(inner.last_join_poll_ms) < JOIN_POLL_MS {
                return;
            }
            inner.last_join_poll_ms = now;
            let Some(join) = inner.config.join.clone() else { return };
            (join.link, inner.transport.clone())
        };
        let Some(transport) = transport else { return };
        let roster = match membership::try_finish_join(&link, &self.keystore, transport.as_ref()) {
            Ok(Some(roster)) => roster,
            Ok(None) => return,
            Err(error) => {
                self.inner.lock().error = Some(error);
                self.changed();
                return;
            }
        };
        if let Err(error) = save_roster(&self.dir, &roster) {
            self.inner.lock().error = Some(error);
            return;
        }
        let config = {
            let mut inner = self.inner.lock();
            inner.config.join = None;
            inner.config.was_on_team = true;
            inner.removed = false;
            inner.session = Some(Session::new(roster.clone(), self.keystore.clone()));
            inner.config.clone()
        };
        if let Err(error) = config::save(&config::path_in(&self.dir), &config) {
            self.inner.lock().error = Some(error);
        }
        audit::record(Kind::TeamJoined, Who::Desktop, &format!("You joined the team {}", roster.name), json!({ "team": roster.team }));
        tracing::info!(team = %roster.team, "team: joined");
        self.restart();
    }

    fn scan_pushes(
        self: &Arc<Self>,
        config: &TeamConfig,
        watcher: &mut Option<notify::RecommendedWatcher>,
        watched: &mut HashSet<PathBuf>,
    ) {
        let repos = self.known_repos(config);
        let mut found: Vec<(PathBuf, PushFact)> = Vec::new();
        for repo in repos {
            if self.key_of(&repo).is_none() {
                continue; // no origin remote: nothing to tell a team about
            }
            let mut inner = self.inner.lock();
            if !inner.watches.contains_key(&repo) {
                if let Some(watch) = RepoWatch::open(&repo) {
                    if watched.insert(watch.common_dir.clone()) {
                        if let Some(w) = watcher.as_mut() {
                            let _ = w.watch(&watch.common_dir, RecursiveMode::Recursive);
                        }
                    }
                    inner.watches.insert(repo.clone(), watch);
                }
                continue; // the first snapshot is the baseline
            }
            if let Some(watch) = inner.watches.get_mut(&repo) {
                for fact in watch.poll() {
                    found.push((repo.clone(), fact));
                }
            }
        }
        if found.is_empty() {
            return;
        }
        let panes: Vec<PaneFacts> = self.pane_facts().into_iter().map(|(_, f)| f).collect();
        let now = now_ms();
        for (repo, fact) in found {
            if fact.remote != actions::REMOTE || !event::is_valid_branch(&fact.branch) {
                continue;
            }
            let Some(key) = self.key_of(&repo) else { continue };
            let agent = git_refs::attribute(&repo, now, &panes);
            let event = build_push_event(config, &key, &fact, agent, now);
            // The draft id is the event id: the card id on the teammate's side.
            let draft = Draft {
                id: event.id.clone(),
                event,
                repo: repo.to_string_lossy().into_owned(),
                created_at_ms: now,
                drafted_by: None,
            };
            tracing::info!(branch = %fact.branch, "team: push seen, asking to tell the team");
            let id = draft.id.clone();
            {
                let mut inner = self.inner.lock();
                inner.store.add_draft(draft.clone());
                self.save(&inner);
            }
            if fact.default_branch {
                // War Room: a push to main is news for everyone; no draft to click.
                self.auto_send(&id);
                continue;
            }
            self.announce_draft(&draft);
            self.changed();
            if key.starts_with("github.com/") {
                self.look_for_pr(id, repo, fact.branch.clone());
            }
        }
    }

    /// `gh pr list --head <branch>` now and at the retry delays; a hit turns the unsent draft into
    /// "PR #n is open".
    fn look_for_pr(self: &Arc<Self>, draft_id: String, repo: PathBuf, branch: String) {
        let svc = self.clone();
        let _ = std::thread::Builder::new().name("team-pr".into()).spawn(move || {
            let mut waited = 0u64;
            for delay in std::iter::once(5_000u64).chain(RETRY_AFTER_MS) {
                std::thread::sleep(Duration::from_millis(delay.saturating_sub(waited)));
                waited = delay;
                if !svc.inner.lock().store.drafts.iter().any(|d| d.id == draft_id) {
                    return; // sent or dismissed meanwhile
                }
                if let Some(found) = PrGh.open_pr_for(&repo, &branch) {
                    let mut inner = svc.inner.lock();
                    if let Some(draft) = inner.store.drafts.iter_mut().find(|d| d.id == draft_id) {
                        draft.event.kind = TeamEventKind::PrOpened;
                        draft.event.subject.pr = Some(found.pr);
                        draft.event.subject.base = found.base;
                        draft.event.subject.ci = found.ci;
                        draft.event.dedupe_key =
                            event::dedupe_key(&draft.event.project.key, draft.event.kind, &draft.event.subject);
                    }
                    svc.save(&inner);
                    drop(inner);
                    // War Room: the PR is open on GitHub, so the team hears about it now.
                    svc.auto_send(&draft_id);
                    return;
                }
            }
        });
    }

    /// GitHub facts for the GitHub repositories open here, each at its own pace (ETag, 304s).
    fn poll_github(&self, config: &TeamConfig, now: u64) {
        let roster = self.inner.lock().session.as_ref().map(|s| s.roster.clone());
        for repo in self.known_repos(config) {
            let Some(key) = self.key_of(&repo) else { continue };
            let Some(owner_repo) = github::owner_repo(&key) else { continue };
            let mut state = {
                let mut inner = self.inner.lock();
                let state = inner.github.entry(owner_repo.clone()).or_default();
                if state.next_at_ms > now {
                    continue;
                }
                std::mem::take(state)
            };
            let facts = github::poll_repo(self.gh.as_ref(), &owner_repo, &mut state, now);
            if facts.is_err() {
                state.failures = state.failures.saturating_add(1);
                state.next_at_ms = now + github::backoff_ms(state.failures);
            } else {
                state.failures = 0;
            }
            if state.next_at_ms <= now {
                state.next_at_ms = now + github::DEFAULT_POLL_S * 1000;
            }
            self.inner.lock().github.insert(owner_repo.clone(), state);
            match facts {
                Ok(facts) => {
                    for fact in facts {
                        let event = github::fact_event(&key, &fact, roster.as_ref(), now);
                        if is_my_push(config, &fact, &event) {
                            continue; // my own push to main: the instant path already told the team
                        }
                        self.receive_fact(event);
                    }
                }
                Err(error) => tracing::debug!(%error, repo = %owner_repo, "team: GitHub poll failed"),
            }
        }
    }

    // ------------------------------------------------------------------ queued updates

    fn advance_jobs(self: &Arc<Self>) {
        let jobs: Vec<Job> = self
            .inner
            .lock()
            .store
            .jobs
            .iter()
            .filter(|j| matches!(j.state, JobState::Waiting | JobState::Working))
            .cloned()
            .collect();
        for job in jobs {
            match job.state {
                JobState::Waiting => {
                    let busy = job.when != "now"
                        && job.pane_id.as_deref().is_some_and(|id| {
                            self.registry
                                .lock()
                                .list()
                                .iter()
                                .any(|p| p.id == id && matches!(p.status.as_str(), "running" | "waiting_input"))
                        });
                    if !busy {
                        self.start_job(job);
                    }
                }
                JobState::Working if job.agent_ran => self.check_agent(job),
                _ => {}
            }
        }
    }

    fn update_job(&self, id: &str, f: impl FnOnce(&mut Job)) {
        let mut inner = self.inner.lock();
        if let Some(job) = inner.store.job_mut(id) {
            f(job);
            job.updated_at_ms = now_ms();
        }
        self.save(&inner);
        drop(inner);
        self.changed();
    }

    fn fail_job(&self, id: &str, message: String) {
        tracing::info!(job = %id, %message, "team: queued update failed");
        self.update_job(id, |j| {
            j.state = JobState::Failed;
            j.message = Some(message);
        });
    }

    fn start_job(self: &Arc<Self>, job: Job) {
        self.update_job(&job.id, |j| j.state = JobState::Working);
        let repo = PathBuf::from(&job.project);
        if super::git::current_branch(&repo).as_deref() != Some(job.into.as_str()) {
            return self.fail_job(&job.id, format!("You switched away from {}. Queue it again from there.", job.into));
        }
        let prepared = match actions::prepare_merge(&repo, &job.handle, &job.their_branch, &job.commit) {
            Ok(p) => p,
            Err(refusal) => return self.fail_job(&job.id, refusal.message),
        };
        let copy_branch = prepared.worktree.branch.clone();
        if prepared.conflicts.is_empty() {
            let stats = crate::worktrees::changes(&prepared.worktree).ok().map(|c| event::DiffStat {
                files: c.files_changed as u32,
                additions: c.additions,
                deletions: c.deletions,
            });
            tracing::info!(job = %job.id, "team.action queue: merged cleanly, no agent needed");
            return self.update_job(&job.id, |j| {
                j.state = JobState::Ready;
                j.copy_branch = Some(copy_branch);
                j.stats = stats;
                j.message = Some("Merged cleanly. No agent was needed.".into());
            });
        }
        let conflicts = prepared.conflicts.clone();
        let unattended = actions::may_start_unattended(&job.agent_type);
        self.update_job(&job.id, |j| {
            j.copy_branch = Some(copy_branch);
            j.conflicts = conflicts.clone();
            if !unattended {
                // The agent would run commands without asking while reading the teammate's
                // files: the person starts it, in a pane they can see (security review M6).
                j.state = JobState::NeedsStart;
                j.message = Some(format!(
                    "{} can run commands without asking, and it will read {}'s changes. Start it when you can watch.",
                    j.agent_label, j.who
                ));
            }
        });
        if !unattended {
            tracing::info!(job = %job.id, "team.action queue: conflicts; waiting for the person to start the agent");
            return;
        }
        let mut with_conflicts = job.clone();
        with_conflicts.conflicts = conflicts;
        // A background chore: headless (no window, no folder-trust prompt for the new copy), with
        // an agent whose headless mode only edits files.
        self.launch_agent(&with_conflicts, true);
    }

    /// Start the agent that resolves a queued merge's conflicts in the prepared copy.
    fn launch_agent(&self, job: &Job, headless: bool) {
        self.update_job(&job.id, |j| {
            j.state = JobState::Working;
            j.agent_ran = true;
        });
        let Some(app) = (*self.app).clone() else {
            return self.fail_job(&job.id, "No agent can start here.".into());
        };
        let request: crate::agent_runs::AgentRunRequest = match serde_json::from_value(actions::run_request(&job.project, job, headless)) {
            Ok(r) => r,
            Err(e) => return self.fail_job(&job.id, format!("Couldn't start the agent: {e}")),
        };
        match crate::agent_runs::run_agent(request, self.registry.clone(), app, None) {
            Ok(view) if view.handle == job.handle => {
                tracing::info!(job = %job.id, handle = %view.handle, "team.action queue: agent started");
            }
            Ok(view) => {
                // Never expected: the run must reuse the prepared copy. Stop rather than guess.
                if let Some(app) = (*self.app).clone() {
                    let _ = crate::agent_runs::cancel_agent(&job.project, &view.handle, None, self.registry.clone(), app);
                }
                self.fail_job(&job.id, "The agent started in the wrong copy, so it was stopped.".into());
            }
            Err(error) => self.fail_job(&job.id, format!("Couldn't start {}: {}", job.agent_label, error.message)),
        }
    }

    fn check_agent(&self, job: Job) {
        let Ok(op) = crate::operations::latest_agent_run(&job.project, &job.handle) else {
            if now_ms().saturating_sub(job.updated_at_ms) > actions::QUEUED_RUN_TIMEOUT_MS {
                self.fail_job(&job.id, "The agent run was lost.".into());
            }
            return;
        };
        if !op.status.terminal() {
            return;
        }
        let Some(copy) = crate::worktrees::find_by_handle(&job.project, &job.handle) else {
            return self.fail_job(&job.id, "The separate copy is gone.".into());
        };
        let finished = actions::finish_merge(Path::new(&copy.path), &job.conflicts)
            .and_then(|()| actions::check_resolved(Path::new(&copy.path), &job.commit));
        match finished {
            Ok(()) => {
                let stats = crate::worktrees::changes(&copy).ok().map(|c| event::DiffStat {
                    files: c.files_changed as u32,
                    additions: c.additions,
                    deletions: c.deletions,
                });
                let n = job.conflicts.len();
                let message = format!(
                    "{} merged {} and resolved {n} conflict{}.",
                    job.agent_label,
                    job.their_branch,
                    if n == 1 { "" } else { "s" }
                );
                self.update_job(&job.id, |j| {
                    j.state = JobState::Ready;
                    j.stats = stats;
                    j.message = Some(message);
                });
            }
            Err(refusal) => {
                let message = format!("{} couldn't finish: {}", job.agent_label, refusal.message);
                self.fail_job(&job.id, message);
            }
        }
    }
}

/// The event a push becomes (before the person adds a note and sends it).
pub fn build_push_event(
    config: &TeamConfig,
    key: &str,
    fact: &PushFact,
    agent: Option<event::AgentTag>,
    now: u64,
) -> TeamEvent {
    let subject = Subject {
        branch: Some(fact.branch.clone()),
        commit: Some(fact.commit.clone()),
        forced: fact.forced,
        paths: fact.paths.clone(),
        stats: Some(fact.stats),
        commits: fact.commits,
        first_commit: fact.first_commit.clone(),
        ..Subject::default()
    };
    TeamEvent {
        v: event::SCHEMA_VERSION,
        id: event::new_event_id(now),
        team: config.team.clone(),
        project: ProjectRef { key: key.to_string(), name: project_key::display_name(key) },
        actor: event::Actor {
            member: config.me.id.clone(),
            device: config.device.clone(),
            display: config.me.name.clone(),
            agent,
        },
        kind: TeamEventKind::Pushed,
        at_ms: now,
        dedupe_key: event::dedupe_key(key, TeamEventKind::Pushed, &subject),
        subject,
        note: None,
        to: Vec::new(),
        tier_hint: Tier::Ambient,
        expires_at_ms: now + event::DEFAULT_TTL_MS,
        source: EventSource::Git,
    }
}

/// A `ci_failed` card for a default branch (not a PR's checks): the Inbox shows it as the banner.
pub(crate) fn is_red_banner(card: &Card) -> bool {
    card.state != CardState::Dismissed && card.event.kind == TeamEventKind::CiFailed && card.event.subject.pr.is_none()
}

/// "main is red in acme/billing · CI"
pub(crate) fn red_banner_text(event: &TeamEvent) -> String {
    let repo = github::owner_repo(&event.project.key).unwrap_or_else(|| event.project.name.clone());
    let branch = event.subject.branch.as_deref().unwrap_or("main");
    let workflow = event.subject.ci.as_ref().and_then(|c| c.failed_jobs.first()).cloned();
    match workflow {
        Some(w) => format!("{branch} is red in {repo} · {w}"),
        None => format!("{branch} is red in {repo}"),
    }
}

/// A default-branch push GitHub shows that I made myself (by my member id, or my GitHub login).
fn is_my_push(config: &TeamConfig, fact: &github::Fact, event: &TeamEvent) -> bool {
    let github::Fact::Pushed(push) = fact else { return false };
    (!config.me.id.is_empty() && event.actor.member == config.me.id)
        || config.github.as_deref().is_some_and(|g| !push.author.is_empty() && g.eq_ignore_ascii_case(&push.author))
}

// ------------------------------------------------------------------ team tools for agents (MCP)
//
// `team::mcp` decides what an agent may see and draft; these wrappers read the live state for it.
// The bridge routes (`bridge/routes/team_mcp.rs`) have already refused phones, remote callers and
// anything without an MCP session. Nothing here has a path to `send`.

impl Service {
    /// Run `f` on what the tools may look at.
    fn mcp_snapshot<R>(&self, f: impl FnOnce(&mcp::Snapshot<'_>) -> R) -> R {
        let inner = self.inner.lock();
        // The relay refusing this device counts at once; the roster catches up within seconds.
        let removed = inner.removed || inner.transport.as_ref().is_some_and(|t| t.lost_access());
        f(&mcp::Snapshot {
            config: &inner.config,
            session: inner.session.as_ref(),
            removed,
            read_error: inner.read_error.as_deref(),
            store: &inner.store,
        })
    }

    fn mcp_entitled(&self) -> Result<(), McpError> {
        self.mcp_snapshot(|snap| mcp::entitled(snap).map(|_| ()))
    }

    /// The repository and project key a `project` argument names: a folder inside a repository this
    /// app knows (an open pane, or a Team project), or such a project's key or short name.
    fn resolve_project(&self, arg: &str) -> Option<(String, PathBuf)> {
        let config = self.inner.lock().config.clone();
        let named = Path::new(arg).is_absolute().then(|| super::git::toplevel(Path::new(arg))).flatten();
        let wanted = named.as_deref().map(crate::project_path::comparable_project_path);
        self.known_repos(&config).into_iter().find_map(|repo| {
            let key = self.key_of(&repo)?;
            let by_path = wanted.as_deref() == Some(crate::project_path::comparable_project_path(&repo).as_str());
            (by_path || key.eq_ignore_ascii_case(arg) || project_key::display_name(&key).eq_ignore_ascii_case(arg)).then_some((key, repo))
        })
    }

    fn filter_key(&self, args: &Value) -> Result<Option<String>, McpError> {
        Ok(mcp::project_arg(args)?.and_then(|p| self.resolve_project(&p)).map(|(key, _)| key))
    }

    pub(crate) fn mcp_roster(&self) -> Result<Value, McpError> {
        self.mcp_snapshot(mcp::roster)
    }

    pub(crate) fn mcp_events(&self, args: &Value) -> Result<Value, McpError> {
        self.mcp_entitled()?;
        let key = self.filter_key(args)?;
        self.mcp_snapshot(|snap| mcp::events(snap, args, key.as_deref()))
    }

    /// Block up to `wait` for an event after `since` that fits `filter`; `{matched:false, since}` when none came.
    pub(crate) fn mcp_wait(&self, filter: &Value, since: u64, wait: Duration) -> Result<Value, McpError> {
        self.mcp_entitled()?;
        let key = self.filter_key(filter)?;
        let parsed = mcp::parse_filter(filter, key.as_deref())?;
        let deadline = std::time::Instant::now() + wait;
        loop {
            if let Some(found) = self.mcp_snapshot(|snap| mcp::wait_poll(snap, &parsed, since))? {
                return Ok(found);
            }
            if std::time::Instant::now() >= deadline {
                return Ok(json!({ "matched": false, "since": since }));
            }
            std::thread::sleep(Duration::from_millis(150));
        }
    }

    /// **Draft** "Tell the team?" for an agent. Adds an unsent draft and tells the cockpit; sends nothing.
    pub(crate) fn mcp_notify(&self, args: &Value, session_id: &str) -> Result<Value, McpError> {
        self.mcp_entitled()?;
        let plan = mcp::NotifyPlan::parse(args)?;
        let (key, repo) = self.resolve_project(&plan.project).ok_or_else(|| McpError::project_unknown(&plan.project))?;
        let commit = if plan.kind == TeamEventKind::Pushed {
            let branch = plan.branch.as_deref().unwrap_or_default();
            Some(mcp::verify_push(&repo, branch, plan.commit.as_deref())?)
        } else {
            None
        };
        let added = {
            let mut inner = self.inner.lock();
            let removed = inner.removed || inner.transport.as_ref().is_some_and(|t| t.lost_access());
            mcp::entitled(&mcp::Snapshot {
                config: &inner.config,
                session: inner.session.as_ref(),
                removed,
                read_error: inner.read_error.as_deref(),
                store: &inner.store,
            })?;
            let draft = mcp::build_draft(&inner.config, &key, &repo.to_string_lossy(), &plan, commit, now_ms());
            let added = mcp::add_agent_draft(&mut inner.store, draft)?;
            self.save(&inner);
            added
        };
        audit::record(
            Kind::TeamAction,
            Who::Agent(session_id.to_string()),
            "An agent drafted a Tell the team? card (nothing was sent)",
            json!({ "draft": added.draft.id, "kind": added.draft.event.kind.as_str() }),
        );
        if added.created {
            self.announce_draft(&added.draft);
        }
        self.changed();
        Ok(mcp::notify_reply(&added))
    }
}

fn mcp_service() -> Result<&'static Arc<Service>, McpError> {
    service().map_err(McpError::unavailable)
}

/// `team_roster`.
pub fn mcp_roster() -> Result<Value, McpError> {
    mcp_service()?.mcp_roster()
}

/// `team_events`.
pub fn mcp_events(args: &Value) -> Result<Value, McpError> {
    mcp_service()?.mcp_events(args)
}

/// `team_wait`, one bounded block (the MCP shim repeats it up to the caller's timeout).
pub fn mcp_wait(filter: &Value, since: u64, wait: Duration) -> Result<Value, McpError> {
    mcp_service()?.mcp_wait(filter, since, wait)
}

/// `team_notify`: a draft only.
pub fn mcp_notify(args: &Value, session_id: &str) -> Result<Value, McpError> {
    mcp_service()?.mcp_notify(args, session_id)
}

// ----------------------------------------------------------------------------------- presence

impl Service {
    /// Tell the team where I am, at most once a minute (or at once when it changes), within what I chose to share
    /// (`presence::share`). Nothing goes while the cockpit reports nothing, or while the level is `nothing`.
    fn beat_presence(&self, config: &TeamConfig, now: u64) {
        let (plan, session, transport) = {
            let inner = self.inner.lock();
            let report = inner.report.as_ref().map(|(r, at)| (r, *at));
            let plan = presence::plan_beat(config.share_level, &config.share_exclude, report, inner.last_beat.as_ref(), now);
            (plan, inner.session.clone(), inner.transport.clone())
        };
        let shared = match plan {
            presence::Beat::Nothing => return,
            presence::Beat::Send(shared) => shared,
            presence::Beat::Gone => presence::Shared { state: presence::State::Gone, project: None, title: None, running: 0, waiting: 0 },
        };
        let (Some(session), Some(transport)) = (session, transport) else { return };
        let (Ok(member), Ok(device)) = (session.my_member(), session.my_device()) else { return };
        let event = presence::build_event(session.team(), &member, &device, &config.me.name, &shared, now);
        match seal_and_send(self, &session, transport.as_ref(), &event) {
            Ok(()) => self.inner.lock().last_beat = Some(presence::Sent { shared, at_ms: now }),
            // A failed send is tried again on the next tick.
            Err(error) => tracing::debug!(%error, "team: presence not sent"),
        }
    }
}

// ------------------------------------------------------------------------------------- the shelf

/// Who I am on the team and who else is on it, for the Shelf tab and for sending to it.
#[derive(Debug, Clone)]
pub struct ShelfCtx {
    pub team: String,
    pub member: String,
    pub device: String,
    pub name: String,
    /// (member id, name), me included.
    pub members: Vec<(String, String)>,
    /// `shelf.json` in the team folder.
    pub file: PathBuf,
}

pub fn shelf_ctx() -> Result<ShelfCtx, String> {
    let svc = service()?;
    let inner = svc.inner.lock();
    if !inner.config.enabled || !inner.config.is_active() {
        return Err("Join or start a team first.".into());
    }
    let session = inner.session.as_ref().ok_or("Join a team first.")?;
    Ok(ShelfCtx {
        team: session.team().to_string(),
        member: session.my_member()?,
        device: session.my_device()?,
        name: inner.config.me.name.clone(),
        members: session.roster.members.iter().map(|m| (m.id.clone(), event::clean_text(&m.display, 40))).collect(),
        file: svc.dir.join(super::shelf::FILE),
    })
}

/// Seal and send one shelf event (a suggestion, or my list of ids). A sentence when it cannot go.
pub fn shelf_send(build: impl FnOnce(&ShelfCtx, u64) -> TeamEvent) -> Result<(), String> {
    let svc = service()?;
    svc.keep_roster_fresh(now_ms(), SEND_FRESH_MS);
    let ctx = shelf_ctx()?;
    let (transport, session) = {
        let inner = svc.inner.lock();
        (inner.transport.clone().ok_or("Team is off. Turn it on in Settings first.")?, inner.session.clone().ok_or("Join a team first.")?)
    };
    let event = build(&ctx, now_ms());
    seal_and_send(svc, &session, transport.as_ref(), &event)
}

/// A change the cockpit should look at (a suggestion arrived, the list of who has what changed).
pub fn shelf_changed() {
    if let Ok(svc) = service() {
        svc.changed();
    }
}

impl Service {
    /// Tell the team which shelf items I have (ids only): when the list changed, and now and then so a
    /// teammate who joined later learns it. Nothing goes while the list was never sent and is empty.
    fn beat_shelf(&self, config: &TeamConfig, now: u64) {
        let (session, transport) = {
            let inner = self.inner.lock();
            (inner.session.clone(), inner.transport.clone())
        };
        let (Some(session), Some(transport)) = (session, transport) else { return };
        let file = self.dir.join(super::shelf::FILE);
        let ids = super::shelf::store::read(&file).my_have();
        if !super::shelf::store::have_due(&ids, now) {
            return;
        }
        let (Ok(member), Ok(device)) = (session.my_member(), session.my_device()) else { return };
        let event = super::shelf::inbound::have_event(session.team(), &member, &device, &config.me.name, ids.clone(), now);
        match seal_and_send(self, &session, transport.as_ref(), &event) {
            Ok(()) => super::shelf::store::have_sent(ids, now),
            Err(error) => tracing::debug!(%error, "team: shelf list not sent"),
        }
    }
}

/// The cockpit's facts about me (every 30 s and on change). What goes out is decided by `presence::share`.
pub fn presence_report(report: presence::Report) -> Result<(), String> {
    let svc = service()?;
    svc.inner.lock().report = Some((report, now_ms()));
    svc.poke();
    Ok(())
}

/// What I share, as the Team page shows it.
pub fn share_view() -> Result<presence::ShareView, String> {
    let svc = service()?;
    let inner = svc.inner.lock();
    Ok(presence::ShareView { level: inner.config.share_level, exclude: inner.config.share_exclude.clone() })
}

/// "Share what I am doing": the level and the projects kept private. Saved, and the next beat follows it.
pub fn share_set(level: presence::ShareLevel, exclude: Vec<String>) -> Result<presence::ShareView, String> {
    let svc = service()?;
    let mut next = svc.inner.lock().config.clone();
    next.share_level = level;
    next.share_exclude = presence::clean_exclude(exclude);
    save_config(svc, next)?;
    svc.poke();
    svc.changed();
    share_view()
}

// ---------------------------------------------------------------------- what the cockpit reads

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaneChoice {
    pub pane_id: String,
    pub label: String,
    pub status: String,
    pub title: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CardView {
    #[serde(flatten)]
    pub card: Card,
    /// My copy of the project, when I have one.
    pub local: Option<LocalFacts>,
    /// Agent panes open in that project, for "Queue my agent".
    pub panes: Vec<PaneChoice>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberView {
    pub id: String,
    pub name: String,
    pub roles: Vec<Role>,
    pub admin: bool,
    pub me: bool,
    pub github: Option<String>,
    pub github_confirmed: bool,
    pub devices: usize,
    /// The member's computers by name (Request usage and the pings list them).
    pub device_list: Vec<DeviceView>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceView {
    pub id: String,
    pub name: String,
    /// This computer.
    pub current: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JoinView {
    pub id: String,
    pub name: String,
    pub github: Option<String>,
    pub device: String,
    pub received_at_ms: u64,
    /// More than one person used this invite's code.
    pub warning: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamView {
    pub enabled: bool,
    pub active: bool,
    pub me: String,
    /// Teammates' names (not me).
    pub members: Vec<String>,
    pub transport: Option<&'static str>,
    /// `live`, `polling`, `connecting`, `denied` or `offline`.
    pub link: Option<&'static str>,
    /// What the link is doing right now (relay only): host, step, last failure kind, retry countdown.
    pub link_detail: Option<transport::LinkDetail>,
    pub error: Option<String>,
    /// The "You're no longer on this team" message is showing: the Inbox offers "Dismiss", which forgets the team on this PC.
    pub removed: bool,
    /// Messages from teammates known to be missing (gap detection).
    pub missing: u64,
    pub drafts: Vec<Draft>,
    pub cards: Vec<CardView>,
    pub jobs: Vec<Job>,
    /// Where teammates are (memory only; a teammate who shares nothing is simply absent).
    pub presence: Vec<presence::View>,
    /// What I share about myself.
    pub share: presence::ShareView,
}

/// Facts behind a "removed" or "refused" line, so a live test can tell a real removal from a stale team file.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Why {
    pub team_saved: bool,
    /// This computer's device is on the saved team list.
    pub on_roster: bool,
    /// The removal message is showing.
    pub removed: bool,
    /// Plain kind of the last failed roster look (`problem_kind`), or none.
    pub last_check: Option<&'static str>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigView {
    pub enabled: bool,
    /// Team id, empty when not on a team.
    pub team: String,
    pub team_name: String,
    pub relay: String,
    pub folder: String,
    pub name: String,
    pub projects: Vec<String>,
    /// `POTATO_WORKSPACE_PROFILE`, when this is not the default app.
    pub profile: Option<String>,
    /// `team.json` is there but could not be read.
    pub read_error: Option<String>,
    pub error: Option<String>,
    /// "Why am I seeing this?": plain facts for a removal or a refused link.
    pub why: Why,
    /// Waiting for the admin's yes.
    pub joining: Option<String>,
    pub admin: bool,
    pub members: Vec<MemberView>,
    /// Join requests waiting for my yes or no (admin).
    pub joins: Vec<JoinView>,
    pub epoch: u64,
    /// Where keys are kept ("Windows Credential Manager").
    pub key_store: &'static str,
    pub transport: Option<&'static str>,
    pub link: Option<&'static str>,
}

fn config_view(svc: &Service, inner: &Inner) -> ConfigView {
    let session = inner.session.as_ref();
    let roster = session.map(|s| &s.roster);
    // After a removal the session cannot name me; this PC's saved device key still finds me on the list, so I am never shown as someone else.
    let my_device = session.and_then(|s| s.my_device().ok()).unwrap_or_else(|| inner.config.device.clone());
    let me = session
        .and_then(|s| s.my_member().ok())
        .filter(|m| !m.is_empty())
        .or_else(|| roster.and_then(|r| r.members.iter().find(|m| !my_device.is_empty() && m.devices.iter().any(|d| d.id == my_device)).map(|m| m.id.clone())))
        .unwrap_or_default();
    let members = roster
        .map(|r| {
            r.members
                .iter()
                .map(|m| MemberView {
                    id: m.id.clone(),
                    name: m.display.clone(),
                    roles: m.roles.clone(),
                    admin: r.is_admin(&m.id),
                    me: m.id == me,
                    github: m.github.clone(),
                    github_confirmed: m.github_confirmed,
                    devices: m.devices.len(),
                    device_list: m.devices.iter().map(|d| DeviceView { id: d.id.clone(), name: d.name.clone(), current: d.id == my_device }).collect(),
                })
                .collect()
        })
        .unwrap_or_default();
    ConfigView {
        enabled: inner.config.enabled,
        team: inner.config.team.clone(),
        team_name: roster.map(|r| r.name.clone()).unwrap_or_else(|| inner.config.name.clone()),
        relay: inner.config.relay.clone(),
        folder: inner.config.folder.clone(),
        name: inner.config.me.name.clone(),
        projects: inner.config.projects.clone(),
        profile: crate::app_paths::profile(),
        read_error: inner.read_error.clone(),
        error: visible_error(inner),
        why: Why {
            team_saved: inner.config.has_team(),
            on_roster: device_on_roster(&inner.config, roster),
            removed: shows_removed(inner),
            last_check: inner.last_refresh_kind,
        },
        joining: inner.config.join.as_ref().map(|j| j.link.name.clone()),
        admin: roster.is_some_and(|r| r.is_admin(&me)),
        members,
        joins: inner
            .store
            .joins
            .iter()
            .map(|p| JoinView {
                id: p.id.clone(),
                name: event::clean_text(&p.request.display, 40),
                github: p.request.github.clone(),
                device: event::clean_text(&p.request.device.name, 40),
                received_at_ms: p.received_at_ms,
                warning: p.warning.clone(),
            })
            .collect(),
        epoch: roster.map(|r| r.epoch).unwrap_or(0),
        key_store: svc.keystore.label(),
        transport: inner.transport.as_ref().map(|t| t.kind()),
        link: inner.transport.as_ref().map(|t| t.status()),
    }
}

pub fn view() -> Result<TeamView, String> {
    let svc = service()?;
    let (config, store, transport, link, link_detail, error, removed, names, presence_views) = {
        let mut inner = svc.inner.lock();
        // People who are no longer on the roster do not show.
        let on_roster: HashSet<String> = inner.session.as_ref().map(|s| s.roster.members.iter().map(|m| m.id.clone()).collect()).unwrap_or_default();
        inner.presence.retain_members(|m| on_roster.contains(m));
        let me = inner.session.as_ref().and_then(|s| s.my_member().ok()).unwrap_or_default();
        let names: Vec<String> = inner
            .session
            .as_ref()
            .map(|s| s.roster.members.iter().filter(|m| m.id != me).map(|m| m.display.clone()).collect())
            .unwrap_or_default();
        (
            inner.config.clone(),
            inner.store.clone(),
            inner.transport.as_ref().map(|t| t.kind()),
            inner.transport.as_ref().map(|t| t.status()),
            inner.transport.as_ref().and_then(|t| t.detail()),
            visible_error(&inner).or_else(|| inner.read_error.clone()),
            shows_removed(&inner),
            names,
            inner.presence.views(now_ms()),
        )
    };
    let panes = svc.pane_facts();
    let titles: HashMap<String, Option<String>> =
        svc.registry.lock().list().into_iter().map(|p| (p.id, p.title)).collect();
    let mut cards = Vec::new();
    for card in store.cards.iter().rev().filter(|c| c.state != CardState::Dismissed).take(30) {
        let repo = svc.repo_for_key(&config, &card.event.project.key);
        let local = repo.as_deref().map(|r| actions::local_facts(r, &card.event));
        let choices = repo
            .as_deref()
            .map(|r| {
                panes
                    .iter()
                    .filter(|(_, f)| f.is_agent && crate::project_path::workspace_covers(r, Path::new(&f.cwd)))
                    .filter(|(_, f)| crate::worktrees::origin_of_cwd(&f.cwd).is_none())
                    .map(|(id, f)| PaneChoice {
                        pane_id: id.clone(),
                        label: f.label.clone(),
                        status: f.status.clone(),
                        title: titles.get(id).cloned().flatten(),
                    })
                    .collect()
            })
            .unwrap_or_default();
        cards.push(CardView { card: card.clone(), local, panes: choices });
    }
    Ok(TeamView {
        enabled: config.enabled,
        active: config.is_active(),
        me: config.me.name.clone(),
        members: names,
        transport,
        link,
        link_detail,
        error,
        removed,
        missing: store.seq.missing(),
        drafts: store.drafts.iter().rev().cloned().collect(),
        cards,
        jobs: store.jobs.iter().rev().filter(|j| j.state != JobState::Discarded).cloned().collect(),
        presence: presence_views,
        share: presence::ShareView { level: config.share_level, exclude: config.share_exclude.clone() },
    })
}

pub fn config_get() -> Result<ConfigView, String> {
    let svc = service()?;
    let inner = svc.inner.lock();
    Ok(config_view(svc, &inner))
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigInput {
    pub enabled: bool,
    #[serde(default)]
    pub projects: Vec<String>,
}

fn save_config(svc: &Service, next: TeamConfig) -> Result<(), String> {
    config::save(&config::path_in(&svc.dir), &next)?;
    let mut inner = svc.inner.lock();
    inner.config = next;
    inner.read_error = None;
    Ok(())
}

/// "Try again" on the Team page's link line: start the relay link again. The team's admin whose relay has forgotten the team first
/// sets it up there again (`membership::set_up_again`). Returns the state the page reads next.
pub fn reconnect() -> Result<TeamView, String> {
    let svc = service()?;
    let (session, transport) = {
        let inner = svc.inner.lock();
        (inner.session.clone(), inner.transport.clone())
    };
    let mut failed = None;
    if let (Some(session), Some(transport)) = (session, transport) {
        match membership::set_up_again(&session.roster, &svc.keystore, transport.as_ref()) {
            Ok(true) => {
                tracing::info!(team = %session.roster.team, "team: the relay had forgotten the team; set it up there again");
                audit::record(Kind::TeamRoleChanged, Who::Desktop, "You set the team up again on its relay", json!({ "team": session.roster.team }));
            }
            Ok(false) => {}
            Err(error) => {
                tracing::warn!(%error, "team: could not set the team up again on the relay");
                failed = Some(error);
            }
        }
    }
    svc.restart();
    // The link is started again either way; a failed repair is told to the person (the page shows it).
    match failed {
        Some(error) => Err(error),
        None => view(),
    }
}

/// The relay on this PC stops once the team is saved on another address.
fn drop_own_relay_unless_used(next: &mut TeamConfig) {
    if next.own_relay && !super::own_relay::is_own(&next.relay) {
        next.own_relay = false;
        super::own_relay::disable();
    }
}

/// Start the relay on this PC for the person's own domain, and keep it on across app starts.
pub fn my_domain_enable() -> Result<super::own_relay::MyDomain, String> {
    let svc = service()?;
    let domain = super::own_relay::my_domain()
        .ok_or("Set up your own domain first: Connect > Devices > My domain > Direct, then Check.")?;
    let mut next = svc.inner.lock().config.clone();
    super::own_relay::enable(&svc.dir)?;
    if let Err(error) = super::own_relay::check_public(&domain.address) {
        if !next.own_relay {
            super::own_relay::disable();
        }
        return Err(error);
    }
    next.own_relay = true;
    save_config(svc, next)?;
    Ok(domain)
}

/// "Move this team to <relay>" (admin): the team's relay is gone, so the saved address is changed to a relay that answers its health
/// check, and the team is registered there with the same steps as "set the team up again". Teammates keep the old address until they
/// get a fresh invite from the new relay (there is no automatic move for them).
pub fn move_relay(relay: &str) -> Result<TeamView, String> {
    let svc = service()?;
    admin_session(svc)?;
    let base = super::transport::relay::normalize_relay_url(relay)?;
    // The relay on this PC is asked directly; the saved address stays the public one.
    super::transport::relay::check_health(&super::own_relay::dial_for(&base))?;
    let mut next = svc.inner.lock().config.clone();
    if next.relay.trim().is_empty() {
        return Err("This team does not use a relay.".into());
    }
    if next.relay == base {
        return Err("The team is already on that relay.".into());
    }
    next.relay = base;
    let mut next = next.normalized()?;
    drop_own_relay_unless_used(&mut next);
    save_config(svc, next)?;
    // The new address is in use before the team is set up on it: `reconnect` registers the team on the running transport.
    svc.restart();
    reconnect()
}

/// The Labs switch and the extra project folders.
pub fn config_set(input: ConfigInput) -> Result<ConfigView, String> {
    let svc = service()?;
    let mut next = svc.inner.lock().config.clone();
    next.enabled = input.enabled;
    next.projects = input.projects;
    let next = next.normalized()?;
    // Team switched off: nothing is served on the person's domain.
    if next.own_relay {
        if next.enabled {
            super::own_relay::enable(&svc.dir)?;
        } else {
            super::own_relay::disable();
        }
    }
    save_config(svc, next)?;
    svc.restart();
    config_get()
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateInput {
    pub team_name: String,
    pub name: String,
    #[serde(default)]
    pub relay: String,
    #[serde(default)]
    pub folder: String,
}

/// **Create a team**: I am its admin.
pub fn create(input: CreateInput) -> Result<ConfigView, String> {
    let svc = service()?;
    if svc.inner.lock().session.is_some() {
        return Err("This computer is already on a team. Leave it first.".into());
    }
    let mut next = svc.inner.lock().config.clone();
    next.name = input.team_name;
    next.me.name = input.name;
    next.relay = input.relay;
    next.folder = input.folder;
    let mut next = next.normalized()?;
    if next.name.is_empty() {
        return Err("Name the team first.".into());
    }
    if next.me.name.is_empty() {
        return Err("Type your name first; teammates see it on their cards.".into());
    }
    if next.relay.is_empty() == next.folder.is_empty() {
        return Err("Pick a relay or a shared folder.".into());
    }
    let roster = membership::create_team(&next.name, &next.me.name, &svc.keystore, |team| make_transport(&next, team, &svc.keystore), now_ms())?;
    save_roster(&svc.dir, &roster)?;
    next.team = roster.team.clone();
    next.root = roster.root.clone();
    next.salt = roster.salt.clone();
    next.me.id = roster.root.clone();
    next.device = svc.keystore.device_sign().map(|k| super::crypto::key_id(&k))?;
    next.enabled = true;
    next.join = None;
    next.was_on_team = true;
    {
        let mut inner = svc.inner.lock();
        inner.store = TeamStore::default();
        inner.removed = false;
        inner.session = Some(Session::new(roster.clone(), svc.keystore.clone()));
        svc.save(&inner);
    }
    drop_own_relay_unless_used(&mut next);
    save_config(svc, next)?;
    audit::record(Kind::TeamRoleChanged, Who::Desktop, &format!("You created the team {}", roster.name), json!({ "team": roster.team }));
    svc.restart();
    config_get()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InviteView {
    pub link: String,
    /// `ABCD-EFGH`.
    pub code: String,
    pub expires_at_ms: u64,
    /// The one-time link on the Potato Worker (`https://<worker>/join/<code>`), when the relay can make one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub join_url: Option<String>,
    /// Why there is no one-time link: `update-worker` (an older deploy), or a short plain sentence.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub join_url_note: Option<String>,
}

/// How long an invite made with a one-time link on the Worker works (the Worker caps it at the same).
pub const INVITE_LINK_TTL_MS: u64 = 24 * 60 * 60 * 1000;

/// **Invite**: a new link and code (admin).
pub fn create_invite() -> Result<InviteView, String> {
    let svc = service()?;
    let (session, config) = {
        let inner = svc.inner.lock();
        (inner.session.clone().ok_or("Create a team first.")?, inner.config.clone())
    };
    if !session.my_member().is_ok_and(|m| session.roster.is_admin(&m)) {
        return Err("Only the team's admin can invite people.".into());
    }
    let now = now_ms();
    let (mut inv, code) = invite::new_invite(now);
    svc.keystore.set_invite_code(&config.team, &inv.id, &code)?;
    let link = membership::invite_link(&session.roster, &svc.keystore, Some(&config.relay), Some(&config.folder), &inv.id)?;
    let mut view = InviteView {
        link: link.to_url(),
        code: invite::show_code(&code),
        expires_at_ms: inv.expires_ms,
        join_url: None,
        join_url_note: None,
    };
    // The relay on this PC makes no one-time links: the pasted invite is the way in.
    // A relay that is a Potato Worker can hold the invite behind one link that works once. The invite then
    // lives as long as the link (24 hours); the owner still approves every join.
    if !config.relay.trim().is_empty() && !super::own_relay::is_own(&config.relay) {
        let request = transport::InviteLinkRequest {
            payload: serde_json::json!({ "link": view.link, "code": view.code }).to_string(),
            team_name: link.name.clone(),
            inviter: config.me.name.clone(),
            ttl_ms: INVITE_LINK_TTL_MS,
        };
        match make_transport(&config, &config.team, &svc.keystore).and_then(|t| t.publish_invite_link(&request).map_err(|e| e.0)) {
            Ok(Some(made)) => {
                inv.expires_ms = made.expires_at_ms.max(now);
                view.expires_at_ms = inv.expires_ms;
                view.join_url = Some(made.url);
            }
            Ok(None) => {}
            Err(e) if e == transport::UPDATE_WORKER => view.join_url_note = Some(transport::UPDATE_WORKER.to_string()),
            Err(e) => {
                tracing::info!(error = %e, "team: no one-time invite link; the pasted invite still works");
                view.join_url_note = Some("The relay could not make a one-time link. This invite still works.".into());
            }
        }
    }
    {
        let mut inner = svc.inner.lock();
        for closed in inner.store.invites.iter().filter(|i| !i.is_open(now)) {
            let _ = svc.keystore.forget_invite(&config.team, &closed.id);
        }
        inner.store.invites.retain(|i| i.is_open(now));
        inner.store.invites.push(inv);
        inner.last_join_poll_ms = 0;
        svc.save(&inner);
    }
    svc.poke();
    Ok(view)
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JoinInput {
    pub link: String,
    pub code: String,
    pub name: String,
    #[serde(default)]
    pub github: Option<String>,
}

/// **Join a team** with a link and a code; then wait for the admin.
pub fn join(input: JoinInput) -> Result<ConfigView, String> {
    let svc = service()?;
    if svc.inner.lock().session.is_some() {
        return Err("This computer is already on a team. Leave it first.".into());
    }
    let link = InviteLink::parse(&input.link)?;
    let code = invite::normalize_code(&input.code);
    if code.len() != invite::CODE_LEN {
        return Err("The code has 8 letters and digits.".into());
    }
    let name = event::clean_text(&input.name, 40);
    if name.is_empty() {
        return Err("Type your name first; teammates see it on their cards.".into());
    }
    let mut next = svc.inner.lock().config.clone();
    next.relay = link.relay.clone().unwrap_or_default();
    next.folder = link.folder.clone().unwrap_or_default();
    next.me.name = name.clone();
    let mut next = next.normalized()?;
    let transport = make_transport(&next, &link.team, &svc.keystore)?;
    let now = now_ms();
    membership::send_join(&link, &code, &name, input.github.clone(), &svc.keystore, transport.as_ref(), now)?;
    next.team = link.team.clone();
    next.name = link.name.clone();
    next.root = link.root.clone();
    next.salt = link.salt.clone();
    next.me.id = svc.keystore.member().map(|k| super::crypto::key_id(&k))?;
    next.device = svc.keystore.device_sign().map(|k| super::crypto::key_id(&k))?;
    next.github = input.github.filter(|g| !g.trim().is_empty());
    next.enabled = true;
    next.join = Some(config::PendingJoin { link, sent_at_ms: now });
    {
        let mut inner = svc.inner.lock();
        inner.store = TeamStore::default();
        inner.session = None;
        inner.last_join_poll_ms = 0;
        svc.save(&inner);
    }
    drop_own_relay_unless_used(&mut next);
    save_config(svc, next)?;
    svc.restart();
    config_get()
}

/// Stop waiting for the admin, or leave the team: forget it on this computer.
pub fn leave() -> Result<ConfigView, String> {
    let svc = service()?;
    let (team, epoch) = {
        let inner = svc.inner.lock();
        (inner.config.team.clone(), inner.session.as_ref().map(|s| s.roster.epoch).unwrap_or(1))
    };
    let mut next = svc.inner.lock().config.clone();
    next.team.clear();
    next.name.clear();
    next.root.clear();
    next.salt.clear();
    next.join = None;
    next.enabled = false;
    next.own_relay = false;
    super::own_relay::disable();
    save_config(svc, next)?;
    svc.keystore.forget_team(&team, epoch);
    for invite in svc.inner.lock().store.invites.iter() {
        let _ = svc.keystore.forget_invite(&team, &invite.id); // old per-invite entries never leave on their own
    }
    let _ = std::fs::remove_file(roster_path(&svc.dir));
    {
        let mut inner = svc.inner.lock();
        inner.session = None;
        inner.removed = false;
        inner.error = None;
        inner.store = TeamStore::default();
        svc.save(&inner);
    }
    audit::record(Kind::TeamRoleChanged, Who::Desktop, "You left the team on this computer", json!({ "team": team }));
    svc.restart();
    config_get()
}

fn admin_session(svc: &Service) -> Result<(Session, Arc<dyn TeamTransport>), String> {
    let inner = svc.inner.lock();
    let session = inner.session.clone().ok_or("Create a team first.")?;
    let transport = inner.transport.clone().ok_or("Team is off. Turn it on first.")?;
    if !session.my_member().is_ok_and(|m| session.roster.is_admin(&m)) {
        return Err("Only the team's admin can do that.".into());
    }
    Ok((session, transport))
}

fn next_seq(svc: &Service) -> u64 {
    let mut inner = svc.inner.lock();
    inner.store.next_seq += 1;
    let seq = inner.store.next_seq;
    svc.save(&inner);
    seq
}

/// **Let them in** (admin).
pub fn approve_join(join_id: &str) -> Result<ConfigView, String> {
    let svc = service()?;
    let (mut session, transport) = admin_session(svc)?;
    let pending = svc.inner.lock().store.joins.iter().find(|p| p.id == join_id).cloned().ok_or("That request is gone.")?;
    let now = now_ms();
    membership::approve(&mut session.roster, &pending.request, &svc.keystore, transport.as_ref(), now)?;
    save_roster(&svc.dir, &session.roster)?;
    let seq = next_seq(svc);
    if let Err(error) = membership::announce(&session, seq, transport.as_ref(), now) {
        tracing::warn!(%error, "team: couldn't nudge the team about the new member");
    }
    {
        let mut inner = svc.inner.lock();
        inner.store.joins.retain(|p| p.id != join_id);
        if let Some(i) = inner.store.invites.iter_mut().find(|i| i.id == pending.request.invite) {
            i.used = true;
        }
        inner.session = Some(session.clone());
        svc.save(&inner);
    }
    let team = session.team().to_string();
    let _ = svc.keystore.forget_invite(&team, &pending.request.invite);
    audit::record(
        Kind::TeamJoined,
        Who::Desktop,
        &format!("You let {} into the team", event::clean_text(&pending.request.display, 40)),
        json!({ "member": short_id(&pending.request.member), "github": pending.request.github }),
    );
    svc.changed();
    config_get()
}

/// **No** (admin): the request is dropped and its invite closed.
pub fn decline_join(join_id: &str) -> Result<ConfigView, String> {
    let svc = service()?;
    {
        let mut inner = svc.inner.lock();
        let Some(pending) = inner.store.joins.iter().find(|p| p.id == join_id).cloned() else {
            return Err("That request is gone.".into());
        };
        inner.store.joins.retain(|p| p.id != join_id);
        if let Some(i) = inner.store.invites.iter_mut().find(|i| i.id == pending.request.invite) {
            i.used = true;
        }
        let team = inner.config.team.clone();
        let _ = svc.keystore.forget_invite(&team, &pending.request.invite);
        svc.save(&inner);
    }
    svc.changed();
    config_get()
}

/// **Remove** a member (admin). The team key rotates.
pub fn remove_member(member_id: &str) -> Result<ConfigView, String> {
    let svc = service()?;
    let (mut session, transport) = admin_session(svc)?;
    let name = session.roster.member(member_id).map(|m| m.display.clone()).ok_or("They aren't on the team.")?;
    let now = now_ms();
    let epoch = membership::remove(&mut session.roster, member_id, &svc.keystore, transport.as_ref(), now)?;
    save_roster(&svc.dir, &session.roster)?;
    svc.inner.lock().session = Some(session.clone());
    let seq = next_seq(svc);
    if let Err(error) = membership::announce(&session, seq, transport.as_ref(), now) {
        tracing::warn!(%error, "team: couldn't nudge the team about the removal");
    }
    audit::record(Kind::TeamRoleChanged, Who::Desktop, &format!("You removed {name} from the team"), json!({ "member": short_id(member_id) }));
    audit::record(Kind::TeamKeyRotated, Who::Desktop, "The team key was replaced", json!({ "epoch": epoch }));
    svc.changed();
    config_get()
}

/// **Confirm** a member's GitHub login (admin), after checking it is theirs.
pub fn confirm_github(member_id: &str) -> Result<ConfigView, String> {
    let svc = service()?;
    let (mut session, transport) = admin_session(svc)?;
    let now = now_ms();
    membership::confirm_github(&mut session.roster, member_id, &svc.keystore, transport.as_ref(), now)?;
    save_roster(&svc.dir, &session.roster)?;
    svc.inner.lock().session = Some(session.clone());
    let seq = next_seq(svc);
    if let Err(error) = membership::announce(&session, seq, transport.as_ref(), now) {
        tracing::warn!(%error, "team: couldn't nudge the team about the confirmed login");
    }
    audit::record(Kind::TeamRoleChanged, Who::Desktop, "You confirmed a teammate's GitHub login", json!({ "member": short_id(member_id) }));
    svc.changed();
    config_get()
}

/// "I've seen it": forget the missing-updates warning.
pub fn clear_gaps() -> Result<(), String> {
    let svc = service()?;
    let mut inner = svc.inner.lock();
    inner.store.seq.clear_gaps();
    svc.save(&inner);
    drop(inner);
    svc.changed();
    Ok(())
}

/// **Tell the team**: seal and send the draft, with my note. The one place a push leaves this
/// computer.
pub fn send(draft_id: &str, note: Option<String>) -> Result<(), String> {
    send_via(service()?, draft_id, note)
}

/// [`send`] on a given service (the tests run their own).
fn send_via(svc: &Arc<Service>, draft_id: &str, note: Option<String>) -> Result<(), String> {
    svc.keep_roster_fresh(now_ms(), SEND_FRESH_MS);
    let (mut draft, transport, session) = {
        let mut inner = svc.inner.lock();
        let transport = inner.transport.clone().ok_or("Team is off. Turn it on in Settings first.")?;
        let session = inner.session.clone().ok_or("Join a team first.")?;
        let draft = inner.store.take_draft(draft_id).ok_or("That update was already sent or dismissed.")?;
        (draft, transport, session)
    };
    // The note the person's card shows is the one that goes: `Some` replaces the draft's own note
    // (an empty one removes it); `None` leaves it as drafted.
    if let Some(n) = note {
        draft.event.note = Some(event::clean_text(&n, event::MAX_NOTE_CHARS)).filter(|n| !n.is_empty());
    }
    if draft.event.kind == TeamEventKind::Note && draft.event.note.is_none() {
        // Teammates' apps drop a note without text: don't send an envelope nobody can show.
        let mut inner = svc.inner.lock();
        inner.store.add_draft(draft);
        return Err("A note needs some text.".into());
    }
    draft.event.at_ms = now_ms();
    draft.event.team = session.team().to_string();
    if !svc.inner.lock().store.mark_sent(&draft.event, now_ms()) {
        // War Room dedupe: this PR or commit already went out (the draft is gone either way).
        tracing::info!(event = %draft.event.id, "team: already sent, skipped");
        let inner = svc.inner.lock();
        svc.save(&inner);
        drop(inner);
        svc.changed();
        return Ok(());
    }
    if let Err(error) = seal_and_send(svc, &session, transport.as_ref(), &draft.event) {
        let mut inner = svc.inner.lock();
        if let Some(identity) = event::war_room_id(&draft.event) {
            inner.store.sent.remove(&identity);
        }
        inner.store.add_draft(draft);
        return Err(error);
    }
    tracing::info!(event = %draft.event.id, "team.sent");
    audit::record(
        Kind::TeamSent,
        Who::Desktop,
        &format!("You told the team: {}", draft.event.kind.as_str().replace('_', " ")),
        json!({ "event": draft.event.id, "kind": draft.event.kind.as_str() }),
    );
    let inner = svc.inner.lock();
    svc.save(&inner);
    drop(inner);
    svc.changed();
    Ok(())
}

/// Share an agent (`crate::capacity_proxy`): the live team session (verified roster and my keys), to seal a lend
/// item to one device.
pub(crate) fn capacity_session() -> Result<Session, String> {
    let svc = service()?;
    let inner = svc.inner.lock();
    inner.session.clone().ok_or_else(|| "Team is off. Turn it on in Settings first.".to_string())
}

/// Which transport the running team uses (`relay` or `folder`); None while Team is off.
pub(crate) fn transport_kind() -> Option<&'static str> {
    let svc = service().ok()?;
    let inner = svc.inner.lock();
    inner.transport.as_ref().map(|t| t.kind())
}

/// Share an agent: seal one `Payload::Capacity` with the team key and hand it to the relay.
pub(crate) fn capacity_send(payload: &Payload) -> Result<(), String> {
    let svc = service()?;
    let (session, transport) = {
        let inner = svc.inner.lock();
        let session = inner.session.clone().ok_or("Team is off. Turn it on in Settings first.")?;
        let transport = inner.transport.clone().ok_or("Team is off. Turn it on in Settings first.")?;
        (session, transport)
    };
    let seq = next_seq(svc);
    session.seal(payload, seq, now_ms()).and_then(|env| transport.send(&env).map_err(|e| e.0))
}

fn seal_and_send(svc: &Service, session: &Session, transport: &dyn TeamTransport, event: &TeamEvent) -> Result<(), String> {
    let seq = next_seq(svc);
    session
        .seal(&Payload::Event { event: event.clone() }, seq, now_ms())
        .and_then(|env| transport.send(&env).map_err(|e| e.0))
}

impl Service {
    /// War Room's instant path: send a draft without waiting for a click. If it can't go (offline,
    /// Team off), it stays as an ordinary "Tell the team?" draft and the catch-up path covers it.
    fn auto_send(self: &Arc<Self>, draft_id: &str) {
        match send_via(self, draft_id, None) {
            Ok(()) => tracing::info!(draft = %draft_id, "team: War Room event sent"),
            Err(error) => {
                tracing::info!(%error, draft = %draft_id, "team: War Room event not sent, kept as a draft");
                if let Some(draft) = self.inner.lock().store.drafts.iter().find(|d| d.id == draft_id).cloned() {
                    self.announce_draft(&draft);
                }
                self.changed();
            }
        }
    }
}

/// **Claim it** (`claim` = true) or **Release** on the red-default-branch banner: a small
/// `ci_claimed` / `ci_released` to the team, then the same rule here as on every teammate's app
/// (`store::apply_claim`: the earliest claim wins; only the claimant releases).
pub fn claim_ci(card_id: &str, claim: bool) -> Result<(), String> {
    let svc = service()?;
    svc.keep_roster_fresh(now_ms(), SEND_FRESH_MS);
    let (event, transport, session) = {
        let inner = svc.inner.lock();
        let transport = inner.transport.clone().ok_or("Team is off. Turn it on in Settings first.")?;
        let session = inner.session.clone().ok_or("Join a team first.")?;
        let card = inner.store.card(card_id).filter(|c| is_red_banner(c)).cloned().ok_or("That's no longer red.")?;
        if !claim && !card.claim.as_ref().is_some_and(|c| c.mine) {
            return Err("Only the person on it can release it.".into());
        }
        let now = now_ms();
        let kind = if claim { TeamEventKind::CiClaimed } else { TeamEventKind::CiReleased };
        let subject = Subject { branch: card.event.subject.branch.clone(), commit: card.event.subject.commit.clone(), ..Subject::default() };
        let event = TeamEvent {
            v: event::SCHEMA_VERSION,
            id: event::new_event_id(now),
            team: session.team().to_string(),
            project: card.event.project.clone(),
            actor: event::Actor {
                member: inner.config.me.id.clone(),
                device: inner.config.device.clone(),
                display: inner.config.me.name.clone(),
                agent: None,
            },
            kind,
            at_ms: now,
            dedupe_key: event::dedupe_key(&card.event.project.key, kind, &subject),
            subject,
            note: None,
            to: Vec::new(),
            tier_hint: Tier::Ambient,
            expires_at_ms: now + event::DEFAULT_TTL_MS,
            source: EventSource::Pm,
        };
        (event, transport, session)
    };
    seal_and_send(svc, &session, transport.as_ref(), &event)?;
    let mut inner = svc.inner.lock();
    apply_claim(&mut inner.store, &event, true);
    svc.save(&inner);
    drop(inner);
    svc.changed();
    Ok(())
}

pub fn dismiss_draft(draft_id: &str) -> Result<(), String> {
    let svc = service()?;
    let mut inner = svc.inner.lock();
    inner.store.take_draft(draft_id);
    svc.save(&inner);
    drop(inner);
    svc.changed();
    Ok(())
}

pub fn dismiss_card(card_id: &str) -> Result<(), String> {
    let svc = service()?;
    let mut inner = svc.inner.lock();
    if let Some(card) = inner.store.card_mut(card_id) {
        card.state = CardState::Dismissed;
    }
    svc.save(&inner);
    drop(inner);
    svc.changed();
    Ok(())
}

fn card_and_repo(svc: &Service, card_id: &str) -> Result<(Card, PathBuf), String> {
    let (card, config) = {
        let inner = svc.inner.lock();
        (inner.store.card(card_id).cloned().ok_or("That card is gone.")?, inner.config.clone())
    };
    let repo = svc
        .repo_for_key(&config, &card.event.project.key)
        .ok_or("This project isn't on this computer, or no pane has it open.")?;
    Ok((card, repo))
}

fn refusal_text(r: Refusal) -> String {
    r.message
}

fn audit_action(what: &str, detail: serde_json::Value, who: &Who) {
    audit::record(Kind::TeamAction, who.clone(), what, detail);
}

/// **Pull now** (fast-forward only).
pub fn pull(card_id: &str) -> Result<String, String> {
    pull_as(card_id, &Who::Desktop)
}

pub fn pull_as(card_id: &str, who: &Who) -> Result<String, String> {
    let svc = service()?;
    let (card, repo) = card_and_repo(svc, card_id)?;
    let message = actions::pull_now(&repo, &card.event).map_err(refusal_text)?;
    tracing::info!(card = %card_id, "team.action pull");
    audit_action("Pulled a teammate's push (fast-forward)", json!({ "card": card_id }), who);
    let mut inner = svc.inner.lock();
    if let Some(c) = inner.store.card_mut(card_id) {
        c.state = CardState::Pulled;
    }
    svc.save(&inner);
    drop(inner);
    svc.changed();
    Ok(message)
}

/// **Queue my agent**: an update of my current branch with the teammate's push, in a separate
/// copy, started when `pane_id` is not working (`when: "idle"`) or at once (`"now"`).
pub fn queue(card_id: &str, pane_id: &str, when: &str) -> Result<Job, String> {
    queue_as(card_id, pane_id, when, &Who::Desktop)
}

pub fn queue_as(card_id: &str, pane_id: &str, when: &str, who: &Who) -> Result<Job, String> {
    let svc = service()?;
    let (card, repo) = card_and_repo(svc, card_id)?;
    let facts = actions::local_facts(&repo, &card.event);
    if !facts.can_queue {
        return Err(facts.note.unwrap_or_else(|| "There's nothing to bring in here.".into()));
    }
    let pane = svc
        .registry
        .lock()
        .list()
        .into_iter()
        .find(|p| p.id == pane_id)
        .ok_or("That agent's pane is closed.")?;
    if !crate::tui::is_agent_backend(&pane.agent_type) {
        return Err("Pick an agent pane, not a shell.".into());
    }
    let label = crate::tui::descriptors()
        .into_iter()
        .find(|d| d.id == pane.agent_type)
        .map(|d| d.label)
        .unwrap_or_else(|| pane.agent_type.clone());
    let now = now_ms();
    let job = Job {
        id: uuid::Uuid::new_v4().to_string(),
        card_id: card.id.clone(),
        project: repo.to_string_lossy().into_owned(),
        pane_id: Some(pane.id.clone()),
        agent_type: pane.agent_type.clone(),
        agent_label: label,
        who: card.event.actor.display.clone(),
        their_branch: card.event.subject.branch.clone().unwrap_or_default(),
        commit: card.event.subject.commit.clone().unwrap_or_default(),
        note: card.event.note.clone(),
        into: facts.current_branch.clone().unwrap_or_default(),
        state: JobState::Waiting,
        handle: uuid::Uuid::new_v4().to_string(),
        copy_branch: None,
        conflicts: Vec::new(),
        agent_ran: false,
        stats: None,
        message: None,
        when: if when == "now" { "now".into() } else { "idle".into() },
        created_at_ms: now,
        updated_at_ms: now,
    };
    tracing::info!(card = %card_id, job = %job.id, "team.action queue");
    audit_action("Queued an agent to bring a teammate's push into a separate copy", json!({ "card": card_id, "job": job.id }), who);
    let mut inner = svc.inner.lock();
    inner.store.add_job(job.clone());
    if let Some(c) = inner.store.card_mut(card_id) {
        c.state = CardState::Queued;
    }
    svc.save(&inner);
    drop(inner);
    svc.changed();
    svc.poke();
    Ok(job)
}

fn job(svc: &Service, job_id: &str) -> Result<Job, String> {
    svc.inner.lock().store.jobs.iter().find(|j| j.id == job_id).cloned().ok_or_else(|| "That update is gone.".into())
}

/// Panes sitting inside the separate copy (the queued run's own pane): closed before the copy is
/// removed. The person's own panes are never touched.
fn close_copy_panes(svc: &Service, copy_path: &str) {
    let ids: Vec<String> = svc
        .registry
        .lock()
        .list()
        .into_iter()
        .filter(|p| crate::project_path::workspace_covers(Path::new(copy_path), Path::new(&p.cwd)))
        .map(|p| p.id)
        .collect();
    for id in ids {
        // Waits: the copy is removed right after, and a running shell would hold its folder.
        let _ = crate::pty::registry_kill_pane_and_wait(&svc.registry, &id, Some("worktree_closed"));
    }
}

/// **Start {agent}** on a queued merge that waits for the person (its agent would run commands
/// without asking): in a visible pane, so they can watch it and stop it. Desktop only.
pub fn start_job(job_id: &str) -> Result<(), String> {
    let svc = service()?;
    let job = job(svc, job_id)?;
    if job.state != JobState::NeedsStart {
        return Err("This update isn't waiting for you.".into());
    }
    if crate::worktrees::find_by_handle(&job.project, &job.handle).is_none() {
        return Err("The separate copy is gone.".into());
    }
    tracing::info!(job = %job_id, "team.action start: visible pane");
    audit_action(
        &format!("Started {} on a queued update, in a visible pane", job.agent_label),
        json!({ "job": job_id }),
        &Who::Desktop,
    );
    svc.update_job(job_id, |j| j.message = None);
    svc.launch_agent(&job, false);
    Ok(())
}

/// **Apply to my branch**: fast-forward only, local only.
pub fn apply(job_id: &str) -> Result<String, String> {
    apply_as(job_id, &Who::Desktop)
}

pub fn apply_as(job_id: &str, who: &Who) -> Result<String, String> {
    let svc = service()?;
    let job = job(svc, job_id)?;
    if job.state != JobState::Ready {
        return Err("This update isn't ready yet.".into());
    }
    let copy = crate::worktrees::find_by_handle(&job.project, &job.handle).ok_or("The separate copy is gone.")?;
    let repo = PathBuf::from(&job.project);
    actions::check_resolved(Path::new(&copy.path), &job.commit).map_err(refusal_text)?;
    let working = svc
        .pane_facts()
        .into_iter()
        .map(|(_, f)| f)
        .find(|f| {
            f.status == "running"
                && crate::project_path::workspace_covers(&repo, Path::new(&f.cwd))
                && !crate::project_path::workspace_covers(Path::new(&copy.path), Path::new(&f.cwd))
        })
        .map(|f| f.label);
    let message = match actions::apply(&repo, &job.into, &copy.branch, working.as_deref()) {
        Ok(m) => m,
        Err(refusal) => {
            if refusal.code == "BRANCH_MOVED" {
                svc.update_job(job_id, |j| j.message = Some(refusal.message.clone()));
            }
            return Err(refusal.message);
        }
    };
    close_copy_panes(svc, &copy.path);
    if let Err(error) = crate::worktrees::cleanup_merged(&copy) {
        tracing::warn!(error = %error.message, "team: copy not removed after apply");
    }
    let _ = crate::operations::close_worktree(&job.project, &job.handle, "merged");
    tracing::info!(job = %job_id, "team.action apply");
    audit_action(&format!("Applied a queued update to {} (fast-forward, nothing pushed)", job.into), json!({ "job": job_id }), who);
    svc.update_job(job_id, |j| {
        j.state = JobState::Applied;
        j.message = Some(message.clone());
    });
    Ok(message)
}

/// **Discard**: delete the separate copy and its branch.
pub fn discard(job_id: &str) -> Result<(), String> {
    discard_as(job_id, &Who::Desktop)
}

pub fn discard_as(job_id: &str, who: &Who) -> Result<(), String> {
    let svc = service()?;
    let job = job(svc, job_id)?;
    if job.state == JobState::Working {
        return Err("The agent is still working on it. Stop it first.".into());
    }
    if let Some(copy) = crate::worktrees::find_by_handle(&job.project, &job.handle) {
        close_copy_panes(svc, &copy.path);
        crate::worktrees::discard(&copy).map_err(|e| e.message)?;
        let _ = crate::operations::close_worktree(&job.project, &job.handle, "discarded");
    }
    tracing::info!(job = %job_id, "team.action discard");
    audit_action("Discarded a queued update", json!({ "job": job_id }), who);
    svc.update_job(job_id, |j| j.state = JobState::Discarded);
    Ok(())
}

/// The separate copy's changes, for **See changes** (the cockpit's Changes view).
pub fn diff(job_id: &str) -> Result<crate::worktrees::DiffView, String> {
    let svc = service()?;
    let job = job(svc, job_id)?;
    let copy = crate::worktrees::find_by_handle(&job.project, &job.handle).ok_or("The separate copy is gone.")?;
    crate::worktrees::diff(&copy, None).map_err(|e| e.message)
}

/// What the "Merge when green" sheet shows. Reads only.
pub fn merge_plan(card_id: &str) -> Result<merge_green::MergePlan, String> {
    let svc = service()?;
    let card = svc.inner.lock().store.card(card_id).cloned().ok_or("That card is gone.")?;
    merge_green::plan(svc.gh.as_ref(), &card.event)
}

/// **Merge when green**, after the sheet: arm GitHub's auto-merge at the commit the sheet showed
/// (`head_sha`). Never merges by itself.
pub fn merge_when_green(card_id: &str, head_sha: &str) -> Result<String, String> {
    let svc = service()?;
    let card = svc.inner.lock().store.card(card_id).cloned().ok_or("That card is gone.")?;
    let plan = merge_green::plan(svc.gh.as_ref(), &card.event)?;
    merge_green::check_shown(&plan, head_sha)?;
    let message = merge_green::arm(svc.gh.as_ref(), &plan)?;
    audit_action(
        &format!("Armed GitHub auto-merge for #{} in {}", plan.number, plan.repo),
        json!({ "card": card_id, "pr": plan.number, "repo": plan.repo, "method": plan.method, "head": plan.head_sha }),
        &Who::Desktop,
    );
    Ok(message)
}

#[cfg(test)]
#[path = "tests_mcp_service.rs"]
mod tests_mcp_service;

/// **Join from a Worker invite link.** Looks again at the link's own checks first (so a mistake cannot use
/// the one-time invite up), then claims it and joins like the pasted invite does. The owner still approves.
pub fn join_by_link(link: &str, name: String, github: Option<String>) -> Result<ConfigView, String> {
    let svc = service()?;
    if svc.inner.lock().session.is_some() {
        return Err("This computer is already on a team. Leave it first.".into());
    }
    if event::clean_text(&name, 40).is_empty() {
        return Err("Type your name first; teammates see it on their cards.".into());
    }
    let target = super::invite_web::parse_target(link)?;
    let claimed = super::invite_web::claim(&target.base_url(), &target)?;
    join(JoinInput { link: claimed.link, code: claimed.code, name, github })
}

#[cfg(test)]
mod removed_error_tests {
    use super::*;

    fn on_team() -> TeamConfig {
        TeamConfig { team: "t".into(), root: "r".into(), folder: "f".into(), was_on_team: true, ..TeamConfig::default() }
    }

    #[test]
    fn removed_message_needs_a_team_that_was_joined() {
        assert!(removed_error(None, true, &on_team()).is_some());
        assert_eq!(removed_error(None, true, &TeamConfig::default()), None, "never on a team: no message");
        let mut no_marker = on_team();
        no_marker.was_on_team = false;
        assert_eq!(removed_error(None, true, &no_marker), None);
    }

    #[test]
    fn removed_showing_only_for_the_message_on_a_saved_team_and_not_after_leaving() {
        assert!(removed_showing(Some(REMOVED_MSG), &on_team()));
        assert!(!removed_showing(Some("other"), &on_team()));
        assert!(!removed_showing(None, &on_team()));
        // Leaving (Dismiss) clears the team, so the message can never come back for it.
        let mut left = on_team();
        left.team.clear();
        assert!(!removed_showing(Some(REMOVED_MSG), &left));
    }

    #[test]
    fn a_roster_that_never_listed_this_device_does_not_mark_the_pc_as_removed() {
        use super::super::roster::certify_device;
        let admin = ed25519_dalek::SigningKey::from_bytes(&[1; 32]);
        let device = ed25519_dalek::SigningKey::from_bytes(&[2; 32]);
        let roster = Roster::create("t", &admin, "Admin", |team| certify_device(team, &admin, &device, &super::super::crypto::KemSecret::generate().public_b64(), "Admin PC"), 1).unwrap();
        let mut config = on_team();
        config.device = super::super::crypto::key_id(&device);
        assert!(device_on_roster(&config, Some(&roster)), "its own device is on the list: it was on the team");
        config.device = super::super::crypto::key_id(&ed25519_dalek::SigningKey::from_bytes(&[3; 32]));
        assert!(!device_on_roster(&config, Some(&roster)), "another device's list says nothing about this PC");
        config.device.clear();
        assert!(!device_on_roster(&config, Some(&roster)));
        assert!(!device_on_roster(&TeamConfig::default(), Some(&roster)));
        assert!(!device_on_roster(&config, None));
    }

    #[test]
    fn a_stale_removed_message_clears_but_other_errors_stay() {
        assert_eq!(removed_error(Some(REMOVED_MSG.into()), false, &on_team()), None);
        assert_eq!(removed_error(Some(REMOVED_MSG.into()), true, &TeamConfig::default()), None);
        assert_eq!(removed_error(Some("other".into()), false, &on_team()).as_deref(), Some("other"));
    }
}
