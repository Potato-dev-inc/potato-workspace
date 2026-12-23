//! The watch listener: a small GET-only HTTP server on 127.0.0.1, one request per connection.
//!
//! It serves the built page's files (`watch-dist`, a fixed list made once at start: a request only ever looks a name up in
//! that list, request text is never joined onto a path), one static HTML shell, and the JSON feed of a whitelisted helper.
//! Every reply, refusals and malformed requests included, carries the same security headers.

use std::collections::HashMap;
use parking_lot::Mutex;
use std::io::{Read, Write};
use std::net::{Shutdown, SocketAddr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use pm_core::session_chat::watch_feed::Lang;
use serde_json::Value;

use super::guard::{self, Refusal, Request, Route};
use super::owner::{SameUser, Verdict};
use crate::companion::peer::Peer;

const MAX_HEAD: usize = 16 * 1024;
/// The whole request head must arrive within this (one deadline, not a timeout per read: a byte a second never gets past it).
const HEAD_DEADLINE: Duration = Duration::from_secs(5);
const WRITE_TIMEOUT: Duration = Duration::from_secs(5);
/// How long a refused client may keep talking after its reply, so the reply is not lost to a reset.
const DRAIN_FOR: Duration = Duration::from_millis(300);
const MAX_CONNECTIONS: usize = 64;
const CSP: &str = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/// What the listener serves from: which helpers may be watched and what their feed says.
pub trait Source: Send + Sync {
    /// A helper this app run started through the connector (never a chat on another computer, never anything else).
    fn known_pane(&self, id: &str) -> bool;
    fn feed(&self, pane: &str, since: Option<u64>, lang: Lang) -> Value;
}

pub struct Config {
    /// The port to try first; 0 or a port that is taken: any free one.
    pub port: u16,
    /// The folder with the built page (`app.js`, `app.css`...). `None`: the page cannot draw, the feed still answers.
    pub dist: Option<PathBuf>,
    pub source: Arc<dyn Source>,
    pub owner: Arc<dyn SameUser>,
}

struct Shared {
    port: u16,
    assets: HashMap<String, (PathBuf, &'static str)>,
    source: Arc<dyn Source>,
    owner: Arc<dyn SameUser>,
    open: AtomicUsize,
    /// Every open connection (a clone of its socket), so turning the setting off can cut them.
    conns: Mutex<HashMap<u64, TcpStream>>,
    next_conn: AtomicU64,
}

pub struct Listener {
    port: u16,
    /// The preferred port was not free and another was used.
    fell_back: bool,
    stop: Arc<AtomicBool>,
    shared: Arc<Shared>,
}

impl Listener {
    pub fn start(config: Config) -> std::io::Result<Listener> {
        let listener = match bind_exclusive(config.port) {
            Ok(l) => l,
            Err(_) if config.port != 0 => bind_exclusive(0)?,
            Err(e) => return Err(e),
        };
        listener.set_nonblocking(true)?;
        let port = listener.local_addr()?.port();
        let fell_back = config.port != 0 && port != config.port;
        let shared = Arc::new(Shared { port, assets: list_assets(config.dist.as_deref()), source: config.source, owner: config.owner, open: AtomicUsize::new(0), conns: Mutex::new(HashMap::new()), next_conn: AtomicU64::new(0) });
        let stop = Arc::new(AtomicBool::new(false));
        let flag = stop.clone();
        let for_loop = shared.clone();
        std::thread::Builder::new().name("watch-page".into()).spawn(move || accept_loop(listener, for_loop, flag))?;
        Ok(Listener { port, fell_back, stop, shared })
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn fell_back(&self) -> bool {
        self.fell_back
    }

    /// Stops accepting and cuts every open connection; the listening socket is closed within a moment.
    pub fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
        for (_, stream) in self.shared.conns.lock().drain() {
            let _ = stream.shutdown(Shutdown::Both);
        }
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        self.stop();
    }
}

/// A listener on 127.0.0.1. On Windows nobody else may bind the same port, not even with SO_REUSEADDR (SO_EXCLUSIVEADDRUSE),
/// so another user's program cannot sit on the port the link points to.
fn bind_exclusive(port: u16) -> std::io::Result<TcpListener> {
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawSocket;
        let socket = socket2::Socket::new(socket2::Domain::IPV4, socket2::Type::STREAM, Some(socket2::Protocol::TCP))?;
        // SO_EXCLUSIVEADDRUSE is ~SO_REUSEADDR; SO_REUSEADDR is 4.
        let on: i32 = 1;
        // SAFETY: a plain setsockopt on a socket this function owns, with a 4-byte int.
        let rc = unsafe { windows_sys::Win32::Networking::WinSock::setsockopt(socket.as_raw_socket() as usize, 0xFFFF, !4, (&on as *const i32).cast(), 4) };
        if rc != 0 {
            return Err(std::io::Error::last_os_error());
        }
        socket.bind(&SocketAddr::from(([127, 0, 0, 1], port)).into())?;
        socket.listen(128)?;
        Ok(socket.into())
    }
    #[cfg(not(windows))]
    {
        TcpListener::bind(("127.0.0.1", port))
    }
}

fn accept_loop(listener: TcpListener, shared: Arc<Shared>, stop: Arc<AtomicBool>) {
    while !stop.load(Ordering::SeqCst) {
        match listener.accept() {
            Ok((stream, _)) => {
                let shared = shared.clone();
                if shared.open.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
                    shared.open.fetch_sub(1, Ordering::SeqCst);
                    let mut stream = stream;
                    let _ = respond_refusal(&mut stream, Refusal::Busy, Lang::En);
                    continue;
                }
                let id = shared.next_conn.fetch_add(1, Ordering::SeqCst);
                if let Ok(clone) = stream.try_clone() {
                    shared.conns.lock().insert(id, clone);
                    // switched off between accept and now: this one is cut too
                    if stop.load(Ordering::SeqCst) {
                        let _ = stream.shutdown(Shutdown::Both);
                    }
                }
                let spawned = std::thread::Builder::new().name("watch-page-conn".into()).spawn({
                    let shared = shared.clone();
                    move || {
                        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| handle(stream, &shared)));
                        shared.conns.lock().remove(&id);
                        shared.open.fetch_sub(1, Ordering::SeqCst);
                    }
                });
                if spawned.is_err() {
                    shared.conns.lock().remove(&id);
                    shared.open.fetch_sub(1, Ordering::SeqCst);
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(25)),
            Err(_) => std::thread::sleep(Duration::from_millis(100)),
        }
    }
}

