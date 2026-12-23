//! The read-only watch page: a person watches, inside the tool they are working in (Codex, Claude Code...), a helper that
//! tool started through Potato Workspace's MCP connector.
//!
//! - Off by default (public setting `watch_links`, which only the app window may change: it is not bridge-patchable). With
//!   it off no port is opened and no result carries a `watch_url`.
//! - On: a listener on 127.0.0.1 (its own port, 47555 when free) serves `GET /watch/<pane>` (the page), `/watch/<pane>/feed`
//!   (JSON, the watch-only projection of the chat) and `/watch/_/<file>` (the built page, folder `watch-dist`).
//!   Nothing on it can act. Rules: `guard.rs`; who may connect (same Windows user, by SID): `owner.rs`; sockets: `serve.rs`.
//! - Only helpers this app run started through the connector are served (`note_started`), never a chat on another
//!   computer, and never a pane the person switched Remote control off for.
//! - Nothing secret is in a URL or a log: the pane id is a name, not a key.

pub mod guard;
pub mod owner;
pub mod serve;

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use once_cell::sync::Lazy;
use parking_lot::Mutex;
use pm_core::session_chat::watch_feed::{self, Lang, Meta};
use pm_core::session_chat::Opening;
use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

/// The port tried first, so a link stays the same from one start to the next; far from the bridge's own range (17321 and up).
pub const PREFERRED_PORT: u16 = 47555;
/// The public setting. Default off. Window-only (`settings_store::WINDOW_ONLY_KEYS`).
pub const KEY: &str = "watch_links";

/// Helpers started through the connector in THIS app run. Never saved: a restored or reopened pane is not in it.
static STARTED: Lazy<Mutex<HashSet<String>>> = Lazy::new(Default::default);

/// Called where a connector run gets a pane it created. A chat on another computer is never noted.
pub fn note_started(pane_id: &str) {
    if !pm_core::acp::chat::is_remote_pane(pane_id) {
        STARTED.lock().insert(pane_id.to_string());
    }
}

/// Called when a pane leaves the registry: its id is not watchable any more, even if a later pane gets the same id.
pub fn forget(pane_id: &str) {
    STARTED.lock().remove(pane_id);
}

/// Whether `pane_id` may be watched: noted this run and not a chat on another computer (asked again here).
pub fn is_watchable(pane_id: &str) -> bool {
    STARTED.lock().contains(pane_id) && !pm_core::acp::chat::is_remote_pane(pane_id)
}

// ---------------------------------------------------------------------------------------------------- on and off

#[derive(Default)]
struct Switch {
    enabled: bool,
    listener: Option<serve::Listener>,
    failed: bool,
    /// The port of the last listener this run, to tell the person when a new one differs (links from before stop working).
    last_port: Option<u16>,
    moved: bool,
}

impl Switch {
    /// Make the listener match the setting. `start` runs only when it must open a port.
    fn reconcile(&mut self, want: bool, start: impl FnOnce() -> std::io::Result<serve::Listener>) {
        self.enabled = want;
        if !want {
            if let Some(listener) = self.listener.take() {
                listener.stop();
            }
            self.failed = false;
            return;
        }
        if self.listener.is_none() {
            match start() {
                Ok(listener) => {
                    self.moved = self.last_port.is_some_and(|p| p != listener.port());
                    self.last_port = Some(listener.port());
                    self.listener = Some(listener);
                    self.failed = false;
                }
                Err(error) => {
                    tracing::warn!(%error, "watch page: could not open its port");
                    self.failed = true;
                }
            }
        }
    }
}

static SWITCH: Lazy<Mutex<Switch>> = Lazy::new(Default::default);

/// The setting in a public-settings value: on only when it is `true`.
pub fn setting_on(public: &Value) -> bool {
    public.get(KEY).and_then(Value::as_bool) == Some(true)
}

