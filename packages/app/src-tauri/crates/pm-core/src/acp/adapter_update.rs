//! Keeping the chat adapters up to date, safely.
//!
//! A chat adapter is third-party code that runs next to the person's login, so this app never takes "the newest" from npm.
//! It reads a small list of adapter versions it has TESTED ("adapters.json", signed with the app's own update-signing key,
//! fetched from the same release address family as app updates, with a copy compiled into the app for offline use), and only
//! ever installs a version that list names, against the file hash the list names.
//!
//! * the list is verified (minisign, public key only), size-capped, and refused when its `issued_at` is older than the newest
//!   one seen (a replayed old list) or older than the copy in the app;
//! * a listed version goes into its OWN folder `<adapters>/<folder>/<version>`; the working copy is never touched;
//! * before the switch a canary starts the new copy (handshake, new session, option lists, NO prompt, no login change);
//!   a failure keeps the old copy and records a plain reason;
//! * `apply_active` gives a new chat the active copy (a running chat keeps what it has); the pin check accepts it
//!   (`pin::check`, exact version and file hash) in addition to the pins that ship with the app;
//! * the previous copy stays for one-click roll back.
//!
//! Callers (the screens, the daily check) pass agent ids only. Everything run here comes from the app's own definitions
//! and the signed list: the package name must equal the one the app already pins for that agent. Nothing here names an agent.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};

use super::config::{expand, AdapterPin, AgentConfig, HostEnv, PinPolicy};
use super::install::{self, InstallError, Plan, Runner};
use super::pin;
use super::registry::{relative_safe, Http};

/// Next to the app's updates (`tauri.conf.json` > updater > endpoints): the release assets of the latest release.
pub const MANIFEST_URL: &str = "https://github.com/Potato-dev-inc/potato-workspace/releases/latest/download/adapters.json";
/// The signature of `adapters.json`, as `tauri signer sign` writes it (base64 of a minisign signature).
pub const SIGNATURE_URL: &str = "https://github.com/Potato-dev-inc/potato-workspace/releases/latest/download/adapters.json.sig";
/// The app's update-signing PUBLIC key (the same text as `plugins.updater.pubkey` in `tauri.conf.json`; a test compares them).
pub const PUBKEY_B64: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDhFRjUxRUM2RjNENEE4NkMKUldSc3FOVHp4aDcxanB0NjhKaEtIYldTUklOT1Vyd2xKdy9JUGMzNlpVdHc5OFhyR0FqWFZvS3oK";
pub const MAX_MANIFEST_BYTES: u64 = 256 * 1024;
pub const MAX_SIGNATURE_BYTES: u64 = 4 * 1024;
pub const FETCH_TIMEOUT: Duration = Duration::from_secs(15);
/// The background check runs at most this often.
pub const CHECK_EVERY_SECS: u64 = 24 * 60 * 60;
/// After a failed fetch (offline) the next try comes sooner.
pub const RETRY_AFTER_FAILURE_SECS: u64 = 60 * 60;
/// The list that ships inside the app (trusted like the app's code; it names the pins the app already carries).
pub const BUNDLED: &str = include_str!("fixtures/adapters_bundled.json");

// ---- the list ------------------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Manifest {
    pub schema: u32,
    /// Unix seconds. A list older than the newest one seen is refused.
    pub issued_at: u64,
    pub agents: BTreeMap<String, AgentEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentEntry {
    pub package: String,
    /// The file that runs, relative to the package folder, with `/`.
    pub entry: String,
    pub versions: Vec<VersionEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VersionEntry {
    pub version: String,
    /// SHA-256 of the entry file.
    pub sha256: String,
    /// The package tarball's npm integrity (`sha512-...`), compared with what npm recorded for the install.
    #[serde(default)]
    pub integrity: Option<String>,
    /// The oldest and newest agent program this adapter was tested with.
    #[serde(default)]
    pub min_cli: Option<String>,
    #[serde(default)]
    pub max_cli: Option<String>,
    #[serde(default)]
    pub tested: String,
    /// What the update brings, in plain words (shown to the person).
    #[serde(default)]
    pub adds: Vec<String>,
}

/// Why a step did not happen. `Display` is the plain sentence the person reads.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UpdateError {
    TooBig,
    BadSignature,
    Malformed(String),
    /// A list older than one already seen.
    Rollback,
    Network(String),
    NotListed(String),
    Busy,
    Install(String),
    Integrity(String),
    Canary(String),
    NothingToRollBack,
}

