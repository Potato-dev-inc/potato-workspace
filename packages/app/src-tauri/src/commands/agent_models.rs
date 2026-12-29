//! Tauri commands for agent contexts and model inspection.

use super::*;

#[tauri::command]
pub async fn list_agent_contexts() -> Result<Vec<crate::agent_contexts::AgentContextProfile>, String>
{
    Ok(crate::agent_contexts::list_agent_context_profiles())
}

#[tauri::command]
pub async fn inspect_agent_model(
    state: State<'_, AppState>,
    pane_id: String,
    lines: Option<usize>,
) -> Result<crate::agent_contexts::AgentModelInspection, String> {
    let pane = state
        .registry
        .lock()
        .list()
        .into_iter()
        .find(|pane| pane.id == pane_id)
        .ok_or_else(|| format!("unknown pane: {pane_id}"))?;
    let agent_type = context_agent(&pane.agent_type)?;
    let buffer = registry_read_buffer(&state.registry, &pane_id, lines.unwrap_or(200))?;
    Ok(crate::agent_contexts::inspect_agent_model(
        pane_id,
        agent_type,
        &buffer,
    ))
}

#[tauri::command]
pub async fn read_agent_context(
    state: State<'_, AppState>,
    agent_type: Option<String>,
    pane_id: Option<String>,
) -> Result<serde_json::Value, String> {
    if let Some(pane_id) = pane_id {
        let pane = state
            .registry
            .lock()
            .list()
            .into_iter()
            .find(|pane| pane.id == pane_id)
            .ok_or_else(|| format!("unknown pane: {pane_id}"))?;
        let buffer = registry_read_buffer(&state.registry, &pane_id, 200)?;
        let context =
            crate::agent_contexts::build_pane_agent_context(pane, &buffer)
                .ok_or_else(|| "unknown pane agent_type".to_string())?;
        return serde_json::to_value(context)
            .map_err(|err| format!("serialize agent context: {err}"));
    }

    let agent_type = agent_type.ok_or_else(|| "agent_type or pane_id is required".to_string())?;
    let agent_type = context_agent(&agent_type)?;
    serde_json::to_value(crate::agent_contexts::get_agent_context_profile(agent_type))
        .map_err(|err| format!("serialize agent context profile: {err}"))
}

/// Registry gate for the commands above: unknown ids get the `UNKNOWN_AGENT_TYPE` message.
fn context_agent(agent_type: &str) -> Result<AgentType, String> {
    match crate::agent_contexts::registered_context_agent(agent_type) {
        Ok(Some(agent_type)) => Ok(agent_type),
        Ok(None) => Err(format!("no agent context for agent_type: {agent_type}")),
        Err(unknown) => {
            Err(crate::operations::OperationError::unknown_agent_type(unknown.id, unknown.valid).message)
        }
    }
}

/// What the New agent page's model picker needs for one agent.
#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct AgentModelOptions {
    /// A terminal pane can start on a model (the agent has a launch flag for it). A chat always can: it sets the
    /// model once the session lists its settings.
    pub terminal: bool,
    /// The model the agent uses when none is asked for, when it can be told.
    pub default_model: Option<String>,
    /// Models worth listing, best known first. Empty: the page offers a typed id.
    pub models: Vec<String>,
    /// The agent's own model setting as it last sent it (ACP `configOptions` entry, category `model`), from the newest
    /// saved chat that has one. The same list the chat's model picker shows. `None`: this agent never reported one.
    pub live: Option<serde_json::Value>,
    /// This agent's list could not be read (the probe failed): the page says so quietly and offers Default and a typed id.
    pub live_failed: bool,
    /// The agent's own permission-mode and effort settings (ACP `configOptions` entries, categories `mode` and `thought_level`),
    /// as a chat's pickers show them, with `currentValue` the one a new chat starts on. Empty: never reported.
    pub settings: Vec<serde_json::Value>,
}

