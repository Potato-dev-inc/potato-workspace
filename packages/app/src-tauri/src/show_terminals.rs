//! "Show terminals" (Settings > Agents): off by default. While it is off every place that starts an agent starts a
//! chat, agents that can only run in a terminal are not offered, and the terminal-only controls are hidden. It never
//! closes or stops anything that is already open: this is about what the app OFFERS, not what runs.
//!
//! The switch is a public setting (`show_terminals`). This module keeps the last value for code with no settings in
//! hand (the phone's new-chat route). The webview reads the same key itself (`lib/showTerminals.ts`).

use std::sync::atomic::{AtomicBool, Ordering};

use serde_json::Value;

/// The key in the public settings.
pub const KEY: &str = "show_terminals";

static SETTING: AtomicBool = AtomicBool::new(false);

/// The switch in a settings value: on only when it is `true`. Absent, null or anything else is off.
pub fn setting_on(public: &Value) -> bool {
    public.get(KEY).and_then(Value::as_bool) == Some(true)
}

/// Called with the effective public settings whenever they change and once at startup.
pub fn apply_settings(public: &Value) {
    SETTING.store(setting_on(public), Ordering::SeqCst);
}

/// Whether terminals are offered: the switch is on, or Chat itself is off (then a chat cannot start, and hiding the
/// terminal would leave nothing to start).
pub fn allowed(setting: bool, chat_on: bool) -> bool {
    setting || !chat_on
}

/// The agents a chat can start for right now, as `(id, label)`: Chat is on, the agent has a chat way to run (its own or the
/// person's overlay), it is not switched off and its add-on is installed.
pub fn chat_agents() -> Vec<(String, String)> {
    pm_core::device_link::pclink::engine_services::chat_agents()
}

/// Whether `agent` is one of `chat_agents` (any case).
pub fn can_chat(agent: &str) -> bool {
    chat_agents().iter().any(|(id, _)| id.eq_ignore_ascii_case(agent))
}

/// Whether terminals are offered right now.
pub fn shown() -> bool {
    allowed(SETTING.load(Ordering::SeqCst), crate::acp::chat_enabled())
}

/// Where the switch is, as the person finds it.
pub const SWITCH: &str = "Settings > Agents > All agents > Show terminals";

/// What an agent is told when it asks for something that would open a new terminal while terminals are off, where a
/// terminal would work if the switch were on.
pub fn refusal(why: &str) -> crate::operations::OperationError {
    refusal_with(why, &switch_advice())
}

pub fn switch_advice() -> String {
    format!("The person can turn it on in {SWITCH}.")
}

/// Whether a terminal run of `agent` would start on this PC: its program is there, and it is not OpenCode's native agent on
/// 2.x (which has no terminal).
pub fn terminal_works(agent: &str) -> bool {
    let native_gone = agent == "opencode_native" && crate::opencode::edition::installed_major().is_some_and(|major| major >= 2);
    !native_gone && crate::tui::profile_for(agent).is_installed()
}

/// [`refusal`] that suggests the switch only when it would help `agent`.
pub fn refusal_for(agent: &str, why: &str) -> crate::operations::OperationError {
    if terminal_works(agent) {
        refusal(why)
    } else {
        refusal_with(why, "Pick an agent that can run as a chat.")
    }
}

pub fn refusal_with(why: &str, advice: &str) -> crate::operations::OperationError {
    let message = format!("Nothing was started: Show terminals is off, and {why}. {advice}");
    let mut error = crate::operations::OperationError::new("TERMINALS_OFF", message, false);
    error.context = serde_json::json!({ "retryable": false });
    error
}

/// A run an agent asked for that would open a NEW terminal while terminals are off. A background run opens none, and a run in a
/// terminal that is already open keeps working.
pub fn blocks_new_terminal(by_agent: bool, shown: bool, headless: bool, in_open_pane: bool) -> bool {
    by_agent && !shown && !headless && !in_open_pane
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_switch_is_off_unless_it_is_true() {
        assert!(!setting_on(&json!({})));
        assert!(!setting_on(&json!({"show_terminals": null})));
        assert!(!setting_on(&json!({"show_terminals": "yes"})));
        assert!(!setting_on(&json!({"show_terminals": false})));
        assert!(setting_on(&json!({"show_terminals": true})));
    }

    #[test]
    fn it_is_off_for_new_and_existing_profiles() {
        assert_eq!(crate::settings_store::default_public_settings()["show_terminals"], json!(false));
        // A profile saved before the setting existed has no key: off.
        let old = crate::settings_store::public_settings_from_store_file(&json!({"settings": {"theme": "dark", "acp_chat_enabled": true}}));
        assert_eq!(old["show_terminals"], json!(false));
        assert!(!setting_on(&old));
        let on = crate::settings_store::public_settings_from_store_file(&json!({"settings": {"show_terminals": true}}));
        assert!(setting_on(&on));
    }

    #[test]
    fn the_switch_can_be_patched_like_any_public_setting() {
        let defaults = crate::settings_store::default_public_settings();
        let on = crate::settings_store::merge_public_settings(&defaults, &json!({"show_terminals": true}));
        assert!(setting_on(&on));
        let off = crate::settings_store::merge_public_settings(&on, &json!({"show_terminals": false}));
        assert!(!setting_on(&off));
    }

    #[test]
    fn only_a_new_terminal_an_agent_asks_for_is_blocked() {
        assert!(blocks_new_terminal(true, false, false, false), "a follow-up on a closed terminal or an unknown worker_id");
        assert!(!blocks_new_terminal(true, true, false, false), "the switch is on");
        assert!(!blocks_new_terminal(true, false, true, false), "a background run has no terminal");
        assert!(!blocks_new_terminal(true, false, false, true), "an open terminal keeps working");
        assert!(!blocks_new_terminal(false, false, false, false), "the app's own runs");
        let error = refusal("x cannot run as a chat");
        assert_eq!(error.code, "TERMINALS_OFF");
        assert!(error.message.contains("x cannot run as a chat") && error.message.contains("Settings > Agents > All agents > Show terminals"), "{}", error.message);
    }

    #[test]
    fn terminals_stay_when_chat_cannot_start() {
        assert!(!allowed(false, true), "off + chat on: hidden");
        assert!(allowed(true, true), "on: shown");
        assert!(allowed(false, false), "chat is off: a terminal is the only way, so it stays");
        assert!(allowed(true, false));
    }
}
