//! One-click installs for the basics (Git, GitHub CLI, Node.js, three agent CLIs) and a few more (the small marketplace).
//!
//! The list is fixed and built into the app: no file, download or setting can add an entry. The window and the IPC only ever
//! name an entry by its id; the command is built here from the entry (never from text the window sends) and is run by the same
//! visible-pane runner as the doctor's Install (`start_plan`), one press, no silent run. Agy CLI is not here: its install
//! source is not confirmed.

use super::plan::{self, Action, Method, Plan, Step, Tools};
use serde_json::{json, Value};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Group {
    Basics,
    More,
}

#[derive(Clone, Copy, Debug)]
pub enum How {
    /// `winget install --id <id> -e --source winget`
    Winget(&'static str),
    /// `npm install -g <package>` (Node.js first when it is missing)
    Npm(&'static str),
}

/// How the app tells the program is there: a tool the install planner already knows, any of these programs on PATH, or a folder.
#[derive(Clone, Copy, Debug)]
pub enum Detect {
    Tool(&'static str),
    Any(&'static [&'static str]),
    /// A folder under `%ProgramFiles(x86)%`.
    X86Dir(&'static str),
}

pub struct Entry {
    pub id: &'static str,
    pub label: &'static str,
    pub group: Group,
    pub how: How,
    pub detect: Detect,
    /// The vendor page; shown, and the manual route when winget is missing.
    pub source: &'static str,
    pub note: &'static str,
}

const ADMIN: &str = "Windows may ask if the installer can make changes. That is expected.";

/// The whole list. Checked against the vendors' docs; winget ids not yet run through `winget show` on a PC are marked in the CHANGELOG.
pub const ENTRIES: &[Entry] = &[
    Entry { id: "git", label: "Git", group: Group::Basics, how: How::Winget("Git.Git"), detect: Detect::Tool("git"), source: "https://git-scm.com/download/win", note: ADMIN },
    Entry { id: "gh", label: "GitHub CLI", group: Group::Basics, how: How::Winget("GitHub.cli"), detect: Detect::Any(&["gh.exe"]), source: "https://cli.github.com/", note: ADMIN },
    Entry { id: "node", label: "Node.js", group: Group::Basics, how: How::Winget("OpenJS.NodeJS.LTS"), detect: Detect::Tool("node"), source: "https://nodejs.org/en/download", note: ADMIN },
    Entry { id: "opencode", label: "OpenCode CLI", group: Group::Basics, how: How::Npm("@opencode/cli"), detect: Detect::Any(&["opencode.cmd", "opencode.exe"]), source: "https://opencode.ai/docs/", note: "" },
    Entry { id: "claude", label: "Claude Code CLI", group: Group::Basics, how: How::Npm("@anthropic-ai/claude-code"), detect: Detect::Any(&["claude.cmd", "claude.exe"]), source: "https://code.claude.com/docs/en/setup", note: "" },
    Entry { id: "codex", label: "Codex CLI", group: Group::Basics, how: How::Npm("@openai/codex"), detect: Detect::Any(&["codex.cmd", "codex.exe"]), source: "https://developers.openai.com/codex/quickstart", note: "" },
    Entry { id: "rust", label: "Rust", group: Group::More, how: How::Winget("Rustlang.Rustup"), detect: Detect::Any(&["rustup.exe", "cargo.exe"]), source: "https://www.rust-lang.org/tools/install", note: ADMIN },
    Entry { id: "python", label: "Python", group: Group::More, how: How::Winget("Python.Python.3.12"), detect: Detect::Any(&["py.exe"]), source: "https://www.python.org/downloads/windows/", note: ADMIN },
    Entry { id: "buildtools", label: "C++ build tools", group: Group::More, how: How::Winget("Microsoft.VisualStudio.2022.BuildTools"), detect: Detect::X86Dir("Microsoft Visual Studio/2022/BuildTools"), source: "https://visualstudio.microsoft.com/visual-cpp-build-tools/", note: "The Visual Studio installer opens. Tick \"Desktop development with C++\", then Install." },
];

fn unknown(id: &str) -> String {
    // The id is only echoed after it is cut down to inert characters.
    let safe: String = id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(24).collect();
    format!("INSTALL_UNKNOWN_ENTRY: {safe} is not in the list of installs")
}

pub fn entry(id: &str) -> Result<&'static Entry, String> {
    ENTRIES.iter().find(|e| e.id == id).ok_or_else(|| unknown(id))
}

/// Is it there? `exists` answers "is this program on PATH" / "is this folder there", so tests need no disk.
pub fn is_installed(e: &Entry, tools: &Tools, on_path: &dyn Fn(&str) -> bool, dir_exists: &dyn Fn(&str) -> bool) -> bool {
    match e.detect {
        Detect::Tool(t) => tools.present.contains(t),
        Detect::Any(names) => names.iter().any(|n| on_path(n)),
        Detect::X86Dir(sub) => dir_exists(sub),
    }
}

fn real_installed(e: &Entry, tools: &Tools) -> bool {
    let path = std::env::var_os("PATH").unwrap_or_default();
    is_installed(
        e,
        tools,
        &|n| plan::find_in_path(n, &path).is_some(),
        &|sub| std::env::var_os("ProgramFiles(x86)").is_some_and(|p| std::path::Path::new(&p).join(sub).is_dir()),
    )
}

/// The command a person could type by hand, for the "winget is missing" answer.
fn manual_command(e: &Entry, tools: &Tools) -> String {
    let args = match e.how {
        How::Winget(id) => plan::winget_args(id),
        How::Npm(pkg) => plan::npm_args(pkg, tools.home.as_deref()),
    };
    let exe = if matches!(e.how, How::Winget(_)) { "winget" } else { "npm" };
    plan::display(&Action::Argv { exe: exe.into(), args })
}

/// The steps for one entry on this PC. Never a script download: only winget and npm.
pub fn plan_entry(id: &str, tools: &Tools) -> Result<Plan, String> {
    let e = entry(id)?;
    let blocked = |reason: String| Plan { agent_id: e.id.into(), label: e.label.into(), steps: vec![], blocked: Some(reason) };
    let main = |exe: String, args: Vec<String>, method| Step {
        tool: None,
        label: e.label.into(),
        method,
        command: plan::display(&Action::Argv { exe: exe.clone(), args: args.clone() }),
        action: Action::Argv { exe, args },
        source: e.source.into(),
        high_risk: false,
        note: e.note.into(),
    };
    let steps = match e.how {
        How::Winget(wid) => match &tools.winget {
            Some(exe) => vec![main(exe.clone(), plan::winget_args(wid), Method::Winget)],
            None => return Ok(blocked("This PC cannot install apps from the command line (winget is missing). Use the website, or type the command below in a window yourself.".into())),
        },
        How::Npm(pkg) => {
            let npm = main("npm".into(), plan::npm_args(pkg, tools.home.as_deref()), Method::Npm);
            if tools.present.contains("node") {
                vec![npm]
            } else {
                match plan::tool_step("node", tools) {
                    Some(node) => vec![node, npm],
                    None => return Ok(blocked("This needs Node.js first, and this PC cannot install apps from the command line (winget is missing). Get Node.js from its website, then come back.".into())),
                }
            }
        }
    };
    Ok(Plan { agent_id: e.id.into(), label: e.label.into(), steps, blocked: None })
}

/// What the window shows for one entry before the press: every command, in order, or why none can run (a code the window words
/// itself, plus the manual command and page).
pub fn plan_view(id: &str, tools: &Tools) -> Result<Value, String> {
    let plan = plan_entry(id, tools)?;
    let e = entry(id)?;
    let mut view = super::plan_view(&plan, None);
    view["source"] = json!(e.source);
    view["source_host"] = json!(super::source_host(e.source));
    view["manual_command"] = json!(manual_command(e, tools));
    // `winget`: winget is missing. `node`: a CLI needs Node.js and winget is missing to install it.
    view["blocked"] = json!(plan.blocked.as_ref().map(|_| if matches!(e.how, How::Npm(_)) { "node" } else { "winget" }));
    view["group"] = json!(if e.group == Group::Basics { "basics" } else { "more" });
    view["installed"] = json!(real_installed(e, tools));
    Ok(view)
}

/// The list the window draws: every entry with its plan and whether it is already there.
pub fn list_view(tools: &Tools) -> Value {
    let items: Vec<Value> = ENTRIES.iter().filter_map(|e| plan_view(e.id, tools).ok()).collect();
    json!({ "items": items })
}

/// `basics_run`: re-plans from the id alone and runs the FIRST step through `runner` (the visible pane). `shown_steps` is how many
/// steps the person saw; a different count means the PC changed since, so nothing runs.
pub fn run_first_step(
    id: &str,
    shown_steps: usize,
    tools: &Tools,
    runner: &dyn Fn(&Plan, usize) -> Result<Value, String>,
) -> Result<Value, String> {
    let plan = plan_entry(id, tools)?;
    if let Some(reason) = &plan.blocked {
        return Err(format!("INSTALL_UNAVAILABLE: {reason}"));
    }
    if plan.steps.len() != shown_steps {
        return Err("INSTALL_COMMAND_CHANGED: this PC changed since you looked. Open the list again.".into());
    }
    runner(&plan, 0)
}

/// `basics_finish`: after PATH is refreshed, is it there now?
pub fn installed_now(id: &str) -> Result<bool, String> {
    let e = entry(id)?;
    Ok(real_installed(e, &Tools::detect()))
}

const REPORT_LINES: usize = 40;
const REPORT_CHARS: usize = 3000;

/// The failure text an agent is asked to look at: what was run (rebuilt from the id, not from the window) and the tail of the
/// window's own text, with secrets masked and the length bound.
pub fn failure_report(id: &str, window_text: &str, tools: &Tools) -> Result<Value, String> {
    let e = entry(id)?;
    let plan = plan_entry(id, tools)?;
    let command = plan.steps.first().map(|s| s.command.clone()).unwrap_or_else(|| manual_command(e, tools));
    let lines: Vec<&str> = window_text.lines().collect();
    let tail = lines[lines.len().saturating_sub(REPORT_LINES)..].join("\n");
    let masked = pm_core::redact::text(&tail).to_string();
    let start = masked.len().saturating_sub(REPORT_CHARS);
    let start = (start..=masked.len()).find(|i| masked.is_char_boundary(*i)).unwrap_or(masked.len());
    Ok(json!({ "command": command, "output": &masked[start..] }))
}
