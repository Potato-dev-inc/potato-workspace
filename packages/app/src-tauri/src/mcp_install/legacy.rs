//! Older versions registered this app's MCP program under the key `puppet-master`. The key is now
//! `potato-workspace`. An old entry is dropped only when it starts a program of this app (so it is
//! one this app wrote); a `puppet-master` entry that starts anything else belongs to the other
//! product or to the person, and is never touched. The new entry is written by the normal refresh.

use super::*;
use crate::mcp_runtime::McpLaunchSpec;

pub const LEGACY_MCP_SERVER_NAME: &str = "puppet-master";

/// Whether `command` is one of this app's MCP programs (`potato-workspace-mcp`, or the old file name
/// `puppet-master-mcp`) living where this app lives: next to the current program, or in a folder named
/// like this app's install or data folder. The other product's install folder never matches.
pub(crate) fn command_is_ours(command: &str, current: &McpLaunchSpec) -> bool {
    let norm = |s: &str| crate::app_paths::path_for_host_config(s).to_ascii_lowercase();
    let path = norm(command);
    let (dir, file) = path.rsplit_once('/').unwrap_or(("", path.as_str()));
    let stem = file.strip_suffix(".exe").unwrap_or(file);
    if stem != "potato-workspace-mcp" && stem != "puppet-master-mcp" {
        return false;
    }
    let current_dir = norm(&current.command).rsplit_once('/').map(|(d, _)| d.to_string()).unwrap_or_default();
    (!dir.is_empty() && dir == current_dir) || path.split('/').any(|part| part == "potato workspace" || part == "com.potatodev.workspace")
}

/// Drop our own old `puppet-master` entry from a project `.mcp.json` document. Call only when the file is
/// being rewritten anyway; any other `puppet-master` entry stays.
pub(crate) fn drop_legacy_entry(doc: &mut Value, current: &McpLaunchSpec) {
    let ours = doc
        .pointer(&format!("/mcpServers/{LEGACY_MCP_SERVER_NAME}"))
        .is_some_and(|e| command_is_ours(e.get("command").and_then(Value::as_str).unwrap_or_default(), current));
    if ours {
        if let Some(servers) = doc.get_mut("mcpServers").and_then(Value::as_object_mut) {
            servers.remove(LEGACY_MCP_SERVER_NAME);
        }
    }
}

/// Which host files had a legacy entry of ours removed.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Migrated {
    pub claude: bool,
    pub codex: bool,
    pub opencode: bool,
}

/// Remove this app's own `puppet-master` entries from the global host configs. Nothing is added here.
pub(crate) fn migrate_legacy_in(current: &McpLaunchSpec, home: Option<&Path>, opencode: &Option<PathBuf>) -> Migrated {
    let mut done = Migrated::default();
    if let Some(home) = home {
        let claude = home.join(".claude.json");
        if let Some(mut doc) = read_json_safe(&claude) {
            let ours = doc
                .get("mcpServers")
                .and_then(|s| s.get(LEGACY_MCP_SERVER_NAME))
                .is_some_and(|e| command_is_ours(e.get("command").and_then(Value::as_str).unwrap_or_default(), current));
            if ours {
                if let Some(servers) = doc.get_mut("mcpServers").and_then(Value::as_object_mut) {
                    servers.remove(LEGACY_MCP_SERVER_NAME);
                }
                done.claude = write_json_pretty(&claude, &doc).is_ok();
            }
        }
        let codex = home.join(".codex").join("config.toml");
        if let Ok(text) = fs::read_to_string(&codex) {
            if let Ok(mut doc) = text.parse::<toml_edit::Document>() {
                let ours = doc
                    .get("mcp_servers")
                    .and_then(|t| t.get(LEGACY_MCP_SERVER_NAME))
                    .is_some_and(|e| command_is_ours(e.get("command").and_then(|v| v.as_str()).unwrap_or_default(), current));
                if ours {
                    if let Some(servers) = doc.get_mut("mcp_servers").and_then(|t| t.as_table_like_mut()) {
                        servers.remove(LEGACY_MCP_SERVER_NAME);
                    }
                    done.codex = fs::write(&codex, doc.to_string()).is_ok();
                }
            }
        }
    }
    if let Some(path) = opencode {
        if let Some(mut doc) = read_json_safe(path) {
            let ours = doc.pointer(&format!("/mcp/{LEGACY_MCP_SERVER_NAME}")).is_some_and(|e| {
                command_is_ours(e.get("command").and_then(Value::as_array).and_then(|a| a.first()).and_then(Value::as_str).unwrap_or_default(), current)
            });
            if ours {
                if let Some(mcp) = doc.get_mut("mcp").and_then(Value::as_object_mut) {
                    mcp.remove(LEGACY_MCP_SERVER_NAME);
                }
                done.opencode = write_json_pretty(path, &doc).is_ok();
            }
        }
    }
    done
}

#[cfg(test)]
#[path = "legacy_tests.rs"]
mod tests;
