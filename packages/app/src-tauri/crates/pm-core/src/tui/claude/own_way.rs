//! Claude without a claude.ai login: what `claude` itself accepts, in its own order (code.claude.com/docs/en/authentication):
//! a cloud provider switch, a gateway token, an API key, `apiKeyHelper`, a long-lived token, then the login. Shell variables
//! and the `env` / `apiKeyHelper` of the person's `settings.json` count; the chat adapter reads that file by itself.

use serde_json::Value;

use crate::tui::own_way::{OwnWay, Shell, Way};

const API_KEY: &str = "ANTHROPIC_API_KEY";
const CLOUD_SWITCH: &str = "CLAUDE_CODE_USE_";
/// Names that belong to the way in. The model choices (`ANTHROPIC_MODEL`, ...) are in `acp.toml` already.
const PREFIXES: [&str; 5] = ["ANTHROPIC_", CLOUD_SWITCH, "CLAUDE_CODE_SKIP_", "CLAUDE_CODE_CLIENT_", "CLAUDE_CODE_OAUTH_TOKEN"];
/// A cloud provider's own credentials: only for a person who switched that on.
const CLOUD_PREFIXES: [&str; 6] = ["AWS_", "GOOGLE_", "GCLOUD_", "CLOUD_ML_", "VERTEX_", "AZURE_"];

fn on(v: &str) -> bool {
    !matches!(v.trim().to_ascii_lowercase().as_str(), "" | "0" | "false" | "no" | "off")
}

pub(super) fn own_way(shell: &Shell) -> OwnWay {
    let moved = shell.get("CLAUDE_CONFIG_DIR").map(std::path::PathBuf::from);
    let Some(dir) = moved.clone().or_else(|| Some(shell.home.as_ref()?.join(".claude"))) else { return OwnWay::default() };
    let read = |path: std::path::PathBuf| std::fs::read_to_string(path).ok().and_then(|t| serde_json::from_str::<Value>(t.trim_start_matches('\u{feff}')).ok()).unwrap_or(Value::Null);
    let settings = read(dir.join("settings.json"));
    let state = read(moved.or_else(|| shell.home.clone()).unwrap_or_default().join(".claude.json"));
    let set = |name: &str| shell.get(name).or_else(|| settings["env"][name].as_str().filter(|v| !v.trim().is_empty()));

    let mut env = shell.names_with(&PREFIXES);
    let key_allowed = shell.get(API_KEY).is_some_and(|key| key_is_wanted(key, &state, &dir));
    if !key_allowed {
        env.retain(|n| !n.eq_ignore_ascii_case(API_KEY));
    }
    let in_settings = settings["env"][API_KEY].as_str().is_some_and(|v| !v.trim().is_empty());
    let cloud = shell.names_with(&[CLOUD_SWITCH]).into_iter().chain(settings["env"].as_object().into_iter().flatten().map(|(n, _)| n.clone()).filter(|n| n.starts_with(CLOUD_SWITCH)));
    let cloud = cloud.into_iter().any(|n| set(&n).is_some_and(on));
    if cloud {
        env.extend(shell.names_with(&CLOUD_PREFIXES));
    }
    let way = if cloud || (set("ANTHROPIC_BASE_URL").is_some() && set("ANTHROPIC_AUTH_TOKEN").is_some()) {
        Some(Way::Provider)
    } else if key_allowed || in_settings || set("ANTHROPIC_AUTH_TOKEN").is_some() || set("CLAUDE_CODE_OAUTH_TOKEN").is_some() || settings["apiKeyHelper"].as_str().is_some_and(|v| !v.trim().is_empty()) {
        Some(Way::Key)
    } else {
        None
    };
    OwnWay { way, env }
}

