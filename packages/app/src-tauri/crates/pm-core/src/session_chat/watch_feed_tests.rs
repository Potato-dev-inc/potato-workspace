use super::*;
use crate::redact::rules::test_ctx;
use crate::session_chat::detail::{PlanItem, PlanStatus, ToolDetail};

fn ctx() -> RedactContext {
    test_ctx()
}
fn p(lang: Lang) -> (RedactContext, Lang) {
    (ctx(), lang)
}
fn text_of(s: &str, n: usize) -> String {
    let (c, l) = p(Lang::En);
    Projector { ctx: &c, lang: l }.text(s, n)
}
fn user(text: &str) -> ChatItem {
    ChatItem::User { id: "1:0".into(), at: None, text: text.into(), attachments: vec![], from: Some("device-secret-id".into()) }
}
fn reply(items: &[ChatItem], titles: Vec<Option<String>>, lang: Lang) -> Value {
    let read = Read { items, rev: 7, reset: false, source: "acp", waiting: false, titles };
    build(&Meta { id: "pane-1", agent_type: "opencode", title: Some("Fix it") }, &read, lang, &ctx())
}
fn one(item: ChatItem) -> Value {
    reply(&[item], vec![], Lang::En)["items"][0].clone()
}
fn call(input: Option<Value>) -> ChatItem {
    ChatItem::ToolCall {
        id: "2:0".into(),
        at: None,
        call_id: "k1".into(),
        name: "Bash".into(),
        summary: "x".into(),
        detail: ToolDetail { input, paths: vec!["a.txt".into()], writes: true, helper: false },
    }
}

const SECRETS: [&str; 10] = [
    "sk-proj-abcDEF1234567890xyz",
    "ghp_abcdefghijklmnopqrstuvwx",
    "github_pat_11ABCDEFG0abcdefghij",
    "glpat-abcdefghij1234567890",
    "AKIAIOSFODNN7EXAMPLE",
    "AIzaSyA-1234567890abcdefghijklmnopqrstu",
    "sk_live_abcdefghij1234",
    "xoxb-1234567890-abcdef",
    "eyJhbGciOiJI.eyJzdWIiOiIx.SflKxwRJSMeKKF2QT4",
    "-----BEGIN RSA PRIVATE KEY-----\nMIIEabc\n-----END RSA PRIVATE KEY-----",
];

#[test]
fn vendor_token_shapes_and_key_value_secrets_are_masked() {
    for s in SECRETS {
        let out = text_of(&format!("before {s} after"), 400);
        assert!(!out.contains(&s[4..14]) && out.contains(MASK), "{s} -> {out}");
    }
    for t in [
        "API_KEY=abcd1234efgh",
        "export db_password=\"pa ss word1\"",
        "api_key: 'zzzz9999'",
        "password = hunter2xx",
        r#"{"password": "hunter2xx"}"#,
        r#"{"apiKey":"hunter2xx"}"#,
        "{'client_secret': 'hunter2xx'}",
        "access_token=hunter2xx&x=1",
        "MY_SECRET=hunter2xx",
    ] {
        let out = text_of(t, 400);
        assert!(!["hunter2", "abcd1234", "zzzz9999", "pa ss word1"].iter().any(|s| out.contains(s)), "{t} -> {out}");
    }
}

#[test]
fn ordinary_text_and_ordinary_links_are_left_alone() {
    let t = "Edited src/settings.ts and ran npm test (12 passed). Commit a1b2c3d.";
    assert_eq!(text_of(t, 400), t);
    for t in [
        "fix the login page",
        "src/login/LoginPage.tsx",
        "add a password field to the signup form",
        "the OAuth flow docs say to authorize first",
        "Render the verification code input (6 digits wide)",
        "https://example.com/docs/login",
        "reset password email template",
        "check the sign-in button label",
        "device code grant (RFC 8628) is described in the spec",
        "Enter the password field validation rules",
        "see https://github.com/org/repo/pull/12 and https://example.com/a?b=1 for details",
        "https://github.com/org/repo/issues?state=open",
        "https://github.com/org/repo/pulls?q=is%3Apr&state=closed",
        "https://example.com/list?state=done&page=2",
    ] {
        assert_eq!(text_of(t, 400), t, "{t}");
    }
}