impl std::fmt::Display for UpdateError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            UpdateError::TooBig => write!(f, "The list of tested versions was larger than allowed, so it was ignored."),
            UpdateError::BadSignature => write!(f, "The list of tested versions is not signed by Potato Workspace, so it was ignored."),
            UpdateError::Malformed(why) => write!(f, "The list of tested versions could not be read ({why}), so it was ignored."),
            UpdateError::Rollback => write!(f, "The list of tested versions is older than one this app already saw, so it was ignored."),
            UpdateError::Network(why) => write!(f, "Could not look for updates ({why})."),
            UpdateError::NotListed(what) => write!(f, "{what} is not on the list of tested versions."),
            UpdateError::Busy => write!(f, "An update for this agent is already running."),
            UpdateError::Install(why) => write!(f, "The update could not be installed: {why}"),
            UpdateError::Integrity(why) => write!(f, "The download is not the tested file ({why}). It was not turned on."),
            UpdateError::Canary(why) => write!(f, "The new version did not pass its start-up test, so the old one is still in use. {why}"),
            UpdateError::NothingToRollBack => write!(f, "There is no earlier version to go back to."),
        }
    }
}

impl UpdateError {
    /// A short word for the screens, which have their own (translated) sentence for each.
    pub fn kind(&self) -> &'static str {
        match self {
            UpdateError::Canary(_) => "start_test",
            UpdateError::Integrity(_) => "not_tested_file",
            UpdateError::Install(_) | UpdateError::Network(_) => "install",
            _ => "other",
        }
    }
}

impl std::error::Error for UpdateError {}

fn plain(text: &str, max: usize) -> String {
    text.chars().filter(|c| !c.is_control()).take(max).collect::<String>().trim().to_string()
}

fn hex64(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Parses and checks a list. Texts meant for the screen are cleaned and shortened, never run.
pub fn parse(body: &[u8]) -> Result<Manifest, UpdateError> {
    let mut m: Manifest = serde_json::from_slice(body).map_err(|e| UpdateError::Malformed(plain(&e.to_string(), 80)))?;
    let bad = |why: &str| Err(UpdateError::Malformed(why.to_string()));
    if m.schema != 1 {
        return bad("unknown format");
    }
    if m.agents.len() > 16 {
        return bad("too many agents");
    }
    for (id, agent) in m.agents.iter_mut() {
        if id.is_empty() || !id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')) {
            return bad("an agent id");
        }
        if !install::valid_package_name(&agent.package) || !relative_safe(&agent.entry) || agent.versions.len() > 64 {
            return bad("an agent entry");
        }
        let mut seen = BTreeSet::new();
        for v in agent.versions.iter_mut() {
            if !install::valid_version(&v.version) || !hex64(&v.sha256) || !seen.insert(v.version.clone()) {
                return bad("a version entry");
            }
            v.sha256 = v.sha256.to_ascii_lowercase();
            if let Some(i) = &v.integrity {
                let ok = i.starts_with("sha512-") && i.len() <= 200 && i.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'=' | b'-'));
                if !ok {
                    return bad("an integrity value");
                }
            }
            v.tested = plain(&v.tested, 20);
            v.adds = v.adds.iter().take(6).map(|a| plain(a, 120)).filter(|a| !a.is_empty()).collect();
        }
    }
    Ok(m)
}

/// The signature file as minisign text: the plain text, or the base64 of it (how `tauri signer sign` writes it).
fn signature_text(sig: &[u8]) -> Option<String> {
    let text = std::str::from_utf8(sig).ok()?.trim();
    if text.starts_with("untrusted comment:") {
        return Some(text.to_string());
    }
    let compact: String = text.chars().filter(|c| !c.is_whitespace()).collect();
    String::from_utf8(base64::engine::general_purpose::STANDARD.decode(compact).ok()?).ok()
}