/// The fixed list: regular files with a safe name and a known type, from ONE listing at start.
fn list_assets(dist: Option<&std::path::Path>) -> HashMap<String, (PathBuf, &'static str)> {
    let mut out = HashMap::new();
    let Some(dir) = dist else { return out };
    let Ok(entries) = std::fs::read_dir(dir) else { return out };
    for entry in entries.flatten() {
        let Ok(name) = entry.file_name().into_string() else { continue };
        let Ok(meta) = entry.metadata() else { continue };
        let ok_name = !name.is_empty() && !name.contains("..") && name.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'));
        let mime = match name.rsplit_once('.').map(|(_, e)| e) {
            Some("js") => "text/javascript; charset=utf-8",
            Some("css") => "text/css; charset=utf-8",
            Some("woff2") => "font/woff2",
            Some("svg") => "image/svg+xml",
            Some("png") => "image/png",
            _ => continue,
        };
        if meta.is_file() && ok_name {
            out.insert(name, (entry.path(), mime));
        }
    }
    out
}

fn status_text(code: u16) -> &'static str {
    match code {
    200 => "OK",
    400 => "Bad Request",
    403 => "Forbidden",
    404 => "Not Found",
    405 => "Method Not Allowed",
    503 => "Service Unavailable",
    _ => "Internal Server Error",
    }
}

fn write_reply(stream: &mut TcpStream, status: u16, content_type: &str, body: &[u8]) -> std::io::Result<()> {
    let head = format!(
        "HTTP/1.1 {status} {}\r\ncontent-type: {content_type}\r\ncontent-length: {}\r\ncache-control: no-store\r\nreferrer-policy: no-referrer\r\nx-content-type-options: nosniff\r\ncontent-security-policy: {CSP}\r\ncross-origin-resource-policy: same-origin\r\nconnection: close\r\n\r\n",
        status_text(status),
        body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(body)?;
    stream.flush()?;
    let _ = stream.shutdown(Shutdown::Write);
    Ok(())
}

/// After a reply, let a client that is still sending finish for a moment: closing with unread bytes resets the connection
/// and the client may lose the reply. Only on a connection thread, never in the accept loop.
fn drain(stream: &mut TcpStream) {
    let _ = stream.set_read_timeout(Some(DRAIN_FOR));
    let mut sink = [0u8; 4096];
    let mut left = 64 * 1024usize;
    while left > 0 {
        match stream.read(&mut sink) {
            Ok(n) if n > 0 => left = left.saturating_sub(n),
            _ => break,
        }
    }
    let _ = stream.shutdown(Shutdown::Both);
}

fn respond_refusal(stream: &mut TcpStream, why: Refusal, lang: Lang) -> std::io::Result<()> {
    write_reply(stream, why.status(), "text/plain; charset=utf-8", why.body(lang).as_bytes())
}

/// The static shell: no inline script or style (the CSP allows neither), the same for everyone but for its words.
pub fn page_html(lang: Lang) -> String {
    format!(
        "<!doctype html>\n<html lang=\"{}\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<meta name=\"color-scheme\" content=\"light dark\">\n<title>{}</title>\n<link rel=\"stylesheet\" href=\"/watch/_/app.css\">\n</head>\n<body>\n<div id=\"root\"></div>\n<noscript>{}</noscript>\n<script type=\"module\" src=\"/watch/_/app.js\"></script>\n</body>\n</html>\n",
        lang.pick("en", "zh-TW"),
        lang.pick("Watching a helper", "正在觀看助手"),
        lang.pick("This page needs JavaScript to show the helper.", "這個頁面需要 JavaScript 才能顯示助手。")
    )
}

/// The request head: line and header lines, each checked. `None`: malformed, too slow or too big. ONE deadline for the whole
/// head: a client that sends a byte at a time is cut at `HEAD_DEADLINE` however the bytes are spaced.
fn read_head(stream: &mut TcpStream) -> Option<Vec<u8>> {
    let deadline = Instant::now() + HEAD_DEADLINE;
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    loop {
        let left = deadline.checked_duration_since(Instant::now()).filter(|d| !d.is_zero())?;
        stream.set_read_timeout(Some(left)).ok()?;
        let n = stream.read(&mut chunk).ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(end) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            buf.truncate(end);
            return Some(buf);
        }
        if buf.len() > MAX_HEAD {
            return None;
        }
    }
}

