//! The chat of a pane as the read-only watch page reads it (`GET /watch/<pane>/feed?since=<rev>`, `src/watch_page`).
//!
//! The same reader and the same reply shape as the phone (`phone.rs`), with these differences:
//! - every item is rebuilt from a per-kind field list (attachments, the sending device and unknown kinds never leave),
//! - a tool call keeps its `input` (the page draws diffs), masked and bounded near 8000 characters,
//! - object KEYS are redacted too, and a value under a secret-named key is masked (`redact::json` does neither),
//! - text is redacted whole BEFORE it is cut (a key or password cut at the limit left its start visible), and a text the
//!   reader already cut (it ends with "…") loses its last, possibly partial, word first,
//! - a sign-in step (a verification or device code, "enter your password", an OAuth link) is replaced by a notice,
//! - `session` is narrowed to the titles of the questions waiting on the person: nothing that could answer one.
//!
//! The page never acts, so none of the ids needed to answer leave here.

use std::time::Duration;

use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::{json, Map, Value};

use super::detail::cut_to;
use super::model::{ChatItem, TurnOutcome};
use super::opening::Opening;
use super::watch::{Hold, Watchers};
use crate::redact::{self, known, Mode, RedactContext, MASK};

/// How long the reader stays open after the page's last request.
pub const LEASE: Duration = Duration::from_secs(60);
/// Most items one answer carries.
pub const MAX_ITEMS: usize = 300;
const HOLDER: &str = "watch-page";

/// The language of what a person reads in a browser (from its `Accept-Language`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Lang {
    En,
    ZhTw,
}

impl Lang {
    /// `zh` anywhere first in the header (zh-TW, zh-HK, zh-Hant...) reads Traditional Chinese; anything else English.
    pub fn from_accept_language(header: Option<&str>) -> Lang {
        let first = header.and_then(|h| h.split(',').next()).unwrap_or("").trim().to_ascii_lowercase();
        if first.starts_with("zh") {
            Lang::ZhTw
        } else {
            Lang::En
        }
    }

    pub fn pick(self, en: &'static str, zh: &'static str) -> &'static str {
        match self {
            Lang::En => en,
            Lang::ZhTw => zh,
        }
    }
}

pub const GONE_EN: &str = "This chat cannot be read right now.";
pub const GONE_ZH: &str = "目前無法讀取這個對話。";
const WAITING_EN: &str = "Nothing to show yet. Waiting for the agent.";
const WAITING_ZH: &str = "還沒有內容，正在等待助手。";
const NOTICE_EN: &str = "[sign-in step hidden to keep it private]";
const NOTICE_ZH: &str = "[為了保護隱私，已隱藏登入步驟]";
const QUESTION_EN: &str = "The helper is waiting for an answer";
const QUESTION_ZH: &str = "助手正在等你回答";
pub const OFF_EN: &str = "Watching this agent is switched off in Potato Workspace.";
pub const OFF_ZH: &str = "這個助手已在 Potato Workspace 中關閉遠端觀看。";

/// What the page shows about the pane itself.
pub struct Meta<'a> {
    pub id: &'a str,
    pub agent_type: &'a str,
    pub title: Option<&'a str>,
}

// ---------------------------------------------------------------------------------------------------- redaction

/// One deliberate widening of the app's own pattern: a quote may sit between the key and the colon, so JSON
/// `"password": "x"` is masked.
static JSON_SECRET: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?i)(?:api[_-]?key|apikey|[a-z_-]*token(?:s|value|_value)?|secret|password|passwd|pwd|passphrase)["']?[ \t]*[=:][ \t]*(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|\S{4,})"#).expect("json secret")
});
static SECRET_KEY: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)api[_-]?key|apikey|secret|passw(?:or)?d|passwd|pwd|passphrase|credential|private[_-]?key|token|^auth(?:orization)?$|cookie").expect("secret key")
});
/// A count of tokens (`max_tokens: 4096`) is a number about the model, not a secret.
static TOKEN_COUNT: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)^(?:max|min|input|output|total|prompt|completion|num|n|cached|reasoning)[_-]?tokens?$|tokens?[_-]?(?:count|used|limit)$").expect("token count")
});

