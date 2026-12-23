//! The watch listener's request rules, as pure functions over the raw request line and header lines (no socket, no
//! decoding), so every refusal is a table test. Order: `precheck` (method, duplicate headers, forwarder headers, Host, Origin,
//! Sec-Fetch-Site), then the same-user check (the server), then `route` (path, query, asset and pane names).

use pm_core::session_chat::watch_feed::Lang;

/// Why a request was refused. `status` and the two-language body come from here; nothing else is ever sent.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    BadRequest,
    ReadOnly,
    DuplicateHeader,
    BadHost,
    BadOrigin,
    CrossSite,
    Forwarded,
    NotFound,
    NoQuery,
    BadQuery,
    OtherUser,
    CannotIdentify,
    Busy,
    Error,
}

pub const NOT_AVAILABLE_EN: &str = "This helper isn't available. It may have been closed, or watch links are turned off in Potato Workspace.";
pub const NOT_AVAILABLE_ZH: &str = "這個助手目前無法觀看。它可能已關閉，或 Potato Workspace 已關閉觀看連結。";

impl Refusal {
    pub fn status(self) -> u16 {
        match self {
            Refusal::BadRequest | Refusal::DuplicateHeader | Refusal::NoQuery | Refusal::BadQuery => 400,
            Refusal::BadHost | Refusal::BadOrigin | Refusal::CrossSite | Refusal::Forwarded | Refusal::OtherUser | Refusal::CannotIdentify => 403,
            Refusal::NotFound => 404,
            Refusal::ReadOnly => 405,
            Refusal::Busy => 503,
            Refusal::Error => 500,
        }
    }

    /// A plain sentence for the person, in their browser's language.
    pub fn body(self, lang: Lang) -> &'static str {
        match self {
            Refusal::BadRequest => lang.pick("bad request", "要求格式不正確"),
            Refusal::ReadOnly => lang.pick("read-only", "這個頁面只能觀看，不能操作"),
            Refusal::DuplicateHeader => lang.pick("duplicate header", "要求標頭重複"),
            Refusal::BadHost => lang.pick("bad host", "網址的主機名稱不正確，只接受本機位址"),
            Refusal::BadOrigin => lang.pick("bad origin", "要求來自其他網站，已拒絕"),
            Refusal::CrossSite => lang.pick(
                "This page can only be opened in a browser window on this computer, not inside another page.",
                "這個頁面只能在這台電腦的瀏覽器視窗中開啟，不能在其他頁面裡開啟。",
            ),
            Refusal::Forwarded => lang.pick("forwarded request", "要求經由代理或通道轉送，已拒絕"),
            // One answer for an unknown, a closed and a not-watchable helper, so the reply says nothing about which it was.
            Refusal::NotFound => lang.pick(NOT_AVAILABLE_EN, NOT_AVAILABLE_ZH),
            Refusal::NoQuery => lang.pick("no query here", "這個網址不接受額外參數"),
            Refusal::BadQuery => lang.pick("bad query", "網址參數不正確"),
            Refusal::OtherUser => lang.pick("other user", "只有以相同 Windows 帳號執行的程式才能觀看"),
            Refusal::CannotIdentify => lang.pick("cannot identify program", "無法確認是哪個程式在連線，為了安全已拒絕"),
            Refusal::Busy => lang.pick("busy", "目前連線太多，請稍後再試"),
            Refusal::Error => lang.pick("error", "發生錯誤"),
        }
    }
}

/// What a request asks for, once every rule passed.
#[derive(Debug, PartialEq, Eq)]
pub enum Route {
    Page(String),
    Feed { pane: String, since: Option<u64> },
    Asset(String),
}

/// The request as it came off the wire: header names as sent, values trimmed, in order.
pub struct Request<'a> {
    pub method: &'a str,
    pub target: &'a str,
    pub headers: &'a [(String, String)],
}

impl Request<'_> {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }
}

