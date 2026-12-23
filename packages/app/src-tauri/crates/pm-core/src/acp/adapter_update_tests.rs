//! The tested-adapters update, with a fake network, a fake npm and a fake start-up test. The signed list is a fixture
//! signed with a throw-away key made for these tests (its public half is `adapters_test_signed.pub`).

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use parking_lot::Mutex;

use super::adapter_update::*;
use super::config::{AdapterPin, AgentConfig, HostEnv};
use super::install::Runner;
use super::pin;
use super::registry::Http;

const SIGNED: &[u8] = include_bytes!("fixtures/adapters_test_signed.json");
const SIG: &[u8] = include_bytes!("fixtures/adapters_test_signed.json.sig");
const TEST_PUB: &str = include_str!("fixtures/adapters_test_signed.pub");
const ENTRY: &str = "{adapters}/codex/node_modules/@agentclientprotocol/codex-acp/dist/index.js";
const PACKAGE: &str = "@agentclientprotocol/codex-acp";

fn sha(text: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(text.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

struct Tmp(PathBuf);
impl Tmp {
    fn new() -> Tmp {
        Tmp(std::env::temp_dir().join(format!("pm-adapter-update-{}", uuid::Uuid::new_v4())))
    }
}
impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct Host(PathBuf);
impl HostEnv for Host {
    fn var(&self, _: &str) -> Option<OsString> {
        None
    }
    fn which(&self, _: &str) -> Option<PathBuf> {
        None
    }
    fn adapters_dir(&self) -> PathBuf {
        self.0.join("acp").join("adapters")
    }
    fn homes_dir(&self) -> PathBuf {
        self.0.join("acp").join("homes")
    }
}

struct Fixture {
    _tmp: Tmp,
    host: Arc<Host>,
}

impl Fixture {
    fn new() -> Fixture {
        let tmp = Tmp::new();
        let host = Arc::new(Host(tmp.0.clone()));
        Fixture { _tmp: tmp, host }
    }
    fn dyn_host(&self) -> Arc<dyn HostEnv> {
        self.host.clone()
    }
    /// The shipped copy of the adapter, as an install of the app's pin leaves it.
    fn install_shipped(&self) -> PathBuf {
        let dir = self.host.adapters_dir().join("codex").join("node_modules").join("@agentclientprotocol").join("codex-acp");
        std::fs::create_dir_all(dir.join("dist")).unwrap();
        std::fs::write(dir.join("package.json"), r#"{"name":"@agentclientprotocol/codex-acp","version":"1.1.4"}"#).unwrap();
        std::fs::write(dir.join("dist").join("index.js"), "adapter 1.1.4").unwrap();
        dir.join("dist").join("index.js")
    }
    /// Saves the signed list as a check would.
    fn save_list(&self) {
        let folder = self.host.adapters_dir().join(".update");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("manifest.json"), SIGNED).unwrap();
        std::fs::write(folder.join("manifest.sig"), SIG).unwrap();
    }
    fn dir_of(&self, version: &str) -> PathBuf {
        self.host.adapters_dir().join("codex").join(version)
    }
}

fn pub_key() -> &'static str {
    TEST_PUB.trim()
}

fn cfg() -> AgentConfig {
    AgentConfig {
        id: "codex".into(),
        label: "Codex".into(),
        command: "node".into(),
        args: vec![ENTRY.into()],
        pins: vec![AdapterPin { package: PACKAGE.into(), version: "1.1.4".into(), entry: ENTRY.into(), sha256: Some(sha("adapter 1.1.4")) }],
        ..AgentConfig::default()
    }
}

/// A fake npm: writes the files a real install of the package would leave in the folder it is run in.
struct FakeNpm {
    content: String,
    lock_integrity: Option<String>,
    version: String,
    runs: Mutex<usize>,
}

impl FakeNpm {
    fn good(version: &str) -> FakeNpm {
        FakeNpm { content: format!("adapter {version}"), lock_integrity: Some("sha512-AAAA".into()), version: version.into(), runs: Mutex::new(0) }
    }
}

impl Runner for FakeNpm {
    fn find_npm(&self) -> Option<PathBuf> {
        Some(PathBuf::from("npm"))
    }
    fn run(&self, _: &Path, args: &[String], cwd: &Path, _: &mut dyn FnMut(&str)) -> Result<Option<i32>, String> {
        *self.runs.lock() += 1;
        assert!(args.iter().any(|a| a == "--ignore-scripts"), "the install never runs scripts");
        let pkg = cwd.join("node_modules").join("@agentclientprotocol").join("codex-acp");
        std::fs::create_dir_all(pkg.join("dist")).map_err(|e| e.to_string())?;
        std::fs::write(pkg.join("package.json"), format!(r#"{{"name":"@agentclientprotocol/codex-acp","version":"{}"}}"#, self.version)).map_err(|e| e.to_string())?;
        std::fs::write(pkg.join("dist").join("index.js"), &self.content).map_err(|e| e.to_string())?;
        if let Some(i) = &self.lock_integrity {
            let lock = serde_json::json!({ "packages": { "node_modules/@agentclientprotocol/codex-acp": { "integrity": i } } });
            std::fs::write(cwd.join("node_modules").join(".package-lock.json"), lock.to_string()).map_err(|e| e.to_string())?;
        }
        Ok(Some(0))
    }
}

struct FakeCanary {
    answer: Result<(), String>,
    seen: Mutex<Vec<AgentConfig>>,
}

impl FakeCanary {
    fn pass() -> FakeCanary {
        FakeCanary { answer: Ok(()), seen: Mutex::new(Vec::new()) }
    }
    fn fail(why: &str) -> FakeCanary {
        FakeCanary { answer: Err(why.into()), seen: Mutex::new(Vec::new()) }
    }
}

impl Canary for FakeCanary {
    fn run(&self, cfg: &AgentConfig, _: Arc<dyn HostEnv>) -> Result<(), String> {
        self.seen.lock().push(cfg.clone());
        self.answer.clone()
    }
}

struct FakeHttp {
    body: Result<Vec<u8>, String>,
    sig: Result<Vec<u8>, String>,
    calls: Mutex<Vec<String>>,
}

impl FakeHttp {
    fn serving(body: &[u8], sig: &[u8]) -> FakeHttp {
        FakeHttp { body: Ok(body.to_vec()), sig: Ok(sig.to_vec()), calls: Mutex::new(Vec::new()) }
    }
    fn offline() -> FakeHttp {
        FakeHttp { body: Err("offline".into()), sig: Err("offline".into()), calls: Mutex::new(Vec::new()) }
    }
}

impl Http for FakeHttp {
    fn get(&self, url: &str, max: u64, _: Duration) -> Result<Vec<u8>, String> {
        self.calls.lock().push(url.to_string());
        let answer = if url.ends_with(".sig") { self.sig.clone() } else { self.body.clone() }?;
        if answer.len() as u64 > max {
            return Err("the download is larger than allowed".into());
        }
        Ok(answer)
    }
    fn download(&self, _: &str, _: u64, _: Duration, _: &Path) -> Result<(), String> {
        panic!("no download here");
    }
}

fn install(fx: &Fixture, version: &str, npm: &FakeNpm, canary: &FakeCanary) -> Result<String, UpdateError> {
    let busy = begin(&*fx.host, "codex").unwrap();
    install_version(&cfg(), version, fx.dyn_host(), pub_key(), npm, canary, &busy, &mut |_| {})
}

// ---- the list --------------------------------------------------------------------------------------------------------

#[test]
fn a_signed_list_verifies_and_reads() {
    let list = verify(SIGNED, SIG, pub_key()).unwrap();
    assert_eq!(list.issued_at, 1_800_000_000);
    let codex = &list.agents["codex"];
    assert_eq!(codex.versions.len(), 3);
    assert_eq!(codex.versions[1].adds, vec!["New models in the model list"]);
}

#[test]
fn a_changed_list_a_wrong_key_and_a_garbled_signature_are_refused() {
    let mut changed = SIGNED.to_vec();
    let at = changed.windows(5).position(|w| w == b"1.2.0").unwrap();
    changed[at + 2] = b'9';
    assert_eq!(verify(&changed, SIG, pub_key()), Err(UpdateError::BadSignature));
    // The app's real key does not know this test signature.
    assert_eq!(verify(SIGNED, SIG, PUBKEY_B64), Err(UpdateError::BadSignature));
    assert_eq!(verify(SIGNED, b"not a signature", pub_key()), Err(UpdateError::BadSignature));
    assert_eq!(verify(SIGNED, b"", pub_key()), Err(UpdateError::BadSignature));
}

#[test]
fn a_list_or_signature_over_the_size_cap_is_refused_before_anything_else() {
    assert_eq!(verify(&vec![b' '; MAX_MANIFEST_BYTES as usize + 1], SIG, pub_key()), Err(UpdateError::TooBig));
    assert_eq!(verify(SIGNED, &vec![b'a'; MAX_SIGNATURE_BYTES as usize + 1], pub_key()), Err(UpdateError::TooBig));
}

#[test]
fn the_app_key_is_the_updater_key_and_the_bundled_list_matches_the_shipped_pins() {
    let conf = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tauri.conf.json")).unwrap();
    let conf: serde_json::Value = serde_json::from_str(&conf).unwrap();
    assert_eq!(conf["plugins"]["updater"]["pubkey"].as_str(), Some(PUBKEY_B64));
    let list = bundled();
    assert!(!list.agents.is_empty());
    for (id, agent) in &list.agents {
        let cfg = super::launch::find_builtin(id).unwrap_or_else(|| panic!("{id} has no definition"));
        let pin = cfg.pins.last().unwrap();
        assert_eq!(agent.package, pin.package, "{id}");
        let v = agent.versions.iter().find(|v| v.version == pin.version).unwrap_or_else(|| panic!("{id}: the shipped version is not listed"));
        assert_eq!(Some(&v.sha256), pin.sha256.as_ref().map(|s| s.to_ascii_lowercase()).as_ref(), "{id}");
    }
}

#[test]
fn a_list_with_an_odd_package_path_or_hash_is_not_accepted() {
    let text = |edit: &dyn Fn(String) -> String| edit(String::from_utf8(SIGNED.to_vec()).unwrap());
    for broken in [
        text(&|s| s.replace("@agentclientprotocol/codex-acp", "left pad; calc")),
        text(&|s| s.replace("dist/index.js", "../../evil.js")),
        text(&|s| s.replace("\"1.2.0\"", "\"^1.2.0\"")),
        text(&|s| s.replace(&sha("adapter 1.2.0"), "zz")),
        text(&|s| s.replace("sha512-AAAA", "sha1-xx")),
        text(&|s| s.replace("\"schema\": 1", "\"schema\": 2")),
    ] {
        assert!(matches!(parse(broken.as_bytes()), Err(UpdateError::Malformed(_))), "{broken}");
    }
}

#[test]
fn a_check_saves_a_good_list_and_a_list_older_than_one_seen_is_refused() {
    let fx = Fixture::new();
    let http = FakeHttp::serving(SIGNED, SIG);
    assert_eq!(check_now(&*fx.host, &http, pub_key(), 1_000).unwrap(), 1_800_000_000);
    assert!(http.calls.lock().iter().all(|u| u.starts_with("https://")));
    assert!(current_manifest(&*fx.host, pub_key()).agents["codex"].versions.iter().any(|v| v.version == "1.2.0"));
    // Without a saved list, only the app's own is in force.
    let other = Fixture::new();
    assert!(!current_manifest(&*other.host, pub_key()).agents["codex"].versions.iter().any(|v| v.version == "1.2.0"));
    // Something newer was seen before: this (older) signed list is a replay.
    let seen = update_floor(&fx, 1_900_000_000);
    assert!(seen);
    assert_eq!(check_now(&*fx.host, &http, pub_key(), 2_000), Err(UpdateError::Rollback));
}

/// Raises the newest-seen mark (what an even newer signed list would have done).
fn update_floor(fx: &Fixture, floor: u64) -> bool {
    let path = fx.host.adapters_dir().join(".update").join("state.json");
    let mut state: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    state["floor"] = floor.into();
    std::fs::write(&path, state.to_string()).unwrap();
    true
}

#[test]
fn a_list_that_is_not_signed_properly_is_not_saved() {
    let fx = Fixture::new();
    assert_eq!(check_now(&*fx.host, &FakeHttp::serving(SIGNED, b"forged"), pub_key(), 1_000), Err(UpdateError::BadSignature));
    assert!(!fx.host.adapters_dir().join(".update").join("manifest.json").exists());
    let big = FakeHttp::serving(&vec![b' '; MAX_MANIFEST_BYTES as usize + 1], SIG);
    assert!(matches!(check_now(&*fx.host, &big, pub_key(), 1_000), Err(UpdateError::Network(_))));
}

#[test]
fn the_daily_check_is_throttled_and_an_offline_try_is_repeated_sooner() {
    let fx = Fixture::new();
    let day = CHECK_EVERY_SECS;
    assert!(due(&*fx.host, 10 * day), "never checked: due");
    check_now(&*fx.host, &FakeHttp::serving(SIGNED, SIG), pub_key(), 10 * day).unwrap();
    assert!(!due(&*fx.host, 10 * day + 60));
    assert!(!due(&*fx.host, 11 * day - 1));
    assert!(due(&*fx.host, 11 * day));
    // Offline: not due at once, due again within the hour.
    assert!(matches!(check_now(&*fx.host, &FakeHttp::offline(), pub_key(), 20 * day), Err(UpdateError::Network(_))));
    assert!(!due(&*fx.host, 20 * day + 60));
    assert!(due(&*fx.host, 20 * day + RETRY_AFTER_FAILURE_SECS));
}

#[test]
fn the_settings_default_to_checking_and_asking_and_hold_what_was_saved() {
    let fx = Fixture::new();
    assert_eq!(settings(&*fx.host), (true, Mode::Ask));
    set_settings(&*fx.host, true, Mode::Auto);
    assert_eq!(settings(&*fx.host), (true, Mode::Auto));
    set_settings(&*fx.host, false, Mode::Ask);
    assert_eq!(settings(&*fx.host), (false, Mode::Ask));
    assert!(!due(&*fx.host, 99 * CHECK_EVERY_SECS), "switched off: never due");
    assert_eq!(Mode::parse("auto"), Some(Mode::Auto));
    assert_eq!(Mode::parse("ask"), Some(Mode::Ask));
    assert_eq!(Mode::parse("install everything now"), None);
}

// ---- installing ------------------------------------------------------------------------------------------------------

#[test]
fn an_update_goes_beside_the_working_copy_and_new_chats_get_it() {
    let fx = Fixture::new();
    let shipped = fx.install_shipped();
    fx.save_list();
    let canary = FakeCanary::pass();
    let before = pin::sha256_hex(&shipped).unwrap();
    assert_eq!(install(&fx, "1.2.0", &FakeNpm::good("1.2.0"), &canary).unwrap(), "1.2.0");
    // The working copy was not touched; the new one has its own folder.
    assert_eq!(pin::sha256_hex(&shipped).unwrap(), before);
    assert!(fx.dir_of("1.2.0").join("node_modules/@agentclientprotocol/codex-acp/dist/index.js").is_file());
    // The test ran on the NEW file, with only the new pin, and no prompt was part of it.
    let tested = canary.seen.lock()[0].clone();
    assert!(tested.args[0].contains("1.2.0"));
    assert_eq!(tested.pins.len(), 1);
    assert_eq!(tested.pins[0].version, "1.2.0");
    assert_eq!(active_version(&*fx.host, "codex").as_deref(), Some("1.2.0"));
    // A new chat is started from the new copy and the pin check accepts it (exact version and file hash).
    let next = apply_active(Arc::new(cfg()), &*fx.host, pub_key());
    assert!(next.args[0].contains("1.2.0"));
    assert_eq!(next.pins[0].version, "1.2.0");
    assert_eq!(next.pins.len(), 2, "the shipped pin stays accepted too");
    assert!(pin::enforce(&next, &*fx.host).is_ok());
    // A chat that already holds the old config is not changed.
    let running = Arc::new(cfg());
    assert_eq!(running.args[0], ENTRY);
}

#[test]
fn a_changed_approved_file_is_refused_even_though_the_shipped_copy_is_fine() {
    let fx = Fixture::new();
    fx.install_shipped();
    fx.save_list();
    install(&fx, "1.2.0", &FakeNpm::good("1.2.0"), &FakeCanary::pass()).unwrap();
    let next = apply_active(Arc::new(cfg()), &*fx.host, pub_key());
    std::fs::write(fx.dir_of("1.2.0").join("node_modules/@agentclientprotocol/codex-acp/dist/index.js"), "tampered").unwrap();
    assert!(matches!(pin::enforce(&next, &*fx.host), Err(super::error::AcpError::Pin(_))));
    // The shipped copy alone still passes.
    assert!(pin::enforce(&cfg(), &*fx.host).is_ok());
}

#[test]
fn a_download_with_the_wrong_file_hash_is_refused_and_nothing_changes() {
    let fx = Fixture::new();
    fx.install_shipped();
    fx.save_list();
    let mut npm = FakeNpm::good("1.2.0");
    npm.content = "something else".into();
    let canary = FakeCanary::pass();
    let err = install(&fx, "1.2.0", &npm, &canary).unwrap_err();
    assert!(matches!(err, UpdateError::Integrity(_)), "{err:?}");
    assert!(canary.seen.lock().is_empty(), "an unverified file is never started");
    assert!(!fx.dir_of("1.2.0").exists());
    assert_eq!(active_version(&*fx.host, "codex"), None);
    assert_eq!(apply_active(Arc::new(cfg()), &*fx.host, pub_key()).args[0], ENTRY);
}

#[test]
fn a_package_that_is_not_the_tested_tarball_is_refused() {
    let fx = Fixture::new();
    fx.install_shipped();
    fx.save_list();
    let mut npm = FakeNpm::good("1.2.0");
    npm.lock_integrity = Some("sha512-BBBB".into());
    assert!(matches!(install(&fx, "1.2.0", &npm, &FakeCanary::pass()), Err(UpdateError::Integrity(_))));
    npm.lock_integrity = None;
    assert!(matches!(install(&fx, "1.2.0", &npm, &FakeCanary::pass()), Err(UpdateError::Integrity(_))));
    assert_eq!(active_version(&*fx.host, "codex"), None);
}

#[test]
fn a_failed_start_up_test_keeps_the_old_copy_and_says_why() {
    let fx = Fixture::new();
    let shipped = fx.install_shipped();
    fx.save_list();
    let err = install(&fx, "1.2.0", &FakeNpm::good("1.2.0"), &FakeCanary::fail("It did not report its list of models.")).unwrap_err();
    assert!(matches!(err, UpdateError::Canary(_)));
    assert!(err.to_string().contains("old one is still in use"));
    assert_eq!(active_version(&*fx.host, "codex"), None);
    assert!(shipped.is_file());
    assert!(!fx.dir_of("1.2.0").exists(), "the failed copy was moved away");
    let shown = view(&*fx.host, &[cfg()], pub_key(), &|_| Some("0.162.1".into()));
    let card = &shown.agents[0];
    assert!(card.failure.as_deref().unwrap().contains("did not report"));
    assert_eq!(card.current, "1.1.4");
    assert_eq!(card.offer.as_ref().map(|o| o.version.as_str()), Some("1.2.0"), "the person can press Update again");
    assert_eq!(card.rollback_to, None);
    // Even in automatic mode the failed version is not tried again by itself.
    set_settings(&*fx.host, true, Mode::Auto);
    assert!(auto_offers(&*fx.host, &[cfg()], pub_key(), &|_| Some("0.162.1".into())).is_empty());
    // A hand-made retry that passes clears the failure.
    install(&fx, "1.2.0", &FakeNpm::good("1.2.0"), &FakeCanary::pass()).unwrap();
    assert_eq!(view(&*fx.host, &[cfg()], pub_key(), &|_| None).agents[0].failure, None);
}

#[test]
fn rolling_back_returns_to_the_previous_copy_and_does_not_offer_the_one_left() {
    let fx = Fixture::new();
    fx.install_shipped();
    fx.save_list();
    install(&fx, "1.2.0", &FakeNpm::good("1.2.0"), &FakeCanary::pass()).unwrap();
    let shown = view(&*fx.host, &[cfg()], pub_key(), &|_| None);
    assert_eq!(shown.agents[0].rollback_to.as_deref(), Some("1.1.4"));
    assert_eq!(roll_back(&cfg(), &*fx.host, pub_key()).unwrap(), "1.1.4");
    assert_eq!(active_version(&*fx.host, "codex"), None);
    assert_eq!(apply_active(Arc::new(cfg()), &*fx.host, pub_key()).args[0], ENTRY);
    let shown = view(&*fx.host, &[cfg()], pub_key(), &|_| Some("0.162.1".into()));
    assert_eq!(shown.agents[0].offer, None);
    assert_eq!(roll_back(&cfg(), &*fx.host, pub_key()), Err(UpdateError::NothingToRollBack));
}

#[test]
fn rolling_back_from_a_second_update_returns_to_the_first() {
    let fx = Fixture::new();
    fx.install_shipped();
    fx.save_list();
    install(&fx, "1.2.0", &FakeNpm::good("1.2.0"), &FakeCanary::pass()).unwrap();
    install(&fx, "1.3.0", &FakeNpm::good("1.3.0"), &FakeCanary::pass()).unwrap();
    assert_eq!(active_version(&*fx.host, "codex").as_deref(), Some("1.3.0"));
    assert!(fx.dir_of("1.2.0").exists(), "the previous copy is kept");
    assert_eq!(roll_back(&cfg(), &*fx.host, pub_key()).unwrap(), "1.2.0");
    let next = apply_active(Arc::new(cfg()), &*fx.host, pub_key());
    assert_eq!(next.pins[0].version, "1.2.0");
    assert!(pin::enforce(&next, &*fx.host).is_ok());
}

#[test]
fn only_listed_versions_of_the_pinned_package_can_be_installed() {
    let fx = Fixture::new();
    fx.install_shipped();
    fx.save_list();
    let npm = FakeNpm::good("9.9.9");
    assert!(matches!(install(&fx, "9.9.9", &npm, &FakeCanary::pass()), Err(UpdateError::NotListed(_))));
    assert!(matches!(install(&fx, "latest", &npm, &FakeCanary::pass()), Err(UpdateError::NotListed(_))));
    assert!(matches!(install(&fx, "../../evil", &npm, &FakeCanary::pass()), Err(UpdateError::NotListed(_))));
    let mut other = cfg();
    other.pins[0].package = "@other/adapter".into();
    assert!(matches!(install_version(&other, "1.2.0", fx.dyn_host(), pub_key(), &npm, &FakeCanary::pass(), &begin(&*fx.host, "x1").unwrap(), &mut |_| {}), Err(UpdateError::NotListed(_))));
    let mut stranger = cfg();
    stranger.id = "mystery".into();
    assert!(matches!(install_version(&stranger, "1.2.0", fx.dyn_host(), pub_key(), &npm, &FakeCanary::pass(), &begin(&*fx.host, "x2").unwrap(), &mut |_| {}), Err(UpdateError::NotListed(_))));
    assert_eq!(*npm.runs.lock(), 0, "nothing was downloaded");
}

#[test]
fn the_card_offers_the_newest_version_that_fits_the_agent_program() {
    let fx = Fixture::new();
    fx.install_shipped();
    fx.save_list();
    let card = |cli: Option<&'static str>| view(&*fx.host, &[cfg()], pub_key(), &move |_| cli.map(str::to_string)).agents.remove(0);
    // Program 0.162.1: 1.2.0 fits, 1.3.0 needs a newer program.
    let c = card(Some("codex-cli 0.162.1"));
    assert_eq!(c.offer.as_ref().map(|o| o.version.as_str()), Some("1.2.0"));
    assert_eq!(c.offer.unwrap().adds, vec!["New models in the model list"]);
    assert!(!c.program_newer);
    // Program unknown: still offered.
    assert_eq!(card(None).offer.map(|o| o.version).as_deref(), Some("1.3.0"));
    // Program newer than every tested range (1.3.0 lists no top, 1.2.0 stops at 0.170): a soft note only, the offer stays.
    let c = card(Some("0.171.0"));
    assert!(c.program_newer);
    assert_eq!(c.offer.map(|o| o.version).as_deref(), Some("1.2.0"));
    assert_eq!(card(Some("0.250.0")).offer.map(|o| o.version).as_deref(), Some("1.3.0"));
}

#[test]
fn an_agent_that_is_not_installed_has_no_card() {
    let fx = Fixture::new();
    fx.save_list();
    assert!(view(&*fx.host, &[cfg()], pub_key(), &|_| None).agents.is_empty());
}

#[test]
fn the_settings_show_in_the_view() {
    let fx = Fixture::new();
    fx.install_shipped();
    set_settings(&*fx.host, true, Mode::Auto);
    let v = view(&*fx.host, &[cfg()], pub_key(), &|_| None);
    assert_eq!((v.check, v.mode), (true, "auto"));
}

#[test]
fn only_the_automatic_mode_installs_without_a_click() {
    let fx = Fixture::new();
    fx.install_shipped();
    fx.save_list();
    let cli = |_: &str| Some("0.162.1".to_string());
    // Default: ask first. Nothing is installed by itself, though an update is on offer.
    assert!(auto_offers(&*fx.host, &[cfg()], pub_key(), &cli).is_empty());
    assert!(view(&*fx.host, &[cfg()], pub_key(), &cli).agents[0].offer.is_some());
    set_settings(&*fx.host, true, Mode::Auto);
    assert_eq!(auto_offers(&*fx.host, &[cfg()], pub_key(), &cli), vec![("codex".to_string(), "1.2.0".to_string())]);
    // Checking switched off: nothing, whatever the mode.
    set_settings(&*fx.host, false, Mode::Auto);
    assert!(auto_offers(&*fx.host, &[cfg()], pub_key(), &cli).is_empty());
}

#[test]
fn a_running_update_shows_as_running_and_a_second_one_is_refused() {
    let fx = Fixture::new();
    fx.install_shipped();
    fx.save_list();
    let guard = begin(&*fx.host, "codex").unwrap();
    assert!(view(&*fx.host, &[cfg()], pub_key(), &|_| None).agents[0].installing);
    assert!(matches!(begin(&*fx.host, "codex"), Err(UpdateError::Busy)));
    assert!(matches!(roll_back(&cfg(), &*fx.host, pub_key()), Err(UpdateError::Busy)));
    drop(guard);
    assert!(!view(&*fx.host, &[cfg()], pub_key(), &|_| None).agents[0].installing);
}
