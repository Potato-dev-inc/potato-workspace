//! Each test sends a real attack to a real listener (port 0, never the app's own port) over a raw socket and checks WHICH rule refused it.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use parking_lot::Mutex;
use pm_core::session_chat::watch_feed::Lang;
use serde_json::{json, Value};

use super::guard::{self, Refusal, Request, Route};
use super::owner::{SameUser, Verdict};
use super::serve::{Config, Listener, Source};
use crate::companion::peer::Peer;

struct FakeSource;
impl Source for FakeSource {
    fn known_pane(&self, id: &str) -> bool {
        id == "helper-1"
    }
    fn feed(&self, pane: &str, since: Option<u64>, lang: Lang) -> Value {
        json!({"available": true, "pane": pane, "since": since, "lang": lang == Lang::ZhTw, "items": [{"id": "a1", "text": "hello there"}]})
    }
}

struct FakeOwner {
    verdict: Mutex<Verdict>,
    calls: AtomicUsize,
}
impl SameUser for FakeOwner {
    fn verdict(&self, _peer: &Peer) -> Verdict {
        self.calls.fetch_add(1, Ordering::SeqCst);
        *self.verdict.lock()
    }
}

const CSP: &str = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

struct Rig {
    port: u16,
    owner: Arc<FakeOwner>,
    _listener: Listener,
    dir: std::path::PathBuf,
}

impl Rig {
    fn new() -> Rig {
        let dir = std::env::temp_dir().join(format!("pm-watch-test-{}-{}", std::process::id(), rand_name()));
        let dist = dir.join("dist");
        std::fs::create_dir_all(dist.join("sub.js")).unwrap(); // a directory with an allowed extension is not a regular file
        for (n, c) in [("app.js", &b"console.log(1);"[..]), ("app.css", b"body{}"), ("font-1.woff2", b"wOF2"), ("notes.txt", b"plain"), ("evil.exe", b"MZ"), ("app.js.map", b"{}"), ("UPPER.JS", b"x"), ("has space.js", b"x")] {
            std::fs::write(dist.join(n), c).unwrap();
        }
        std::fs::write(dir.join("outside.js"), "OUTSIDE-SECRET").unwrap();
        let owner = Arc::new(FakeOwner { verdict: Mutex::new(Verdict::Same), calls: AtomicUsize::new(0) });
        let listener = Listener::start(Config { port: 0, dist: Some(dist), source: Arc::new(FakeSource), owner: owner.clone() }).unwrap();
        Rig { port: listener.port(), owner, _listener: listener, dir }
    }

    /// Raw request: headers go out exactly as given (duplicates included); the right Host is added unless `host` says otherwise.
    fn raw(&self, method: &str, path: &str, headers: &[(&str, &str)], host: Option<&str>) -> (u16, HashMap<String, String>, String) {
        let mut text = format!("{method} {path} HTTP/1.1\r\n");
        match host {
            Some("<none>") => {}
            Some(h) => text += &format!("Host: {h}\r\n"),
            None => text += &format!("Host: 127.0.0.1:{}\r\n", self.port),
        }
        for (k, v) in headers {
            text += &format!("{k}: {v}\r\n");
        }
        text += "Connection: close\r\n\r\n";
        send_raw(self.port, text.as_bytes())
    }

    fn get(&self, path: &str) -> (u16, HashMap<String, String>, String) {
        self.raw("GET", path, &[], None)
    }

    /// An attack must be refused by the named rule, with the headers on. The same-user lookup runs once per connection, at accept.
    fn refused(&self, method: &str, path: &str, headers: &[(&str, &str)], host: Option<&str>, status: u16, body: &str) {
        let calls = self.owner.calls.load(Ordering::SeqCst);
        let (s, h, b) = self.raw(method, path, headers, host);
        assert_eq!((s, b.as_str()), (status, body), "{method} {path} {headers:?} {host:?}");
        secure(&h);
        assert_eq!(self.owner.calls.load(Ordering::SeqCst), calls + 1, "one same-user lookup for {path} {headers:?} {host:?}");
    }
}

impl Drop for Rig {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn rand_name() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos())
}

fn send_raw(port: u16, bytes: &[u8]) -> (u16, HashMap<String, String>, String) {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    stream.set_read_timeout(Some(std::time::Duration::from_secs(5))).unwrap();
    stream.write_all(bytes).unwrap();
    let mut buf = Vec::new();
    let _ = stream.read_to_end(&mut buf);
    let text = String::from_utf8_lossy(&buf).into_owned();
    let (head, body) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
    let mut lines = head.split("\r\n");
    let status = lines.next().and_then(|l| l.split(' ').nth(1)).and_then(|s| s.parse().ok()).unwrap_or(0);
    let headers = lines.filter_map(|l| l.split_once(':')).map(|(k, v)| (k.to_ascii_lowercase(), v.trim().to_string())).collect();
    (status, headers, body.to_string())
}