const FLAG_NAMES: &str = r"(?:password|passwd|pwd|pass|passphrase|token|access[_-]?token|auth[_-]?token|api[_-]?key|apikey|secret|client[_-]?secret)";
/// `--password x`, `--token=x`, and the same inside a quoted array (`["--password", "x"]`): the value after the flag is masked.
static CLI_SECRET: Lazy<Regex> = Lazy::new(|| {
    Regex::new(&format!(r#"(?i)(--?{FLAG_NAMES}\b"?)([=\s]+|\s*,\s*)("[^"\r\n]*"|'[^'\r\n]*'|[^\s"',\]]+)"#)).expect("cli secret")
});
/// `-u user:pass`, `--user=user:pass`: the value is masked when it holds a `user:password` pair.
static CLI_USER: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?i)((?:^|[\s"'\[,])(?:-u|--user|--proxy-user)"?)(=|\s+|\s*,\s*)("[^"\r\n]*:[^"\r\n]*"|'[^'\r\n]*:[^'\r\n]*'|[^\s"',:/\\]+:[^\s"',]+)"#).expect("cli user")
});
static FLAG_ONLY: Lazy<Regex> = Lazy::new(|| Regex::new(&format!(r"(?i)^--?{FLAG_NAMES}$")).expect("flag only"));
static USER_FLAG_ONLY: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)^(?:-u|--user|--proxy-user)$").expect("user flag"));
/// `C:\Users\<name>` (also `C:/Users/<name>`, JSON-escaped, `/mnt/c/Users/<name>`): the account name is the person's.
static USER_DIR: Lazy<Regex> = Lazy::new(|| Regex::new(r#"(?i)(\b[a-z]:[\\/]+users[\\/]+|(?:^|[^\w])/(?:mnt/)?[a-z]/users/)[^\\/\s"'<>|:*?]+"#).expect("user dir"));
const USER_PLACEHOLDER: &str = "<user>";

/// The text as a pattern has to see it: zero-width characters gone, the full-width look-alikes of the letters, digits and
/// few symbols a secret is written with turned into ASCII. Chinese punctuation is left as it is.
fn normalise(s: &str) -> String {
    s.chars()
        .filter_map(|c| match c {
            '\u{200B}' | '\u{200C}' | '\u{200D}' | '\u{2060}' | '\u{FEFF}' | '\u{00AD}' | '\u{180E}' => None,
            '\u{FF10}'..='\u{FF19}'
            | '\u{FF21}'..='\u{FF3A}'
            | '\u{FF41}'..='\u{FF5A}'
            | '\u{FF0D}'
            | '\u{FF1A}'
            | '\u{FF1D}'
            | '\u{FF3F}'
            | '\u{FF02}'
            | '\u{FF07}'
            | '\u{FF0E}'
            | '\u{FF0F}'
            | '\u{FF20}'
            | '\u{FF3C}' => char::from_u32(c as u32 - 0xFEE0),
            '\u{3000}' => Some(' '),
            _ => Some(c),
        })
        .collect()
}

const KIND: &str = r"(?:device|user|one[- ]time|verification|authorization|authentication|security|sign[- ]?in|login|2fa|two[- ]factor)\s+(?:code|passcode|pin)";
const CODE: &str = r#"["'`]?(?:[A-Z0-9]{4}-[A-Z0-9]{4}\b|[A-Z0-9]{3}-[A-Z0-9]{3}-[A-Z0-9]{3}\b|\d{4,8}\b)"#;

/// Only real sign-in prompts: ordinary talk ("fix the login page", "add a password field") stays visible.
static PROMPTS: Lazy<Vec<Regex>> = Lazy::new(|| {
    [
        format!(r"(?i)\b{KIND}\s*(?:is|was|:|=|-)?\s*{CODE}"),
        format!(r"(?i)\b\d{{4,8}}\s+is\s+your\s+(?:\w+\s+)?(?:{KIND}|otp)\b"),
        format!(r"(?i)\b(?:otp|passcode)\s*(?:is|:|=)\s*{CODE}"),
        r"(?i)\benter\s+(?:the|this|your)\s+(?:\d+[- ]digit\s+)?(?:device|one[- ]time|verification|authori[sz]ation|security)\s+(?:code|passcode|pin)\b".to_string(),
        r"(?im)^[ \t]*(?:password|passphrase)\s*:\s*$".to_string(),
    ]
    .iter()
    .map(|p| Regex::new(p).unwrap_or_else(|e| panic!("sign-in pattern {p}: {e}")))
    .collect()
});
/// "enter your password" is a prompt unless it names a field ("enter the password field validation rules").
static ENTER_PASSWORD: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)\benter\s+(?:your|the)\s+(?:\w+\s+)?(?:password|passcode|passphrase)\b(\s+(?:field|input|box|form|label|validation|strength|rules?|hint))?").expect("enter password")
});
static URL: Lazy<Regex> = Lazy::new(|| Regex::new(r#"(?i)https?://[^\s"'<>)\]]+"#).expect("url"));
static SIGNIN_QUERY: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)[?&#;](?:code|token|access_token|id_token|refresh_token|device_code|user_code|client_secret|session_state|auth_code|otp)=").expect("signin query")
});
static STATE_PARAM: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)[?&#;]state=").expect("state"));
static OAUTH_PARAM: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)[?&#;](?:code|client_id|response_type|redirect_uri)=").expect("oauth"));
static SIGNIN_PATH: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)/(?:authori[sz]e|oauth2?/(?:authori[sz]e|device|token)|login/(?:device|oauth))(?:[/?#;]|$)").expect("signin path")
});
static AT: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\d{4}-\d\d-\d\dT[\d:.]{5,16}(?:Z|[+-]\d\d:\d\d)$").expect("at"));
static ID: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[\w:.\-]{1,80}$").expect("id"));
static NOTICE_KIND: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)^[a-z0-9_:.\-]{1,60}$").expect("notice kind"));