/// Checks `body` against `sig` with the public key `pubkey_b64` (the updater's own format), then parses it.
pub fn verify(body: &[u8], sig: &[u8], pubkey_b64: &str) -> Result<Manifest, UpdateError> {
    if body.len() as u64 > MAX_MANIFEST_BYTES || sig.len() as u64 > MAX_SIGNATURE_BYTES {
        return Err(UpdateError::TooBig);
    }
    let key_text = base64::engine::general_purpose::STANDARD.decode(pubkey_b64.trim()).ok().and_then(|b| String::from_utf8(b).ok()).ok_or(UpdateError::BadSignature)?;
    let key = minisign_verify::PublicKey::decode(&key_text).map_err(|_| UpdateError::BadSignature)?;
    let signature = signature_text(sig).and_then(|t| minisign_verify::Signature::decode(&t).ok()).ok_or(UpdateError::BadSignature)?;
    key.verify(body, &signature, true).map_err(|_| UpdateError::BadSignature)?;
    parse(body)
}

pub fn bundled() -> Manifest {
    parse(BUNDLED.as_bytes()).unwrap_or(Manifest { schema: 1, issued_at: 0, agents: BTreeMap::new() })
}

// ---- what is remembered ----------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    /// Say that an update exists; the person presses Update.
    #[default]
    Ask,
    /// Install a tested update without asking (it still has to pass the start-up test).
    Auto,
}