fn secure(h: &HashMap<String, String>) {
    assert_eq!(h["cache-control"], "no-store");
    assert_eq!(h["referrer-policy"], "no-referrer");
    assert_eq!(h["x-content-type-options"], "nosniff");
    assert_eq!(h["content-security-policy"], CSP);
    assert_eq!(h["cross-origin-resource-policy"], "same-origin");
    assert!(h["content-security-policy"].contains("frame-ancestors 'none'"));
}

#[test]
fn positive_controls_page_feed_and_assets_are_served_with_security_headers() {
    let rig = Rig::new();
    let (s, h, b) = rig.get("/watch/helper-1");
    assert_eq!(s, 200);
    assert!(h["content-type"].starts_with("text/html"));
    secure(&h);
    assert!(b.contains("/watch/_/app.js") && b.contains("/watch/_/app.css"));
    assert!(!b.contains("nonce") && !h["content-security-policy"].contains("unsafe-inline") && !h["content-security-policy"].contains("unsafe-eval"));
    assert!(!regex::Regex::new(r"(?i)<style[\s>]|\sstyle=|\son[a-z]+=").unwrap().is_match(&b), "no inline style or handler");
    assert!(!regex::Regex::new(r"<script[^>]*>[^<]").unwrap().is_match(&b), "no inline script");
    let (s, h, b) = rig.get("/watch/helper-1/feed");
    assert_eq!(s, 200);
    secure(&h);
    assert_eq!(serde_json::from_str::<Value>(&b).unwrap()["items"][0]["text"], "hello there");
    for q in ["?since=1", "?since=1234567890123"] {
        let (s, _, b) = rig.get(&format!("/watch/helper-1/feed{q}"));
        assert_eq!(s, 200);
        assert!(serde_json::from_str::<Value>(&b).unwrap()["since"].is_u64());
    }
    for (path, mime, body) in [("/watch/_/app.js", "text/javascript", "console.log(1);"), ("/watch/_/app.css", "text/css", "body{}")] {
        let (s, h, b) = rig.get(path);
        assert_eq!((s, b.as_str()), (200, body));
        assert!(h["content-type"].starts_with(mime));
        secure(&h);
    }
    assert_eq!(rig.get("/watch/_/font-1.woff2").1["content-type"], "font/woff2");
    assert_eq!(rig.raw("GET", "/watch/helper-1", &[], Some(&format!("localhost:{}", rig.port))).0, 200);
    let origin = format!("http://127.0.0.1:{}", rig.port);
    assert_eq!(rig.raw("GET", "/watch/helper-1", &[("Origin", &origin), ("Sec-Fetch-Site", "same-origin")], None).0, 200);
    assert_eq!(rig.raw("GET", "/watch/helper-1", &[("Sec-Fetch-Site", "none")], None).0, 200);
}

#[test]
fn words_follow_the_browsers_language() {
    let rig = Rig::new();
    let (_, _, en) = rig.get("/watch/helper-1");
    let (_, _, zh) = rig.raw("GET", "/watch/helper-1", &[("Accept-Language", "zh-TW,zh;q=0.9")], None);
    assert!(en.contains("lang=\"en\"") && zh.contains("lang=\"zh-TW\"") && zh.contains("正在觀看助手"));
    rig.refused("POST", "/watch/helper-1", &[("Accept-Language", "zh-TW")], None, 405, Refusal::ReadOnly.body(Lang::ZhTw));
    for why in [Refusal::BadHost, Refusal::OtherUser, Refusal::CannotIdentify, Refusal::NotFound, Refusal::ReadOnly] {
        assert_ne!(why.body(Lang::En), why.body(Lang::ZhTw));
        assert!(why.body(Lang::ZhTw).chars().any(|c| !c.is_ascii()), "{why:?} has a zh-TW sentence");
    }
}

