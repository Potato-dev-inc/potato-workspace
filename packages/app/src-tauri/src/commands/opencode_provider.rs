//! "Add a provider" for OpenCode: a model service of the person's own (a web address, maybe a key), saved for every project with no
//! terminal. The address and its models go into OpenCode's own global `opencode.json`; the key goes only into OpenCode's own sign-in
//! store, through the stdin of `opencode auth import`. The key is never written to a file, an argument, a log or an error by this app.
//!
//! Errors are codes the window has words for (`addProvider.error.<CODE>`).

use std::io::Write;
use std::process::Stdio;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

const MAX_MODELS: usize = 1000;

#[derive(Debug, serde::Serialize)]
pub struct AddedProvider {
    pub name: String,
    pub models: usize,
}

#[tauri::command(rename_all = "snake_case")]
pub async fn opencode_provider_add(name: String, address: String, key: Option<String>, models: Option<String>, id: Option<String>) -> Result<AddedProvider, String> {
    tauri::async_runtime::spawn_blocking(move || add(&name, &address, key.as_deref().unwrap_or_default().trim(), models.as_deref().unwrap_or_default(), id.as_deref()))
        .await
        .map_err(|_| "INTERNAL".to_string())?
}

/// `update`: the added provider to look up again, whatever its name or address would make its id now.
fn add(name: &str, address: &str, key: &str, typed_models: &str, update: Option<&str>) -> Result<AddedProvider, String> {
    let name: String = name.trim().chars().filter(|c| !c.is_control()).take(60).collect();
    if name.is_empty() {
        return Err("NAME".into());
    }
    let address = clean_address(address)?;
    if key.chars().any(char::is_control) {
        return Err("KEY_REFUSED".into());
    }
    let program = crate::tui::executable("opencode").map_err(|_| "NOT_INSTALLED".to_string())?;
    // OpenCode 1 has another settings format and no way to take a key like this.
    let version = run(&program, &["--version"], None).ok_or("NO_ANSWER")?;
    if major(&version).is_none_or(|m| m < 2) {
        return Err("OLD_OPENCODE".into());
    }
    let typed: Vec<String> = typed_models.split([',', '\n']).map(str::trim).filter(|m| usable_model(m)).map(String::from).collect();
    let (base, models) = if typed.is_empty() { find_models(&address, key)? } else { (address.clone(), typed) };
    let path = crate::tui::opencode::config_dir().ok_or("WRITE")?.join("opencode.json");
    let mut doc = crate::mcp_install::read_json_to_edit(&path, json!({ "$schema": "https://opencode.ai/config.json" })).map_err(|_| "CONFIG_UNREADABLE".to_string())?;
    let id = match update {
        Some(id) if own_providers(&doc).iter().any(|p| p.id == id) => id.to_string(),
        Some(_) => return Err("GONE".into()),
        None => provider_id(&name, &address),
    };
    put_provider(&mut doc, &id, &name, &base, &models)?;
    if !key.is_empty() {
        let entry = json!([{
            "id": format!("cred_{}", &uuid::Uuid::new_v4().simple().to_string()[..26]),
            "integrationID": id,
            "label": name,
            "active": true,
            "value": { "type": "key", "key": key },
        }]);
        // A key saved for the same provider before would stay beside the new one.
        let old = saved_keys(&program, &id).unwrap_or_default();
        run(&program, &["auth", "import"], Some(&entry.to_string())).ok_or("KEY_NOT_SAVED")?;
        for key_id in old {
            let _ = run(&program, &["auth", "logout", &id, &key_id], None);
        }
    }
    save(&path, &doc, &id, true)?;
    Ok(AddedProvider { name, models: models.len() })
}

/// `there`: provider `id` is in `doc` now (added) or no longer (removed).
fn save(path: &std::path::Path, doc: &Value, id: &str, there: bool) -> Result<(), String> {
    let text = serde_json::to_string_pretty(doc).map_err(|_| "WRITE".to_string())? + "\n";
    pm_core::write_atomic::write_atomic(path, text.as_bytes()).map_err(|_| "WRITE".to_string())?;
    // OpenCode's running service sees the file change a moment later. Until then its model list is the old one, and a picker would keep that.
    let own = format!("{id}/");
    let started = Instant::now();
    while started.elapsed() < Duration::from_secs(5) {
        crate::tui::opencode::models::forget();
        if crate::tui::profile_for("opencode").model_choices_in(None).iter().any(|m| m.starts_with(&own)) == there {
            break;
        }
        std::thread::sleep(Duration::from_millis(400));
    }
    // The model pickers and the sign-in card look again.
    crate::acp::model_probe::global().forget("opencode");
    std::thread::spawn(|| crate::usage::sign_in_starts("opencode"));
    Ok(())
}