impl Mode {
    pub fn parse(text: &str) -> Option<Mode> {
        match text {
            "ask" => Some(Mode::Ask),
            "auto" => Some(Mode::Auto),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
struct Failure {
    version: String,
    reason: String,
    #[serde(default)]
    kind: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
struct AgentState {
    /// The version in use (none: the one that ships with the app).
    active: Option<String>,
    /// The version before `active` (none: the one that ships with the app).
    previous: Option<String>,
    /// Versions the person rolled back from: not offered again.
    skipped: Vec<String>,
    failure: Option<Failure>,
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct State {
    #[serde(default)]
    last_check: u64,
    /// The newest `issued_at` seen: an older list is refused.
    #[serde(default)]
    floor: u64,
    #[serde(default = "yes")]
    check: bool,
    #[serde(default)]
    mode: Mode,
    #[serde(default)]
    agents: BTreeMap<String, AgentState>,
}

impl Default for State {
    fn default() -> Self {
        State { last_check: 0, floor: 0, check: true, mode: Mode::Ask, agents: BTreeMap::new() }
    }
}

static LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));

fn dir(host: &dyn HostEnv) -> PathBuf {
    // A dot folder never matches `folder_of` (letters, digits, - and _), so no agent's add-on can collide with it.
    host.adapters_dir().join(".update")
}

fn load_state(host: &dyn HostEnv) -> State {
    std::fs::read_to_string(dir(host).join("state.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

fn save_state(host: &dyn HostEnv, state: &State) {
    let folder = dir(host);
    let _ = std::fs::create_dir_all(&folder);
    if let Ok(text) = serde_json::to_string_pretty(state) {
        let _ = crate::write_atomic::write_atomic(&folder.join("state.json"), text.as_bytes());
    }
}

fn update_state<T>(host: &dyn HostEnv, f: impl FnOnce(&mut State) -> T) -> T {
    let _guard = LOCK.lock();
    let mut state = load_state(host);
    let out = f(&mut state);
    save_state(host, &state);
    out
}

/// The list in force: the saved one when it still verifies and is not older than the copy in the app, else the app's own.
pub fn current_manifest(host: &dyn HostEnv, pubkey: &str) -> Manifest {
    let base = bundled();
    let folder = dir(host);
    if let (Ok(body), Ok(sig)) = (std::fs::read(folder.join("manifest.json")), std::fs::read(folder.join("manifest.sig"))) {
        if let Ok(saved) = verify(&body, &sig, pubkey) {
            if saved.issued_at >= base.issued_at {
                return saved;
            }
        }
    }
    base
}

/// The two settings: whether to look for updates, and whether to ask first.
pub fn settings(host: &dyn HostEnv) -> (bool, Mode) {
    let s = load_state(host);
    (s.check, s.mode)
}

pub fn set_settings(host: &dyn HostEnv, check: bool, mode: Mode) {
    update_state(host, |s| {
        s.check = check;
        s.mode = mode;
    });
}

/// Whether the background check is due now: switched on, and the last look was a day ago or more.
pub fn due(host: &dyn HostEnv, now: u64) -> bool {
    let s = load_state(host);
    s.check && now.saturating_sub(s.last_check) >= CHECK_EVERY_SECS
}

/// Fetches, verifies and saves the list. Returns its `issued_at`. The time of the look is recorded either way.
pub fn check_now(host: &dyn HostEnv, http: &dyn Http, pubkey: &str, now: u64) -> Result<u64, UpdateError> {
    let fetched = http
        .get(MANIFEST_URL, MAX_MANIFEST_BYTES, FETCH_TIMEOUT)
        .and_then(|body| http.get(SIGNATURE_URL, MAX_SIGNATURE_BYTES, FETCH_TIMEOUT).map(|sig| (body, sig)));
    let (body, sig) = match fetched {
        Ok(pair) => pair,
        Err(why) => {
            // Offline: try again in an hour, not tomorrow.
            update_state(host, |s| s.last_check = now.saturating_sub(CHECK_EVERY_SECS - RETRY_AFTER_FAILURE_SECS));
            return Err(UpdateError::Network(plain(&why, 80)));
        }
    };
    update_state(host, |s| s.last_check = now);
    let list = verify(&body, &sig, pubkey)?;
    let outcome = update_state(host, |s| {
        if list.issued_at < s.floor.max(bundled().issued_at) {
            return Err(UpdateError::Rollback);
        }
        s.floor = list.issued_at;
        Ok(())
    });
    outcome?;
    let folder = dir(host);
    let _ = std::fs::create_dir_all(&folder);
    crate::write_atomic::write_atomic(&folder.join("manifest.json"), &body).map_err(|e| UpdateError::Install(plain(&e.to_string(), 80)))?;
    crate::write_atomic::write_atomic(&folder.join("manifest.sig"), &sig).map_err(|e| UpdateError::Install(plain(&e.to_string(), 80)))?;
    Ok(list.issued_at)
}

// ---- where a version lives, and the pin for it ---------------------------------------------------------------------

/// The pin an agent's app definition carries last: its package, and where the shipped copy's file is.
fn base_pin(cfg: &AgentConfig) -> Option<&AdapterPin> {
    cfg.pins.last().filter(|p| p.sha256.is_some())
}

fn version_dir(cfg: &AgentConfig, host: &dyn HostEnv, version: &str) -> Option<PathBuf> {
    let folder = install::folder_of(&base_pin(cfg)?.entry)?;
    install::valid_version(version).then(|| host.adapters_dir().join(folder).join(version))
}

fn entry_in(dir: &Path, agent: &AgentEntry) -> PathBuf {
    let mut path = dir.join("node_modules");
    for part in agent.package.split('/') {
        path = path.join(part);
    }
    for part in agent.entry.replace('\\', "/").split('/').filter(|p| !p.is_empty() && *p != ".") {
        path = path.join(part);
    }
    path
}

fn pin_for(cfg: &AgentConfig, host: &dyn HostEnv, agent: &AgentEntry, v: &VersionEntry) -> Option<(AdapterPin, PathBuf)> {
    let dir = version_dir(cfg, host, &v.version)?;
    let entry = entry_in(&dir, agent);
    Some((AdapterPin { package: agent.package.clone(), version: v.version.clone(), entry: entry.to_string_lossy().into_owned(), sha256: Some(v.sha256.clone()) }, dir))
}

/// The manifest's entry for this agent, only when it names the very package the app already pins for it.
fn agent_entry<'a>(list: &'a Manifest, cfg: &AgentConfig) -> Option<&'a AgentEntry> {
    let base = base_pin(cfg)?;
    list.agents.get(&cfg.id).filter(|a| a.package == base.package)
}

/// `cfg` started from the copy `pin` names: the argument that named the shipped file names this one, and the pin is accepted
/// first. `None` when no argument named the shipped file (then nothing is switched).
fn started_from(cfg: &AgentConfig, host: &dyn HostEnv, pin: AdapterPin) -> Option<AgentConfig> {
    let base = base_pin(cfg)?;
    let shipped = expand(&base.entry, host);
    let mut next = cfg.clone();
    let mut replaced = false;
    for arg in next.args.iter_mut() {
        if *arg == base.entry || *arg == shipped {
            *arg = pin.entry.clone();
            replaced = true;
        }
    }
    if !replaced {
        return None;
    }
    next.pins.insert(0, pin);
    Some(next)
}

/// The config a NEW chat starts with: the active tested copy when there is one and it is on disk, else `cfg` as it is.
pub fn apply_active(cfg: Arc<AgentConfig>, host: &dyn HostEnv, pubkey: &str) -> Arc<AgentConfig> {
    let state = load_state(host);
    let Some(active) = state.agents.get(&cfg.id).and_then(|a| a.active.clone()) else { return cfg };
    let list = current_manifest(host, pubkey);
    let found = agent_entry(&list, &cfg).and_then(|a| a.versions.iter().find(|v| v.version == active).map(|v| (a, v)));
    let Some((agent, version)) = found else { return cfg };
    let Some((pin, _)) = pin_for(&cfg, host, agent, version) else { return cfg };
    if !Path::new(&pin.entry).is_file() {
        return cfg;
    }
    match started_from(&cfg, host, pin) {
        Some(next) => Arc::new(next),
        None => cfg,
    }
}

// ---- what the screens show -------------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Offer {
    pub version: String,
    pub adds: Vec<String>,
    pub tested: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AgentView {
    pub agent: String,
    pub label: String,
    /// The version in use.
    pub current: String,
    pub offer: Option<Offer>,
    /// The version "Roll back" returns to.
    pub rollback_to: Option<String>,
    /// Why the last update did not go through (plain words).
    pub failure: Option<String>,
    /// `start_test` | `not_tested_file` | `install` | `other`: the screens word it themselves.
    pub failure_kind: Option<String>,
    /// The agent's own program is newer than the newest tested one (a soft note; nothing is blocked).
    pub program_newer: bool,
    pub installing: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct View {
    pub check: bool,
    pub mode: &'static str,
    pub last_check: u64,
    pub agents: Vec<AgentView>,
}

fn semver_of(text: &str) -> Option<semver::Version> {
    let core = text.trim().trim_start_matches('v');
    // A program's own version line may be "0.162.1" or "codex-cli 0.162.1": take the first word that parses.
    core.split_whitespace().find_map(|w| semver::Version::parse(w.trim_start_matches('v')).ok())
}

/// The newest listed version that is newer than `current`, not rolled back from, and not meant for a newer program than the person has.
/// A version whose last try failed is still offered (the person may press Update again); only the automatic path skips it.
fn best_offer<'a>(agent: &'a AgentEntry, current: &str, state: &AgentState, cli: Option<&str>) -> Option<&'a VersionEntry> {
    let current = semver::Version::parse(current).ok()?;
    let cli = cli.and_then(semver_of);
    agent
        .versions
        .iter()
        .filter(|v| !state.skipped.contains(&v.version))
        .filter(|v| match (&cli, v.min_cli.as_deref().and_then(semver_of)) {
            (Some(have), Some(min)) => *have >= min,
            _ => true,
        })
        .filter_map(|v| semver::Version::parse(&v.version).ok().filter(|n| *n > current).map(|n| (n, v)))
        .max_by(|a, b| a.0.cmp(&b.0))
        .map(|(_, v)| v)
}

/// The settings and the per-agent cards. `cli(agent)` is the agent's own program version, when known. Only agents whose
/// add-on is installed (or already switched) are listed.
pub fn view(host: &dyn HostEnv, cfgs: &[AgentConfig], pubkey: &str, cli: &dyn Fn(&str) -> Option<String>) -> View {
    let state = load_state(host);
    let list = current_manifest(host, pubkey);
    let mut agents = Vec::new();
    for cfg in cfgs {
        let (Some(base), Some(entry)) = (base_pin(cfg), agent_entry(&list, cfg)) else { continue };
        let own = state.agents.get(&cfg.id).cloned().unwrap_or_default();
        let current = own.active.clone().unwrap_or_else(|| base.version.clone());
        if own.active.is_none() && !pin::check(&cfg.pins, host).is_ok() {
            continue;
        }
        let program = cli(&cfg.id);
        let offer = best_offer(entry, &current, &own, program.as_deref()).map(|v| Offer { version: v.version.clone(), adds: v.adds.clone(), tested: v.tested.clone() });
        let newest_max = entry.versions.iter().filter_map(|v| v.max_cli.as_deref().and_then(semver_of)).max();
        let program_newer = match (program.as_deref().and_then(semver_of), newest_max) {
            (Some(have), Some(max)) => have > max,
            _ => false,
        };
        let rollback_to = own.active.as_ref().map(|_| own.previous.clone().unwrap_or_else(|| base.version.clone()));
        agents.push(AgentView {
            agent: cfg.id.clone(),
            label: cfg.label.clone(),
            current,
            offer,
            rollback_to,
            failure: own.failure.as_ref().map(|f| f.reason.clone()),
            failure_kind: own.failure.as_ref().map(|f| if f.kind.is_empty() { "other".to_string() } else { f.kind.clone() }),
            program_newer,
            installing: BUSY.lock().contains(&busy_key(host, &cfg.id)),
        });
    }
    View { check: state.check, mode: if state.mode == Mode::Auto { "auto" } else { "ask" }, last_check: state.last_check, agents }
}

/// What may be installed WITHOUT a click: nothing unless the person chose "install automatically", and never a version whose
/// last try failed on this computer (it waits for a newer one, or for the person to press Update).
pub fn auto_offers(host: &dyn HostEnv, cfgs: &[AgentConfig], pubkey: &str, cli: &dyn Fn(&str) -> Option<String>) -> Vec<(String, String)> {
    let state = load_state(host);
    if !state.check || state.mode != Mode::Auto {
        return Vec::new();
    }
    view(host, cfgs, pubkey, cli)
        .agents
        .into_iter()
        .filter_map(|a| a.offer.map(|o| (a.agent, o.version)))
        .filter(|(agent, version)| state.agents.get(agent).and_then(|s| s.failure.as_ref()).map_or(true, |f| f.version != *version))
        .collect()
}

// ---- installing, switching, rolling back ----------------------------------------------------------------------------

static BUSY: Lazy<Mutex<BTreeSet<String>>> = Lazy::new(|| Mutex::new(BTreeSet::new()));

/// One update per agent per adapters folder at a time.
fn busy_key(host: &dyn HostEnv, agent: &str) -> String {
    format!("{}|{agent}", host.adapters_dir().display())
}

/// Held for the whole of an update: "Updating…" shows from the moment of the click, and a second update waits.
pub struct BusyGuard(String);
impl BusyGuard {
    fn take(host: &dyn HostEnv, agent: &str) -> Result<BusyGuard, UpdateError> {
        let key = busy_key(host, agent);
        if BUSY.lock().insert(key.clone()) {
            Ok(BusyGuard(key))
        } else {
            Err(UpdateError::Busy)
        }
    }
}
/// Marks an update of `agent` as running (refused when one already is). Pass the guard to `install_version`.
pub fn begin(host: &dyn HostEnv, agent: &str) -> Result<BusyGuard, UpdateError> {
    BusyGuard::take(host, agent)
}

impl Drop for BusyGuard {
    fn drop(&mut self) {
        BUSY.lock().remove(&self.0);
    }
}

/// The start-up test of a new copy, behind a trait so tests never start a program.
pub trait Canary: Send + Sync {
    /// Starts `cfg` (already pointing at the new copy), reads its lists, closes it. Never sends a prompt.
    fn run(&self, cfg: &AgentConfig, host: Arc<dyn HostEnv>) -> Result<(), String>;
}

/// The real test: the adapter's own start (handshake + new session), and the option lists it reports.
pub struct RealCanary;

impl Canary for RealCanary {
    fn run(&self, cfg: &AgentConfig, host: Arc<dyn HostEnv>) -> Result<(), String> {
        use super::session::{AcpSession, SessionParams};
        let cwd = dir(&*host).join("canary");
        std::fs::create_dir_all(&cwd).map_err(|e| e.to_string())?;
        let session = AcpSession::new(Arc::new(cfg.clone()), host, SessionParams { key: format!("adapter-canary-{}", uuid::Uuid::new_v4()), cwd, resume_session_id: None });
        let started = session.ensure_running();
        let options = session.snapshot().config_options.clone();
        session.close();
        started.map_err(|e| plain(&e.to_string(), 160))?;
        let has_list = options.iter().any(|o| o["type"] == "select" && o["options"].as_array().is_some_and(|l| !l.is_empty()));
        if has_list {
            Ok(())
        } else {
            Err("It did not report its list of models or settings.".into())
        }
    }
}

/// npm's own record of what it installed: `node_modules/.package-lock.json` > packages > `node_modules/<package>` > integrity.
fn recorded_integrity(dir: &Path, package: &str) -> Option<String> {
    let text = std::fs::read_to_string(dir.join("node_modules").join(".package-lock.json")).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    value["packages"][format!("node_modules/{package}")]["integrity"].as_str().map(str::to_string)
}

/// Installs a listed version beside the working one, tests it, and switches to it. `version` must be on the list (and the
/// agent's package the one the app pins). Nothing is overwritten; a failed copy is moved to `.removed` and the old one stays.
#[allow(clippy::too_many_arguments)]
pub fn install_version(cfg: &AgentConfig, version: &str, host: Arc<dyn HostEnv>, pubkey: &str, runner: &dyn Runner, canary: &dyn Canary, _busy: &BusyGuard, on_line: &mut dyn FnMut(&str)) -> Result<String, UpdateError> {
    let list = current_manifest(&*host, pubkey);
    let agent = agent_entry(&list, cfg).ok_or_else(|| UpdateError::NotListed(cfg.label.clone()))?;
    let wanted = agent.versions.iter().find(|v| v.version == version).ok_or_else(|| UpdateError::NotListed(format!("{} {}", cfg.label, plain(version, 20))))?;
    let (pin, dir) = pin_for(cfg, &*host, agent, wanted).ok_or_else(|| UpdateError::NotListed(cfg.label.clone()))?;

    let fail = |error: UpdateError| -> UpdateError {
        let _ = install::move_dir_away(&dir, &*host);
        let (reason, kind) = (error.to_string(), error.kind().to_string());
        update_state(&*host, |s| s.agents.entry(cfg.id.clone()).or_default().failure = Some(Failure { version: wanted.version.clone(), reason, kind }));
        error
    };

    // A leftover of an earlier try is moved aside; a copy that already passes is not downloaded again.
    let already = dir.exists() && pin::check(std::slice::from_ref(&pin), &*host).is_ok();
    if !already {
        let _ = install::move_dir_away(&dir, &*host);
        let plan = Plan {
            agent_id: cfg.id.clone(),
            label: cfg.label.clone(),
            package: agent.package.clone(),
            version: wanted.version.clone(),
            dir: dir.clone(),
            entry: PathBuf::from(&pin.entry),
            sha256: wanted.sha256.clone(),
            size_mb: None,
        };
        install::run_install(&plan, &*host, runner, on_line).map_err(|e| match e {
            InstallError::PinMismatch { found, expected, .. } => fail(UpdateError::Integrity(format!("file fingerprint {}, expected {}", &found[..12.min(found.len())], &expected[..12.min(expected.len())]))),
            other => fail(UpdateError::Install(other.to_string())),
        })?;
    }
    if let Some(expected) = &wanted.integrity {
        match recorded_integrity(&dir, &agent.package) {
            Some(found) if found == *expected => {}
            Some(_) => return Err(fail(UpdateError::Integrity("the package is not the tested one".into()))),
            None => return Err(fail(UpdateError::Integrity("the download could not be confirmed".into()))),
        }
    }

    on_line("Testing the new version…");
    let candidate = started_from(cfg, &*host, pin.clone()).ok_or_else(|| fail(UpdateError::Canary("This agent cannot be switched.".into())))?;
    let mut candidate = candidate;
    candidate.pins = vec![pin];
    candidate.pin_policy = PinPolicy::Enforce;
    if let Err(why) = canary.run(&candidate, host.clone()) {
        return Err(fail(UpdateError::Canary(plain(&why, 160))));
    }

    update_state(&*host, |s| {
        let own = s.agents.entry(cfg.id.clone()).or_default();
        own.previous = own.active.take();
        own.active = Some(wanted.version.clone());
        own.skipped.retain(|v| *v != wanted.version);
        own.failure = None;
    });
    tidy(cfg, &*host);
    Ok(wanted.version.clone())
}

/// Moves copies that are neither in use nor the roll-back target away (a copy a chat still holds just stays).
fn tidy(cfg: &AgentConfig, host: &dyn HostEnv) {
    let Some(parent) = version_dir(cfg, host, "0.0.0").and_then(|d| d.parent().map(Path::to_path_buf)) else { return };
    let own = load_state(host).agents.get(&cfg.id).cloned().unwrap_or_default();
    let keep: BTreeSet<String> = own.active.iter().chain(own.previous.iter()).cloned().collect();
    let Ok(read) = std::fs::read_dir(&parent) else { return };
    for item in read.flatten() {
        let name = item.file_name().to_string_lossy().into_owned();
        if install::valid_version(&name) && !keep.contains(&name) && item.path().is_dir() {
            let _ = install::move_dir_away(&item.path(), host);
        }
    }
}

/// Goes back to the previous version (or to the one that ships with the app). The version rolled back from is not offered again.
pub fn roll_back(cfg: &AgentConfig, host: &dyn HostEnv, pubkey: &str) -> Result<String, UpdateError> {
    let _busy = BusyGuard::take(host, &cfg.id)?;
    let list = current_manifest(host, pubkey);
    let state = load_state(host).agents.get(&cfg.id).cloned().unwrap_or_default();
    let Some(from) = state.active.clone() else { return Err(UpdateError::NothingToRollBack) };
    let target = match &state.previous {
        Some(p) => {
            let agent = agent_entry(&list, cfg).ok_or_else(|| UpdateError::NotListed(cfg.label.clone()))?;
            let v = agent.versions.iter().find(|v| v.version == *p).ok_or(UpdateError::NothingToRollBack)?;
            let (pin, _) = pin_for(cfg, host, agent, v).ok_or(UpdateError::NothingToRollBack)?;
            if !pin::check(std::slice::from_ref(&pin), host).is_ok() {
                return Err(UpdateError::NothingToRollBack);
            }
            Some(p.clone())
        }
        None => None,
    };
    update_state(host, |s| {
        let own = s.agents.entry(cfg.id.clone()).or_default();
        own.active = target.clone();
        own.previous = None;
        own.skipped.push(from.clone());
        own.failure = None;
    });
    Ok(target.unwrap_or_else(|| base_pin(cfg).map(|p| p.version.clone()).unwrap_or_default()))
}

/// Whether an agent's switched copy is the one a new chat gets (for tests and the status line).
pub fn active_version(host: &dyn HostEnv, agent: &str) -> Option<String> {
    load_state(host).agents.get(agent).and_then(|a| a.active.clone())
}
