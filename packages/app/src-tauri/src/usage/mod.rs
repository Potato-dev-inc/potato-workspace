//! "Used": how much of its plan each agent you are signed in to has used, for the strip at the bottom of the
//! sidebar. One row per sign-in (the main login and each account, `crate::accounts`).
//!
//! - `source`: the `[usage]` table a profile declares (`TuiProfile::usage_source`, `tui/<agent>/usage.toml`).
//! - `readers`: the small parsers the tables name (`jsonl_rate_limits`, `status_json`).
//! - this file: the rows, the limits the app saw on screen (`plans_report::limit_log`), and a cache that
//!   refreshes every few minutes and on demand (`usage_snapshot`, event `usage://changed`).
//!
//! Generic: agents are only ids and labels from the registry; no code here names one.
//! Private: numbers, times and plan names only. No token, email or chat text is read into a row or logged.
//! Never calls a provider endpoint and never runs a login or logout; a status command runs hidden.

pub mod oauth;
pub mod readers;
pub mod room;
pub use pm_core::usage::source;
pub mod sqlite;
#[cfg(test)]
mod oauth_tests;
#[cfg(test)]
mod sqlite_tests;
#[cfg(test)]
mod tests;

use crate::accounts::{Account, Store};
use crate::plans_report::limit_log::{self, Entry};
use crate::tui::AccountScheme;
use parking_lot::Mutex;
use readers::{LineSpec, Reading, SignIn, Totals, Window};
use serde::Serialize;
use source::{Reader, UsageSource};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// The event the strip listens to (`lib/usage.ts`).
pub const EVENT: &str = "usage://changed";
/// A snapshot younger than this is answered from the cache.
const FRESH: Duration = Duration::from_secs(120);
/// How often the background refresh runs (only once the strip asked at least once).
const EVERY: Duration = Duration::from_secs(180);
/// A limit the screen showed with no reset time counts for this long.
const LIMIT_WITHOUT_RESET_MS: u64 = 5 * 60 * 60 * 1000;
/// A status command that has not answered by then is stopped.
const PROBE_TIMEOUT: Duration = Duration::from_secs(15);

/// One sign-in's usage.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct UsageRow {
    pub agent_id: String,
    pub label: String,
    /// `None` = the agent's main login.
    pub account_id: Option<String>,
    pub account_label: Option<String>,
    /// `ok` (numbers), `limited`, `expired` (sign-in no longer works) or `unknown` (no numbers; see `reason`).
    pub state: &'static str,
    pub reason: Option<String>,
    pub windows: Vec<Window>,
    /// Pay-per-use agents: what was spent today and this week (no limit, so no windows).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub totals: Option<Totals>,
    pub plan: Option<String>,
    /// When the agent itself reported these numbers.
    pub observed_at_ms: Option<u64>,
    /// While `limited`: when the agent said it can continue, if it said.
    pub limited_until_ms: Option<u64>,
    /// The agent's own usage page.
    pub page: Option<String>,
    /// `lend` (a lend profile's own sign-in, named by the profile) or `borrowed` (a sign-in lent to this PC). None: my own.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link: Option<&'static str>,
    /// A lend profile signed in to the same account as the main sign-in (found by the signed-in identity, never by name).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub same_as_main: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct UsageSnapshot {
    pub rows: Vec<UsageRow>,
    pub refreshed_at_ms: u64,
}

/// An agent that declares a usage source.
#[derive(Debug, Clone)]
pub struct AgentUsage {
    pub id: String,
    pub label: String,
    pub source: UsageSource,
    pub scheme: Option<AccountScheme>,
    /// What its main login's chats work on instead of the login: `saved_key`, `key` or `provider` (`acp::config::works_on`).
    pub way: Option<&'static str>,
}

/// Runs a status command. The live one is hidden and time-limited; tests answer from text.
pub trait Probe {
    fn run(&self, program: &str, args: &[String], env: &[(String, String)]) -> Option<String>;
}

/// Everything a build reads besides the agents.
pub struct Inputs<'a> {
    pub accounts: &'a [Account],
    pub limits: &'a [Entry],
    pub probe: &'a dyn Probe,
    pub env: &'a dyn Fn(&str) -> Option<String>,
    pub home: Option<PathBuf>,
    pub now: SystemTime,
    /// Login-based reads (`oauth_usage`): the client, whether they are allowed at all (Settings), whether a
    /// read may happen now (app focused or just opened), whether the person pressed refresh, and the state
    /// kept between snapshots (last numbers, backoff).
    pub http: &'a dyn oauth::UsageHttp,
    pub login_reads: bool,
    pub may_fetch: bool,
    pub force: bool,
    pub oauth_state: &'a Mutex<std::collections::HashMap<String, OauthState>>,
    /// The lend profiles' sign-ins and the sign-ins lent to this PC.
    pub lend: &'a LendView,
    /// Who is signed in at `(agent id, folder, is the main login)`; the account identity the dedupe uses. None: unknown.
    pub identity: &'a dyn Fn(&str, &Path, bool) -> Option<String>,
    /// Renews an idle lend sign-in at `(account id)` with the agent's own CLI; true when it ran fine. Never moves a login.
    pub renew: &'a dyn Fn(&str) -> bool,
}

