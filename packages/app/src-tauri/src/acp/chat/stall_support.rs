//! What the "stuck helper" signal needs from a chat helper: its state, and the three buttons (nudge, stop, respawn).
//! The signal itself lives in `agent_runs::stall`; nothing here decides what counts as stuck.

use std::collections::BTreeMap;
use std::sync::Arc;

use serde_json::json;

use super::helper_answers::{finished_note, wake_note, Ended};
use super::{get, surface, AcpChat, Readiness, StartDeps};
use crate::acp::state::Phase;
use crate::session_chat::ChatItem;

/// What the run of a chat helper is doing right now.
#[derive(Debug, Clone, Copy)]
pub(crate) struct ChatRun {
    /// A turn is working (not starting, not finished).
    pub running: bool,
    /// A question to the person is open.
    pub waiting: bool,
}

/// `None`: this pane is not a chat helper (or it is closed).
pub(crate) fn run_state(pane_id: &str) -> Option<ChatRun> {
    let chat = get(pane_id)?;
    if chat.is_closed() {
        return None;
    }
    let snapshot = chat.session().snapshot();
    Some(ChatRun { running: snapshot.phase == Phase::Working, waiting: snapshot.phase == Phase::NeedsInput })
}

/// One ordinary ask of a minion that only its agent answers (`AcpChat::quiet_asks`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct QuietAsk {
    pub pane_id: String,
    /// The pane of the agent that started the minion.
    pub parent: String,
    pub name: String,
    pub ask_id: u64,
    pub since_ms: u64,
}

/// Every open ask of every minion that waits only on its agent.
pub(crate) fn quiet_asks() -> Vec<QuietAsk> {
    let mut out = Vec::new();
    for chat in super::all() {
        let Some(parent) = chat.nested_under() else { continue };
        for (ask_id, since_ms) in chat.quiet_asks() {
            out.push(QuietAsk { pane_id: chat.pane_id().to_string(), parent: parent.clone(), name: chat.label().to_string(), ask_id, since_ms });
        }
    }
    out
}

/// The minion's open question with the options its agent may pick, for the wake-up note.
pub(crate) fn ask_note(ask: &QuietAsk) -> String {
    let question = get(&ask.pane_id).and_then(|chat| {
        let state = chat.state();
        let found = state["permissions"].as_array()?.iter().find(|p| p["askId"] == json!(ask.ask_id))?;
        let allowed = found["agentOptions"].as_array().filter(|ids| !ids.is_empty())?;
        let mut text = found["title"].as_str()?.to_string();
        for option in found["options"].as_array()?.iter().filter(|o| allowed.contains(&o["id"])) {
            text.push_str(&format!("\n- {}: {}", option["id"].as_str()?, option["name"].as_str().unwrap_or_default()));
        }
        Some((found["questionId"].as_str()?.to_string(), quoted(&ask.name, &text).0))
    });
    wake_note(&ask.name, &ask.pane_id, question.as_ref().map(|(id, text)| (id.as_str(), text.as_str())))
}

/// Text a helper wrote, for its agent's eyes: secrets masked, cut to what a note between agents may hold, fenced as data.
/// The bool: it is all there.
fn quoted(name: &str, text: &str) -> (String, bool) {
    let clean = crate::redact::text(text).into_inner();
    let whole = clean.chars().count() <= super::spin_off::MAX_CHARS;
    (crate::context_pack::fence(name, &surface::cut(&clean, super::spin_off::MAX_CHARS)), whole)
}

/// One look at the helpers in `chats`: the agent above is woken once for a turn it is still owed (`owed.rs`), with one note for
/// all of its helpers that ended since the last look.
pub(crate) fn wake_finished(chats: &[Arc<AcpChat>]) {
    let mut ended: BTreeMap<String, Vec<(&Arc<AcpChat>, u64)>> = BTreeMap::new();
    for chat in chats {
        let Some(parent) = chat.nested_under() else { continue };
        let settled = matches!(chat.session().snapshot().phase, Phase::Idle | Phase::Dormant | Phase::Exited);
        if chat.is_closed() || !settled || chat.background_unsettled() || !get(&parent).is_some_and(|p| p.readiness() == Readiness::Ready || p.can_steer()) {
            continue;
        }
        if let Some(turn) = chat.take_owed() {
            ended.entry(parent).or_default().push((chat, turn));
        }
    }
    for (parent, helpers) in ended {
        let note = finished_note(&helpers.iter().map(|(chat, turn)| ended_as(chat, *turn)).collect::<Vec<_>>());
        if !wake_parent(&parent, &note) {
            helpers.iter().for_each(|(chat, turn)| chat.owe_again(*turn));
        }
    }
}

