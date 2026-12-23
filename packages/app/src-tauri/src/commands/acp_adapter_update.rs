//! Tauri commands for keeping the chat adapters up to date (see `acp::adapter_update`). Only the app's own webview calls
//! these. Every command takes an agent id (or a switch), never a command, a version, a URL or a path: what gets installed is
//! the newest version of the signed "tested" list that fits, for an agent the app already has a chat add-on definition for.

use super::*;
use crate::acp::adapter_update::{self as update, Mode, RealCanary, PUBKEY_B64};
use crate::acp::config::{self, AgentConfig, HostEnv, RealHost};
use crate::acp::install::{installable, RealRunner};
use serde_json::json;

/// Event: `{view}` whenever a check, an update or a roll back changes what the screens show.
pub const UPDATE_EVENT: &str = "adapter-update-changed";

fn now_secs() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn cfg_for(id: &str) -> Result<AgentConfig, String> {
    match config::find_builtin(id) {
        Some(cfg) if installable(&cfg) => Ok(cfg),
        _ => Err(format!("INVALID_ARGUMENT: {} has no chat add-on to update", id.chars().filter(|c| !c.is_control()).take(40).collect::<String>())),
    }
}

fn installable_agents() -> Vec<AgentConfig> {
    config::builtin_agents().into_iter().filter(installable).collect()
}

fn cli_version(agent: &str) -> Option<String> {
    crate::canary::version_of(agent)
}

fn view_now() -> Value {
    serde_json::to_value(update::view(&RealHost, &installable_agents(), PUBKEY_B64, &cli_version)).unwrap_or(Value::Null)
}

fn emit(app: &AppHandle) {
    let _ = app.emit(UPDATE_EVENT, json!({ "view": view_now() }));
}

/// `{check, mode, last_check, agents: [{agent, label, current, offer: {version, adds, tested}|null, rollback_to, failure,
/// program_newer, installing}]}`.
#[tauri::command]
pub fn adapter_update_status() -> Value {
    view_now()
}

/// The two switches: look for updates (on by default), and `ask` or `auto` for installing them.
#[tauri::command]
pub fn adapter_update_set(app: AppHandle, check: bool, mode: String) -> Result<Value, String> {
    let mode = Mode::parse(&mode).ok_or_else(|| "INVALID_ARGUMENT: mode is ask or auto".to_string())?;
    update::set_settings(&RealHost, check, mode);
    emit(&app);
    Ok(view_now())
}

/// Installs the newest tested version for one agent, in the background (progress and the end come as events).
#[tauri::command]
pub fn adapter_update_apply(app: AppHandle, agent_id: String) -> Result<Value, String> {
    let cfg = cfg_for(&agent_id)?;
    let offer = update::view(&RealHost, std::slice::from_ref(&cfg), PUBKEY_B64, &cli_version).agents.into_iter().find(|a| a.agent == cfg.id).and_then(|a| a.offer);
    let Some(offer) = offer else { return Err("ADAPTER_UPDATE_NONE: There is no newer tested version for this agent.".into()) };
    // Marked as running now, so the screen says "Updating" from the click.
    let busy = update::begin(&RealHost, &cfg.id).map_err(|e| format!("ADAPTER_UPDATE_BUSY: {e}"))?;
    let (app2, cfg2) = (app.clone(), cfg.clone());
    std::thread::Builder::new()
        .name(format!("adapter-update-{}", cfg.id))
        .spawn(move || install_and_report(&app2, &cfg2, &offer.version, busy))
        .map_err(|e| format!("ADAPTER_UPDATE_FAILED: {e}"))?;
    emit(&app);
    Ok(view_now())
}

fn install_and_report(app: &AppHandle, cfg: &AgentConfig, version: &str, busy: update::BusyGuard) {
    let host: Arc<dyn HostEnv> = Arc::new(RealHost);
    let result = update::install_version(cfg, version, host, PUBKEY_B64, &RealRunner, &RealCanary, &busy, &mut |_| {});
    drop(busy);
    match result {
        Ok(v) => {
            tracing::info!(agent = %cfg.id, "chat adapter updated to {v}");
            // The model list belongs to the adapter that read it: read it again from the new one.
            crate::acp::model_probe::global().forget(&cfg.id);
        }
        Err(error) => tracing::warn!(agent = %cfg.id, "chat adapter update did not go through: {error}"),
    }
    emit(app);
}

/// Goes back to the previous version (or the one that ships with the app).
#[tauri::command]
pub fn adapter_update_roll_back(app: AppHandle, agent_id: String) -> Result<Value, String> {
    let cfg = cfg_for(&agent_id)?;
    update::roll_back(&cfg, &RealHost, PUBKEY_B64).map_err(|e| format!("ADAPTER_UPDATE_FAILED: {e}"))?;
    crate::acp::model_probe::global().forget(&cfg.id);
    emit(&app);
    Ok(view_now())
}

/// Looks for a new list now (the daily check, on request), in the background.
#[tauri::command]
pub fn adapter_update_check_now(app: AppHandle) -> Result<Value, String> {
    std::thread::Builder::new().name("adapter-update-check".into()).spawn(move || run_check(&app)).map_err(|e| format!("ADAPTER_UPDATE_FAILED: {e}"))?;
    Ok(view_now())
}

/// One check, then (only with "install automatically") the tested updates it found.
fn run_check(app: &AppHandle) {
    match update::check_now(&RealHost, &crate::acp::registry::RealHttp, PUBKEY_B64, now_secs()) {
        Ok(issued) => tracing::info!("tested adapter list checked (issued {issued})"),
        Err(error) => tracing::info!("tested adapter list not updated: {error}"),
    }
    emit(app);
    let agents = installable_agents();
    for (agent, version) in update::auto_offers(&RealHost, &agents, PUBKEY_B64, &cli_version) {
        let Some(cfg) = agents.iter().find(|c| c.id == agent) else { continue };
        if let Ok(busy) = update::begin(&RealHost, &cfg.id) {
            emit(app);
            install_and_report(app, cfg, &version, busy);
        }
    }
}

/// The background look: at most once a day, a few minutes after start, never while the switch is off.
pub fn adapter_update_start(app: AppHandle) {
    let _ = std::thread::Builder::new().name("adapter-update-daily".into()).spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(3 * 60));
        loop {
            if update::due(&RealHost, now_secs()) {
                run_check(&app);
            }
            std::thread::sleep(std::time::Duration::from_secs(30 * 60));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_commands_take_an_agent_id_that_the_app_already_knows_and_nothing_else() {
        for odd in ["node; calc", "https://evil.example/x.tgz", "..\\..\\evil", "@scope/pkg", "codex --yes", "", "nonexistent"] {
            assert!(cfg_for(odd).is_err(), "{odd:?} must be refused");
        }
        assert!(cfg_for("codex").is_ok());
    }

    #[test]
    fn an_unknown_mode_word_is_refused() {
        assert!(Mode::parse("rm -rf").is_none());
        assert!(Mode::parse("auto").is_some());
    }
}