/// Called with the effective public settings whenever they change and once at startup.
pub fn apply_settings(public: &Value) {
    // The same-user check reads the Windows connection table: elsewhere it can never say yes, so nothing is opened.
    SWITCH.lock().reconcile(setting_on(public) && SUPPORTED, || {
        serve::Listener::start(serve::Config { port: PREFERRED_PORT, dist: dist_root(), source: Arc::new(AppSource), owner: Arc::new(owner::SystemOwner) })
    });
}

/// Whether the watch page can work on this computer (the same-user check is Windows-only).
pub const SUPPORTED: bool = cfg!(windows);

/// The address of the listener while it runs.
pub fn address() -> Option<String> {
    SWITCH.lock().listener.as_ref().map(|l| format!("http://127.0.0.1:{}", l.port()))
}

/// `watch_url` for a helper's pane: only while the listener runs and the pane may be watched.
pub fn url_for(pane_id: &str) -> Option<String> {
    link(base_address(), pane_id, crate::mobile_pairing::pane_rules::refuses(pane_id, crate::mobile_pairing::Cap::Watch))
}

#[cfg(test)]
thread_local! {
    /// A test's own address for links, so it needs no listener of the app's own (the global switch is shared by every test).
    pub(crate) static TEST_BASE: std::cell::RefCell<Option<String>> = const { std::cell::RefCell::new(None) };
}

fn base_address() -> Option<String> {
    #[cfg(test)]
    if let Some(base) = TEST_BASE.with(|b| b.borrow().clone()) {
        return Some(base);
    }
    address()
}

/// The link, or none: no listener, a name that is not a pane name, a pane not watchable, a pane with Remote control off.
fn link(base: Option<String>, pane_id: &str, remote_off: bool) -> Option<String> {
    let base = base.filter(|_| SUPPORTED)?;
    (guard::pane_name_ok(pane_id) && is_watchable(pane_id) && !remote_off).then(|| format!("{base}/watch/{pane_id}"))
}

// ---------------------------------------------------------------------------------------------------- the built page

fn dist_root() -> Option<PathBuf> {
    let resource_dir = crate::bridge::live_app().and_then(|app| app.path().resource_dir().ok());
    let exe_dir = std::env::current_exe().ok().and_then(|exe| exe.parent().map(PathBuf::from));
    let found = dist_root_in(resource_dir.as_deref(), exe_dir.as_deref(), Path::new(env!("CARGO_MANIFEST_DIR")), cfg!(debug_assertions));
    if found.is_none() {
        tracing::warn!("watch page: no watch-dist folder found; the page cannot draw until the app is built with it");
    }
    found
}

/// Where the built page is: bundled next to the app like `pwa-dist` (`resources/watch-dist`), else (debug builds only: a
/// release build must never serve a folder named by the build machine's source path) the dev build's `watch-dist`.
fn dist_root_in(resource_dir: Option<&Path>, exe_dir: Option<&Path>, manifest_dir: &Path, dev_fallback: bool) -> Option<PathBuf> {
    crate::mcp_runtime::installed_resource_dir(resource_dir, exe_dir, "watch-dist")
        .or_else(|| Some(manifest_dir.join("../watch-dist")).filter(|p| dev_fallback && p.is_dir()))
}

// ---------------------------------------------------------------------------------------------------- what is served

struct AppSource;

impl serve::Source for AppSource {
    fn known_pane(&self, id: &str) -> bool {
        is_watchable(id)
    }

    fn feed(&self, pane: &str, since: Option<u64>, lang: Lang) -> Value {
        let (Some(app), Some(registry)) = (crate::bridge::live_app(), crate::bridge::live_registry()) else { return gone(pane, None, "", lang) };
        // The same readers the phone route uses (`bridge/routes/chat.rs`): a chat of the ACP lane is read from them too.
        let watchers = app.state::<crate::commands::SessionChatState>().watchers(&app, &registry);
        feed_with(&registry, &watchers, pane, since, lang)
    }
}