/// What shows of the lend side: one entry per lend profile that uses a lend sign-in, and the grants lent to this PC.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct LendView {
    pub profiles: Vec<LendProfileView>,
    pub borrowed: Vec<BorrowedView>,
}

/// A lend profile's sign-in. `show_usage` is the lender's "Show usage in the usage bar" (off unless turned on).
#[derive(Debug, Clone, PartialEq)]
pub struct LendProfileView {
    pub account_id: String,
    pub name: String,
    pub show_usage: bool,
}

/// A grant lent to this PC: `name` is "Ren's Work account (borrowed)" (the lender's profile name), never an internal label.
#[derive(Debug, Clone, PartialEq)]
pub struct BorrowedView {
    pub grant_id: String,
    pub agent_id: String,
    pub name: String,
    /// The numbers the lender sent through the lend link. None: the lender does not share usage.
    pub shared: Option<Shared>,
}

/// Limit numbers a lender shares with a borrower (percent, reset times and the plan name only).
#[derive(Debug, Clone, PartialEq)]
pub struct Shared {
    pub plan: Option<String>,
    pub windows: Vec<Window>,
    pub at_ms: u64,
}

/// What is kept per sign-in between login-based reads. Numbers and times only, never the token.
#[derive(Debug, Clone, Default)]
pub struct OauthState {
    pub last: Option<(u64, Reading)>,
    pub next_ms: u64,
    pub fails: u32,
    /// What the last failed read said (cleared by a good one).
    pub last_failure: Option<LastFailure>,
    pub expired: bool,
    /// When the credential file was last written at the time the server refused it: a newer file is a new sign-in.
    pub refused_file: Option<SystemTime>,
}

impl OauthState {
    /// The server refused this very credential file.
    fn refused(&self, file: &Path) -> bool {
        self.refused_file.is_none() || self.refused_file == written_at(file)
    }
}

fn written_at(file: &Path) -> Option<SystemTime> {
    std::fs::metadata(file).and_then(|m| m.modified()).ok()
}

/// How often a login-based read runs at most (founder: about every 15 minutes while the app is in use).
const LOGIN_READ_EVERY_MS: u64 = 15 * 60 * 1000;

/// The last failed read, for the row's reason.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LastFailure {
    RateLimited,
    Unauthorized,
    Other(oauth::Failure),
}

/// The reason a row shows for a failed read: what was said and when the next try is.
pub fn failure_text(failure: LastFailure, provider: &str, next_in_ms: u64) -> String {
    let when = if next_in_ms == 0 { "trying again now".to_string() } else { format!("trying again in {}", minutes_text(next_in_ms)) };
    match failure {
        LastFailure::RateLimited => format!("{provider} said slow down (429); {when}."),
        LastFailure::Unauthorized => "The sign-in has expired. Press Sign in again to fix it.".into(),
        LastFailure::Other(oauth::Failure::Status(code)) => format!("{provider} answered {code}; {when}."),
        LastFailure::Other(oauth::Failure::Network) => format!("Could not reach {provider}; {when}."),
        LastFailure::Other(oauth::Failure::BadAnswer) => format!("{provider}'s answer could not be read; {when}."),
        LastFailure::Other(oauth::Failure::Refused) => "The usage address is not HTTPS, so it is never asked.".into(),
    }
}