#[test]
fn sign_in_prompts_are_replaced_by_a_notice_with_none_of_their_text() {
    for t in [
        "Your verification code is 482913",
        "Please sign in: enter the one-time code 123456",
        "Open https://github.com/login/device and enter the code WDJB-MJHT",
        "device code: WDJB-MJHT",
        "Enter your password:",
        "enter the admin password to continue",
        "https://accounts.example.com/o/oauth2/authorize?client_id=abc&redirect_uri=http%3A%2F%2Flocalhost%3A1",
        "http://localhost:8080/callback?code=abc123&state=xyz",
        "redirected to https://app.example.com/cb#access_token=eyJxxxxxxxx",
        "482913 is your verification code",
        "Password:\n",
        "Enter the 6-digit verification code",
        "https://x.test/cb?state=abc&client_id=1",
        "https://x.test/cb?state=abc&code=zzz",
    ] {
        assert_eq!(text_of(&format!("line 1\n{t}\nline 3"), 400), NOTICE_EN, "{t}");
        // and inside a tool input, at any depth, and in a title
        let v = one(call(Some(json!({"command": t, "nested": {"deeper": [t]}}))));
        let s = v.to_string();
        assert!(s.contains(NOTICE_EN) && !s.contains("482913") && !s.contains("WDJB") && !s.contains("abc123"), "{t}: {s}");
    }
    let (c, _) = p(Lang::ZhTw);
    assert_eq!(Projector { ctx: &c, lang: Lang::ZhTw }.text("Your verification code is 482913", 400), NOTICE_ZH);
}

#[test]
fn text_is_redacted_whole_before_it_is_cut_so_no_secret_start_shows_at_the_limit() {
    // the POC's bug: a key or password cut at the 20000 limit left its start visible
    let secrets = ["sk-".to_string() + &"Q".repeat(60), "password=hunter2secret".to_string(), "AIzaSyA-1234567890abcdefghijklmnopqrstu".to_string(), "npm_".to_string() + &"a1B2c3D4e5".repeat(4)];
    for secret in &secrets {
        for edge in [400usize, 4000, 20_000, 100_000] {
            for cut in (1..secret.len().min(40)).step_by(3) {
                let text = format!("{} {} tail", "p".repeat(edge - cut), secret);
                let out = text_of(&text, edge.min(20_000));
                assert!(!out.contains("sk-Q") && !out.contains("QQQQ") && !out.contains("hunter") && !out.contains("password=") && !out.contains("AIzaSy") && !out.contains("npm_a1"), "edge {edge} cut {cut}: {}", &out[out.len().saturating_sub(40)..]);
            }
        }
    }
    // text the reader already cut ("…") may end inside a token: its last word goes
    let cut_text = format!("{} sk-QQQ…", "x".repeat(50));
    let out = text_of(&cut_text, 400);
    assert!(!out.contains("sk-") && out.ends_with('…'), "{out}");
    // control: a secret well inside is masked, and the clip still applies on char boundaries
    assert!(text_of("x sk-abcdefghijk y", 400).contains(MASK));
    assert_eq!(text_of(&"é".repeat(30), 20).chars().count(), 21);
    // shrinking text must not pull the pre-slice tail into view
    let shrink = format!("-----BEGIN RSA PRIVATE KEY-----\n{}\n-----END RSA PRIVATE KEY-----\n{} npm_{} {}", "A".repeat(60_000), "q".repeat(39_000), "a1B2c3D4e5".repeat(4), "r".repeat(5000));
    let out = text_of(&shrink, 20_000);
    assert!(!out.contains("npm_a1") && !out.contains("AAAA"));
}

#[test]
fn regex_time_stays_small_on_the_largest_inputs() {
    let t0 = std::time::Instant::now();
    for text in ["a".repeat(150_000), " ".repeat(150_000), "password=".repeat(20_000), "ab.".repeat(50_000), "https://a.test/?".repeat(9000), "= ".repeat(70_000), "http://a:".repeat(10_000), "a1-".repeat(50_000)] {
        text_of(&text, 20_000);
    }
    assert!(t0.elapsed().as_secs() < 30, "took {:?}", t0.elapsed());
}