fn url_signin(u: &str) -> bool {
    SIGNIN_QUERY.is_match(u) || (STATE_PARAM.is_match(u) && OAUTH_PARAM.is_match(u)) || SIGNIN_PATH.is_match(u)
}

/// Whether `t` holds a sign-in prompt (a code, a password request, an OAuth link).
pub fn sign_in_like(t: &str) -> bool {
    PROMPTS.iter().any(|re| re.is_match(t))
        || ENTER_PASSWORD.captures_iter(t).any(|c| c.get(1).is_none())
        || URL.find_iter(t).any(|m| url_signin(m.as_str()))
}

/// Bounds the regex work, and is 5x the largest cap (20000).
const PRESLICE: usize = 100_000;
/// When the pre-slice cut, this many characters of the REDACTED text go too: a token the pre-slice cut is partial there
/// and no token we match is that long.
const TAIL: usize = 4_000;
const MAX_TEXT: usize = 20_000;
const MAX_STR: usize = 4_000;
const MAX_INPUT_CHARS: usize = 8_000;
const LIM_DEPTH: usize = 6;
const LIM_NODES: usize = 3_000;
const LIM_KEYS: usize = 64;
const LIM_ITEMS: usize = 200;

/// The text with its last word dropped when the reader already cut it ("…"): a token cut short of its pattern's minimum
/// length would survive redaction as a visible start.
fn drop_partial_tail(t: &str) -> String {
    match t.strip_suffix('…') {
        None => t.to_string(),
        Some(body) => match body.rfind(char::is_whitespace) {
            Some(i) => format!("{}…", &body[..i]),
            None => "…".to_string(),
        },
    }
}

struct Projector<'a> {
    ctx: &'a RedactContext,
    lang: Lang,
}