fn gone(pane: &str, title: Option<&str>, agent: &str, lang: Lang) -> Value {
    watch_feed::unavailable(&Meta { id: pane, agent_type: agent, title }, lang, watch_feed::GONE_EN, watch_feed::GONE_ZH)
}

/// The feed of one watchable pane (a terminal helper or a chat helper) from the given registry and readers.
pub(crate) fn feed_with(registry: &Arc<Mutex<crate::pty::PaneRegistry>>, watchers: &pm_core::session_chat::watch::Watchers, pane: &str, since: Option<u64>, lang: Lang) -> Value {
    if !is_watchable(pane) {
        return gone(pane, None, "", lang);
    }
    let Some(info) = registry.lock().get(pane).map(|p| p.info()) else { return gone(pane, None, "", lang) };
    if crate::mobile_pairing::pane_rules::refuses(pane, crate::mobile_pairing::Cap::Watch) {
        return off_reply(pane, lang);
    }
    let opening = Opening::for_pane(pane, &info.agent_type);
    watch_feed::read(watchers, pane, opening.as_ref(), since, &Meta { id: pane, agent_type: &info.agent_type, title: info.title.as_deref() }, lang)
}

/// A pane with Remote control off: the reason only, no title and no agent type.
fn off_reply(pane: &str, lang: Lang) -> Value {
    watch_feed::unavailable(&Meta { id: pane, agent_type: "", title: None }, lang, watch_feed::OFF_EN, watch_feed::OFF_ZH)
}

// ---------------------------------------------------------------------------------------------------- Settings commands

/// What Settings shows: the switch, and the address while it is on and open.
#[derive(Serialize, Debug, PartialEq)]
pub struct WatchPageSettings {
    pub enabled: bool,
    pub address: Option<String>,
    /// `false` where the page cannot work (not Windows): Settings hides the switch.
    pub supported: bool,
    /// A plain sentence when it is on but the port could not be opened or is not the usual one (English; `problem_zh` is the same in Traditional Chinese).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem_zh: Option<String>,
}

/// The plain sentence for a port that could not be opened, or one that is not the usual one: (English, Traditional Chinese).
/// Settings shows the one in the app's language.
fn problem_of(switch: &Switch) -> Option<(String, String)> {
    if switch.failed {
        return Some(("The watch page could not open its port.".to_string(), "無法開啟觀看頁面的連接埠。".to_string()));
    }
    let port = switch.listener.as_ref()?.port();
    if switch.listener.as_ref().is_some_and(|l| l.fell_back()) {
        return Some((
            format!("Port {PREFERRED_PORT} is in use, so the watch page is using port {port}. Use the address shown here: links with another port will not open."),
            format!("連接埠 {PREFERRED_PORT} 已被占用，觀看頁面改用連接埠 {port}。請使用這裡顯示的位址，其他連接埠的連結無法開啟。"),
        ));
    }
    switch.moved.then(|| (format!("The watch page now uses port {port}: links made before this will not open."), format!("觀看頁面現在使用連接埠 {port}，先前產生的連結無法開啟。")))
}

fn settings_now() -> WatchPageSettings {
    let switch = SWITCH.lock();
    let (problem, problem_zh) = problem_of(&switch).unzip();
    WatchPageSettings {
        enabled: switch.enabled,
        address: switch.listener.as_ref().map(|l| format!("http://127.0.0.1:{}", l.port())),
        supported: SUPPORTED,
        problem,
        problem_zh,
    }
}

#[tauri::command]
pub fn get_watch_page_settings() -> WatchPageSettings {
    settings_now()
}

/// The switch in Settings. Saved with the other settings (the window is the only way to change it), then the listener
/// follows it: on opens the port, off closes it.
#[tauri::command]
pub fn set_watch_page_enabled(app: AppHandle, enabled: bool) -> Result<WatchPageSettings, String> {
    crate::settings_patch::apply(&app, &json!({ KEY: enabled }))?;
    Ok(settings_now())
}

#[cfg(test)]
mod tests;