fn ended_as(chat: &AcpChat, turn: u64) -> Ended {
    let snapshot = chat.session().snapshot();
    let status = surface::status_of(&snapshot);
    // A newer turn's words are not this turn's answer, and checks still have to run (when the agent reads the result).
    let answer = (snapshot.turn == turn && chat.checks_configured() == 0).then(|| {
        let (reply, problem) = surface::last_turn(&chat.items());
        if status == "failed" { problem.or(reply) } else { reply }
    });
    let how = match status {
        "failed" => "failed",
        "cancelled" => "was stopped",
        _ => "finished",
    };
    Ended { name: chat.label().to_string(), handle: chat.pane_id().to_string(), how, answer: answer.flatten().map(|text| quoted(chat.label(), &text)) }
}

/// The agent of the minion is a chat that is between turns (nobody waits on the minion through a tool).
pub(crate) fn parent_idle(parent: &str) -> bool {
    get(parent).is_some_and(|chat| chat.readiness() == Readiness::Ready)
}

/// Sends the app-written wake-up note to the minion's agent: as the next message when it is idle (a turn the agent above it, if
/// any, is owed), into the turn when it works and takes text. `false`: it could not go now (the next look tries again).
pub(crate) fn wake_parent(parent: &str, text: &str) -> bool {
    let Some(chat) = get(parent) else { return false };
    match chat.steer(text) {
        Some(result) => result.is_ok(),
        None if chat.readiness() == Readiness::Ready => chat.send_quiet(text, &[]).map(|_| chat.owe_turn()).is_ok(),
        None => false,
    }
}

/// Nudge: the one short line, as a steer into the turn that runs (the way `send_message` does).
pub(crate) fn nudge(pane_id: &str, text: &str) -> Result<(), String> {
    let chat = get(pane_id).ok_or_else(|| "NOT_FOUND: this chat is gone".to_string())?;
    match chat.steer(text) {
        Some(result) => result,
        None if chat.readiness() == Readiness::Ready => chat.send(text).map(|_| ()).map_err(|e| format!("{e:?}")),
        None => Err("This helper cannot take a message while it works.".to_string()),
    }
}

/// Stop: the existing cancel of the turn.
pub(crate) fn stop(pane_id: &str) -> Result<(), String> {
    let chat = get(pane_id).ok_or_else(|| "NOT_FOUND: this chat is gone".to_string())?;
    chat.cancel().map(|_| ()).map_err(|e| e.to_string())
}

/// The body of the `run_agent` call that repeats this helper: same agent, task, model, folder, account and read-only.
pub(crate) fn respawn_body(pane_id: &str, default_folder: &str) -> Option<serde_json::Value> {
    let chat = get(pane_id)?;
    let task = chat.items().into_iter().find_map(|item| match item {
        ChatItem::User { text, .. } if !text.trim().is_empty() => Some(text),
        _ => None,
    })?;
    let folder = chat.run_folder().map(|f| f.to_string_lossy().into_owned()).unwrap_or_else(|| default_folder.to_string());
    let (model, _, _) = chat.run_meta_snapshot();
    Some(json!({
        "agent_type": chat.agent_id(),
        "project_path": folder,
        "task": task,
        "model": model,
        "account": chat.account(),
        "read_only": chat.session().is_read_only(),
        "lane": "acp",
        "background": true,
        "keep_pane": true,
        "wait_ms": 1,
    }))
}

/// Respawn: starts a fresh chat helper for the same task and model (under the same caller), then closes the stuck one.
/// Returns the new handle.
pub(crate) fn respawn(pane_id: &str, default_folder: &str, deps: &StartDeps) -> Result<String, String> {
    respawn_with(pane_id, default_folder, deps, &surface::Live)
}

pub(super) fn respawn_with(pane_id: &str, default_folder: &str, deps: &StartDeps, lookup: &dyn surface::LaneLookup) -> Result<String, String> {
    let old = get(pane_id).ok_or_else(|| "NOT_FOUND: this chat is gone".to_string())?;
    let body = respawn_body(pane_id, default_folder).ok_or_else(|| "NOT_FOUND: the task of this helper was not found".to_string())?;
    let session = old.started_by();
    let bytes = serde_json::to_vec(&body).map_err(|e| e.to_string())?;
    // What kept the agent's Yolo switch away from the stuck one holds for the fresh one, from its first turn.
    let _bar = super::rules::StartBar::enter(old.yolo_bar());
    let reply = surface::intercept_noted_with("POST", &["agents", "run"], "", &bytes, deps, session.as_deref(), lookup).0.ok_or_else(|| "The fresh helper could not be started.".to_string())?;
    let view = reply.map_err(|e| format!("{}: {}", e.code, e.message))?;
    let handle = view.get("handle").and_then(|v| v.as_str()).ok_or_else(|| "The fresh helper has no handle.".to_string())?.to_string();
    // Same "Started by" line as the stuck one.
    if let Some(origin) = crate::pty::pane_origin::get(pane_id) {
        crate::pty::pane_origin::note_parts(&handle, origin.host, origin.task);
    }
    let _ = crate::pty::registry_kill_pane_and_wait(&deps.registry, pane_id, Some("replaced by a fresh helper"));
    deps.host.panes_changed();
    Ok(handle)
}