fn minutes_text(ms: u64) -> String {
    let mins = ms.div_ceil(60_000).max(1);
    if mins >= 60 {
        let (h, m) = (mins / 60, mins % 60);
        if m == 0 { format!("{h} h") } else { format!("{h} h {m} min") }
    } else {
        format!("{mins} min")
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum LoginNote {
    None,
    Expired,
    Off,
    /// The reason, already worded.
    Failing(String),
}

fn read_login(agent: &AgentUsage, home: Option<&Path>, lend_id: Option<&str>, inputs: &Inputs<'_>) -> (Option<Reading>, LoginNote) {
    let Reader::OauthUsage { credentials_file, token, expires_at, refresh_token, url, headers, used, resets_at, windows, .. } = &agent.source.reader else {
        return (None, LoginNote::None);
    };
    if !inputs.login_reads {
        return (None, LoginNote::Off);
    }
    let Some(home) = home else { return (None, LoginNote::None) };
    let now = ms(inputs.now);
    let mut all = inputs.oauth_state.lock();
    let state = all.entry(home.to_string_lossy().into_owned()).or_default();
    // Signed in again since the server refused: forget the refusal and its wait.
    if state.expired && !state.refused(&home.join(credentials_file)) {
        *state = OauthState { last: state.last.take(), ..OauthState::default() };
    }
    let mut found = oauth::read_token(home, credentials_file, token, expires_at.as_deref(), now);
    // An idle lend sign-in's token runs out every few hours and only the agent renews it. "Expired" is said only after the
    // agent was asked to renew it and the token is still out (never from the file's time alone).
    if let (oauth::Token::Expired, Some(id)) = (&found, lend_id) {
        if (inputs.force || inputs.may_fetch) && now >= state.next_ms && (inputs.renew)(id) {
            found = oauth::read_token(home, credentials_file, token, expires_at.as_deref(), now_after_renew(now));
        }
    }
    match found {
        oauth::Token::Missing => {}
        // My own sign-in renews itself the next time the agent runs, so an idle one is not "ran out".
        oauth::Token::Expired if lend_id.is_none() && refresh_token.as_deref().is_some_and(|p| oauth::can_renew(home, credentials_file, p)) => {}
        oauth::Token::Expired => state.expired = true,
        oauth::Token::Valid(secret) => {
            if now >= state.next_ms && (inputs.force || inputs.may_fetch) {
                match inputs.http.get(url, &secret, headers) {
                    oauth::Fetch::Ok(answer) => {
                        state.last = Some((now, oauth::parse(&answer, windows, used, resets_at, now)));
                        state.fails = 0;
                        state.last_failure = None;
                        state.expired = false;
                        state.refused_file = None;
                        state.next_ms = now + LOGIN_READ_EVERY_MS;
                    }
                    oauth::Fetch::Unauthorized => {
                        state.expired = true;
                        state.refused_file = written_at(&home.join(credentials_file));
                        state.last_failure = Some(LastFailure::Unauthorized);
                        state.fails += 1;
                        state.next_ms = now + oauth::backoff_ms(state.fails, None);
                    }
                    oauth::Fetch::RateLimited { retry_after_ms } => {
                        state.last_failure = Some(LastFailure::RateLimited);
                        state.fails += 1;
                        state.next_ms = now + oauth::backoff_ms(state.fails, retry_after_ms);
                    }
                    oauth::Fetch::Failed(why) => {
                        state.last_failure = Some(LastFailure::Other(why));
                        state.fails += 1;
                        state.next_ms = now + oauth::backoff_ms(state.fails, None);
                    }
                }
            } else if state.expired && state.fails == 0 {
                // The file said expired before, and the agent has since renewed its own login.
                state.expired = false;
            }
            drop(secret);
        }
    }
    let reading = state.last.as_ref().map(|(at, reading)| {
        let mut reading = reading.clone();
        reading.observed_at_ms = Some(*at);
        // A window whose reset passed since the read started again.
        for w in &mut reading.windows {
            if w.resets_at_ms.is_some_and(|r| r <= now) {
                w.used_percent = 0.0;
                w.resets_at_ms = None;
                w.reset_since = true;
            }
        }
        reading
    });
    let note = if state.expired {
        LoginNote::Expired
    } else if let (true, Some(failure)) = (state.fails > 0, state.last_failure) {
        let provider = match &agent.source.reader {
            Reader::OauthUsage { provider: Some(p), .. } => p.clone(),
            _ => "The agent's server".into(),
        };
        LoginNote::Failing(failure_text(failure, &provider, state.next_ms.saturating_sub(now)))
    } else {
        LoginNote::None
    };
    (reading, note)
}

/// The renewal takes a while; the token is judged at the same moment as before.
fn now_after_renew(now: u64) -> u64 {
    now
}

fn ms(t: SystemTime) -> u64 {
    t.duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

struct Login {
    account: Option<Account>,
    home: Option<PathBuf>,
    env: Vec<(String, String)>,
}

fn expand(path: &str, home: Option<&Path>) -> PathBuf {
    match (path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")), home) {
        (Some(rest), Some(home)) => home.join(rest),
        _ if path == "~" => home.map(Path::to_path_buf).unwrap_or_else(|| PathBuf::from(path)),
        _ => PathBuf::from(path),
    }
}

fn main_login(agent: &AgentUsage, env: &dyn Fn(&str) -> Option<String>, home: Option<&Path>) -> Login {
    let env_home = agent.scheme.as_ref().and_then(|s| env(&s.home_env)).filter(|v| !v.trim().is_empty());
    let main_home = env_home.map(PathBuf::from).or_else(|| agent.source.main_home.as_deref().map(|h| expand(h, home)));
    Login { account: None, home: main_home, env: Vec::new() }
}

fn logins(agent: &AgentUsage, inputs: &Inputs<'_>) -> Vec<Login> {
    let mut out = vec![main_login(agent, inputs.env, inputs.home.as_deref())];
    if let Some(scheme) = &agent.scheme {
        for account in inputs.accounts.iter().filter(|a| a.agent_id.eq_ignore_ascii_case(&agent.id)) {
            // A lend sign-in is a row only when its profile asks for one; its name is the profile's, never "Lend Claude 3".
            if account.lend_only && !inputs.lend.profiles.iter().any(|p| p.account_id == account.id && p.show_usage) {
                continue;
            }
            out.push(Login {
                account: Some(account.clone()),
                home: Some(PathBuf::from(&account.home)),
                env: crate::accounts::env_for(scheme, account).set,
            });
        }
    }
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Signed {
    In,
    Expired,
    Out,
    Unknown,
}

fn sign_in(agent: &AgentUsage, login: &Login, probe: &dyn Probe) -> Signed {
    if let Reader::StatusJson { signed_in, had_login, .. } = &agent.source.reader {
        let Some((program, args)) = &agent.source.command else { return Signed::Unknown };
        return match probe.run(program, args, &login.env).and_then(|out| readers::parse_status(&out, signed_in, had_login.as_deref())) {
            Some(SignIn::SignedIn) => Signed::In,
            Some(SignIn::Expired) => Signed::Expired,
            Some(SignIn::SignedOut) => Signed::Out,
            None => Signed::Unknown,
        };
    }
    let (Some(scheme), Some(home)) = (&agent.scheme, &login.home) else { return Signed::Unknown };
    let probe_account = Account {
        id: String::new(),
        agent_id: agent.id.clone(),
        label: String::new(),
        home: home.to_string_lossy().into_owned(),
        lend_only: false,
    };
    match crate::accounts::login_state(scheme, &probe_account) {
        "signed_in" => Signed::In,
        "signed_out" => Signed::Out,
        _ => Signed::Unknown,
    }
}

fn read(source: &UsageSource, home: Option<&Path>, now: SystemTime) -> Option<Reading> {
    if let Reader::SqliteTotals { file, table, time_column, data_column, only, model, cost, tokens, .. } = &source.reader {
        let spec = sqlite::Spec { table, time_column, data_column, only: only.as_ref(), model, cost, tokens };
        return sqlite::read_totals(&home?.join(file), &spec, now);
    }
    let Reader::JsonlRateLimits { dir, file_prefix, max_age_days, object, observed_at, plan, reached, windows } = &source.reader else {
        return None;
    };
    let spec = LineSpec {
        object,
        observed_at: observed_at.as_deref(),
        plan: plan.as_deref(),
        reached: reached.as_deref(),
        windows,
    };
    readers::read_jsonl(&home?.join(dir), file_prefix.as_deref(), *max_age_days, &spec, now)
}

/// The limit the app last saw on this sign-in's screen, if it still holds: `Some(reset)`.
pub fn limited_by_log(entries: &[Entry], agent: &str, account: Option<&str>, now_ms: u64) -> Option<Option<u64>> {
    let mut open: std::collections::BTreeMap<&str, (u64, Option<u64>)> = std::collections::BTreeMap::new();
    for entry in entries {
        match entry {
            Entry::Start { at_ms, pane, agent: a, account: acc, reset_at_ms } if a.eq_ignore_ascii_case(agent) && acc.as_deref() == account => {
                open.insert(pane.as_str(), (*at_ms, *reset_at_ms));
            }
            Entry::End { pane, .. } => {
                open.remove(pane.as_str());
            }
            _ => {}
        }
    }
    open.into_values()
        .filter(|(start, reset)| match reset {
            Some(reset) => *reset > now_ms,
            None => now_ms.saturating_sub(*start) < LIMIT_WITHOUT_RESET_MS,
        })
        .max_by_key(|(start, _)| *start)
        .map(|(_, reset)| reset)
}

fn row_for(agent: &AgentUsage, login: &Login, inputs: &Inputs<'_>) -> Option<UsageRow> {
    let now_ms = ms(inputs.now);
    // Its chats run on the person's own key or provider: a plan's percentage (or "expired") would be about something not in use.
    if login.account.is_none() && agent.way.is_some() {
        return Some(UsageRow {
            agent_id: agent.id.clone(),
            label: agent.label.clone(),
            account_id: None,
            account_label: None,
            state: "unknown",
            reason: Some("It runs on your own API key or provider, so there is no plan limit to show.".into()),
            windows: Vec::new(),
            totals: None,
            plan: None,
            observed_at_ms: None,
            limited_until_ms: None,
            page: None,
            link: None,
            same_as_main: false,
        });
    }
    let signed = sign_in(agent, login, inputs.probe);
    let (reading, note) = if signed == Signed::Out || signed == Signed::Expired {
        (None, LoginNote::None)
    } else if matches!(agent.source.reader, Reader::OauthUsage { .. }) {
        read_login(agent, login.home.as_deref(), login.account.as_ref().filter(|a| a.lend_only).map(|a| a.id.as_str()), inputs)
    } else {
        (read(&agent.source, login.home.as_deref(), inputs.now), LoginNote::None)
    };
    // No sign-in: hidden. A sign-in that cannot be read from the folder still shows once it has numbers.
    match signed {
        Signed::Out => return None,
        Signed::Unknown if reading.is_none() && !matches!(agent.source.reader, Reader::None { .. } | Reader::OauthUsage { .. }) => return None,
        _ => {}
    }
    let account_id = login.account.as_ref().map(|a| a.id.clone());
    let mut row = UsageRow {
        agent_id: agent.id.clone(),
        label: agent.label.clone(),
        account_id: account_id.clone(),
        account_label: login.account.as_ref().map(|a| a.label.clone()),
        state: "unknown",
        reason: None,
        windows: Vec::new(),
        totals: None,
        plan: None,
        observed_at_ms: None,
        limited_until_ms: None,
        page: agent.source.page.clone(),
        link: None,
        same_as_main: false,
    };
    if let Some(acc) = login.account.as_ref().filter(|a| a.lend_only) {
        row.link = Some("lend");
        row.account_label = inputs.lend.profiles.iter().find(|p| p.account_id == acc.id && p.show_usage).map(|p| p.name.clone());
    }
    if signed == Signed::Expired || (note == LoginNote::Expired && reading.is_none()) {
        row.state = "expired";
        row.reason = Some("The sign-in has expired. Press Sign in again to fix it.".into());
        return Some(row);
    }
    if let Some(reading) = reading {
        let over = reading.windows.iter().any(|w| !w.reset_since && w.used_percent >= 100.0);
        row.state = if reading.reached || over { "limited" } else { "ok" };
        if row.state == "limited" {
            row.limited_until_ms = reading
                .windows
                .iter()
                .filter(|w| w.used_percent >= 100.0 || reading.reached)
                .filter_map(|w| w.resets_at_ms)
                .max();
        }
        row.windows = reading.windows;
        row.totals = reading.totals;
        row.plan = reading.plan.filter(|p| !p.is_empty());
        row.observed_at_ms = reading.observed_at_ms;
        if row.windows.is_empty() && row.totals.is_none() {
            row.state = "unknown";
            row.reason = Some("The agent reported no limit windows.".into());
        }
        match note {
            LoginNote::Expired => row.reason = Some("The sign-in has expired; these are the last numbers read.".into()),
            LoginNote::Failing(why) => row.reason = Some(format!("Showing the last numbers read. {why}")),
            _ => {}
        }
    } else {
        row.reason = Some(match (&agent.source.reader, &note) {
            (Reader::None { reason } | Reader::StatusJson { reason, .. } | Reader::SqliteTotals { reason, .. }, _) => reason.clone(),
            (Reader::OauthUsage { .. }, LoginNote::Off) => "Reading usage with your login is off in Settings.".into(),
            (Reader::OauthUsage { .. }, LoginNote::Failing(why)) => why.clone(),
            (Reader::OauthUsage { reason, .. }, _) => reason.clone(),
            (Reader::JsonlRateLimits { .. }, _) => "No recent session under this sign-in reported its limits yet.".into(),
        });
    }
    if row.state != "limited" {
        if let Some(reset) = limited_by_log(inputs.limits, &agent.id, account_id.as_deref(), now_ms) {
            row.state = "limited";
            row.limited_until_ms = reset;
        }
    }
    Some(row)
}

/// How an agent's own (main) login stands, for its card in Settings > Agents. `state`: `signed_in`, `signed_out`, `unknown`.
/// `why` is a plain sentence only when `state` is `unknown`. Reads file names or a status command's two booleans; never a token.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct OwnSignIn {
    pub agent_id: String,
    pub state: &'static str,
    pub why: Option<String>,
    /// Whether the app can run this agent's own sign-out.
    pub can_sign_out: bool,
    /// The agent works without a sign-in and none is saved: the card says so instead of asking for one.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub optional: bool,
    /// It works on the person's own setup, not on its login: `saved_key` (Settings > Keys), `key` or `provider`. `state` is then `signed_in`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub way: Option<&'static str>,
    /// The login is there but no longer works: the same answer as an "expired" row of the Usage bar.
    pub expired: bool,
}

/// Whether a sign-in list (`UsageSource::sign_in_list`) names a service with a connection. `None`: not such a list (an older version).
fn lists_a_sign_in(text: &str) -> Option<bool> {
    let list: Vec<serde_json::Value> = serde_json::from_str(text.trim()).ok()?;
    Some(list.iter().any(|service| service["connections"].as_array().is_some_and(|c| !c.is_empty())))
}

/// The list as text, at most `max_age` old. `None`: this agent has none, or it did not answer.
fn sign_in_list(agent_id: &str, max_age: Duration) -> Option<String> {
    let source = crate::tui::profile_for(agent_id).usage_source().filter(|s| s.sign_in_list)?;
    let (program, args) = source.command?;
    answer(&program, &args, &[], max_age)
}

static LISTED_BEFORE: Mutex<Option<std::collections::HashMap<String, String>>> = Mutex::new(None);

/// A sign-in of `agent_id` starts: remembers its list as it is now, so a new sign-in can be told from an old one.
pub fn sign_in_starts(agent_id: &str) {
    if let Some(list) = sign_in_list(agent_id, Duration::ZERO) {
        LISTED_BEFORE.lock().get_or_insert_with(Default::default).insert(agent_id.to_string(), list);
    }
}

/// `Some(true)` when the list has changed since `sign_in_starts` and names a sign-in. `None`: this agent has no such list.
pub fn signed_in_since_start(agent_id: &str) -> Option<bool> {
    crate::tui::profile_for(agent_id).usage_source().filter(|s| s.sign_in_list)?;
    let before = LISTED_BEFORE.lock().as_ref().and_then(|m| m.get(agent_id).cloned());
    let now = sign_in_list(agent_id, Duration::from_secs(5));
    Some(matches!((before, now), (Some(before), Some(now)) if before != now && lists_a_sign_in(&now) == Some(true)))
}

fn lacks_login_file(agent: &AgentUsage, login: &Login) -> bool {
    let (Some(scheme), Some(home)) = (&agent.scheme, &login.home) else { return false };
    !cfg!(target_os = "macos") && !matches!(agent.source.reader, Reader::StatusJson { .. }) && !scheme.credential_files.is_empty() && !scheme.credential_files.iter().any(|f| home.join(f).is_file())
}

pub fn own_sign_ins(agents: &[AgentUsage], env: &dyn Fn(&str) -> Option<String>, home: Option<&Path>, probe: &dyn Probe, reads: &std::collections::HashMap<String, OauthState>) -> Vec<OwnSignIn> {
    agents
        .iter()
        .map(|agent| {
            let login = main_login(agent, env, home);
            let listed = agent.source.command.as_ref().filter(|_| agent.source.sign_in_list).map(|(program, args)| probe.run(program, args, &login.env));
            let signed = match &listed {
                Some(Some(text)) if lists_a_sign_in(text) == Some(true) => Signed::In,
                _ => match sign_in(agent, &login, probe) {
                    // Works without one, so "signed out" is never said of it.
                    Signed::Out if agent.source.sign_in_list => Signed::Unknown,
                    signed => signed,
                },
            };
            let optional = signed == Signed::Unknown && matches!(listed, Some(Some(_)));
            let refused = match (&agent.source.reader, &login.home) {
                (Reader::OauthUsage { credentials_file, .. }, Some(home)) => reads
                    .get(home.to_string_lossy().as_ref())
                    .is_some_and(|s| s.expired && s.last.is_none() && s.refused(&home.join(credentials_file))),
                _ => false,
            };
            let (state, why) = match signed {
                // Other files in the folder but no login file: off macOS (which keeps it in the keychain) that is signed out, not "can't tell".
                Signed::Unknown if !agent.source.sign_in_list && lacks_login_file(agent, &login) => ("signed_out", None),
                Signed::In => ("signed_in", None),
                Signed::Out => ("signed_out", None),
                // An expired status answer still means a login exists; `expired` says it ran out.
                Signed::Expired => ("signed_in", None),
                Signed::Unknown => (
                    "unknown",
                    Some(match &agent.source.reader {
                        _ if agent.source.sign_in_list => format!("{} did not answer when asked.", agent.label),
                        Reader::StatusJson { .. } => format!("{} did not answer when asked.", agent.label),
                        // Its folder is there but holds no login file: it may keep the login somewhere else (a keychain).
                        _ if agent.scheme.as_ref().is_some_and(|sc| !sc.credential_files.is_empty()) => {
                            format!("No sign-in file for {} was found. It may keep its sign-in somewhere this app cannot look.", agent.label)
                        }
                        _ => format!("{} keeps its sign-in where this app cannot look.", agent.label),
                    }),
                ),
            };
            let can_sign_out = crate::tui::profile_for(&agent.id).sign_out_command().is_some();
            if agent.way.is_some() {
                return OwnSignIn { agent_id: agent.id.clone(), state: "signed_in", why: None, can_sign_out: false, optional: false, way: agent.way, expired: false };
            }
            let expired = state == "signed_in" && (signed == Signed::Expired || refused);
            OwnSignIn { agent_id: agent.id.clone(), state, why: why.filter(|_| !optional), can_sign_out, optional, way: None, expired }
        })
        .collect()
}

/// Every row, agents in registry order, the main login before the accounts.
pub fn build(agents: &[AgentUsage], inputs: &Inputs<'_>) -> UsageSnapshot {
    let mut rows = Vec::new();
    for agent in agents {
        let logins = logins(agent, inputs);
        // Who the main login is, so a lend profile on the same account is told apart by identity (never by its label).
        let main = logins.first().and_then(|l| l.home.as_deref()).and_then(|h| (inputs.identity)(&agent.id, h, true));
        let mut seen: Vec<String> = Vec::new();
        for login in &logins {
            let Some(mut row) = row_for(agent, login, inputs) else { continue };
            if row.link == Some("lend") {
                let who = login.home.as_deref().and_then(|h| (inputs.identity)(&agent.id, h, false));
                if let Some(who) = who {
                    // Two lend profiles on one account are one row.
                    if seen.contains(&who) {
                        continue;
                    }
                    row.same_as_main = main.as_deref() == Some(who.as_str());
                    seen.push(who);
                }
            }
            rows.push(row);
        }
    }
    rows.extend(borrowed_rows(agents, inputs));
    UsageSnapshot { rows, refreshed_at_ms: ms(inputs.now) }
}

/// The accounts lent to this PC: a row each when the lender shares numbers (named by the lender's profile name), and one
/// "not shared" row for all the others, so it is said once and not per profile.
fn borrowed_rows(agents: &[AgentUsage], inputs: &Inputs<'_>) -> Vec<UsageRow> {
    let now_ms = ms(inputs.now);
    let base = |agent: &AgentUsage, id: String, name: String| UsageRow {
        agent_id: agent.id.clone(),
        label: agent.label.clone(),
        account_id: Some(id),
        account_label: Some(name),
        state: "unknown",
        reason: None,
        windows: Vec::new(),
        totals: None,
        plan: None,
        observed_at_ms: None,
        limited_until_ms: None,
        page: None,
        link: Some("borrowed"),
        same_as_main: false,
    };
    let mut out = Vec::new();
    let mut unshared: Option<&AgentUsage> = None;
    for b in &inputs.lend.borrowed {
        let Some(agent) = agents.iter().find(|a| a.id.eq_ignore_ascii_case(&b.agent_id)) else { continue };
        let Some(shared) = b.shared.as_ref().filter(|s| !s.windows.is_empty()) else {
            unshared.get_or_insert(agent);
            continue;
        };
        let mut row = base(agent, format!("lend:{}", b.grant_id), b.name.clone());
        row.windows = shared.windows.clone();
        for w in &mut row.windows {
            if w.resets_at_ms.is_some_and(|r| r <= now_ms) {
                w.used_percent = 0.0;
                w.resets_at_ms = None;
                w.reset_since = true;
            }
        }
        row.plan = shared.plan.clone().filter(|p| !p.is_empty());
        row.observed_at_ms = Some(shared.at_ms);
        let full = row.windows.iter().any(|w| !w.reset_since && w.used_percent >= 100.0);
        row.state = if full { "limited" } else { "ok" };
        out.push(row);
    }
    if let Some(agent) = unshared {
        let mut row = base(agent, "lend:borrowed".into(), "Borrowed accounts".into());
        row.reason = Some("The lender does not share usage numbers.".into());
        out.push(row);
    }
    out
}

/// The registered agents that declare a usage source.
pub fn live_agents() -> Vec<AgentUsage> {
    crate::tui::registry::snapshot()
        .iter()
        .filter_map(|profile| {
            let source = profile.usage_source()?;
            let label = crate::tui::descriptor_for(profile.id()).map(|d| d.label).unwrap_or_else(|| profile.id().to_string());
            Some(AgentUsage { id: profile.id().to_string(), label, source, scheme: profile.account_scheme(), way: profile.acp_table().and_then(|cfg| crate::acp::config::works_on(&cfg, &crate::acp::config::RealHost)) })
        })
        .collect()
}

/// The live status-command runner: hidden, no stdin, stderr dropped, stopped after `PROBE_TIMEOUT`.
/// An answer is reused for `PROBE_REUSE` unless `reuse` is false (the person pressed refresh), so the
/// background refresh does not start a process every few minutes.
pub struct HiddenProbe {
    pub reuse: bool,
}

/// Only what was answered before, at any age: starts no program.
pub struct RememberedProbe;

impl Probe for RememberedProbe {
    fn run(&self, program: &str, args: &[String], env: &[(String, String)]) -> Option<String> {
        PROBE_ANSWERS.lock().as_ref().and_then(|m| m.get(&probe_key(program, args, env))).map(|(_, text)| text.clone())
    }
}

fn probe_key(program: &str, args: &[String], env: &[(String, String)]) -> String {
    format!("{program}|{}|{env:?}", args.join("|"))
}

const PROBE_REUSE: Duration = Duration::from_secs(15 * 60);
type Answers = std::collections::HashMap<String, (std::time::Instant, String)>;
static PROBE_ANSWERS: Mutex<Option<Answers>> = Mutex::new(None);

impl Probe for HiddenProbe {
    fn run(&self, program: &str, args: &[String], env: &[(String, String)]) -> Option<String> {
        answer(program, args, env, if self.reuse { PROBE_REUSE } else { Duration::ZERO })
    }
}

/// What the command prints, reusing an answer younger than `max_age`.
fn answer(program: &str, args: &[String], env: &[(String, String)], max_age: Duration) -> Option<String> {
    let key = probe_key(program, args, env);
    if let Some((at, text)) = PROBE_ANSWERS.lock().as_ref().and_then(|m| m.get(&key)) {
        if at.elapsed() < max_age {
            return Some(text.clone());
        }
    }
    let text = run_hidden(program, args, env)?;
    PROBE_ANSWERS.lock().get_or_insert_with(Default::default).insert(key, (std::time::Instant::now(), text.clone()));
    Some(text)
}

fn run_hidden(program: &str, args: &[String], env: &[(String, String)]) -> Option<String> {
    use std::io::Read;
    use std::process::Stdio;
    let mut command = crate::proc_util::hidden_command(program);
    command.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    for (key, value) in env {
        command.env(key, value);
    }
    let mut child = command.spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stdout.read_to_string(&mut text);
        text
    });
    let started = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if started.elapsed() < PROBE_TIMEOUT => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                // Only the child this call started.
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    reader.join().ok()
}

/// Whether login-based reads are allowed (Settings > General, on by default). The strip passes it on every call.
static LOGIN_READS: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);
static OAUTH_STATE: Mutex<Option<std::collections::HashMap<String, OauthState>>> = Mutex::new(None);

