//! OpenCode finds a provider by its key variable (`OPENROUTER_API_KEY`) or by `{env:NAME}` in its settings. Its model list is
//! read with the whole environment, so a chat without these variables offered models it could not run.
//! No `way`: OpenCode works with no sign-in at all, and says itself which services it has (`sign_in_list`).

use std::path::PathBuf;

use crate::tui::own_way::{OwnWay, Shell};

pub(super) fn own_way(shell: &Shell) -> OwnWay {
    let mut env: Vec<String> = shell.names_with(&[""]).into_iter().filter(|n| n.to_ascii_uppercase().ends_with("_API_KEY")).collect();
    let config = shell.get("XDG_CONFIG_HOME").map(PathBuf::from).or_else(|| Some(shell.home.as_ref()?.join(".config")));
    let mut files: Vec<PathBuf> = config.into_iter().map(|c| c.join("opencode")).chain(shell.home.clone()).flat_map(|d| [d.join("opencode.json"), d.join("opencode.jsonc")]).collect();
    files.extend(shell.get("OPENCODE_CONFIG").map(PathBuf::from));
    for text in files.iter().filter_map(|f| std::fs::read_to_string(f).ok()) {
        env.extend(text.split("{env:").skip(1).filter_map(|rest| rest.split('}').next()).map(|n| n.trim().to_string()).filter(|n| shell.get(n).is_some()));
    }
    env.extend(["XDG_CONFIG_HOME", "OPENCODE_CONFIG"].map(String::from).into_iter().filter(|n| shell.get(n).is_some()));
    env.sort();
    env.dedup();
    OwnWay { way: None, env }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_keys_and_the_names_in_the_settings_go_along() {
        let home = std::env::temp_dir().join(format!("pm-ownway-oc-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(home.join(".config/opencode")).unwrap();
        std::fs::write(home.join(".config/opencode/opencode.json"), r#"{"a":"{env:MY_GATE}","b":"{env:NOT_SET}"}"#).unwrap();
        let vars = [("OPENROUTER_API_KEY", "k"), ("MY_GATE", "g"), ("GITHUB_TOKEN", "t")].map(|(a, b)| (a.to_string(), b.to_string())).to_vec();
        let own = own_way(&Shell { vars, home: Some(home) });
        assert_eq!(own, OwnWay { way: None, env: vec!["MY_GATE".into(), "OPENROUTER_API_KEY".into()] });
    }
}