/// Claude's terminal asks once before it uses an `ANTHROPIC_API_KEY` it finds, and keeps the answer (the key's last 20
/// characters) in `.claude.json`. A chat cannot ask, and would bill the key without a word. So the answer decides; with
/// none given, a login that is there wins and the key is used only when there is no login.
fn key_is_wanted(key: &str, state: &Value, dir: &std::path::Path) -> bool {
    let end: String = key.chars().skip(key.chars().count().saturating_sub(20)).collect();
    let said = |list: &str| state["customApiKeyResponses"][list].as_array().is_some_and(|l| l.iter().any(|v| v.as_str() == Some(end.as_str())));
    if said("approved") {
        return true;
    }
    // macOS keeps the login in the keychain; its account line is the sign of it there.
    let login = dir.join(".credentials.json").is_file() || (cfg!(target_os = "macos") && state["oauthAccount"].is_object());
    !said("rejected") && !login
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shell(name: &str, vars: &[(&str, &str)], files: &[(&str, &str)]) -> Shell {
        let home = std::env::temp_dir().join(format!("pm-ownway-{name}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(home.join(".claude")).unwrap();
        for (file, text) in files {
            std::fs::write(home.join(file), text).unwrap();
        }
        Shell { vars: vars.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(), home: Some(home) }
    }
    const LOGIN: (&str, &str) = (".claude/.credentials.json", "{}");
    const KEY: (&str, &str) = ("ANTHROPIC_API_KEY", "sk-ant-fake-0123456789abcdefghij");

    #[test]
    fn nothing_set_up_means_the_login_decides() {
        assert_eq!(own_way(&shell("none", &[("PATH", "x"), ("AWS_PROFILE", "work"), ("CLAUDE_CODE_EFFORT_LEVEL", "high")], &[LOGIN])), OwnWay::default());
    }

    #[test]
    fn a_shell_key_is_used_without_a_login_and_never_bills_quietly_over_one() {
        let used = |s: Shell| {
            let own = own_way(&s);
            assert_eq!(own.way.is_some(), own.env.contains(&"ANTHROPIC_API_KEY".to_string()));
            own.way == Some(Way::Key)
        };
        assert!(used(shell("key", &[KEY], &[])));
        assert!(!used(shell("both", &[KEY], &[LOGIN])));
        let said = |list: &str| format!(r#"{{"customApiKeyResponses":{{"{list}":["0123456789abcdefghij"]}}}}"#);
        assert!(used(shell("yes", &[KEY], &[LOGIN, (".claude.json", &said("approved"))])));
        assert!(!used(shell("no", &[KEY], &[(".claude.json", &said("rejected"))])));
    }

    #[test]
    fn a_gateway_and_a_cloud_account_are_the_persons_own_provider() {
        let own = own_way(&shell("gw", &[("ANTHROPIC_BASE_URL", "http://x"), ("ANTHROPIC_AUTH_TOKEN", "t")], &[LOGIN]));
        assert_eq!((own.way, own.env.len()), (Some(Way::Provider), 2));
        let own = own_way(&shell("aws", &[("CLAUDE_CODE_USE_BEDROCK", "1"), ("AWS_PROFILE", "work"), ("GITHUB_TOKEN", "t")], &[]));
        assert_eq!(own.way, Some(Way::Provider));
        assert!(own.env.contains(&"AWS_PROFILE".into()) && !own.env.contains(&"GITHUB_TOKEN".into()));
        assert_eq!(own_way(&shell("off", &[("CLAUDE_CODE_USE_BEDROCK", "0")], &[])).way, None);
    }

    #[test]
    fn the_settings_file_counts_too() {
        let with = |text: &str| own_way(&shell("file", &[], &[(".claude/settings.json", text)])).way;
        assert_eq!(with(r#"{"apiKeyHelper":"get-key"}"#), Some(Way::Key));
        assert_eq!(with(r#"{"env":{"ANTHROPIC_API_KEY":"k"}}"#), Some(Way::Key));
        assert_eq!(with(r#"{"env":{"ANTHROPIC_BASE_URL":"http://x","ANTHROPIC_AUTH_TOKEN":"t"}}"#), Some(Way::Provider));
        assert_eq!(with(r#"{"env":{"CLAUDE_CODE_USE_VERTEX":"1"}}"#), Some(Way::Provider));
        assert_eq!(with("not json"), None);
    }
}
