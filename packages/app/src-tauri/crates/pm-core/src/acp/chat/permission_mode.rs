//! How strict an agent's permission modes are, for what an AGENT may switch without the person (`run_agent` /
//! `followup_task` `permission_mode`, and mode-switch questions answered with `answer_prompt`).
//!
//! The person's default for a chat is their pinned mode (Settings > pins) when the agent offers it, else the mode the agent
//! itself opened the session in. The mode in use NOW never counts: a caller can move that.

use serde_json::Value;

use super::AcpChat;
use crate::acp::state::PermissionWait;

/// The agent's permission setting: its option id, the mode in use and `(id, name)` of every mode it offers.
pub struct Modes {
    pub option_id: String,
    pub current: String,
    pub offered: Vec<(String, String)>,
}

impl Modes {
    /// The offered mode named `wanted` (its id, or the name the picker shows).
    pub fn find(&self, wanted: &str) -> Option<&(String, String)> {
        self.offered.iter().find(|(id, _)| id == wanted).or_else(|| self.offered.iter().find(|(id, name)| id.eq_ignore_ascii_case(wanted) || name.eq_ignore_ascii_case(wanted)))
    }

    pub fn name_of(&self, id: &str) -> String {
        self.offered.iter().find(|(v, _)| v == id).map_or_else(|| id.to_string(), |(_, name)| name.clone())
    }
}

pub fn modes_in(options: &[Value]) -> Option<Modes> {
    let option = options.iter().find(|o| o["category"] == "mode")?;
    let offered: Vec<(String, String)> = option["options"]
        .as_array()?
        .iter()
        .filter_map(|c| {
            let id = c["value"].as_str()?;
            Some((id.to_string(), c["name"].as_str().unwrap_or(id).to_string()))
        })
        .collect();
    (!offered.is_empty()).then(|| Modes { option_id: option["id"].as_str().unwrap_or("mode").to_string(), current: option["currentValue"].as_str().unwrap_or_default().to_string(), offered })
}

/// Higher asks the person less. `None`: an id this app does not know, which counts as looser than anything.
pub fn rank(mode_id: &str) -> Option<u8> {
    let key: String = mode_id.chars().filter(char::is_ascii_alphanumeric).collect::<String>().to_ascii_lowercase();
    Some(match key.as_str() {
        "plan" | "readonly" => 0,
        "default" | "manual" | "ask" => 1,
        "acceptedits" | "autoedit" => 2,
        "auto" => 3,
        "bypasspermissions" | "fullaccess" | "agentfullaccess" | "yolo" => 4,
        _ => return None,
    })
}

/// The word on the card only, never whether a card is needed. `build` is a normal working mode (OpenCode's), so it is not
/// "high" although it stays unranked: an agent still cannot move there from plan by itself.
pub fn risk(mode_id: &str) -> &'static str {
    match rank(mode_id) {
        Some(r) if r < 4 => "medium",
        None if mode_id == "build" => "medium",
        _ => "high",
    }
}

/// May an agent switch to `mode` by itself, when the person's default is `default`? The same mode, or one known to be no
/// looser. An unknown or unranked default leaves only the modes that change nothing (plan, read only).
pub fn within(mode: &str, default: Option<&str>) -> bool {
    default == Some(mode) || rank(mode).is_some_and(|r| r <= default.and_then(rank).unwrap_or(0))
}

impl AcpChat {
    pub fn permission_modes(&self) -> Option<Modes> {
        modes_in(&self.session().snapshot().config_options)
    }

    pub fn default_permission_mode(&self) -> Option<String> {
        let pinned = crate::agent_rules::store().effective(self.agent_id(), Some(&self.project())).mode;
        pinned.filter(|m| self.permission_modes().is_some_and(|modes| modes.offered.iter().any(|(id, _)| id == m))).or_else(|| self.session().start_mode())
    }

    /// A question that switches the agent's own mode ("leave plan mode and ..."): would this option loosen it past the
    /// person's default? Then no agent answers it, whatever the switches say.
    pub fn loosens_by_answer(&self, wait: &PermissionWait, option_id: &str, option_kind: &str) -> bool {
        wait.tool_kind.as_deref() == Some("switch_mode") && !option_kind.starts_with("reject") && !within(option_id, self.default_permission_mode().as_deref())
    }
}

#[cfg(test)]
mod tests {
    use super::{risk, within};

    #[test]
    fn build_is_not_called_high_risk_and_is_still_not_the_agents_to_pick() {
        assert_eq!((risk("build"), risk("auto"), risk("bypassPermissions"), risk("dontAsk")), ("medium", "medium", "high", "high"));
        assert!(!within("build", Some("plan")) && !within("build", None));
    }

    #[test]
    fn only_the_same_or_a_known_stricter_mode_is_the_agents_to_pick() {
        for (mode, default) in [("default", "default"), ("plan", "default"), ("default", "acceptEdits"), ("read-only", "auto"), ("build", "build"), ("plan", "build"), ("acceptEdits", "bypassPermissions")] {
            assert!(within(mode, Some(default)), "{mode} under {default}");
        }
        for (mode, default) in [("acceptEdits", "default"), ("auto", "default"), ("bypassPermissions", "default"), ("bypassPermissions", "auto"), ("default", "plan"), ("build", "bypassPermissions"), ("dontAsk", "default"), ("default", "build")] {
            assert!(!within(mode, Some(default)), "{mode} over {default}");
        }
        assert!(within("plan", None) && !within("default", None), "no known default: only a mode that changes nothing");
    }
}