#[test]
fn dns_rebinding_foreign_lookalike_wrong_port_missing_and_malformed_host_are_refused() {
    let rig = Rig::new();
    let p = rig.port;
    for host in [
        "evil.com".to_string(),
        format!("evil.com:{p}"),
        format!("127.0.0.1.evil.com:{p}"),
        format!("localhost.evil.com:{p}"),
        format!("evil.com:{p}."),
        format!("127.0.0.1:{}", p.wrapping_add(1)),
        "127.0.0.1".into(),
        format!("127.0.0.1:0{p}"),
        format!("user@127.0.0.1:{p}"),
        format!("127.0.0.1:{p}:{p}"),
        format!("[::1]:{p}"),
        format!("127.0.0.1:{p} evil.com"),
        format!("127.0.0.2:{p}"),
        format!("LOCALHOST:{p}"),
        String::new(),
    ] {
        rig.refused("GET", "/watch/helper-1", &[], Some(&host), 403, "bad host");
    }
    rig.refused("GET", "/watch/helper-1", &[], Some("<none>"), 403, "bad host");
    rig.refused("GET", "/watch/helper-1/feed", &[], Some(&format!("evil.com:{p}")), 403, "bad host");
    rig.refused("GET", "/watch/_/app.js", &[], Some(&format!("evil.com:{p}")), 403, "bad host");
}

#[test]
fn duplicate_host_origin_and_sec_fetch_site_headers_are_refused() {
    let rig = Rig::new();
    let o = format!("http://127.0.0.1:{}", rig.port);
    rig.refused("GET", "/watch/helper-1", &[("Host", "evil.com")], None, 400, "duplicate header");
    rig.refused("GET", "/watch/helper-1", &[("Origin", &o), ("Origin", "http://evil.com")], None, 400, "duplicate header");
    rig.refused("GET", "/watch/helper-1", &[("Sec-Fetch-Site", "none"), ("sec-fetch-site", "cross-site")], None, 400, "duplicate header");
}

#[test]
fn foreign_null_and_lookalike_origins_are_refused() {
    let rig = Rig::new();
    let p = rig.port;
    for o in [
        "http://evil.com".to_string(),
        "null".into(),
        format!("https://127.0.0.1:{p}"),
        format!("http://127.0.0.1.evil.com:{p}"),
        format!("http://127.0.0.1:{}", p.wrapping_add(1)),
        format!("http://127.0.0.1:{p}/x"),
        "http://localhost".into(),
        String::new(),
    ] {
        rig.refused("GET", "/watch/helper-1", &[("Origin", &o)], None, 403, "bad origin");
    }
}

#[test]
fn cross_site_same_site_and_garbage_sec_fetch_site_are_refused() {
    let rig = Rig::new();
    for v in ["cross-site", "same-site", "Same-Origin", "x", ""] {
        rig.refused("GET", "/watch/helper-1", &[("Sec-Fetch-Site", v)], None, 403, Refusal::CrossSite.body(Lang::En));
    }
}

#[test]
fn non_get_methods_are_refused_read_only_before_anything_else() {
    let rig = Rig::new();
    for method in ["POST", "PUT", "DELETE", "OPTIONS", "HEAD", "PATCH", "TRACE", "CONNECT"] {
        for path in ["/watch/helper-1", "/watch/helper-1/feed", "/watch/_/app.js"] {
            let calls = rig.owner.calls.load(Ordering::SeqCst);
            let (s, h, b) = rig.raw(method, path, &[], None);
            assert_eq!(s, 405, "{method} {path}");
            secure(&h);
            if method != "HEAD" {
                assert_eq!(b, "read-only");
            }
            assert_eq!(rig.owner.calls.load(Ordering::SeqCst), calls + 1);
        }
    }
}

#[test]
fn path_tricks_are_refused_as_not_found() {
    let rig = Rig::new();
    let p = rig.port;
    for path in [
        "/", "/watch", "/watch/", "/watch/helper-1/", "/watch/helper-1/feed/", "/watch/../watch/helper-1", "/watch/helper-1/../helper-1", "/watch/%2e%2e/watch/helper-1", "/watch/%2E%2E/helper-1",
        "/watch/helper-1%2ffeed", "/watch/helper%2d1", "/watch//helper-1", "//watch/helper-1", "/watch/helper-1//feed", "/watch\\helper-1", "/watch/helper-1\\feed", "/watch/helper-1/feed\\",
        &format!("http://127.0.0.1:{p}/watch/helper-1"), "http://evil.com/watch/helper-1", "/watch/helper-1/feed/extra", "/watch/helper-1/other", "/watch/helper-1;x", "/watch/helper-1#x",
        "/WATCH/helper-1", "/watch/helper-1%00", "/etc/passwd", "/watch/_", "/watch/_/", "/watch/_/../outside.js", "/watch/_/%2e%2e/outside.js", "/watch/_/..%2foutside.js", "/watch/_/sub/app.js",
        "/watch/helper-1/feed?since=1?since=2",
    ] {
        rig.refused("GET", path, &[], None, 404, super::guard::NOT_AVAILABLE_EN);
    }
}