/// The newest model setting (a `select` with at least two plain choices) among `records` (given newest first).
pub(crate) fn live_model_option(records: &[crate::acp::record::ConversationRecord]) -> Option<serde_json::Value> {
    records.iter().find_map(|r| crate::acp::model_probe::model_option(&r.config_options))
}

pub(crate) fn model_options_for(agent_type: &str, folder: Option<&std::path::Path>) -> AgentModelOptions {
    let profile = crate::tui::profile_for(agent_type);
    AgentModelOptions {
        terminal: crate::tui::pane_model_args(agent_type, "probe").is_some(),
        default_model: if profile.probes_default_model() { profile.default_model() } else { None },
        models: profile.model_choices_in(folder),
        live: live_model_option(&crate::acp::conversations::global().records_of_agent(agent_type)),
        live_failed: false,
        settings: setting_options_of(&crate::acp::conversations::global().records_of_agent(agent_type)),
    }
}

/// The newest chat's mode and effort settings.
pub(crate) fn setting_options_of(records: &[crate::acp::record::ConversationRecord]) -> Vec<serde_json::Value> {
    records.iter().map(|r| crate::acp::model_probe::setting_options(&r.config_options)).find(|l| !l.is_empty()).unwrap_or_default()
}

/// `model_options_for`, with the agent's own list read first time too: from the cache for the adapter version that runs now,
/// else from an old chat, else by one short probe session (no prompt). A probe that fails leaves `live` empty and says so.
pub(crate) fn model_options_probed(agent_type: &str, folder: Option<&std::path::Path>, cache: &crate::acp::model_probe::ModelCache, probe: &dyn crate::acp::model_probe::Probe) -> AgentModelOptions {
    use crate::acp::model_probe::Outcome;
    let mut options = model_options_for(agent_type, folder);
    // An old chat's list is used without a probe only when that chat also had the mode and effort settings: otherwise the
    // probe runs so the New agent page gets its chips too (and a failed probe still shows the old chat's list).
    let from_chats = options.live.take();
    // An agent whose own settings add models is asked itself: an old chat knows nothing of a provider added since.
    let own_models = !crate::tui::profile_for(agent_type).model_config_files().is_empty();
    let use_chats = !options.settings.is_empty() && !own_models;
    match cache.resolve(probe, agent_type, if use_chats { from_chats.clone() } else { None }) {
        Outcome::Found(option) => options.live = Some(option),
        Outcome::NoList => options.live = from_chats,
        Outcome::Failed(_) if from_chats.is_some() => options.live = from_chats,
        Outcome::Failed(_) => options.live_failed = true,
    }
    if options.settings.is_empty() {
        options.settings = cache.extras(agent_type);
    }
    if own_models {
        add_missing_models(&mut options.live, &options.models);
    }
    options
}

/// Puts the models the agent lists in this folder into its live list (a project's own provider is not in the list read elsewhere).
fn add_missing_models(live: &mut Option<serde_json::Value>, listed: &[String]) {
    let Some(choices) = live.as_mut().and_then(|l| l["options"].as_array_mut()) else { return };
    let known: std::collections::HashSet<String> = choices.iter().filter_map(|c| c["value"].as_str().map(str::to_string)).collect();
    choices.extend(listed.iter().filter(|m| !known.contains(*m)).map(|m| serde_json::json!({ "value": m, "name": m })));
}

/// Models for the picker. Probing the CLI can take seconds, so it runs off the UI thread.
#[tauri::command]
pub async fn agent_model_options(agent_id: String, folder: Option<String>) -> Result<AgentModelOptions, String> {
    let agent = context_agent_id(&agent_id)?;
    tauri::async_runtime::spawn_blocking(move || model_options_blocking(&agent, folder.as_deref().map(std::path::Path::new)))
        .await
        .map_err(|err| format!("model list failed: {err}"))
}