/// A provider this app added (`my-…`), for the list on OpenCode's page. No key and no word about one.
#[derive(Debug, PartialEq, serde::Serialize)]
pub struct OwnProvider {
    pub id: String,
    pub name: String,
    pub address: String,
    pub models: usize,
}

#[tauri::command]
pub async fn opencode_providers() -> Result<Vec<OwnProvider>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let path = crate::tui::opencode::config_dir().ok_or("WRITE")?.join("opencode.json");
        Ok(own_providers(&crate::mcp_install::read_json_to_edit(&path, json!({})).map_err(|_| "CONFIG_UNREADABLE".to_string())?))
    })
    .await
    .map_err(|_| "INTERNAL".to_string())?
}

fn own_providers(doc: &Value) -> Vec<OwnProvider> {
    let list = doc["providers"].as_object().into_iter().flatten();
    list.filter(|(id, p)| id.starts_with("my-") && p["settings"]["baseURL"].is_string())
        .map(|(id, p)| OwnProvider {
            id: id.clone(),
            name: p["name"].as_str().unwrap_or(id).to_string(),
            address: p["settings"]["baseURL"].as_str().unwrap_or_default().to_string(),
            models: p["models"].as_object().map_or(0, |m| m.len()),
        })
        .collect()
}

/// Takes a provider this app added out again, its saved key first: when that fails nothing has changed and a second try is whole.
#[tauri::command]
pub async fn opencode_provider_remove(id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || remove(&id)).await.map_err(|_| "INTERNAL".to_string())?
}

fn remove(id: &str) -> Result<(), String> {
    let path = crate::tui::opencode::config_dir().ok_or("WRITE")?.join("opencode.json");
    let mut doc = crate::mcp_install::read_json_to_edit(&path, json!({})).map_err(|_| "CONFIG_UNREADABLE".to_string())?;
    if !take_provider(&mut doc, id) {
        return Err("GONE".into());
    }
    let program = crate::tui::executable("opencode").map_err(|_| "NOT_INSTALLED".to_string())?;
    for key_id in saved_keys(&program, id).ok_or("KEY_NOT_REMOVED")? {
        run(&program, &["auth", "logout", id, &key_id], None).ok_or("KEY_NOT_REMOVED")?;
    }
    if !saved_keys(&program, id).ok_or("KEY_NOT_REMOVED")?.is_empty() {
        return Err("KEY_NOT_REMOVED".into());
    }
    save(&path, &doc, id, false)
}

/// Only one of ours: the ones the person wrote in the file themselves are theirs to change there.
fn take_provider(doc: &mut Value, id: &str) -> bool {
    own_providers(doc).iter().any(|p| p.id == id) && doc["providers"].as_object_mut().is_some_and(|list| list.remove(id).is_some())
}

/// The ids (never the values) of the keys OpenCode keeps for `provider`. `None`: OpenCode did not say.
fn saved_keys(program: &str, provider: &str) -> Option<Vec<String>> {
    keys_in(&run(program, &["auth", "list", "--format", "json"], None)?, provider)
}

fn keys_in(list: &str, provider: &str) -> Option<Vec<String>> {
    let list: Value = serde_json::from_str(list.trim()).ok()?;
    let entries = list.as_array()?.iter().filter(|e| e["id"] == provider);
    let keys = entries.flat_map(|e| e["connections"].as_array().into_iter().flatten()).filter(|c| c["type"] == "credential");
    Some(keys.filter_map(|c| c["id"].as_str()).map(String::from).collect())
}

/// `2.6.7`, `opencode v2.6.7` -> 2.
fn major(version: &str) -> Option<u32> {
    version.split_whitespace().find_map(|word| word.trim_start_matches('v').split_once('.')?.0.parse().ok())
}