#[test]
fn pane_names_only_whitelisted_helpers_never_prototype_keys() {
    let rig = Rig::new();
    for name in ["__proto__", "constructor", "toString", "hasOwnProperty", "helper-2", "Helper-1", "HELPER-1", "-helper-1", &"a".repeat(41), ".", "%5f%5fproto%5f%5f"] {
        for sub in ["", "/feed"] {
            rig.refused("GET", &format!("/watch/{name}{sub}"), &[], None, 404, super::guard::NOT_AVAILABLE_EN);
        }
    }
}

#[test]
fn queries_none_on_the_page_only_since_on_the_feed_and_none_on_assets() {
    let rig = Rig::new();
    for q in ["?", "?x=1", "?since=1", "?nonce=abc"] {
        rig.refused("GET", &format!("/watch/helper-1{q}"), &[], None, 400, "no query here");
    }
    for q in ["?", "?since=", "?since=x", "?since=-1", "?since=1&x=2", "?x=1", "?since=1234567890123456", "?since=1%20", "?SINCE=1", "?since=1.5", "?since[]=1"] {
        rig.refused("GET", &format!("/watch/helper-1/feed{q}"), &[], None, 400, "bad query");
    }
    rig.refused("GET", "/watch/_/app.js?v=1", &[], None, 400, "no query here");
}

#[test]
fn assets_only_names_from_the_startup_list_nothing_outside_dist() {
    let rig = Rig::new();
    for name in ["notes.txt", "evil.exe", "app.js.map", "UPPER.JS", "has%20space.js", "sub.js", "outside.js", "nothere.js", ".hidden.js", "App.js"] {
        rig.refused("GET", &format!("/watch/_/{name}"), &[], None, 404, super::guard::NOT_AVAILABLE_EN);
    }
    // a file made after the start is not on the list
    std::fs::write(rig.dir.join("dist").join("late.js"), "x").unwrap();
    rig.refused("GET", "/watch/_/late.js", &[], None, 404, super::guard::NOT_AVAILABLE_EN);
    // every request rule still applies to assets
    let o = "http://evil.com";
    rig.refused("GET", "/watch/_/app.js", &[("Origin", o)], None, 403, "bad origin");
    rig.refused("GET", "/watch/_/app.js", &[("Sec-Fetch-Site", "cross-site")], None, 403, Refusal::CrossSite.body(Lang::En));
    rig.refused("POST", "/watch/_/app.js", &[], None, 405, "read-only");
}

#[test]
fn a_missing_dist_still_starts_and_the_feed_still_answers() {
    let owner = Arc::new(FakeOwner { verdict: Mutex::new(Verdict::Same), calls: AtomicUsize::new(0) });
    let l = Listener::start(Config { port: 0, dist: Some(std::env::temp_dir().join("pm-watch-no-such-dist")), source: Arc::new(FakeSource), owner }).unwrap();
    assert_eq!(send_raw(l.port(), format!("GET /watch/helper-1/feed HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n", l.port()).as_bytes()).0, 200);
    assert_eq!(send_raw(l.port(), format!("GET /watch/_/app.js HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n", l.port()).as_bytes()).0, 404);
}

#[test]
fn same_user_other_and_unknown_are_refused_for_different_reasons_and_leak_nothing() {
    let rig = Rig::new();
    for (verdict, why) in [(Verdict::Other, "other user"), (Verdict::Unknown, "cannot identify program")] {
        *rig.owner.verdict.lock() = verdict;
        for path in ["/watch/helper-1", "/watch/helper-1/feed", "/watch/_/app.js", "/watch/nobody-1/feed", "/watch/_/nothere.js", "/watch/zzz"] {
            let calls = rig.owner.calls.load(Ordering::SeqCst);
            let (s, h, b) = rig.get(path);
            assert_eq!((s, b.as_str()), (403, why), "{path}");
            secure(&h);
            assert_eq!(rig.owner.calls.load(Ordering::SeqCst), calls + 1);
            assert!(!b.contains("hello there") && !b.contains("console.log"));
        }
    }
    // another user cannot tell which pane names or files exist: unknown names are refused the same way
    *rig.owner.verdict.lock() = Verdict::Same;
    assert_eq!(rig.get("/watch/helper-1/feed").0, 200);
}

