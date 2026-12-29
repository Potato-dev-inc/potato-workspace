//! OpenCode: the terminal TUI (`opencode`) and its chat over ACP. Everything TUI-facing lives in this folder:
//!
//! - `screen` — the interactive TUI's menus and selectors
//! - `transcript` — how the conversation is drawn (message rows, tool rows, the input box, the sidebar)
//! - `history` — old chats, read from OpenCode's own SQLite database (read-only), for "Bring all my chats";
//!   `history_v2` reads the layout of OpenCode 2.x in the same file, and `history` picks the layout

mod chat;
mod history;
mod own_way;
mod history_v2;
pub mod models;
pub mod read_only;
mod screen;
mod transcript;

use super::{AccountScheme, InstructionFile, LinuxLaunch, SpawnRequest, StandbyScreen, StandbySupport, TuiProfile};
use crate::pty::agents::{linux_command, AgentType};

/// OpenCode reads `AGENTS.md` (falling back to `CLAUDE.md` only when it is missing): opencode.ai/docs/rules.
fn agents_md() -> Vec<InstructionFile> {
    vec![InstructionFile::new("AGENTS.md")]
}

pub struct OpenCode;

/// What both OpenCode profiles (the TUI and the TUI attached to the native server) read off the same screen.
macro_rules! transcript_methods {
    () => {
        fn transcript_text(&self, text: &str) -> String {
            transcript::transcript_text(text)
        }

        fn user_message_row(&self, row: &str) -> Option<String> {
            transcript::user_message_row(row)
        }

        fn reads_user_messages(&self) -> bool {
            true
        }

        fn is_chrome_line(&self, lower: &str) -> bool {
            transcript::is_chrome_line(lower)
        }

        fn is_tool_activity_line(&self, lower: &str) -> bool {
            transcript::is_tool_activity_line(lower)
        }

        fn is_thinking_line(&self, lower: &str) -> bool {
            transcript::is_thinking_line(lower)
        }

        fn is_summary_line(&self, lower: &str) -> bool {
            transcript::is_summary_line(lower)
        }

        fn detect_footer_model(&self, buffer: &str) -> Option<String> {
            transcript::footer_model(buffer)
        }
    };
}

/// OpenCode's own settings folder for every project: `$XDG_CONFIG_HOME/opencode`, else `~/.config/opencode` (Windows too).
pub fn config_dir() -> Option<std::path::PathBuf> {
    let base = match std::env::var_os("XDG_CONFIG_HOME").filter(|v| !v.is_empty()) {
        Some(moved) => std::path::PathBuf::from(moved),
        None => crate::project_path::home_dir()?.join(".config"),
    };
    Some(base.join("opencode"))
}

/// Where OpenCode keeps MCP servers (Toolbelt).
const MCP_HOST: &str = r#"
config_path = "~/.config/opencode/opencode.json"
format = "json"
key_path = "mcp.potato-workspace"
project_config_path = "opencode.json"
[entry]
type = "local"
command = ["{command}", "{args}"]
environment = "{env}"
enabled = true
[entry_http]
type = "remote"
url = "{url}"
headers = "{headers}"
enabled = true
"#;

/// Where OpenCode reads skills ("Add Potato Workspace to your agents").
const SKILLS_HOST: &str = r#"
dir = "~/.agents/skills"
"#;

