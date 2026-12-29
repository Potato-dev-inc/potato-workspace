//! Codex on the person's own model provider (`model_provider` in `config.toml`): such a provider needs no ChatGPT sign-in,
//! and its key is in the variable the provider's `env_key` / `env_http_headers` name.

use crate::tui::own_way::{OwnWay, Shell, Way};

pub(super) fn own_way(shell: &Shell) -> OwnWay {
    let dir = shell.get("CODEX_HOME").map(std::path::PathBuf::from).or_else(|| Some(shell.home.as_ref()?.join(".codex")));
    let Some(text) = dir.and_then(|d| std::fs::read_to_string(d.join("config.toml")).ok()) else { return OwnWay::default() };
    let Ok(config) = toml::from_str::<toml::Table>(&text) else { return OwnWay::default() };
    let text_of = |t: Option<&toml::Value>| t.and_then(toml::Value::as_str).map(str::to_string);
    let profile = text_of(config.get("profile")).and_then(|p| config.get("profiles")?.get(p));
    let Some(id) = text_of(profile.and_then(|p| p.get("model_provider"))).or_else(|| text_of(config.get("model_provider"))) else { return OwnWay::default() };
    let table = config.get("model_providers").and_then(|t| t.get(&id));
    let wants_login = table.and_then(|t| t.get("requires_openai_auth")).and_then(toml::Value::as_bool).unwrap_or(false);
    if id == "openai" || wants_login {
        return OwnWay::default();
    }
    let headers = table.and_then(|t| t.get("env_http_headers")).and_then(toml::Value::as_table).into_iter().flatten().filter_map(|(_, v)| text_of(Some(v)));
    let mut env: Vec<String> = text_of(table.and_then(|t| t.get("env_key"))).into_iter().chain(headers).filter(|n| shell.get(n).is_some()).collect();
    if id.contains("bedrock") {
        env.extend(shell.names_with(&["AWS_"]));
    }
    OwnWay { way: Some(Way::Provider), env }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with(text: &str) -> OwnWay {
        let home = std::env::temp_dir().join(format!("pm-ownway-codex-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(home.join(".codex")).unwrap();
        std::fs::write(home.join(".codex/config.toml"), text).unwrap();
        own_way(&Shell { vars: vec![("MY_KEY".into(), "k".into()), ("OPENAI_API_KEY".into(), "o".into())], home: Some(home) })
    }

    #[test]
    fn a_provider_of_the_persons_own_needs_no_sign_in_and_gets_its_key() {
        let mine = "[model_providers.mine]\nbase_url = \"http://x\"\nenv_key = \"MY_KEY\"\n";
        assert_eq!(with(&format!("model_provider = \"mine\"\n{mine}")), OwnWay { way: Some(Way::Provider), env: vec!["MY_KEY".into()] });
        assert_eq!(with(&format!("profile = \"p\"\n[profiles.p]\nmodel_provider = \"mine\"\n{mine}")).way, Some(Way::Provider));
        assert_eq!(with("model_provider = \"ollama\"").way, Some(Way::Provider));
        // Listed but not chosen, OpenAI's own, or one that wants the ChatGPT sign-in: the login decides.
        for text in [mine, "model_provider = \"openai\"", "", "model_provider = \"m\"\n[model_providers.m]\nrequires_openai_auth = true"] {
            assert_eq!(with(text), OwnWay::default(), "{text}");
        }
    }
}