impl Projector<'_> {
    fn redact(&self, s: &str) -> String {
        let t = USER_DIR.replace_all(s, format!("${{1}}{USER_PLACEHOLDER}").as_str());
        let t = redact::rules::redact_in(&t, self.ctx, Mode::Secrets);
        let t = JSON_SECRET.replace_all(&t, MASK);
        let t = CLI_SECRET.replace_all(&t, format!("${{1}}${{2}}{MASK}").as_str());
        CLI_USER.replace_all(&t, format!("${{1}}${{2}}{MASK}").as_str()).into_owned()
    }

    /// Redact first, then clip: a secret straddling the limit is whole when it is masked. A sign-in prompt replaces
    /// the WHOLE string.
    fn text(&self, s: &str, n: usize) -> String {
        let s = normalise(&drop_partial_tail(s));
        let (raw, cut_by_preslice) = match s.char_indices().nth(PRESLICE) {
            Some((end, _)) => (&s[..end], true),
            None => (&s[..], false),
        };
        if sign_in_like(raw) {
            return self.lang.pick(NOTICE_EN, NOTICE_ZH).to_string();
        }
        let mut t = self.redact(raw);
        if cut_by_preslice {
            let keep = t.chars().count().saturating_sub(TAIL);
            t = t.chars().take(keep).collect();
        }
        cut_to(&t, n)
    }

    fn opt(&self, s: &Option<String>, n: usize) -> Value {
        match s {
            Some(s) if !s.is_empty() => json!(self.text(s, n)),
            _ => Value::Null,
        }
    }

    /// Every string (keys too) redacted, a value under a secret-named key masked, cycles-free by construction (JSON),
    /// deep or huge input cut off.
    fn clean_json(&self, v: &Value, nodes: &mut usize, depth: usize) -> Option<Value> {
        match v {
            Value::String(s) => Some(json!(self.text(s, MAX_STR))),
            Value::Number(_) | Value::Bool(_) | Value::Null => Some(v.clone()),
            Value::Array(list) => {
                *nodes += 1;
                if depth >= LIM_DEPTH || *nodes > LIM_NODES {
                    return None;
                }
                // an argument list: the element after `--password` (or `-u`, when it is user:pass) is the secret
                let (mut out, mut mask, mut mask_pair) = (Vec::new(), false, false);
                for x in list.iter().take(LIM_ITEMS) {
                    let secret = match x {
                        Value::String(t) => mask || (mask_pair && t.contains(':')),
                        Value::Number(_) => mask,
                        _ => false,
                    };
                    (mask, mask_pair) = match x {
                        Value::String(t) => {
                            let t = normalise(t);
                            (FLAG_ONLY.is_match(&t), USER_FLAG_ONLY.is_match(&t))
                        }
                        _ => (false, false),
                    };
                    if secret {
                        out.push(json!(MASK));
                    } else if let Some(v) = self.clean_json(x, nodes, depth + 1) {
                        out.push(v);
                    }
                }
                Some(Value::Array(out))
            }
            Value::Object(map) => {
                *nodes += 1;
                if depth >= LIM_DEPTH || *nodes > LIM_NODES {
                    return None;
                }
                let mut out = Map::new();
                for (k, x) in map.iter().take(LIM_KEYS) {
                    if k == "__proto__" || k == "constructor" || k == "prototype" {
                        continue;
                    }
                    let key = normalise(k);
                    let secret_key = SECRET_KEY.is_match(&key) && !(TOKEN_COUNT.is_match(&key) && x.is_number());
                    let val = if secret_key && !x.is_null() && !x.is_boolean() { Some(json!(MASK)) } else { self.clean_json(x, nodes, depth + 1) };
                    if let Some(val) = val {
                        out.insert(self.text(k, 80), val);
                    }
                }
                Some(Value::Object(out))
            }
        }
    }

    /// Strings cut shorter step by step until the whole JSON is within ~8000 characters; nothing fits: no input at all.
    fn bound_input(&self, input: &Value) -> Option<Value> {
        let v = self.clean_json(input, &mut 0, 0)?;
        if v.is_null() || v.as_object().is_some_and(|m| m.is_empty()) {
            return None;
        }
        let mut n = MAX_STR;
        while n >= 64 {
            let c = cut_strings(&v, n);
            if c.to_string().chars().count() <= MAX_INPUT_CHARS {
                return Some(c);
            }
            n /= 2;
        }
        None
    }

    /// One chat item as a watcher may see it, or `None`.
    fn item(&self, item: &ChatItem) -> Option<Value> {
        let id = item.id();
        if !ID.is_match(id) {
            return None;
        }
        let at = |a: &Option<String>| a.as_deref().filter(|a| AT.is_match(a)).map(str::to_string);
        let num = |x: u64| x.min(1_000_000_000_000);
        Some(match item {
            ChatItem::User { at: a, text, .. } => json!({"kind": "user", "id": id, "at": at(a), "text": self.text(text, MAX_TEXT)}),
            ChatItem::Assistant { at: a, text, model, final_answer, .. } => {
                json!({"kind": "assistant", "id": id, "at": at(a), "text": self.text(text, MAX_TEXT), "model": self.opt(model, 80), "finalAnswer": final_answer})
            }
            ChatItem::ToolCall { at: a, call_id, name, summary, detail, .. } => {
                let mut v = json!({"kind": "toolCall", "id": id, "at": at(a), "callId": if ID.is_match(call_id) { call_id.as_str() } else { id },
                    "name": self.text(name, 80), "summary": self.text(summary, 400)});
                let o = v.as_object_mut()?;
                if let Some(input) = detail.input.as_ref().and_then(|i| self.bound_input(i)) {
                    o.insert("input".into(), input);
                }
                let paths: Vec<Value> = detail.paths.iter().take(20).map(|p| json!(self.text(p, 300))).filter(|p| p.as_str() != Some("")).collect();
                if !paths.is_empty() {
                    o.insert("paths".into(), Value::Array(paths));
                }
                if detail.writes {
                    o.insert("writes".into(), json!(true));
                }
                if detail.helper {
                    o.insert("helper".into(), json!(true));
                }
                v
            }
            ChatItem::ToolResult { at: a, call_id, ok, output, .. } => {
                json!({"kind": "toolResult", "id": id, "at": at(a), "callId": if ID.is_match(call_id) { call_id.as_str() } else { id }, "ok": ok, "output": self.text(output, 4000)})
            }
            ChatItem::TurnEnd { at: a, outcome, duration_ms, .. } => json!({"kind": "turnEnd", "id": id, "at": at(a),
                "outcome": match outcome { TurnOutcome::Completed => "completed", TurnOutcome::Interrupted => "interrupted", TurnOutcome::Failed => "failed" },
                "durationMs": duration_ms.map(num)}),
            ChatItem::Thinking { at: a, text, duration_ms, .. } => {
                json!({"kind": "thinking", "id": id, "at": at(a), "text": self.text(text, MAX_TEXT), "durationMs": duration_ms.map(num)})
            }
            ChatItem::Usage { at: a, input_tokens, output_tokens, context_window, .. } => json!({"kind": "usage", "id": id, "at": at(a),
                "inputTokens": num(*input_tokens), "outputTokens": num(*output_tokens), "contextWindow": context_window.map(num)}),
            ChatItem::Session { at: a, model, cli_version, .. } => {
                json!({"kind": "session", "id": id, "at": at(a), "model": self.opt(model, 80), "cliVersion": self.opt(cli_version, 40)})
            }
            ChatItem::Plan { at: a, items, replace, .. } => {
                let list: Vec<Value> = items
                    .iter()
                    .take(100)
                    .map(|e| {
                        let mut o = Map::new();
                        o.insert("text".into(), json!(self.text(&e.text, 300)));
                        if let Some(s) = e.status.as_ref().and_then(|s| serde_json::to_value(s).ok()) {
                            o.insert("status".into(), s);
                        }
                        if let Some(t) = e.task_id.as_deref().filter(|t| ID.is_match(t)) {
                            o.insert("taskId".into(), json!(t));
                        }
                        Value::Object(o)
                    })
                    .collect();
                json!({"kind": "plan", "id": id, "at": at(a), "replace": replace, "items": list})
            }
            ChatItem::Notice { at: a, notice_kind, text, url, .. } => {
                let kind = if NOTICE_KIND.is_match(notice_kind) { notice_kind.as_str() } else { "note" };
                let mut v = json!({"kind": "notice", "id": id, "at": at(a), "noticeKind": kind, "text": self.text(text, 2000)});
                let notice = self.lang.pick(NOTICE_EN, NOTICE_ZH);
                if let Some(u) = url.as_deref().filter(|u| {
                    let l = u.to_ascii_lowercase();
                    l.starts_with("https://") || l.starts_with("http://")
                }) {
                    let u = self.text(u, 500);
                    if u != notice {
                        v["url"] = json!(u);
                    }
                }
                v
            }
        })
    }
}