#[test]
fn tool_input_is_kept_with_secrets_masked_at_any_depth_keys_included_and_bounded() {
    let v = one(call(Some(json!({"file_path": "a.txt", "old_string": "x", "new_string": "y", "api_key": "hunter2xx", "env": {"deep": [{"Authorization": "Bearer abcdefgh12345678", "note": "ok"}]},
        "sk-abcdefghijklmnop": "value"}))));
    let s = v.to_string();
    assert_eq!(v["input"]["old_string"], "x");
    assert_eq!(v["input"]["api_key"], MASK);
    assert_eq!(v["input"]["env"]["deep"][0]["Authorization"], MASK);
    assert_eq!(v["input"]["env"]["deep"][0]["note"], "ok");
    assert!(!s.contains("hunter2") && !s.contains("abcdefgh12345678") && !s.contains("sk-abcdefghijklmnop"), "{s}");
    assert_eq!(v["paths"][0], "a.txt");
    assert_eq!(v["writes"], true);
    // bounded
    let big = json!({"a": "z".repeat(40_000), "b": "y".repeat(40_000), "c": vec!["w".repeat(9000); 10]});
    let b = one(call(Some(big)));
    assert!(b["input"].to_string().chars().count() <= 8000, "{}", b["input"].to_string().len());
    // too deep: cut off, no panic
    let mut deep = json!({"leaf": "DEEPSENTINEL"});
    for _ in 0..50 {
        deep = json!({"d": deep});
    }
    assert!(!one(call(Some(deep))).to_string().contains("DEEPSENTINEL"));
    assert!(one(call(Some(json!({})))).get("input").is_none());
    assert!(one(call(None)).get("input").is_none());
}

#[test]
fn items_are_rebuilt_from_field_lists_and_nothing_extra_leaves() {
    let u = one(user("hello"));
    assert_eq!(u["text"], "hello");
    assert!(u.get("from").is_none() && u.get("attachments").is_none(), "{u}");
    assert!(!u.to_string().contains("device-secret-id"));
    let plan = one(ChatItem::Plan { id: "3:0".into(), at: None, replace: true, items: vec![PlanItem { text: "step".into(), status: Some(PlanStatus::InProgress), task_id: Some("t1".into()) }] });
    assert_eq!(plan["items"][0]["status"], "in_progress");
    let n = one(ChatItem::Notice { id: "4:0".into(), at: None, notice_kind: "bad kind!".into(), text: "t".into(), url: Some("javascript:alert(1)".into()) });
    assert_eq!(n["noticeKind"], "note");
    assert!(n.get("url").is_none());
    let pr = one(ChatItem::Notice { id: "4:1".into(), at: None, notice_kind: "pr".into(), text: "PR".into(), url: Some("https://github.com/o/r/pull/1".into()) });
    assert_eq!(pr["url"], "https://github.com/o/r/pull/1");
    let hidden = one(ChatItem::Notice { id: "4:2".into(), at: None, notice_kind: "pr".into(), text: "PR".into(), url: Some("https://x.test/cb?code=abc123".into()) });
    assert!(hidden.get("url").is_none() || hidden["url"] == NOTICE_EN, "{hidden}");
    assert!(!hidden.to_string().contains("abc123"));
    let bad_id = reply(&[ChatItem::User { id: "bad id with spaces".into(), at: None, text: "x".into(), attachments: vec![], from: None }], vec![], Lang::En);
    assert_eq!(bad_id["items"].as_array().map(Vec::len), Some(0));
}

#[test]
fn feed_reports_status_and_a_question_leaks_only_its_title() {
    let end = ChatItem::TurnEnd { id: "5:0".into(), at: None, outcome: TurnOutcome::Completed, duration_ms: Some(1500) };
    assert_eq!(reply(&[], vec![], Lang::En)["pane"]["status"], "idle");
    assert_eq!(reply(&[user("x")], vec![], Lang::En)["pane"]["status"], "working");
    assert_eq!(reply(&[user("x"), end], vec![], Lang::En)["pane"]["status"], "done");
    let w = reply(&[user("x")], vec![Some("Create src/a.ts".into()), None], Lang::En);
    assert_eq!(w["pane"]["status"], "waiting");
    assert_eq!(w["session"], json!({"permissions": [{"title": "Create src/a.ts"}, {"title": QUESTION_EN}]}));
    assert_eq!(w["pane"]["id"], "pane-1");
    assert_eq!(w["pane"]["title"], "Fix it");
    let zh = reply(&[user("x")], vec![None], Lang::ZhTw);
    assert_eq!(zh["session"]["permissions"][0]["title"], QUESTION_ZH);
}

