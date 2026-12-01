//! The team relay behind "My domain" (`team/own_relay.rs`), reached through this server.
//!
//! Anyone on the internet can send anything here, so everything is an allow-list: the routes teammates
//! need (by exact path), the Host (the verified domain, only while the relay runs), the body size
//! (checked before the body is read) and the headers passed on. The one page on it is the static invite
//! page `/join` (the invite stays after `#`, in the visitor's browser).
//!
//! Registering a team, changing its access
//! list and Live Rooms are not on it. Nothing on this branch goes to the bridge, and no bridge marker or
//! phone credential is passed on. The tunnel listener never serves it.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::sync::atomic::AtomicUsize;
use std::time::{Duration, Instant};

use pm_relay_protocol::{MAX_ENVELOPE_BYTES, MAX_JOIN_BYTES, MAX_STATE_BYTES, SLOTS};

use super::*;

/// Connections forwarded at once, apart from the phone slots: teammates' long polls and live
/// connections stay open, and must never use up the room a phone needs.
const MAX_RELAY_CONNECTIONS: usize = 128;
static RELAY_CONNECTIONS: AtomicUsize = AtomicUsize::new(0);
/// The relay answers within its longest poll (25 s).
const REPLY_TIMEOUT: Duration = Duration::from_secs(60);

/// What the relay reads. Everything else (Authorization, Cookie, the bridge markers) is dropped.
const FORWARDED: [&str; 4] = ["x-pm-auth", "x-pm-relay", "content-type", "x-forwarded-for"];

pub(super) struct Request<'a> {
    pub method: &'a str,
    pub path: &'a str,
    pub query: &'a str,
    pub headers_raw: &'a str,
    /// What arrived after the head.
    pub leftover: &'a [u8],
    pub started: Instant,
    /// It came through the tunnel listener.
    pub remote: bool,
}

/// Paths that belong to a relay (served or not): none of them falls through to the page or the bridge.
pub(super) fn is_path(path: &str) -> bool {
    path == "/v1" || path.starts_with("/v1/") || path == "/r" || path.starts_with("/r/") || path == "/join" || path.starts_with("/join/")
}

/// The largest body a request on the allow-list may carry; `None` for everything not on it. The path is
/// matched as sent (no decoding or tidying), because it is forwarded as sent.
fn body_cap(method: &str, path: &str) -> Option<usize> {
    if (method, path) == ("GET", "/join") {
        return Some(0);
    }
    let parts: Vec<&str> = path.strip_prefix("/v1/")?.split('/').collect();
    let id = |s: &str| !s.is_empty() && s.len() <= 128 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    match (method, parts.as_slice()) {
        ("GET", ["health"]) => Some(0),
        ("GET", ["teams", team, "envelopes" | "ws" | "joins"]) if id(team) => Some(0),
        ("POST", ["teams", team, "envelopes"]) if id(team) => Some(MAX_ENVELOPE_BYTES),
        ("POST", ["teams", team, "joins"]) if id(team) => Some(MAX_JOIN_BYTES),
        ("GET", ["teams", team, "state", slot]) if id(team) && SLOTS.contains(slot) => Some(0),
        ("PUT", ["teams", team, "state", slot]) if id(team) && SLOTS.contains(slot) => Some(MAX_STATE_BYTES),
        _ => None,
    }
}

/// The body's length, or the status that refuses it. Chunked, repeated or unreadable lengths are
/// refused: this server and the relay must never disagree about where a request ends.
fn declared_length(method: &str, headers_raw: &str, cap: usize) -> Result<usize, u16> {
    let mut length = None;
    for line in headers_raw.lines().skip(1) {
        let Some((name, value)) = line.split_once(':') else { continue };
        let name = name.trim();
        if name.eq_ignore_ascii_case("transfer-encoding") {
            return Err(411);
        }
        if name.eq_ignore_ascii_case("content-length") {
            let value = value.trim();
            if length.is_some() || value.is_empty() || !value.bytes().all(|b| b.is_ascii_digit()) {
                return Err(400);
            }
            // Too big for a number is too big.
            length = Some(value.parse::<usize>().map_err(|_| 413_u16)?);
        }
    }
    match length {
        Some(n) if n > cap => Err(413),
        Some(n) => Ok(n),
        None if method == "GET" => Ok(0),
        None => Err(411),
    }
}

/// The `Host` header, when there is exactly one.
fn only_host(headers_raw: &str) -> Option<&str> {
    let mut hosts = headers_raw.lines().skip(1).filter_map(|line| line.split_once(':')).filter(|(name, _)| name.trim().eq_ignore_ascii_case("host"));
    match (hosts.next(), hosts.next()) {
        (Some((_, host)), None) => Some(host),
        _ => None,
    }
}