fn cut_strings(v: &Value, n: usize) -> Value {
    match v {
        Value::String(s) => json!(cut_to(s, n)),
        Value::Array(a) => Value::Array(a.iter().map(|x| cut_strings(x, n)).collect()),
        Value::Object(m) => Value::Object(m.iter().map(|(k, x)| (k.clone(), cut_strings(x, n))).collect()),
        _ => v.clone(),
    }
}

// ---------------------------------------------------------------------------------------------------- the feed

/// The page's reply for a pane that cannot be read (closed, not an agent, switched off).
pub fn unavailable(meta: &Meta, lang: Lang, reason_en: &'static str, reason_zh: &'static str) -> Value {
    let ctx = known::context();
    let p = Projector { ctx: &ctx, lang };
    json!({"available": false, "reason": lang.pick(reason_en, reason_zh), "source": null, "waitingFor": null, "rev": 0, "reset": false, "items": [],
        "pane": pane_json(&p, meta, "idle"), "session": {"permissions": []}})
}

fn pane_json(p: &Projector, meta: &Meta, status: &str) -> Value {
    json!({"id": p.text(meta.id, 80), "agentType": p.text(meta.agent_type, 40), "title": meta.title.filter(|t| !t.is_empty()).map(|t| p.text(t, 80)).unwrap_or_else(|| "Agent".to_string()), "status": status})
}