#[test]
fn unavailable_replies_and_languages() {
    let (c, _) = p(Lang::En);
    let _ = c;
    let meta = Meta { id: "pane-1", agent_type: "opencode", title: None };
    let en = unavailable(&meta, Lang::En, GONE_EN, GONE_ZH);
    assert_eq!((en["available"].clone(), en["reason"].clone(), en["pane"]["title"].clone()), (json!(false), json!(GONE_EN), json!("Agent")));
    assert_eq!(unavailable(&meta, Lang::ZhTw, GONE_EN, GONE_ZH)["reason"], GONE_ZH);
    assert_eq!(Lang::from_accept_language(Some("zh-TW,zh;q=0.9,en;q=0.8")), Lang::ZhTw);
    assert_eq!(Lang::from_accept_language(Some("en-US,zh;q=0.9")), Lang::En);
    assert_eq!(Lang::from_accept_language(None), Lang::En);
    let waiting = build(&meta, &Read { items: &[], rev: 0, reset: false, source: "acp", waiting: true, titles: vec![] }, Lang::ZhTw, &ctx());
    assert_eq!(waiting["waitingFor"], WAITING_ZH);
}

#[test]
fn command_line_secrets_flags_arrays_and_more_key_names_are_masked() {
    for t in [
        "mytool --password hunter2xx --verbose",
        "mytool --token=hunter2xx",
        "mytool -token hunter2xx",
        "mytool --api-key 'hunter2xx'",
        "curl -u admin:hunter2xx https://example.com",
        "curl --user=admin:hunter2xx https://example.com",
        r#"["--password", "hunter2xx"]"#,
        "set pwd=hunter2xx",
        "passphrase: hunter2xx",
        "tokenValue=hunter2xx",
        r#"{"tokens": "hunter2xx"}"#,
    ] {
        let out = text_of(t, 400);
        assert!(!out.contains("hunter2"), "{t} -> {out}");
    }
    // the flag itself stays readable, and an ordinary -u does not lose its argument
    assert!(text_of("mytool --password hunter2xx --verbose", 400).contains("--verbose"));
    assert_eq!(text_of("git push -u origin main", 400), "git push -u origin main");
    // argument arrays and key names, structurally
    let v = one(call(Some(json!({
        "args": ["run", "--password", "hunter2xx", "-u", "admin:hunter2xx", "-u", "origin", "--token", 12345678],
        "tokenValue": "hunter2xx", "tokens": ["hunter2xx"], "pwd": "hunter2xx", "passphrase": "hunter2xx", "apikey": "hunter2xx", "max_tokens": 4096
    }))));
    let input = v["input"].to_string();
    assert!(!input.contains("hunter2") && !input.contains("12345678"), "{input}");
    assert!(input.contains("\"run\"") && input.contains("\"origin\"") && input.contains("4096"), "ordinary arguments and counts stay: {input}");
}

#[test]
fn the_windows_user_folder_name_is_replaced_in_every_path_shown() {
    for t in [r"C:\Users\Alice Smith\proj\a.txt", r"c:/users/Alice/proj", r"C:\\Users\\Alice\\proj","/mnt/c/Users/Alice/proj", "/c/Users/Alice/proj"] {
        let out = text_of(&format!("edited {t} ok"), 400);
        assert!(!out.contains("Alice") && !out.contains("alice") && out.contains("<user>"), "{t} -> {out}");
    }
    assert!(text_of(r"C:\Users\Alice\proj\a.txt", 400).ends_with(r"\proj\a.txt"));
    let v = one(ChatItem::ToolCall {
        id: "2:0".into(),
        at: None,
        call_id: "k1".into(),
        name: "Read".into(),
        summary: "x".into(),
        detail: ToolDetail { input: None, paths: vec![r"C:\Users\Alice\proj\a.txt".into()], writes: false, helper: false },
    });
    assert!(!v.to_string().contains("Alice"));
    assert_eq!(text_of(r"D:\work\Users\x", 400), r"D:\work\Users\x");
}

#[test]
fn full_width_and_zero_width_tricks_do_not_hide_a_secret() {
    for t in ["ＰＡＳＳＷＯＲＤ＝hunter2xx", "pass\u{200b}word=hunter2xx", "ａｐｉ＿ｋｅｙ：hunter2xx", "--pass\u{200d}word hunter2xx", "sk-proj-abc\u{200b}DEF1234567890xyz"] {
        let out = text_of(t, 400);
        assert!(!out.contains("hunter2") && !out.contains("DEF1234567890"), "{t} -> {out}");
    }
    let v = one(call(Some(json!({"ｐａｓｓｗｏｒｄ": "hunter2xx", "tok\u{200b}en": "hunter2xx"}))));
    assert!(!v.to_string().contains("hunter2"), "{v}");
    // Chinese punctuation is not turned into ASCII
    assert_eq!(text_of("你好，世界。", 400), "你好，世界。");
}