/// The request line and the headers passed on (without the length and connection lines).
fn upstream_head(request: &Request<'_>, upstream: SocketAddr, names: &[&str]) -> String {
    let mark = if request.query.is_empty() { "" } else { "?" };
    let mut head = format!("{} {}{mark}{} HTTP/1.1\r\nHost: {upstream}\r\n", request.method, request.path, request.query);
    for line in request.headers_raw.lines().skip(1) {
        let Some((name, value)) = line.split_once(':') else { continue };
        if names.iter().any(|allowed| name.eq_ignore_ascii_case(allowed)) && !value.contains('\r') {
            head.push_str(line);
            head.push_str("\r\n");
        }
    }
    head
}

/// `phone_slots` are given back once the request has a relay slot; a refused one keeps them.
pub(super) fn serve(
    stream: &mut TcpStream,
    request: Request<'_>,
    phone_slots: (ConnectionSlot, Option<ConnectionSlot>),
) -> Result<(), String> {
    let upstream = only_host(request.headers_raw).filter(|_| !request.remote).and_then(crate::team::own_relay::upstream_for);
    let plain_query = request.query.bytes().all(|b| b.is_ascii_alphanumeric() || b"=&_-".contains(&b));
    // The invite page takes no query: nothing about an invite belongs where servers log it.
    let cap = body_cap(request.method, request.path).filter(|_| plain_query && (request.path != "/join" || request.query.is_empty()));
    let (Some(upstream), Some(cap)) = (upstream, cap) else {
        return refuse_unread(stream, 404, "Not Found");
    };
    let length = match declared_length(request.method, request.headers_raw, cap) {
        Ok(length) => length,
        Err(413) => return refuse_unread(stream, 413, "Payload Too Large"),
        Err(status) => return refuse_unread(stream, status, "Send one plain Content-Length"),
    };
    let Some(_slot) = ConnectionSlot::take_from(&RELAY_CONNECTIONS, MAX_RELAY_CONNECTIONS) else {
        return refuse_unread(stream, 503, "Too many connections");
    };
    drop(phone_slots);

    if request.path.ends_with("/ws") && is_websocket_upgrade(request.headers_raw) {
        return upgrade(stream, &request, upstream);
    }
    let mut body = request.leftover[..request.leftover.len().min(length)].to_vec();
    let mut chunk = [0_u8; 4096];
    while body.len() < length {
        let n = read_within(stream, &mut chunk, request.started, READ_DEADLINE, "request body")?;
        if n == 0 {
            return Ok(());
        }
        body.extend_from_slice(&chunk[..n.min(length - body.len())]);
    }
    let Some(connection) = connect(stream, upstream)? else { return Ok(()) };
    let head = upstream_head(&request, upstream, &FORWARDED);
    pipe_response(stream, connection, head, &body)
}

fn connect(stream: &mut TcpStream, upstream: SocketAddr) -> Result<Option<TcpStream>, String> {
    match TcpStream::connect(upstream) {
        Ok(connection) => {
            let _ = connection.set_read_timeout(Some(REPLY_TIMEOUT));
            Ok(Some(connection))
        }
        Err(err) => {
            tracing::debug!(%err, "team relay unreachable");
            write_text(stream, 502, "The team relay is not running.")?;
            Ok(None)
        }
    }
}