impl TuiProfile for OpenCode {
    fn id(&self) -> &'static str {
        "opencode"
    }

    fn linux_launch(&self, request: &SpawnRequest) -> Option<LinuxLaunch> {
        Some(LinuxLaunch::from_command(linux_command(AgentType::Opencode), request.extra_args))
    }

    fn model_choices(&self) -> Vec<String> {
        models::listed(None)
    }

    fn model_choices_in(&self, folder: Option<&std::path::Path>) -> Vec<String> {
        models::listed(folder)
    }

    fn model_config_files(&self) -> Vec<std::path::PathBuf> {
        let Some(dir) = config_dir() else { return Vec::new() };
        ["opencode.json", "opencode.jsonc", "config.json"].iter().map(|f| dir.join(f)).collect()
    }

    fn is_installed(&self) -> bool {
        super::program_on_path("opencode")
    }

    fn version_command(&self) -> Option<super::VersionCommand> {
        Some(super::VersionCommand {
            program: super::executable("opencode").ok()?,
            args: vec!["--version".into()],
        })
    }

    /// The same order as the doctor's Install plan (`install.toml`: winget, then npm). The hint
    /// said npm while the Install button used winget (live v0.2.0 hunt).
    fn install_hint(&self) -> Option<String> {
        Some(if cfg!(windows) { "winget install Anomaly.OpenCode" } else { "npm i -g @opencode/cli" }.into())
    }

    fn install_fallback_hint(&self) -> Option<String> {
        cfg!(windows).then(|| "npm i -g @opencode/cli".into())
    }

    fn login_hint(&self) -> Option<String> {
        Some("Open OpenCode and type /connect".into())
    }

    /// Lend through my PC: OpenCode with an Anthropic API key behind a local shim (`lend_proxy.toml`).
    fn lend_proxy_toml(&self) -> Option<&'static str> {
        Some(include_str!("lend_proxy.toml"))
    }

    /// What it spent, for the "Used" strip: `usage.toml` (data).
    fn usage_source(&self) -> Option<crate::usage::source::UsageSource> {
        let mut source = crate::usage::source::from_toml(include_str!("usage.toml"))?;
        if let Ok(program) = super::executable("opencode") {
            let args = ["auth", "list", "--format", "json"].iter().map(|s| s.to_string()).collect();
            source.command = Some((program, args));
        }
        Some(source)
    }

    /// `XDG_DATA_HOME` moves OpenCode's data dir: its login is `<data>/opencode/auth.json`
    /// (OpenCode 1.19.0 binary: `globalDataPath` = `XDG_DATA_HOME || ~/.local/share`, then `Path.data/auth.json`).
    fn account_scheme(&self) -> Option<AccountScheme> {
        Some(AccountScheme {
            home_env: "XDG_DATA_HOME".into(),
            extra_env: Vec::new(),
            login_hint: "Run `opencode`, type /connect to log in to a provider, then close it.".into(),
            // Relative to the account home (XDG_DATA_HOME): `<data>/opencode/auth.json`.
            credential_files: vec!["opencode/auth.json".into()],
            default_home: "~/.local/share".into(),
        })
    }

    fn install_spec(&self) -> Option<super::install::InstallSpec> {
        super::install::parse_install_toml(include_str!("install.toml")).ok().flatten()
    }

    fn mcp_host(&self) -> Option<crate::tui::declarative::schema::McpHostTable> {
        crate::toolbelt::host_from_toml(MCP_HOST)
    }

    fn pane_mcp_table(&self) -> Option<crate::tui::pane_mcp::PaneMcpTable> {
        crate::tui::pane_mcp::parse_pane_mcp_toml(include_str!("pane_mcp.toml"))
    }

    fn own_way(&self, shell: &crate::tui::own_way::Shell) -> crate::tui::own_way::OwnWay {
        own_way::own_way(shell)
    }

    /// The chat lane (`acp.toml`: OpenCode's own `opencode acp`, read by `crate::acp`).
    fn acp_table(&self) -> Option<crate::acp::config::AgentConfig> {
        static ACP: once_cell::sync::Lazy<Option<crate::acp::config::AgentConfig>> =
            once_cell::sync::Lazy::new(|| crate::acp::config::from_toml_text("opencode", "OpenCode", include_str!("acp.toml")).ok().map(|cfg| crate::acp::config::AgentConfig { own_way: true, ..cfg }));
        ACP.clone()
    }

    fn skills_host(&self) -> Option<crate::agent_pack::SkillsHostTable> {
        crate::agent_pack::skills_host_from_toml(SKILLS_HOST)
    }

    fn instruction_files(&self) -> Vec<InstructionFile> {
        agents_md()
    }

    /// OpenCode's old chats: its database under `~/.local/share/opencode` (or `XDG_DATA_HOME`), read-only (`history.rs`).
    fn session_history(&self) -> Option<&'static dyn crate::session_chat::SessionHistory> {
        Some(&history::HISTORY)
    }

    /// Visible panes only: the TUI takes its task typed into the pane, not on stdin.
    fn standby_support(&self) -> StandbySupport {
        StandbySupport {
            visible: true,
            headless: false,
            experimental: false,
        }
    }

    fn standby_screen(&self, screen: &str) -> StandbyScreen {
        screen::standby_screen(screen)
    }

    fn looks_like_menu(&self, text: &str) -> bool {
        screen::looks_like_menu(text)
    }

    transcript_methods!();
}

#[cfg(all(test, windows))]
mod install_hint_tests {
    use crate::tui::TuiProfile;

    /// The doctor's hint and its Install plan name the same route first (live v0.2.0 hunt: the
    /// hint said npm while the plan installed with winget).
    #[test]
    fn the_hint_names_the_install_plans_first_route_and_the_fallback_its_second() {
        let profile = super::OpenCode;
        let spec = profile.install_spec().expect("OpenCode has an install plan");
        let order = spec.ordered_methods();
        assert_eq!(&order[..2], ["winget", "npm"]);
        let hint = profile.install_hint().unwrap();
        assert!(hint.contains("winget") && hint.contains(spec.winget.as_deref().unwrap()), "{hint}");
        let fallback = profile.install_fallback_hint().unwrap();
        assert!(fallback.contains(spec.npm.as_deref().unwrap()), "{fallback}");
    }
}

#[cfg(test)]
mod linux_launch_tests {
    use super::*;

    fn request<'a>(cwd: &'a str, extra: &'a [String]) -> SpawnRequest<'a> {
        SpawnRequest { cwd, extra_args: extra, cols: 80, rows: 24, read_only: false }
    }

    #[test]
    fn the_tui_runs_as_a_bare_program_with_no_flags() {
        let launch = OpenCode.linux_launch(&request("/mnt/d/work/shop", &[])).unwrap();
        assert_eq!(launch, LinuxLaunch { program: "opencode".into(), args: vec![] });
    }

    #[test]
    fn extra_args_follow_in_order() {
        let extra = vec!["--port".to_string(), "4096".to_string()];
        let launch = OpenCode.linux_launch(&request("/mnt/d/work/shop", &extra)).unwrap();
        assert_eq!(launch.args, ["--port", "4096"]);
    }
}
