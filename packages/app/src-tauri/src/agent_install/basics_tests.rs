use super::basics::*;
use super::plan::{Method, Tools};
use std::cell::RefCell;

fn tools(winget: bool, node: bool) -> Tools {
    let mut t = Tools { winget: winget.then(|| "winget".to_string()), ..Tools::default() };
    if node {
        t.present.insert("node".into());
    }
    t
}

fn command(id: &str, t: &Tools) -> Vec<String> {
    plan_entry(id, t).unwrap().steps.into_iter().map(|s| s.command).collect()
}

#[test]
fn the_list_is_fixed_pinned_and_has_no_agy() {
    let ids: Vec<&str> = ENTRIES.iter().map(|e| e.id).collect();
    assert_eq!(ids, ["git", "gh", "node", "opencode", "claude", "codex", "rust", "python", "buildtools"]);
    assert!(!ids.contains(&"agy"));
    let t = tools(true, true);
    assert_eq!(command("git", &t), ["winget install --id Git.Git -e --source winget"]);
    assert_eq!(command("gh", &t), ["winget install --id GitHub.cli -e --source winget"]);
    assert_eq!(command("node", &t), ["winget install --id OpenJS.NodeJS.LTS -e --source winget"]);
    assert_eq!(command("rust", &t), ["winget install --id Rustlang.Rustup -e --source winget"]);
    assert_eq!(command("opencode", &t), ["npm install -g @opencode/cli"]);
    assert_eq!(command("claude", &t), ["npm install -g @anthropic-ai/claude-code"]);
    assert_eq!(command("codex", &t), ["npm install -g @openai/codex"]);
    for e in ENTRIES {
        let plan = plan_entry(e.id, &t).unwrap();
        assert!(plan.steps.iter().all(|s| !s.high_risk && matches!(s.method, Method::Winget | Method::Npm)), "{}", e.id);
    }
}

#[test]
fn a_cli_installs_node_first_when_it_is_missing() {
    let t = tools(true, false);
    assert_eq!(command("codex", &t), ["winget install --id OpenJS.NodeJS.LTS -e --source winget", "npm install -g @openai/codex"]);
}

#[test]
fn without_winget_the_plan_says_so_and_the_manual_command_is_shown() {
    let t = tools(false, true);
    let plan = plan_entry("git", &t).unwrap();
    assert!(plan.steps.is_empty());
    assert!(plan.blocked.unwrap().contains("winget is missing"));
    let view = plan_view("git", &t).unwrap();
    assert_eq!(view["manual_command"], "winget install --id Git.Git -e --source winget");
    assert_eq!(view["source"], "https://git-scm.com/download/win");
    assert_eq!(view["available"], false);
    assert_eq!(view["blocked"], "winget");
    assert_eq!(plan_view("claude", &tools(false, false)).unwrap()["blocked"], "node");
    // A CLI with no Node and no winget is blocked too.
    assert!(plan_entry("claude", &tools(false, false)).unwrap().blocked.is_some());
    // npm CLIs still run without winget when Node is there.
    assert_eq!(command("claude", &tools(false, true)).len(), 1);
}

#[test]
fn only_an_id_from_the_list_is_accepted() {
    let t = tools(true, true);
    for bad in ["", "git; calc", "winget install --id Evil.Thing", "Git", "agy", "../git"] {
        assert!(plan_entry(bad, &t).unwrap_err().starts_with("INSTALL_UNKNOWN_ENTRY"), "{bad}");
        assert!(plan_view(bad, &t).is_err());
    }
    // The echoed id is cut down to inert characters.
    assert!(!plan_entry("x\"; calc", &t).unwrap_err().contains(';'));
}

#[test]
fn run_rebuilds_the_plan_from_the_id_and_runs_only_the_first_step() {
    let t = tools(true, false);
    let seen = RefCell::new(Vec::new());
    let runner = |plan: &super::plan::Plan, i: usize| {
        seen.borrow_mut().push(plan.steps[i].command.clone());
        Ok(serde_json::json!({ "pane_id": "p1" }))
    };
    // The person saw 2 steps: node, then the CLI.
    run_first_step("claude", 2, &t, &runner).unwrap();
    assert_eq!(*seen.borrow(), ["winget install --id OpenJS.NodeJS.LTS -e --source winget"]);
    // The PC changed (Node arrived): a different step count is refused and nothing runs.
    let err = run_first_step("claude", 2, &tools(true, true), &runner).unwrap_err();
    assert!(err.starts_with("INSTALL_COMMAND_CHANGED"), "{err}");
    assert!(run_first_step("nope", 1, &t, &runner).is_err());
    assert!(run_first_step("git", 1, &tools(false, false), &runner).unwrap_err().starts_with("INSTALL_UNAVAILABLE"));
    assert_eq!(seen.borrow().len(), 1);
}

#[test]
fn failure_report_keeps_the_tail_masks_secrets_and_names_the_command() {
    let t = tools(true, true);
    let mut text = String::from("line 0\n");
    for i in 1..100 {
        text.push_str(&format!("line {i}\n"));
    }
    text.push_str("npm ERR! token sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEF\n");
    let r = failure_report("codex", &text, &t).unwrap();
    assert_eq!(r["command"], "npm install -g @openai/codex");
    let out = r["output"].as_str().unwrap();
    assert!(out.contains("line 99") && !out.contains("line 0\n") && !out.contains("sk-ant-api03-abcdefghijklmnopqrstuvwxyz"), "{out}");
    assert!(out.len() <= 3000);
}

#[test]
fn installed_follows_the_detect_rule() {
    let t = tools(true, true);
    let git = entry("git").unwrap();
    let gh = entry("gh").unwrap();
    let bt = entry("buildtools").unwrap();
    let no = |_: &str| false;
    assert!(is_installed(entry("node").unwrap(), &t, &no, &no));
    assert!(!is_installed(git, &t, &no, &no));
    assert!(is_installed(gh, &t, &|n| n == "gh.exe", &no));
    assert!(is_installed(bt, &t, &no, &|d| d.contains("BuildTools")));
}