/// The web address without what people paste behind it. A key must not travel in the clear, so plain http is only for this computer
/// and the home network.
fn clean_address(typed: &str) -> Result<String, String> {
    let typed = typed.trim();
    let bad = || "ADDRESS".to_string();
    let host_only = typed.split(['/', ':']).next().unwrap_or_default();
    let with_scheme = if typed.contains("://") {
        typed.to_string()
    } else if host_only == "localhost" || host_only.parse::<std::net::IpAddr>().is_ok() {
        format!("http://{typed}")
    } else {
        format!("https://{typed}")
    };
    let mut url = url::Url::parse(&with_scheme).map_err(|_| bad())?;
    if !matches!(url.scheme(), "http" | "https") || !url.username().is_empty() || url.password().is_some() {
        return Err(bad());
    }
    let near = match url.host().ok_or_else(bad)? {
        url::Host::Domain(name) => name == "localhost" || name.ends_with(".localhost") || name.ends_with(".local"),
        url::Host::Ipv4(ip) => ip.is_loopback() || ip.is_private(),
        url::Host::Ipv6(ip) => ip.is_loopback() || (ip.segments()[0] & 0xfe00) == 0xfc00,
    };
    if url.scheme() == "http" && !near {
        return Err("NOT_SECURE".into());
    }
    url.set_query(None);
    url.set_fragment(None);
    let text = url.to_string();
    let mut text = text.trim_end_matches('/');
    for tail in ["/chat/completions", "/models", "/responses"] {
        text = text.strip_suffix(tail).unwrap_or(text);
    }
    Ok(text.trim_end_matches('/').to_string())
}

fn usable_model(id: &str) -> bool {
    !id.is_empty() && id.len() <= 200 && !id.chars().any(|c| c.is_control() || c.is_whitespace())
}

/// Asks the service what models it has, at the address as typed and behind `/v1` (people leave it out; for a bare name it comes first).
fn find_models(address: &str, key: &str) -> Result<(String, Vec<String>), String> {
    let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(15)).redirects(0).build();
    let mut bases = vec![address.to_string()];
    if !address.ends_with("/v1") {
        let bare = address.split("://").last().is_some_and(|rest| !rest.contains('/'));
        bases.insert(if bare { 0 } else { 1 }, format!("{address}/v1"));
    }
    let mut why = "UNREACHABLE";
    for base in bases {
        let mut request = agent.get(&format!("{base}/models"));
        if !key.is_empty() {
            request = request.set("Authorization", &format!("Bearer {key}"));
        }
        match request.call() {
            Ok(answer) => {
                let models = answer.into_json::<Value>().map(|v| models_in(&v)).unwrap_or_default();
                if !models.is_empty() {
                    return Ok((base, models));
                }
                why = "NO_LIST";
            }
            Err(ureq::Error::Status(401 | 403, _)) => return Err(if key.is_empty() { "KEY_NEEDED" } else { "KEY_REFUSED" }.into()),
            Err(ureq::Error::Status(..)) => why = "NO_LIST",
            Err(ureq::Error::Transport(_)) => {}
        }
    }
    Err(why.into())
}

/// `{"data": [{"id": "..."}]}`, the list every OpenAI-style service gives.
fn models_in(answer: &Value) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    let list = answer["data"].as_array().map(Vec::as_slice).unwrap_or_default();
    list.iter().filter_map(|m| m["id"].as_str()).filter(|m| usable_model(m) && seen.insert(m.to_string())).take(MAX_MODELS).map(String::from).collect()
}

/// `my-<name>`: never the id of a service OpenCode knows itself (an entry of the same id would change that one).
fn provider_id(name: &str, address: &str) -> String {
    let slug = |text: &str| {
        let plain: String = text.chars().map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '-' }).collect();
        plain.split('-').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-")
    };
    let named = slug(name);
    // A name with no Latin letters: the address says it.
    let named = if name.is_ascii() && !named.is_empty() { named } else { slug(address.split("://").last().unwrap_or(address)) };
    format!("my-{named}")
}

fn put_provider(doc: &mut Value, id: &str, name: &str, base: &str, models: &[String]) -> Result<(), String> {
    let root = doc.as_object_mut().ok_or("CONFIG_UNREADABLE")?;
    let providers = root.entry("providers").or_insert_with(|| json!({})).as_object_mut().ok_or("CONFIG_UNREADABLE")?;
    // An update keeps what the person wrote by hand: other settings, and the details of a model that is still there.
    let mut entry = providers.get(id).cloned().filter(Value::is_object).unwrap_or_else(|| json!({}));
    let models: serde_json::Map<String, Value> =
        models.iter().map(|m| (m.clone(), entry["models"].get(m).cloned().unwrap_or_else(|| json!({ "name": m })))).collect();
    if !entry["settings"].is_object() {
        entry["settings"] = json!({});
    }
    entry["settings"]["baseURL"] = json!(base);
    entry["name"] = json!(name);
    entry["package"] = json!("@opencode/ai/providers/openai-compatible");
    entry["models"] = Value::Object(models);
    providers.insert(id.to_string(), entry);
    Ok(())
}

