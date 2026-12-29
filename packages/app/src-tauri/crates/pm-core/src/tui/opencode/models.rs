//! The models `opencode models` lists, for a picker. One line each, `provider/model`.

use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Looks again after these pauses while a plugin may still be fetching a provider's models: OpenCode answers the first look in a
/// folder at once, without them (they came about 1 second later).
const LOOK_AGAIN: [Duration; 2] = [Duration::from_secs(1), Duration::from_secs(2)];

const ASK_FOR: Duration = Duration::from_secs(25);
const KEEP_FOR: Duration = Duration::from_secs(120);
const MAX_MODELS: usize = 2000;

/// The ids in `opencode models` output: `provider/model` lines. Anything else (banners, errors, ANSI) is dropped.
pub(super) fn parse_models(output: &str) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    output
        .lines()
        .map(str::trim)
        .filter(|line| {
            let Some((provider, model)) = line.split_once('/') else { return false };
            !provider.is_empty()
                && !model.is_empty()
                && !line.contains(char::is_whitespace)
                && line.chars().all(|c| c.is_ascii_alphanumeric() || "/-_.:@[]".contains(c))
        })
        .filter(|line| seen.insert(line.to_string()))
        .take(MAX_MODELS)
        .map(String::from)
        .collect()
}

type Lists = HashMap<Option<PathBuf>, (Instant, Vec<String>)>;
static CACHE: Mutex<Option<Lists>> = Mutex::new(None);

/// Runs `opencode models` (bounded) in `folder` (a project can have providers of its own) and caches the answer for a couple of
/// minutes. Empty when it cannot run; that is not remembered.
pub(super) fn listed(folder: Option<&Path>) -> Vec<String> {
    let key = folder.filter(|f| f.is_dir()).map(Path::to_path_buf);
    let last = CACHE.lock().ok().as_deref().and_then(|c| c.as_ref()).and_then(|c| c.get(&key).cloned());
    if let Some((_, models)) = last.as_ref().filter(|(at, _)| at.elapsed() < KEEP_FOR) {
        return models.clone();
    }
    let known = last.map_or(0, |(_, models)| models.len());
    let mut models = run(key.as_deref()).unwrap_or_default();
    if !models.is_empty() && (known == 0 || models.len() < known) && uses_plugins(key.as_deref()) {
        models = look_again(models, &LOOK_AGAIN, || run(key.as_deref()));
    }
    if !models.is_empty() {
        if let Ok(mut cache) = CACHE.lock() {
            let lists = cache.get_or_insert_with(Default::default);
            lists.insert(key, (Instant::now(), models.clone()));
        }
    }
    models
}

/// Asks again after each pause until the list grew.
fn look_again(first: Vec<String>, pauses: &[Duration], mut ask: impl FnMut() -> Option<Vec<String>>) -> Vec<String> {
    for pause in pauses {
        std::thread::sleep(*pause);
        if let Some(more) = ask().filter(|more| more.len() > first.len()) {
            return more;
        }
    }
    first
}

/// Does OpenCode load plugins in this folder? Its settings name them, for everything or for a folder above.
fn uses_plugins(folder: Option<&Path>) -> bool {
    let global = super::config_dir();
    let above = folder.into_iter().flat_map(Path::ancestors);
    global.as_deref().into_iter().chain(above).flat_map(|dir| [dir.join("opencode.json"), dir.join("opencode.jsonc")]).any(|file| std::fs::read_to_string(file).is_ok_and(|text| text.contains("\"plugins\"")))
}

/// The next look asks again (a provider was just added).
pub fn forget() {
    if let Ok(mut cache) = CACHE.lock() {
        *cache = None;
    }
}

fn run(folder: Option<&Path>) -> Option<Vec<String>> {
    let program = crate::tui::executable("opencode").ok()?;
    let mut command = crate::proc_util::hidden_command(program);
    if let Some(folder) = folder {
        command.current_dir(folder);
    }
    let mut child = command
        .arg("models")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stdout.read_to_string(&mut text);
        text
    });
    let deadline = Instant::now() + ASK_FOR;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                // Half a list would hide models that are there.
                return None;
            }
        }
    }
    Some(parse_models(&reader.join().ok()?))
}

#[cfg(test)]
mod tests {
    use super::{look_again, parse_models, uses_plugins};

    #[test]
    fn a_list_that_grows_a_moment_later_is_the_one_kept() {
        let list = |n: usize| (0..n).map(|i| format!("p/{i}")).collect::<Vec<_>>();
        let pauses = [std::time::Duration::ZERO; 2];
        let mut answers = vec![Some(list(5)), None];
        assert_eq!(look_again(list(2), &pauses, || answers.pop().unwrap()).len(), 5, "a failed look does not end it");
        let mut looks = 0;
        assert_eq!(look_again(list(2), &pauses, || { looks += 1; Some(list(1)) }).len(), 2, "a shorter list never replaces it");
        assert_eq!(looks, 2);
    }

    /// Asks the installed OpenCode in `PM_LIVE_FOLDER`, a folder it has not opened yet, for the models of `PM_LIVE_PROVIDER_ID`.
    #[test]
    #[ignore = "needs an installed OpenCode with a plugin that fetches models"]
    fn live_a_plugins_models_are_in_the_first_list() {
        let folder = std::path::PathBuf::from(std::env::var("PM_LIVE_FOLDER").unwrap());
        let provider = format!("{}/", std::env::var("PM_LIVE_PROVIDER_ID").unwrap());
        let found = super::listed(Some(&folder)).iter().filter(|m| m.starts_with(&provider)).count();
        println!("{found} models");
        assert!(found > 0);
    }

    #[test]
    fn plugins_named_in_a_folder_above_count() {
        let dir = std::env::temp_dir().join(format!("pm-oc-plugins-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("app")).unwrap();
        std::fs::write(dir.join("opencode.jsonc"), "{ // mine\n \"plugins\": [\"x\"] }").unwrap();
        assert!(uses_plugins(Some(&dir.join("app"))));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn keeps_provider_model_lines_once_and_drops_noise() {
        let out = "anthropic/claude-sonnet-4\nopenai/gpt-5.1\n\nanthropic/claude-sonnet-4\nUsing cache\n\u{1b}[0m\nopenrouter/meta/llama-3:free\nnot a model/x y\n";
        assert_eq!(parse_models(out), ["anthropic/claude-sonnet-4", "openai/gpt-5.1", "openrouter/meta/llama-3:free"]);
    }

    #[test]
    fn nothing_listed_is_empty() {
        assert!(parse_models("").is_empty());
        assert!(parse_models("Error: not logged in").is_empty());
    }
}