/// Everything the reply holds, already read. `titles`: the questions waiting on the person (titles only).
pub struct Read<'a> {
    pub items: &'a [ChatItem],
    pub rev: u64,
    pub reset: bool,
    pub source: &'static str,
    pub waiting: bool,
    pub titles: Vec<Option<String>>,
}

/// The reply as the page needs it. Pure: `ctx` is what redaction knows.
pub fn build(meta: &Meta, read: &Read, lang: Lang, ctx: &RedactContext) -> Value {
    let p = Projector { ctx, lang };
    let items: Vec<Value> = read.items.iter().filter_map(|i| p.item(i)).collect();
    let permissions: Vec<Value> = read
        .titles
        .iter()
        .take(5)
        .map(|t| json!({"title": t.as_deref().filter(|t| !t.is_empty()).map(|t| p.text(t, 200)).unwrap_or_else(|| lang.pick(QUESTION_EN, QUESTION_ZH).to_string())}))
        .collect();
    let status = if !permissions.is_empty() {
        "waiting"
    } else if matches!(read.items.last(), Some(ChatItem::TurnEnd { .. })) {
        "done"
    } else if !read.items.is_empty() {
        "working"
    } else {
        "idle"
    };
    json!({"available": true, "reason": null, "source": read.source, "waitingFor": read.waiting.then(|| lang.pick(WAITING_EN, WAITING_ZH)),
        "rev": read.rev, "reset": read.reset, "items": items, "pane": pane_json(&p, meta, status), "session": {"permissions": permissions}})
}

/// The answer for one request, read from the pane's shared reader (the lease is this page's own, renewed by each request).
pub fn read(watchers: &Watchers, pane_id: &str, opening: Option<&Opening>, since: Option<u64>, meta: &Meta, lang: Lang) -> Value {
    let Some(opening) = opening else { return unavailable(meta, lang, "Chat is for agent panes.", "對話只適用於助手視窗。") };
    opening.open(watchers, pane_id, Hold::lease(HOLDER, LEASE));
    let Some(delta) = watchers.since(pane_id, since, MAX_ITEMS) else { return unavailable(meta, lang, GONE_EN, GONE_ZH) };
    let titles = opening
        .state()
        .and_then(|s| s.get("permissions").and_then(Value::as_array).cloned())
        .unwrap_or_default()
        .iter()
        .map(|p| p.get("title").and_then(Value::as_str).map(str::to_string))
        .collect();
    let read = Read {
        items: &delta.items,
        rev: delta.rev,
        reset: delta.reset,
        source: opening.source_now(watchers, pane_id),
        waiting: watchers.waiting_for(pane_id).is_some(),
        titles,
    };
    let ctx = known::context();
    build(meta, &read, lang, &ctx)
}

#[cfg(test)]
#[path = "watch_feed_tests.rs"]
mod tests;