/// The picker's answer for a registered agent; may probe the CLI for seconds, so call it off the async runtime.
/// Shared by the desktop command and the phone's `GET /phone/new-chat/models`.
pub(crate) fn model_options_blocking(agent: &str, folder: Option<&std::path::Path>) -> AgentModelOptions {
    let wants_chat = crate::acp::chat_enabled() && crate::acp::config::find_builtin(agent).is_some_and(|cfg| !cfg.disabled);
    if wants_chat {
        model_options_probed(agent, folder, crate::acp::model_probe::global(), &crate::acp::model_probe::LiveProbe)
    } else {
        model_options_for(agent, folder)
    }
}

/// Registry gate: an id nobody registered is an error, a registered one is used as given.
pub(crate) fn context_agent_id(agent_id: &str) -> Result<String, String> {
    let id = agent_id.trim();
    if id.is_empty() || !crate::tui::is_registered(id) {
        return Err(format!("UNKNOWN_AGENT_TYPE: {agent_id:?} is not an agent."));
    }
    Ok(crate::tui::current_agent_id(id).to_string())
}

#[cfg(test)]
mod model_options_tests {
    use super::*;

    #[test]
    fn a_projects_own_models_join_the_list_once() {
        let mut live = Some(serde_json::json!({ "options": [{ "value": "a/one", "name": "One" }] }));
        add_missing_models(&mut live, &["a/one".into(), "mine/two".into()]);
        let live = live.unwrap();
        assert_eq!(live["options"].as_array().unwrap().len(), 2);
        assert_eq!(live["options"][1]["value"], "mine/two");
        let mut none = None;
        add_missing_models(&mut none, &["a/one".into()]);
        assert!(none.is_none());
    }

    #[test]
    fn claude_starts_on_a_model_and_lists_its_aliases() {
        let options = model_options_for("claude", None);
        assert!(options.terminal);
        assert!(options.models.iter().any(|m| m == "sonnet"));
    }

    #[test]
    fn an_agent_without_a_model_flag_cannot_start_a_pane_on_one() {
        assert!(!model_options_for("codex", None).terminal);
        assert!(crate::tui::pane_model_args("codex", "gpt-5").is_none());
    }

    #[test]
    fn the_pane_flag_is_the_agents_own_and_a_flag_lookalike_is_refused() {
        assert_eq!(crate::tui::pane_model_args("claude", " opus "), Some(vec!["--model".into(), "opus".into()]));
        assert!(crate::tui::pane_model_args("claude", "--dangerously-skip-permissions").is_none());
        assert!(crate::tui::pane_model_args("claude", "  ").is_none());
    }

    fn record_with(options: Vec<serde_json::Value>) -> crate::acp::record::ConversationRecord {
        serde_json::from_value(serde_json::json!({
            "id": "c", "agent": "claude", "session_id": null, "cwd": "/x", "lane": "acp", "last_known_state": "live",
            "config_options": options, "created_ms": 1, "updated_ms": 1
        })).unwrap()
    }

    #[test]
    fn the_live_list_is_the_newest_saved_model_setting() {
        let mode = serde_json::json!({"id": "mode", "category": "mode", "type": "select", "options": [{"value": "a", "name": "A"}, {"value": "b", "name": "B"}]});
        let model = serde_json::json!({"id": "model", "category": "model", "type": "select", "currentValue": "x", "options": [{"value": "x", "name": "X"}, {"value": "y", "name": "Y", "description": "d"}]});
        let thin = serde_json::json!({"id": "model", "category": "model", "type": "select", "options": [{"value": "x", "name": "X"}]});
        assert_eq!(live_model_option(&[record_with(vec![mode.clone(), model.clone()])]), Some(model.clone()));
        assert_eq!(live_model_option(&[record_with(vec![mode]), record_with(vec![thin])]), None);
        assert_eq!(live_model_option(&[]), None);
    }

    #[test]
    fn an_unregistered_agent_is_refused() {
        assert!(context_agent_id("nope-agent").is_err());
        assert!(context_agent_id("claude").is_ok());
    }
}