/// Set the Settings switch; returns whether it changed.
pub fn set_login_reads(on: bool) -> bool {
    LOGIN_READS.swap(on, std::sync::atomic::Ordering::Relaxed) != on
}

/// What the login reads have found so far (nothing while they are switched off).
pub fn login_read_states() -> std::collections::HashMap<String, OauthState> {
    if !LOGIN_READS.load(std::sync::atomic::Ordering::Relaxed) {
        return Default::default();
    }
    OAUTH_STATE.lock().clone().unwrap_or_default()
}

/// A fresh snapshot from the live registry, accounts and limit log.
pub fn compute(when: Refresh, focused: bool) -> UsageSnapshot {
    let accounts = Store::default_location().list();
    let limits = limit_log::read(&limit_log::default_path());
    let env = |key: &str| std::env::var(key).ok();
    let probe = HiddenProbe { reuse: when != Refresh::Now };
    let state = Mutex::new(OAUTH_STATE.lock().clone().unwrap_or_default());
    let lend = crate::capacity_proxy::usage_view();
    let inputs = Inputs {
        accounts: &accounts,
        limits: &limits,
        probe: &probe,
        env: &env,
        home: crate::project_path::home_dir(),
        now: SystemTime::now(),
        http: &oauth::LiveHttp,
        login_reads: LOGIN_READS.load(std::sync::atomic::Ordering::Relaxed),
        // The strip asked (the app is open and in use), or the background tick while a window has focus.
        may_fetch: when != Refresh::Timer || focused,
        force: when == Refresh::Now,
        oauth_state: &state,
        lend: &lend,
        identity: &crate::capacity_proxy::usage_identity,
        renew: &crate::capacity_proxy::renew_signin,
    };
    let snap = build(&live_agents(), &inputs);
    *OAUTH_STATE.lock() = Some(state.into_inner());
    snap
}

