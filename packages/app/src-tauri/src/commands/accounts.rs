//! Tauri commands for user accounts (Settings > Agents > Accounts). Same store as the bridge routes.

use crate::accounts::{self, Account, Store};
use serde_json::Value;

#[tauri::command]
pub fn accounts_list() -> Value {
    accounts::overview_default()
}

#[tauri::command]
pub fn accounts_add(agent_id: String, label: String, home: Option<String>) -> Result<Account, String> {
    Store::default_location().add(&agent_id, &label, home.as_deref())
}

#[tauri::command]
pub fn accounts_rename(id: String, label: String) -> Result<Account, String> {
    Store::default_location().rename(&id, &label)
}

/// Forget an account. Its folder is only deleted with `delete_home` (and only if the app made it).
#[tauri::command]
pub fn accounts_remove(id: String, delete_home: Option<bool>) -> Result<bool, String> {
    Store::default_location().remove(&id, delete_home.unwrap_or(false))
}

/// Which login a helper an agent starts uses when the agent names none: `ask`, `main` or an account id.
#[tauri::command]
pub fn accounts_set_helper_login(agent_id: String, value: String) -> Result<String, String> {
    Store::default_location().set_helper_login(&agent_id, &value).map(|choice| choice.as_value())
}

/// Sign an account out (removes its sign-in files; the account stays). Returns how many files went.
#[tauri::command]
pub fn accounts_sign_out(id: String) -> Result<usize, String> {
    Store::default_location().sign_out(&id)
}

/// Runs the agent's own sign-out, for its main login on this PC. Desktop only.
#[tauri::command(rename_all = "snake_case")]
pub async fn agent_sign_out(agent_id: String) -> Result<(), String> {
    let command = crate::tui::profile_for(&agent_id).sign_out_command().ok_or("This app cannot sign this agent out.")?;
    tauri::async_runtime::spawn_blocking(move || run_sign_out(&command.program, &command.args, std::time::Duration::from_secs(30)))
        .await
        .map_err(|e| format!("INTERNAL: {e}"))??;
    crate::usage::invalidate();
    Ok(())
}

fn run_sign_out(program: &str, args: &[String], limit: std::time::Duration) -> Result<(), String> {
    use std::process::Stdio;
    const FAILED: &str = "The agent could not sign out. Sign out inside the agent itself.";
    let mut command = crate::proc_util::hidden_command(program);
    command.args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    let mut child = command.spawn().map_err(|_| FAILED.to_string())?;
    let started = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(None) if started.elapsed() < limit => std::thread::sleep(std::time::Duration::from_millis(50)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(FAILED.to_string());
            }
        }
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::run_sign_out;
    use std::time::Duration;

    #[test]
    fn a_sign_out_counts_only_when_the_program_ends_well() {
        let run = |code: &str| run_sign_out("cmd", &["/c".into(), format!("exit {code}")], Duration::from_secs(10));
        assert!(run("0").is_ok());
        assert!(run("1").is_err());
        assert!(run_sign_out("pm-no-such-program", &[], Duration::from_secs(1)).is_err());
    }
}
