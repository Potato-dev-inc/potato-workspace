//! Tauri commands for the agent doctor's Install button (see `crate::agent_install`). Tauri
//! commands are the webview's own channel: no bridge route or MCP tool reaches these.

use super::*;

/// The exact commands Install would run for `agent_id`, in order, with where each comes from.
/// Runs nothing.
#[tauri::command(async)]
pub fn agents_install_plan(agent_id: String) -> Result<Value, String> {
    crate::agent_install::plan(&agent_id)
}

/// Runs one step the person confirmed, in a visible PowerShell pane. `shown_command` must equal
/// the command text of that step in a freshly built plan.
#[tauri::command(async)]
pub fn agents_install_run(
    agent_id: String,
    step: usize,
    shown_command: String,
    acknowledged_risk: bool,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<Value, String> {
    crate::agent_install::start(&app, &state.registry, &agent_id, step, &shown_command, acknowledged_risk)
}

/// Has the install pane's command finished, and with which exit code?
#[tauri::command]
pub fn agents_install_status(pane_id: String, state: State<'_, AppState>) -> Value {
    crate::agent_install::status(&state.registry, &pane_id)
}

/// After an install: refresh PATH for this process and check the agent again.
#[tauri::command(async)]
pub fn agents_install_finish(agent_id: String) -> Result<Value, String> {
    crate::agent_install::finish(&agent_id)
}

// One-click installs for the basics and the small marketplace (`crate::agent_install::basics`). The window sends an entry id and
// nothing else: the command is built from the app's own fixed list.

/// The fixed list: each entry with its exact commands (or why none can run) and whether it is already there. Runs nothing.
#[tauri::command(async)]
pub fn basics_list() -> Value {
    crate::agent_install::basics::list_view(&crate::agent_install::plan::Tools::detect())
}

/// Runs the first step for `id` in a visible window. `steps` is how many steps the person saw.
#[tauri::command(async)]
pub fn basics_run(id: String, steps: usize, state: State<'_, AppState>, app: AppHandle) -> Result<Value, String> {
    crate::agent_install::basics::run_first_step(&id, steps, &crate::agent_install::plan::Tools::detect(), &|plan, i| {
        crate::agent_install::start_plan(&app, &state.registry, plan, i, &plan.steps[i].command, false, "Install")
    })
}

/// After a step: refresh PATH for this process, then say whether it is there now.
#[tauri::command(async)]
pub fn basics_finish(id: String) -> Result<Value, String> {
    crate::agent_install::path_refresh::refresh_process_path();
    let installed = crate::agent_install::basics::installed_now(&id)?;
    Ok(serde_json::json!({ "installed": installed, "needs_restart": !installed }))
}

/// For "Ask an agent to fix it": the command that was run and the masked tail of its window. Only an install window the app started.
#[tauri::command(async)]
pub fn basics_failure(id: String, pane_id: String, state: State<'_, AppState>) -> Result<Value, String> {
    let text = crate::agent_install::pane_text(&state.registry, &pane_id)?;
    crate::agent_install::basics::failure_report(&id, &text, &crate::agent_install::plan::Tools::detect())
}