/// When a snapshot is read again.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refresh {
    /// From the cache unless it is older than `FRESH`.
    IfStale,
    /// The background tick: read again, reusing recent status-command answers; login reads only while focused.
    Timer,
    /// The person pressed refresh: everything again (backoff after a 429 still holds).
    Now,
}

static CACHE: Mutex<Option<(std::time::Instant, UsageSnapshot)>> = Mutex::new(None);
/// One refresh at a time; a second caller waits and then reads the cache.
static REFRESH: Mutex<()> = Mutex::new(());

/// The cached snapshot, refreshed as `when` says. Returns whether the rows changed.
pub fn snapshot(when: Refresh, focused: bool) -> (UsageSnapshot, bool) {
    let _one = REFRESH.lock();
    if when == Refresh::IfStale {
        if let Some((at, snap)) = CACHE.lock().as_ref() {
            if at.elapsed() < FRESH {
                return (snap.clone(), false);
            }
        }
    }
    let next = compute(when, focused);
    let mut cache = CACHE.lock();
    let changed = cache.as_ref().map(|(_, old)| old.rows != next.rows).unwrap_or(true);
    *cache = Some((std::time::Instant::now(), next.clone()));
    (next, changed)
}

static LEND_VIEW: Mutex<Option<LendView>> = Mutex::new(None);