/// Bytes flow both ways only after the relay switched to a WebSocket. Anything else would leave an open
/// HTTP connection to the relay, on which a visitor could send requests this server never checked.
fn upgrade(stream: &mut TcpStream, request: &Request<'_>, upstream: SocketAddr) -> Result<(), String> {
    let Some(mut connection) = connect(stream, upstream)? else { return Ok(()) };
    let names = [&FORWARDED[..], &["sec-websocket-key", "sec-websocket-version"]].concat();
    let mut head = upstream_head(request, upstream, &names);
    head.push_str("Connection: Upgrade\r\nUpgrade: websocket\r\n\r\n");
    connection.write_all(head.as_bytes()).map_err(|err| format!("write relay upgrade: {err}"))?;
    let mut reply = Vec::new();
    let mut chunk = [0_u8; 4096];
    while find_header_end(&reply).is_none() {
        let n = connection.read(&mut chunk).map_err(|err| format!("read relay upgrade: {err}"))?;
        if n == 0 || reply.len() > MAX_HEAD_BYTES {
            return write_text(stream, 502, "The team relay did not answer.");
        }
        reply.extend_from_slice(&chunk[..n]);
    }
    if !reply.starts_with(b"HTTP/1.1 101 ") {
        let status = std::str::from_utf8(reply.get(9..12).unwrap_or_default()).ok().and_then(|s| s.parse().ok()).unwrap_or(502);
        return write_text(stream, status, "The team relay refused the live connection.");
    }
    stream.write_all(&reply).map_err(|err| format!("write relay upgrade reply: {err}"))?;
    if !request.leftover.is_empty() {
        connection.write_all(request.leftover).map_err(|err| format!("write relay upgrade body: {err}"))?;
    }
    // A live connection is quiet for a long time.
    let _ = connection.set_read_timeout(None);
    let _ = stream.set_read_timeout(None);
    pipe_both(stream, connection)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::team::own_relay;
    use std::path::PathBuf;
    use std::sync::atomic::Ordering;

    const DOMAIN: &str = "pm.example.com";

    /// The own relay running for `DOMAIN`, a phone server in front of it, and a bridge that must hear nothing.
    struct Rig {
        pwa: SocketAddr,
        dir: PathBuf,
        bridge: std::net::TcpListener,
        _turn: parking_lot::MutexGuard<'static, ()>,
    }

    impl Drop for Rig {
        fn drop(&mut self) {
            own_relay::disable();
            *own_relay::TEST_DOMAIN.lock() = None;
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn rig(tag: &str) -> Rig {
        let turn = own_relay::TEST_TURN.lock();
        let dir = std::env::temp_dir().join(format!("pm-team-relay-{tag}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("index.html"), "<html>phone</html>").unwrap();
        let bridge = std::net::TcpListener::bind((HOST, 0)).unwrap();
        bridge.set_nonblocking(true).unwrap();
        std::fs::write(dir.join("bridge.port"), bridge.local_addr().unwrap().to_string()).unwrap();
        *own_relay::TEST_DOMAIN.lock() = Some(format!("https://{DOMAIN}"));
        own_relay::enable(&dir).unwrap();
        // An earlier test's forwarding threads give their slots back a moment after it ends.
        let until = Instant::now() + Duration::from_secs(10);
        while RELAY_CONNECTIONS.load(Ordering::SeqCst) != 0 && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(20));
        }
        let pwa = spawn_test_server(dir.clone(), dir.join("bridge.port"));
        Rig { pwa, dir, bridge, _turn: turn }
    }

    fn send(addr: SocketAddr, raw: &str) -> String {
        let mut client = TcpStream::connect(addr).unwrap();
        client.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        client.write_all(raw.as_bytes()).unwrap();
        let mut out = Vec::new();
        let _ = client.read_to_end(&mut out);
        String::from_utf8_lossy(&out).into_owned()
    }

    fn req(method: &str, target: &str, host: &str, extra: &str) -> String {
        format!("{method} {target} HTTP/1.1\r\nHost: {host}\r\n{extra}\r\n")
    }

    #[test]
    fn the_domain_reaches_health_and_team_routes_and_nothing_else() {
        let rig = rig("routes");
        for host in [DOMAIN, "PM.Example.Com:443"] {
            let health = send(rig.pwa, &req("GET", "/v1/health", host, ""));
            assert!(health.starts_with("HTTP/1.1 200") && health.contains("pm-relay/1"), "{health}");
        }
        // The relay itself answers an unsigned read: the request got through.
        let unsigned = send(rig.pwa, &req("GET", "/v1/teams/abc/envelopes?after=0&wait=0", DOMAIN, ""));
        assert!(unsigned.starts_with("HTTP/1.1 401"), "{unsigned}");
        for (method, target) in [
            ("POST", "/v1/teams"),
            ("GET", "/v1/teams"),
            ("PUT", "/v1/teams/abc/acl"),
            ("POST", "/v1/rooms"),
            ("GET", "/v1/rooms/abc"),
            ("GET", "/r/abc"),
            ("GET", "/v1"),
            ("DELETE", "/v1/teams/abc/envelopes"),
            ("PUT", "/v1/teams/abc/state/other"),
            ("GET", "/v1/teams/../health"),
            ("GET", "/v1/teams/abc/../../rooms"),
            ("GET", "/v1/teams/abc%2facl/envelopes"),
            ("GET", "/v1/teams/%2e%2e/envelopes"),
            ("GET", "/v1//health"),
            ("GET", "/v1/health/"),
            ("GET", "/v1/teams//envelopes"),
            ("GET", "/v1/health?x=%2f"),
        ] {
            let reply = send(rig.pwa, &req(method, target, DOMAIN, "Content-Length: 0\r\n"));
            assert!(reply.starts_with("HTTP/1.1 404"), "{method} {target}: {reply}");
        }
        // Other spellings of the target are not relay requests at all.
        for target in ["//v1/health", "http://pm.example.com/v1/health", "/V1/health"] {
            let reply = send(rig.pwa, &req("GET", target, DOMAIN, ""));
            assert!(!reply.contains("pm-relay/1"), "{target}: {reply}");
        }
        assert!(rig.bridge.accept().is_err(), "nothing on this branch reaches the bridge");
        // The relay itself has no Live Room routes either (this is how the app reaches it).
        let relay: SocketAddr = own_relay::dial_for(&format!("https://{DOMAIN}")).trim_start_matches("http://").parse().unwrap();
        for (target, status) in [("/v1/health", "200"), ("/v1/rooms", "404"), ("/r/abc", "404")] {
            let reply = send(relay, &req("GET", target, "x", "Connection: close\r\n"));
            assert!(reply.starts_with(&format!("HTTP/1.1 {status}")), "{target}: {reply}");
        }
    }

    #[test]
    fn the_domain_serves_the_static_invite_page_with_its_policy() {
        use base64::Engine as _;
        use sha2::Digest as _;
        let rig = rig("join");
        let page = send(rig.pwa, &req("GET", "/join", DOMAIN, ""));
        assert!(page.starts_with("HTTP/1.1 200"), "{page}");
        let (head, body) = page.split_once("\r\n\r\n").unwrap();
        let head_lower = head.to_ascii_lowercase();
        assert!(head_lower.contains("cache-control: no-store") && head_lower.contains("referrer-policy: no-referrer"), "{head}");
        // Exactly one policy reaches the browser, and it allows the page's own script and style.
        assert_eq!(head_lower.matches("content-security-policy:").count(), 1, "{head}");
        let body = body.replace("\r\n", "\n");
        for tag in ["style", "script"] {
            let inline = body.split(&format!("<{tag}>")).nth(1).unwrap().split(&format!("</{tag}>")).next().unwrap();
            let hash = base64::engine::general_purpose::STANDARD.encode(sha2::Sha256::digest(inline.as_bytes()));
            assert!(head.contains(&format!("{tag}-src 'sha256-{hash}'")), "{tag}: {hash}");
        }
        for (method, target, host) in [("GET", "/join?a=1", DOMAIN), ("GET", "/join/", DOMAIN), ("GET", "/join/x", DOMAIN), ("POST", "/join", DOMAIN), ("GET", "/join", "other.example.com")] {
            let reply = send(rig.pwa, &req(method, target, host, "Content-Length: 0\r\n"));
            assert!(reply.starts_with("HTTP/1.1 404"), "{method} {target} {host}: {reply}");
        }
        assert!(rig.bridge.accept().is_err(), "the page never reaches the bridge");
    }

    #[test]
    fn a_wrong_host_the_flag_off_and_the_tunnel_listener_get_404() {
        let rig = rig("gate");
        let health = |host: &str| send(rig.pwa, &req("GET", "/v1/health", host, ""));
        for host in ["localhost", "127.0.0.1", "other.example.com", "pm.example.com:8443", "pm.example.com.evil.test"] {
            assert!(health(host).starts_with("HTTP/1.1 404"), "{host}");
        }
        let two = send(rig.pwa, &req("GET", "/v1/health", DOMAIN, "Host: pm.example.com\r\n"));
        assert!(two.starts_with("HTTP/1.1 404"), "{two}");
        let tunnel = tunnel_listener::test_support::start(rig.dir.clone(), rig.dir.join("bridge.port"), DOMAIN);
        let header = tunnel_listener::test_support::v2_header([203, 0, 113, 9], DOMAIN);
        let through = tunnel_listener::test_support::exchange(tunnel.port(), &header, &req("GET", "/v1/health", DOMAIN, ""));
        assert!(through.starts_with("HTTP/1.1 404"), "{through}");
        *own_relay::TEST_DOMAIN.lock() = None;
        assert!(health(DOMAIN).starts_with("HTTP/1.1 404"), "the domain is no longer verified");
        *own_relay::TEST_DOMAIN.lock() = Some(format!("https://{DOMAIN}"));
        own_relay::disable();
        assert!(health(DOMAIN).starts_with("HTTP/1.1 404"), "off");
    }

    #[test]
    fn bodies_over_the_cap_or_without_a_plain_length_are_refused_unread() {
        let rig = rig("caps");
        for (method, target, cap) in [
            ("POST", "/v1/teams/abc/envelopes", MAX_ENVELOPE_BYTES),
            ("POST", "/v1/teams/abc/joins", MAX_JOIN_BYTES),
            ("PUT", "/v1/teams/abc/state/roster", MAX_STATE_BYTES),
            ("GET", "/v1/health", 0),
        ] {
            let over = send(rig.pwa, &req(method, target, DOMAIN, &format!("Content-Length: {}\r\n", cap + 1)));
            assert!(over.starts_with("HTTP/1.1 413"), "{target}: {over}");
        }
        for (extra, status) in [
            ("", "411"),
            ("Transfer-Encoding: chunked\r\n", "411"),
            ("Content-Length: 2\r\nTransfer-Encoding: chunked\r\n", "411"),
            ("Content-Length: 2\r\nContent-Length: 2\r\n", "400"),
            ("Content-Length: +2\r\n", "400"),
            ("Content-Length: 999999999999999999999999\r\n", "413"),
        ] {
            let reply = send(rig.pwa, &req("POST", "/v1/teams/abc/envelopes", DOMAIN, extra));
            assert!(reply.starts_with(&format!("HTTP/1.1 {status}")), "{extra:?}: {reply}");
        }
    }

    #[test]
    fn a_refused_upgrade_leaves_no_open_line_to_the_relay() {
        let rig = rig("upgrade");
        let upgrade = req("GET", "/v1/teams/abc/ws", DOMAIN, "Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n");
        let smuggled = "POST /v1/teams HTTP/1.1\r\nHost: x\r\nContent-Length: 2\r\n\r\n{}";
        let reply = send(rig.pwa, &format!("{upgrade}{smuggled}"));
        assert!(reply.starts_with("HTTP/1.1 401"), "{reply}");
        assert_eq!(reply.matches("HTTP/1.1").count(), 1, "{reply}");
    }

    #[test]
    fn only_what_the_relay_needs_is_passed_on() {
        let raw = "GET /v1/health HTTP/1.1\r\nHost: a\r\nAuthorization: Bearer t\r\nCookie: c\r\nX-Potato-Workspace-Proxied: 1\r\n x-pm-auth: folded\r\nx-pm-auth: sig\r\nX-Forwarded-For: 203.0.113.9";
        let request = Request { method: "GET", path: "/v1/health", query: "", headers_raw: raw, leftover: b"", started: Instant::now(), remote: false };
        let head = upstream_head(&request, "127.0.0.1:9".parse().unwrap(), &FORWARDED);
        assert_eq!(head, "GET /v1/health HTTP/1.1\r\nHost: 127.0.0.1:9\r\nx-pm-auth: sig\r\nX-Forwarded-For: 203.0.113.9\r\n");
    }

    #[test]
    fn relay_connections_are_counted_apart_from_phone_connections() {
        let rig = rig("slots");
        // With every relay slot taken the relay says so, and the phone page is still served.
        let held: Vec<_> = std::iter::from_fn(|| ConnectionSlot::take_from(&RELAY_CONNECTIONS, MAX_RELAY_CONNECTIONS)).collect();
        assert_eq!(held.len(), MAX_RELAY_CONNECTIONS);
        assert!(send(rig.pwa, &req("GET", "/v1/health", DOMAIN, "")).starts_with("HTTP/1.1 503"));
        assert!(send(rig.pwa, &req("GET", "/", DOMAIN, "")).starts_with("HTTP/1.1 200"));
        drop(held);
        // A request still being served holds a relay slot and no phone slot.
        static PHONES: AtomicUsize = AtomicUsize::new(0);
        let listener = std::net::TcpListener::bind((HOST, 0)).unwrap();
        let client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (mut server, _) = listener.accept().unwrap();
        let slot = ConnectionSlot::take_from(&PHONES, 1).unwrap();
        let waiting = std::thread::spawn(move || {
            let raw = "POST /v1/teams/abc/envelopes HTTP/1.1\r\nHost: pm.example.com\r\nContent-Length: 5";
            let request = Request { method: "POST", path: "/v1/teams/abc/envelopes", query: "", headers_raw: raw, leftover: b"", started: Instant::now(), remote: false };
            let _ = serve(&mut server, request, (slot, None));
        });
        let until = Instant::now() + Duration::from_secs(5);
        while PHONES.load(Ordering::SeqCst) != 0 && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(PHONES.load(Ordering::SeqCst), 0, "the phone slot is given back");
        assert_eq!(RELAY_CONNECTIONS.load(Ordering::SeqCst), 1);
        drop(client);
        waiting.join().unwrap();
        assert_eq!(RELAY_CONNECTIONS.load(Ordering::SeqCst), 0);
        drop(rig);
    }
}