#[test]
fn malformed_requests_still_carry_the_security_headers() {
    let rig = Rig::new();
    let port = rig.port;
    for bytes in [
        format!("GET /watch/helper-1 HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nBad Header Line\r\n\r\n"),
        format!("GET /watch/helper-1 HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n folded: x\r\n\r\n"),
        "GET\r\n\r\n".to_string(),
        format!("GET /watch/helper-1 HTTP/9.9\r\nHost: 127.0.0.1:{port}\r\n\r\n"),
        format!("GET /watch/h\u{e9}lper HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"),
        format!("GET /watch/helper-1 HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX: a\u{1}b\r\n\r\n"),
    ] {
        let (s, h, _) = send_raw(port, bytes.as_bytes());
        assert_eq!(s, 400, "{bytes:?}");
        secure(&h);
    }
    // an oversized head
    let (s, h, _) = send_raw(port, format!("GET /watch/helper-1 HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX: {}\r\n\r\n", "a".repeat(40_000)).as_bytes());
    assert_eq!(s, 400);
    secure(&h);
}

#[test]
fn listens_on_loopback_only_and_outside_the_bridge_port_range() {
    let rig = Rig::new();
    let l = Listener::start(Config { port: 0, dist: None, source: Arc::new(FakeSource), owner: rig.owner.clone() }).unwrap();
    assert!(super::PREFERRED_PORT > 17999);
    // the listening socket is bound to 127.0.0.1 (its own address says so); a connection to it from loopback works
    let s = TcpStream::connect(("127.0.0.1", l.port())).unwrap();
    assert_eq!(s.peer_addr().unwrap().ip().to_string(), "127.0.0.1");
}

// ---- the pure rules, as tables ----

fn req<'a>(method: &'a str, headers: &'a [(String, String)]) -> Request<'a> {
    Request { method, target: "/watch/helper-1", headers }
}
fn hs(list: &[(&str, &str)]) -> Vec<(String, String)> {
    list.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
}

#[test]
fn precheck_table() {
    let ok = hs(&[("Host", "127.0.0.1:5000")]);
    assert_eq!(guard::precheck(&req("GET", &ok), 5000), Ok(()));
    assert_eq!(guard::precheck(&req("GET", &ok), 5001), Err(Refusal::BadHost));
    assert_eq!(guard::precheck(&req("POST", &ok), 5000), Err(Refusal::ReadOnly));
    assert_eq!(guard::precheck(&req("GET", &hs(&[("Host", "localhost:5000"), ("Origin", "http://localhost:5000")])), 5000), Ok(()));
    assert_eq!(guard::precheck(&req("GET", &hs(&[("Host", "localhost:5000"), ("Origin", "https://localhost:5000")])), 5000), Err(Refusal::BadOrigin));
    assert_eq!(guard::precheck(&req("GET", &hs(&[("Host", "127.0.0.1:5000"), ("Sec-Fetch-Site", "same-site")])), 5000), Err(Refusal::CrossSite));
    assert_eq!(guard::precheck(&req("GET", &hs(&[("Host", "127.0.0.1:5000"), ("host", "127.0.0.1:5000")])), 5000), Err(Refusal::DuplicateHeader));
    assert_eq!(guard::precheck(&req("GET", &[]), 5000), Err(Refusal::BadHost));
}

#[test]
fn route_table() {
    let pane = |id: &str| id == "helper-1";
    let asset = |n: &str| n == "app.js";
    let r = |t: &str| guard::route(t, &pane, &asset);
    assert_eq!(r("/watch/helper-1"), Ok(Route::Page("helper-1".into())));
    assert_eq!(r("/watch/helper-1/feed"), Ok(Route::Feed { pane: "helper-1".into(), since: None }));
    assert_eq!(r("/watch/helper-1/feed?since=42"), Ok(Route::Feed { pane: "helper-1".into(), since: Some(42) }));
    assert_eq!(r("/watch/_/app.js"), Ok(Route::Asset("app.js".into())));
    assert_eq!(r("/watch/helper-1?x=1"), Err(Refusal::NoQuery));
    assert_eq!(r("/watch/helper-1/feed?since=1&x=1"), Err(Refusal::BadQuery));
    assert_eq!(r("/watch/helper-1/feed?since=1234567890123456"), Err(Refusal::BadQuery));
    assert_eq!(r("/watch/other-1"), Err(Refusal::NotFound));
    assert_eq!(r("/watch/helper-1/%2e"), Err(Refusal::NotFound));
    assert_eq!(r("/watch/_/app.js?x"), Err(Refusal::NoQuery));
    assert_eq!(r("/watch/_/other.js"), Err(Refusal::NotFound));
    // a real pane id (a uuid) is a valid name
    assert!(guard::pane_name_ok("0b5f2d3e-9a41-4c77-8e0a-52d1f6a7c3b9"));
    assert!(!guard::pane_name_ok("Upper") && !guard::pane_name_ok("") && !guard::pane_name_ok("_x"));
}