/// The lend service tells the usage bar how the lend side looks now. Returns whether it changed.
pub fn set_lend_view(view: LendView) -> bool {
    let mut last = LEND_VIEW.lock();
    if last.as_ref() == Some(&view) {
        return false;
    }
    *last = Some(view);
    true
}

/// The plan name and windows the last snapshot read for one lend sign-in (what a lender shares with its borrower).
/// Reads the cache only; it never asks the agent.
pub fn lend_numbers(account_id: &str) -> Option<(Option<String>, Vec<Window>)> {
    let cache = CACHE.lock();
    let (_, snap) = cache.as_ref()?;
    let row = snap.rows.iter().find(|r| r.link == Some("lend") && r.account_id.as_deref() == Some(account_id))?;
    (!row.windows.is_empty()).then(|| (row.plan.clone(), row.windows.clone()))
}

/// Drop the cached snapshot so the next call reads again (a setting changed).
pub fn invalidate() {
    *CACHE.lock() = None;
}

static STARTED: std::sync::Once = std::sync::Once::new();

/// Start the background refresh (once). It runs only after the strip first asked, so a hidden strip costs nothing.
pub fn start_refresher(app: tauri::AppHandle) {
    use tauri::{Emitter, Manager};
    STARTED.call_once(move || {
        let spawned = std::thread::Builder::new().name("usage-refresh".into()).spawn(move || loop {
            std::thread::sleep(EVERY);
            let focused = app.webview_windows().values().any(|w| w.is_focused().unwrap_or(false));
            let (snap, changed) = snapshot(Refresh::Timer, focused);
            if changed {
                let _ = app.emit(EVENT, &snap);
            }
        });
        if let Err(e) = spawned {
            tracing::warn!(error = %e, "usage: could not start the refresh thread");
        }
    });
}

/// The last snapshot, whatever its age. Reads nothing and fetches nothing (the project budget uses it).
pub fn cached() -> Option<UsageSnapshot> {
    CACHE.lock().as_ref().map(|(_, snap)| snap.clone())
}