/// Exactly `127.0.0.1:PORT` or `localhost:PORT`: no userinfo, no second colon, no leading-zero port, the listener's own port.
fn authority_ok(s: &str, port: u16) -> bool {
    let Some((host, p)) = s.split_once(':') else { return false };
    (host == "127.0.0.1" || host == "localhost") && !p.is_empty() && p.len() <= 5 && p.bytes().all(|b| b.is_ascii_digit()) && p == port.to_string()
}

/// Rules that need no lookup. `Err` is the first refusal.
pub fn precheck(req: &Request, port: u16) -> Result<(), Refusal> {
    if req.method != "GET" {
        return Err(Refusal::ReadOnly);
    }
    // A repeated Host, Origin or Sec-Fetch-Site could be read two ways by two parties: refuse, count on the raw list.
    for name in ["host", "origin", "sec-fetch-site"] {
        if req.headers.iter().filter(|(k, _)| k.eq_ignore_ascii_case(name)).count() > 1 {
            return Err(Refusal::DuplicateHeader);
        }
    }
    // Same rule as the bridge: loopback is trusted only when no forwarder (a proxy, a tunnel, a CDN) put its mark on the request.
    let head: String = req.headers.iter().map(|(k, v)| format!("{k}: {v}
")).collect();
    if crate::mobile_pairing::has_remote_indicators(&head) {
        return Err(Refusal::Forwarded);
    }
    if !req.header("host").is_some_and(|h| authority_ok(h, port)) {
        return Err(Refusal::BadHost);
    }
    if let Some(origin) = req.header("origin") {
        if !origin.strip_prefix("http://").is_some_and(|a| authority_ok(a, port)) {
            return Err(Refusal::BadOrigin);
        }
    }
    if let Some(site) = req.header("sec-fetch-site") {
        if site != "none" && site != "same-origin" {
            return Err(Refusal::CrossSite);
        }
    }
    Ok(())
}

pub fn pane_name_ok(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty() && b.len() <= 40 && (b[0].is_ascii_lowercase() || b[0].is_ascii_digit()) && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

fn asset_name_ok(s: &str) -> bool {
    !s.is_empty() && !s.contains("..") && s.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'))
}

/// The route for the raw target. No percent-decoding anywhere: anything odd is a 404 before routing.
/// `known_pane`: the pane is a helper this app run started through the connector. `known_asset`: a name in the startup list.
pub fn route(target: &str, known_pane: &dyn Fn(&str) -> bool, known_asset: &dyn Fn(&str) -> bool) -> Result<Route, Refusal> {
    let mut parts = target.split('?');
    let path = parts.next().unwrap_or("");
    let query = parts.next();
    if parts.next().is_some() {
        return Err(Refusal::NotFound);
    }
    if path.bytes().any(|b| b == b'%' || b == b'\\' || b == b'#' || b <= b' ' || b >= 0x7f) || path.contains("..") || path.contains("//") {
        return Err(Refusal::NotFound);
    }
    let Some(rest) = path.strip_prefix("/watch/") else { return Err(Refusal::NotFound) };
    let segs: Vec<&str> = rest.split('/').collect();
    match segs.as_slice() {
        ["_", file] => {
            if !asset_name_ok(file) || !known_asset(file) {
                return Err(Refusal::NotFound);
            }
            if query.is_some() {
                return Err(Refusal::NoQuery);
            }
            Ok(Route::Asset((*file).to_string()))
        }
        [name] | [name, "feed"] => {
            if !pane_name_ok(name) || !known_pane(name) {
                return Err(Refusal::NotFound);
            }
            if segs.len() == 1 {
                // Nothing secret or settable rides in the page address.
                return if query.is_some() { Err(Refusal::NoQuery) } else { Ok(Route::Page((*name).to_string())) };
            }
            let since = match query {
                None => None,
                Some(q) => {
                    let n = q.strip_prefix("since=").filter(|n| (1..=15).contains(&n.len()) && n.bytes().all(|b| b.is_ascii_digit())).ok_or(Refusal::BadQuery)?;
                    Some(n.parse::<u64>().map_err(|_| Refusal::BadQuery)?)
                }
            };
            Ok(Route::Feed { pane: (*name).to_string(), since })
        }
        _ => Err(Refusal::NotFound),
    }
}