struct Parsed {
    method: String,
    target: String,
    headers: Vec<(String, String)>,
}

fn parse_head(head: &[u8]) -> Option<Parsed> {
    let text = std::str::from_utf8(head).ok()?;
    let mut lines = text.split("\r\n");
    let mut first = lines.next()?.split(' ');
    let (method, target, version) = (first.next()?, first.next()?, first.next()?);
    if first.next().is_some() || method.is_empty() || !target.is_ascii() || !matches!(version, "HTTP/1.1" | "HTTP/1.0") {
        return None;
    }
    let mut headers = Vec::new();
    for line in lines {
        let (name, value) = line.split_once(':')?;
        // a folded line, a space in the name or a stray control byte is not a header
        if name.is_empty() || !name.bytes().all(|c| c.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&c)) || value.bytes().any(|c| c < b' ' && c != b'\t' || c == 0x7f) {
            return None;
        }
        headers.push((name.to_string(), value.trim_matches(|c| c == ' ' || c == '\t').to_string()));
    }
    Some(Parsed { method: method.to_string(), target: target.to_string(), headers })
}

fn handle(mut stream: TcpStream, shared: &Shared) {
    serve_one(&mut stream, shared);
    drain(&mut stream);
}

fn serve_one(stream: &mut TcpStream, shared: &Shared) {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_write_timeout(Some(WRITE_TIMEOUT));
    let (Ok(local), Ok(remote)) = (stream.local_addr(), stream.peer_addr()) else { return };
    // Who is on the other end is decided first, before a byte of the request is read (the pid is least likely to have been
    // reused now). The request is not read yet, so its language is not known: this refusal is in English.
    match shared.owner.verdict(&Peer { local, remote }) {
        Verdict::Same => {}
        Verdict::Other => {
            let _ = respond_refusal(stream, Refusal::OtherUser, Lang::En);
            return;
        }
        Verdict::Unknown => {
            let _ = respond_refusal(stream, Refusal::CannotIdentify, Lang::En);
            return;
        }
    }
    let Some(head) = read_head(stream) else {
        let _ = respond_refusal(stream, Refusal::BadRequest, Lang::En);
        return;
    };
    let Some(parsed) = parse_head(&head) else {
        let _ = respond_refusal(stream, Refusal::BadRequest, Lang::En);
        return;
    };
    let req = Request { method: &parsed.method, target: &parsed.target, headers: &parsed.headers };
    let lang = Lang::from_accept_language(req.header("accept-language"));
    let _ = match decide(&req, shared) {
        Ok((status, content_type, body)) => write_reply(stream, status, content_type, &body),
        Err(why) => respond_refusal(stream, why, lang),
    };
}

/// Every rule, in order: the lookup-free ones, then the route. (The same-user check already ran at accept.)
fn decide(req: &Request, shared: &Shared) -> Result<(u16, &'static str, Vec<u8>), Refusal> {
    guard::precheck(req, shared.port)?;
    let lang = Lang::from_accept_language(req.header("accept-language"));
    match guard::route(req.target, &|id| shared.source.known_pane(id), &|name| shared.assets.contains_key(name))? {
        Route::Page(_) => Ok((200, "text/html; charset=utf-8", page_html(lang).into_bytes())),
        Route::Feed { pane, since } => {
            let body = serde_json::to_vec(&shared.source.feed(&pane, since, lang)).map_err(|_| Refusal::Error)?;
            Ok((200, "application/json; charset=utf-8", body))
        }
        Route::Asset(name) => {
            let (path, mime) = shared.assets.get(&name).ok_or(Refusal::NotFound)?;
            let body = std::fs::read(path).map_err(|_| Refusal::NotFound)?;
            Ok((200, mime, body))
        }
    }
}
