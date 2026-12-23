//! Stdio MCP shim: speaks JSON-RPC on stdio and maps every tool call to a loopback bridge request.
//!
//! The shim owns no state beyond the MCP session id and starting mode. Modules: `stdio` (JSON-RPC
//! loop), `call` + `progress` (tool calls, long-poll waits), `dispatch/` (tool name -> bridge
//! request, per family), `bridge_http` + `endpoint` (talking to the app), `recovery` (retry and
//! timeout payloads), `shell_hint`, `session`, `args`.

use puppet_master_app_lib::{mcp_sessions, tool_registry};
use serde_json::{json, Value};
use std::cell::RefCell;
use std::env;
use std::fs;
use std::io::{self, BufRead, Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

mod app_start;
mod args;
mod batch;
mod batch_live;
mod ask_user;
mod bridge_http;
mod brief;
mod call;
mod call_ctx;
mod dispatch;
mod endpoint;
mod errors;
mod long_wait;
pub(crate) mod hook;
mod notices;
mod progress;
mod receipt;
mod recovery;
mod review;
mod session;
mod shell_hint;
mod stdio;

pub(crate) use args::*;
pub(crate) use bridge_http::*;
pub(crate) use call::*;
pub(crate) use call_ctx::*;
pub(crate) use endpoint::*;
pub(crate) use errors::*;
pub(crate) use notices::*;
pub(crate) use progress::*;
pub(crate) use recovery::*;
pub(crate) use session::*;
pub(crate) use shell_hint::*;
pub(crate) use stdio::run;

const SERVER_NAME: &str = "potato-workspace";
/// The shipped app version (tauri.conf.json), not the crate number.
fn server_version() -> &'static str {
    puppet_master_app_lib::app_lifecycle::app_version()
}
const BRIDGE_PORT_FILE_ENV: &str = "POTATO_WORKSPACE_BRIDGE_PORT_FILE";
const DEFAULT_BRIDGE_PORT_FILE: &str = "potato-workspace.bridge.port";
const APP_ID: &str = "com.potatodev.workspace";
const MODE_ENV: &str = "POTATO_WORKSPACE_MODE";
/// Default foreground wait for run_agent, followup_task, and wait_agents (matches bridge routes).
const DEFAULT_AGENT_WAIT_MS: u64 = 120_000;

fn log(message: impl AsRef<str>) {
    let _ = writeln!(io::stderr(), "[potato-workspace-mcp-rs] {}", message.as_ref());
}