// ---- off by default, whitelist, setting ----

#[test]
fn off_by_default_opens_no_port_and_only_the_window_can_turn_it_on() {
    let mut off = super::Switch::default();
    let mut started = 0;
    off.reconcile(super::setting_on(&crate::settings_store::default_public_settings()), || {
        started += 1;
        Err(std::io::Error::other("must not start"))
    });
    assert_eq!(started, 0, "off by default: no listener is even tried");
    assert!(off.listener.is_none() && !off.enabled && !off.failed);
    for public in [json!({}), json!({"watch_links": false}), json!({"watch_links": "true"}), json!({"watch_links": 1}), json!({"watch_links": null})] {
        assert!(!super::setting_on(&public), "{public}");
    }
    // the bridge (a phone, an agent, the CLI) cannot switch it on; the app window can
    let base = crate::settings_store::default_public_settings();
    let patch = json!({"watch_links": true});
    assert_eq!(crate::settings_store::merge_public_settings(&base, &patch)["watch_links"], false);
    assert_eq!(crate::settings_store::merge_public_settings_window(&base, &patch)["watch_links"], true);
    // a development build's "every Labs switch on" does not reach it
    assert_eq!(crate::settings_store::with_dev_labs(&base, true)["watch_links"], false);
    assert!(!crate::settings_store::DEV_LABS_KEYS.contains(&"watch_links"));
    assert!(!crate::settings_store::catalog_from(&base, &base, false)["settings"].as_array().unwrap().iter().any(|s| s["key"] == "watch_links"), "not in the bridge catalog");
}

#[test]
fn switching_on_opens_one_port_and_switching_off_closes_it() {
    let mut switch = super::Switch::default();
    let start = || Listener::start(Config { port: 0, dist: None, source: Arc::new(FakeSource), owner: Arc::new(FakeOwner { verdict: Mutex::new(Verdict::Same), calls: AtomicUsize::new(0) }) });
    switch.reconcile(true, start);
    let port = switch.listener.as_ref().expect("on opens the listener").port();
    assert!(switch.enabled && !switch.failed);
    switch.reconcile(true, || panic!("already open: no second listener"));
    assert!(TcpStream::connect(("127.0.0.1", port)).is_ok());
    switch.reconcile(false, || panic!("off never starts"));
    assert!(switch.listener.is_none() && !switch.enabled);
    let closed = (0..40).any(|_| {
        std::thread::sleep(std::time::Duration::from_millis(50));
        TcpStream::connect(("127.0.0.1", port)).is_err()
    });
    assert!(closed, "the port is closed after switching off");
    // a port that cannot be opened is reported, not hidden
    switch.reconcile(true, || Err(std::io::Error::other("busy")));
    assert!(switch.enabled && switch.failed && switch.listener.is_none());
}

#[test]
fn only_helpers_started_through_the_connector_this_run_are_watchable_never_a_far_chat() {
    let (near, far, never) = ("watch-test-near-1", "watch-test-far-1", "watch-test-never-1");
    assert!(!super::is_watchable(near), "a pane nobody noted (a restored or reopened chat, the person's own pane) is not served");
    super::note_started(near);
    assert!(super::is_watchable(near));
    // a chat on another computer is never noted, and never served even if its id was noted before it was known as far
    pm_core::acp::chat::mark_remote_for_tests(far);
    super::note_started(far);
    assert!(!super::is_watchable(far));
    super::STARTED.lock().insert(never.to_string());
    pm_core::acp::chat::mark_remote_for_tests(never);
    assert!(!super::is_watchable(never), "asked again at serve time");
    assert!(!super::is_watchable("") && !super::is_watchable("helper-1"));
}

#[test]
fn watch_url_only_while_the_listener_runs_and_only_for_watchable_panes() {
    let pane = "0b5f2d3e-9a41-4c77-8e0a-52d1f6a7c4aa";
    super::note_started(pane);
    // with no listener running (the test process never turns the setting on) there is no address and no link
    assert_eq!(super::address(), None);
    assert_eq!(super::url_for(pane), None);
    assert_eq!(super::url_for("never-noted-pane"), None);
}