/// Runs OpenCode hidden, `input` on its stdin. Its output when it ended well.
fn run(program: &str, args: &[&str], input: Option<&str>) -> Option<String> {
    let mut command = crate::proc_util::hidden_command(program);
    command.args(args).stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() }).stdout(Stdio::piped()).stderr(Stdio::null());
    let mut child = command.spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut text = String::new();
        let _ = std::io::Read::read_to_string(&mut stdout, &mut text);
        text
    });
    if let (Some(text), Some(mut stdin)) = (input, child.stdin.take()) {
        let _ = stdin.write_all(text.as_bytes());
    }
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success().then(|| reader.join().ok()).flatten(),
            Ok(None) if started.elapsed() < Duration::from_secs(45) => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_is_cleaned_and_a_key_never_goes_out_in_the_clear() {
        let ok = |typed: &str| clean_address(typed).unwrap();
        assert_eq!(ok(" https://api.example.com/v1/ "), "https://api.example.com/v1");
        assert_eq!(ok("api.example.com/v1/chat/completions"), "https://api.example.com/v1");
        assert_eq!(ok("localhost:11434/v1"), "http://localhost:11434/v1");
        assert_eq!(ok("192.168.1.5:8000"), "http://192.168.1.5:8000");
        assert_eq!(clean_address("http://api.example.com/v1").unwrap_err(), "NOT_SECURE");
        assert_eq!(clean_address("http://8.8.8.8/v1").unwrap_err(), "NOT_SECURE");
        for bad in ["", "not a link", "file:///c:/x", "https://me:pw@example.com"] {
            assert_eq!(clean_address(bad).unwrap_err(), "ADDRESS", "{bad}");
        }
    }

    #[test]
    fn an_added_provider_leaves_the_rest_of_the_settings_as_they_were() {
        let mut doc = json!({ "theme": "x", "providers": { "other": { "name": "Other" } } });
        put_provider(&mut doc, "my-kodo", "Kodo", "https://k.example/v1", &["a/b".into()]).unwrap();
        assert_eq!(doc["theme"], "x");
        assert_eq!(doc["providers"]["other"]["name"], "Other");
        assert_eq!(doc["providers"]["my-kodo"]["settings"]["baseURL"], "https://k.example/v1");
        assert_eq!(doc["providers"]["my-kodo"]["models"]["a/b"]["name"], "a/b");
        assert!(!doc.to_string().contains("key"));
        assert!(put_provider(&mut json!({ "providers": [] }), "i", "n", "b", &[]).is_err());
    }

    #[test]
    fn only_a_provider_this_app_added_is_listed_and_taken_out() {
        let mut doc = json!({ "theme": "x", "providers": { "my-hand": { "name": "By hand" }, "openai": { "settings": { "baseURL": "https://o.example" } } } });
        put_provider(&mut doc, "my-kodo", "Kodo", "https://k.example/v1", &["a".into(), "b".into()]).unwrap();
        assert_eq!(own_providers(&doc), [OwnProvider { id: "my-kodo".into(), name: "Kodo".into(), address: "https://k.example/v1".into(), models: 2 }]);
        // Updated: a gone model goes, a new one comes, hand-written details stay.
        doc["providers"]["my-kodo"]["models"]["a"]["limit"] = json!(9);
        doc["providers"]["my-kodo"]["settings"]["timeout"] = json!(5);
        put_provider(&mut doc, "my-kodo", "Kodo", "https://k.example/v1", &["a".into(), "c".into()]).unwrap();
        assert_eq!(doc["providers"]["my-kodo"]["models"], json!({ "a": { "name": "a", "limit": 9 }, "c": { "name": "c" } }));
        assert_eq!(doc["providers"]["my-kodo"]["settings"], json!({ "baseURL": "https://k.example/v1", "timeout": 5 }));
        assert!(!take_provider(&mut doc, "openai") && !take_provider(&mut doc, "my-hand"));
        assert!(take_provider(&mut doc, "my-kodo") && !take_provider(&mut doc, "my-kodo"));
        assert_eq!((&doc["theme"], doc["providers"].as_object().unwrap().len()), (&json!("x"), 2));
        assert!(own_providers(&json!([])).is_empty());
    }

    #[test]
    fn the_saved_keys_of_one_provider_are_found_by_id() {
        let list = r#"[{"id":"my-lab","connections":[{"type":"credential","id":"cred_a"},{"type":"env","name":"X"},{"type":"credential","id":"cred_b"}]},{"id":"other","connections":[{"type":"credential","id":"cred_c"}]}]"#;
        assert_eq!(keys_in(list, "my-lab").unwrap(), ["cred_a", "cred_b"]);
        assert!(keys_in(list, "none").unwrap().is_empty());
        assert!(keys_in("not json", "my-lab").is_none());
    }

    #[test]
    fn names_ids_models_and_versions() {
        assert_eq!(provider_id("OpenAI", "https://x"), "my-openai");
        assert_eq!(provider_id("我的模型", "https://api.x.ai/v1"), "my-api-x-ai-v1");
        assert_eq!(models_in(&json!({ "data": [{ "id": "a" }, { "id": "a" }, { "id": "b c" }, {}] })), ["a"]);
        assert!(models_in(&json!([])).is_empty());
        assert_eq!((major("2.6.7\n"), major("opencode v1.19.0"), major("?")), (Some(2), Some(1), None));
    }

    #[test]
    fn the_services_list_is_found_behind_v1_too() {
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for stream in server.incoming().flatten() {
                let mut stream = stream;
                let mut buf = [0u8; 2048];
                let n = std::io::Read::read(&mut stream, &mut buf).unwrap_or(0);
                let asked = String::from_utf8_lossy(&buf[..n]).to_string();
                let (code, body) = if !asked.to_ascii_lowercase().contains("bearer good") {
                    ("401 No", "{}")
                } else if asked.starts_with("GET /v1/models ") {
                    ("200 OK", r#"{"data":[{"id":"m1"}]}"#)
                } else {
                    ("404 No", "{}")
                };
                let _ = write!(stream, "HTTP/1.1 {code}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            }
        });
        let address = format!("http://127.0.0.1:{port}");
        assert_eq!(find_models(&address, "good").unwrap(), (format!("{address}/v1"), vec!["m1".to_string()]));
        assert_eq!(find_models(&address, "wrong").unwrap_err(), "KEY_REFUSED");
        assert_eq!(find_models(&address, "").unwrap_err(), "KEY_NEEDED");
    }

    /// Live: a real OpenCode 2 with its folders moved by XDG_* and PM_LIVE_PROVIDER set to a service that needs the key "fake-key".
    #[test]
    #[ignore]
    fn live_adds_a_provider_to_a_moved_opencode() {
        let address = std::env::var("PM_LIVE_PROVIDER").unwrap();
        assert!(std::env::var_os("XDG_CONFIG_HOME").is_some() && std::env::var_os("XDG_DATA_HOME").is_some(), "never on the person's own OpenCode");
        let added = add("Lab Provider", &address, "fake-key", "", None).unwrap();
        assert!(added.models > 0);
        let models = crate::tui::profile_for("opencode").model_choices_in(None);
        assert!(models.iter().any(|m| m.starts_with("my-lab-provider/")), "{models:?}");
        let config = std::fs::read_to_string(crate::tui::opencode::config_dir().unwrap().join("opencode.json")).unwrap();
        assert!(!config.contains("fake-key"));
        // Added again: still one key. Removed: no key and no entry.
        add("Lab Provider", &address, "fake-key", "", Some("my-lab-provider")).unwrap();
        let program = crate::tui::executable("opencode").unwrap();
        assert_eq!(saved_keys(&program, "my-lab-provider").unwrap().len(), 1);
        remove("my-lab-provider").unwrap();
        assert!(saved_keys(&program, "my-lab-provider").unwrap().is_empty());
        let config = std::fs::read_to_string(crate::tui::opencode::config_dir().unwrap().join("opencode.json")).unwrap();
        assert!(!config.contains("my-lab-provider"));
        assert!(!crate::tui::profile_for("opencode").model_choices_in(None).iter().any(|m| m.starts_with("my-lab-provider/")));
    }
}
