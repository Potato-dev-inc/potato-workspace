//! The secrets only the app can list, for `pm_core::redact::known`: the adapter key slots, the toolbelt credentials and the
//! OpenCode keys an older version saved. `pm-core` cannot name them, so the app registers this function before anything is masked.

pub fn install() {
    pm_core::redact::known::set_app_sources(app_secret_values);
}

fn app_secret_values() -> Vec<String> {
    #[allow(unused_mut)] // tests add nothing below
    let mut values = crate::acp::adapter_keys::all_secret_values();
    // Tests must not read the real user's toolbelt or key profiles.
    #[cfg(not(test))]
    {
        values.extend(crate::toolbelt::store::secret_values());
        values.extend(opencode_profile_secrets());
    }
    values
}

/// The OpenCode keys (main and spare) an older version saved, in the credential store or still in its file. Nothing uses
/// them any more, but they are the person's: they are left where they are and kept out of the logs.
#[cfg(not(test))]
fn opencode_profile_secrets() -> Vec<String> {
    let backend = crate::secrets::backend();
    let stored = ["opencode_profile_a", "opencode_profile_b"].into_iter().filter_map(|name| backend.get(name).ok().flatten());
    let file = std::fs::read_to_string(crate::app_paths::app_data_dir().join("opencode-key-profiles.json")).ok();
    stored.chain(file).flat_map(|raw| secret_leaves(&raw)).collect()
}

/// Every string of 8+ characters in a JSON text whose field name says it is a secret. Text that is not JSON holds none.
fn secret_leaves(raw: &str) -> Vec<String> {
    use serde_json::Value;
    fn secret_field(name: &str) -> bool {
        let n = name.to_ascii_lowercase();
        ["key", "token", "secret", "access", "refresh", "password"].iter().any(|w| n.contains(w))
    }
    fn leaves(value: &Value, in_secret_field: bool, out: &mut Vec<String>) {
        match value {
            Value::String(s) if in_secret_field && s.len() >= 8 => out.push(s.clone()),
            Value::Array(items) => items.iter().for_each(|v| leaves(v, in_secret_field, out)),
            Value::Object(map) => map.iter().for_each(|(k, v)| leaves(v, secret_field(k), out)),
            _ => {}
        }
    }
    let mut out = Vec::new();
    if let Ok(value) = serde_json::from_str(raw) {
        leaves(&value, false, &mut out);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::secret_leaves;

    #[test]
    fn keys_saved_by_the_old_opencode_profiles_are_found_in_the_store_entry_and_in_the_file() {
        let auth = serde_json::json!({"opencode-go": {"type": "api", "key": "made-up-key-A1"}, "x": {"refresh": "made-up-refresh", "access": "short"}});
        let mut found = secret_leaves(&auth.to_string());
        found.sort();
        assert_eq!(found, ["made-up-key-A1", "made-up-refresh"]);
        let file = serde_json::json!({"version": 1, "active": "a", "later_field": true, "key_automation_mode": "auto_if_backup",
            "profiles": {"a": {"label": "Primary", "auth": auth}, "b": {"label": "Secondary", "auth": {}}}});
        assert!(secret_leaves(&file.to_string()).iter().any(|s| s == "made-up-key-A1"));
        assert!(secret_leaves("not json").is_empty());
    }
}