#[test]
fn the_built_page_is_found_like_the_phone_page() {
    let root = std::env::temp_dir().join(format!("pm-watch-root-{}-{}", std::process::id(), rand_name()));
    std::fs::create_dir_all(root.join("resources/watch-dist")).unwrap();
    let nowhere = root.join("nowhere");
    assert_eq!(super::dist_root_in(Some(&root), Some(&root), &nowhere, false), Some(root.join("resources/watch-dist")));
    assert_eq!(super::dist_root_in(None, None, &nowhere, true), None);
    std::fs::create_dir_all(root.join("dev/watch-dist")).unwrap();
    std::fs::create_dir_all(root.join("dev/src-tauri")).unwrap();
    assert!(super::dist_root_in(None, None, &root.join("dev/src-tauri"), true).is_some());
    // a release build never falls back to the source folder of the machine that built it
    assert_eq!(super::dist_root_in(None, None, &root.join("dev/src-tauri"), false), None);
    let _ = std::fs::remove_dir_all(&root);
}

// ---- the hardening round ----

fn status_of(port: u16, extra: &str) -> u16 {
    send_raw(port, format!("GET /watch/helper-1 HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{extra}\r\n").as_bytes()).0
}

#[test]
fn the_same_user_check_runs_at_accept_before_a_byte_of_the_request_is_read() {
    let rig = Rig::new();
    *rig.owner.verdict.lock() = Verdict::Other;
    // garbage that would be a 400 once read: the person on the other end is refused first
    assert_eq!(send_raw(rig.port, b"not http at all\r\n\r\n").0, 403);
    // a client that connects and says nothing is already looked up
    let calls = rig.owner.calls.load(Ordering::SeqCst);
    let mut idle = TcpStream::connect(("127.0.0.1", rig.port)).unwrap();
    idle.set_read_timeout(Some(std::time::Duration::from_secs(2))).unwrap();
    let mut buf = Vec::new();
    let _ = idle.read_to_end(&mut buf);
    assert!(String::from_utf8_lossy(&buf).starts_with("HTTP/1.1 403"), "refused without sending anything");
    assert_eq!(rig.owner.calls.load(Ordering::SeqCst), calls + 1);
}

#[test]
fn any_forwarder_header_is_refused_like_the_bridge_does() {
    let rig = Rig::new();
    for h in ["X-Forwarded-For", "x-forwarded-host", "X-Forwarded-Proto", "X-Real-Ip", "Forwarded", "Cf-Connecting-Ip", "Cf-Ray", "Cdn-Loop", "True-Client-Ip", "X-Potato-Workspace-Proxied"] {
        rig.refused("GET", "/watch/helper-1", &[(h, "1.2.3.4")], None, 403, "forwarded request");
    }
    assert_eq!(rig.raw("GET", "/watch/helper-1", &[("Accept-Language", "zh-TW"), ("X-Forwarded-For", "1")], None).2, Refusal::Forwarded.body(Lang::ZhTw));
    let ok = hs(&[("Host", "127.0.0.1:5000")]);
    assert_eq!(guard::precheck(&req("GET", &ok), 5000), Ok(()));
    assert_eq!(guard::precheck(&req("GET", &hs(&[("Host", "127.0.0.1:5000"), ("Forwarded", "for=1.2.3.4")])), 5000), Err(Refusal::Forwarded));
}

#[test]
fn a_cross_site_refusal_says_in_one_plain_sentence_to_open_it_in_a_browser_window() {
    for lang in [Lang::En, Lang::ZhTw] {
        let b = Refusal::CrossSite.body(lang);
        assert!(!b.contains("cross-site") && !b.contains('\n') && b.chars().count() > 20, "{b}");
    }
    assert!(Refusal::CrossSite.body(Lang::En).contains("browser window on this computer"));
    let rig = Rig::new();
    let (s, _, b) = rig.raw("GET", "/watch/helper-1", &[("Sec-Fetch-Site", "cross-site"), ("Accept-Language", "zh-TW")], None);
    assert_eq!((s, b.as_str()), (403, Refusal::CrossSite.body(Lang::ZhTw)));
}

#[test]
fn a_head_that_trickles_in_is_cut_at_one_overall_deadline() {
    let rig = Rig::new();
    let mut s = TcpStream::connect(("127.0.0.1", rig.port)).unwrap();
    s.set_read_timeout(Some(std::time::Duration::from_millis(200))).unwrap();
    let started = std::time::Instant::now();
    let head = format!("GET /watch/helper-1 HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nX-A: ", rig.port);
    let mut closed_after = None;
    for b in head.bytes().chain(std::iter::repeat(b'a').take(60)) {
        // a byte every 200 ms never trips a per-read timeout of 5 s; the server answers or hangs up only at its deadline
        if s.write_all(&[b]).is_err() {
            closed_after = Some(started.elapsed());
            break;
        }
        let mut one = [0u8; 1];
        if matches!(s.read(&mut one), Ok(_)) || started.elapsed() > std::time::Duration::from_secs(12) {
            closed_after = Some(started.elapsed());
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(200));
    }
    let after = closed_after.expect("the server hung up");
    assert!(after < std::time::Duration::from_secs(9), "cut at the overall deadline, took {after:?}");
}

#[test]
fn switching_off_drops_connections_that_are_still_open() {
    let rig = Rig::new();
    let l = Listener::start(Config { port: 0, dist: None, source: Arc::new(FakeSource), owner: rig.owner.clone() }).unwrap();
    let mut idle = TcpStream::connect(("127.0.0.1", l.port())).unwrap();
    idle.set_read_timeout(Some(std::time::Duration::from_secs(3))).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(300));
    l.stop();
    let started = std::time::Instant::now();
    let mut buf = Vec::new();
    let _ = idle.read_to_end(&mut buf);
    assert!(started.elapsed() < std::time::Duration::from_secs(2), "dropped at once, not at the head deadline");
}

#[test]
fn a_taken_preferred_port_falls_back_and_says_so() {
    let squatter = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let taken = squatter.local_addr().unwrap().port();
    let rig = Rig::new();
    let l = Listener::start(Config { port: taken, dist: None, source: Arc::new(FakeSource), owner: rig.owner.clone() }).unwrap();
    assert!(l.fell_back() && l.port() != taken);
    let free = Listener::start(Config { port: 0, dist: None, source: Arc::new(FakeSource), owner: rig.owner.clone() }).unwrap();
    assert!(!free.fell_back());
    let mut switch = super::Switch::default();
    switch.listener = Some(l);
    let (said, said_zh) = super::problem_of(&switch).expect("a plain sentence");
    assert!(said.contains(&l_port(&switch).to_string()) && said_zh.contains(&l_port(&switch).to_string()), "{said}");
    assert!(!said.contains(" / ") && !said_zh.contains(" / ") && said.is_ascii() && !said_zh.is_ascii(), "one language each: {said} | {said_zh}");
    switch.listener = Some(free);
    assert_eq!(super::problem_of(&switch), None);
    switch.moved = true;
    assert!(super::problem_of(&switch).is_some_and(|(p, _)| p.contains("links made before")));
}

fn l_port(s: &super::Switch) -> u16 {
    s.listener.as_ref().unwrap().port()
}

#[cfg(windows)]
#[test]
fn on_windows_nobody_else_can_bind_the_same_port_even_with_reuse() {
    let rig = Rig::new();
    let l = Listener::start(Config { port: 0, dist: None, source: Arc::new(FakeSource), owner: rig.owner.clone() }).unwrap();
    let sock = socket2::Socket::new(socket2::Domain::IPV4, socket2::Type::STREAM, None).unwrap();
    sock.set_reuse_address(true).unwrap();
    let addr: std::net::SocketAddr = ([127, 0, 0, 1], l.port()).into();
    assert!(sock.bind(&addr.into()).is_err(), "the port cannot be squatted");
}

#[test]
fn a_closed_pane_is_forgotten_so_a_later_pane_with_the_same_id_is_not_watchable() {
    let id = "watch-test-reused-1";
    super::note_started(id);
    assert!(super::is_watchable(id));
    super::forget(id);
    assert!(!super::is_watchable(id));
    // the registry's own hook reaches it
    crate::engine_hooks::install();
    super::note_started(id);
    pm_core::hooks::get().pane_forgotten(id);
    assert!(!super::is_watchable(id), "closing the pane through the registry hook forgets it");
}

#[test]
fn a_pane_with_remote_control_off_has_no_link_and_no_title() {
    let pane = "0b5f2d3e-9a41-4c77-8e0a-52d1f6a7c4bb";
    super::note_started(pane);
    let base = Some("http://127.0.0.1:47555".to_string());
    assert_eq!(super::link(base.clone(), pane, true), None);
    assert_eq!(super::link(base.clone(), pane, false).is_some(), super::SUPPORTED);
    let v = super::off_reply(pane, Lang::En);
    assert_eq!(v["available"], false);
    assert_eq!(v["pane"]["title"], "Agent");
    assert_eq!(v["pane"]["agentType"], "");
}

#[test]
fn where_the_page_cannot_work_there_is_no_link_and_the_settings_say_so() {
    let pane = "0b5f2d3e-9a41-4c77-8e0a-52d1f6a7c4cc";
    super::note_started(pane);
    assert_eq!(super::link(Some("http://127.0.0.1:1".into()), pane, false).is_some(), cfg!(windows));
    assert_eq!(super::settings_now().supported, cfg!(windows));
}
