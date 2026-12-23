//! What a connector client reads back about an agent's permission mode, effort and model: the same values the app's
//! pickers show (the agent's own `configOptions`), read when the answer is built, so a change the person makes in the
//! app is seen on the next call. Read-only: changing a mode is `permission_mode` on `run_agent` / `followup_task`.

use serde_json::{json, Map, Value};

use super::AcpChat;

/// What a mode lets the agent do without asking. The agent's own description when it gives one (the picker's tooltip),
/// else a plain line for the modes this app knows; `None` for a mode it cannot describe honestly.
fn allows(chat: &AcpChat, id: &str) -> Option<String> {
    let own = chat.session().snapshot().config_options.iter().filter(|o| o["category"] == "mode").flat_map(|o| o["options"].as_array().cloned().unwrap_or_default()).find(|c| c["value"] == id).and_then(|c| c["description"].as_str().map(str::trim).filter(|d| !d.is_empty()).map(str::to_string));
    own.or_else(|| {
        Some(match super::permission_mode::rank(id)? {
            0 => "Reads and plans only; it changes nothing.",
            1 => "Asks the person before it edits files or runs commands.",
            2 => "Edits files without asking; still asks before running commands.",
            3 => "Decides for itself what is safe; asks only about risky actions.",
            _ => "Does anything without asking the person.",
        }
        .to_string())
    })
}

/// `permission_mode`, `effort`, `model` and `permission_change_pending` of one chat.
pub fn chat_fields(chat: &AcpChat) -> Map<String, Value> {
    let (model, effort) = super::choice::in_use(chat);
    let mut out = Map::new();
    let mut mode = chat.permission_modes().map_or(Value::Null, |m| {
        json!({
            "id": m.current,
            "name": m.name_of(&m.current),
            "allows": allows(chat, &m.current),
            "offered": m.offered.iter().map(|(id, name)| json!({ "id": id, "name": name })).collect::<Vec<_>>(),
        })
    });
    // Yolo is the app's own level on top of the agent's mode (which stays readable as `agent_mode`).
    if chat.yolo() {
        let under = mode["id"].take();
        if !mode.is_object() {
            mode = json!({});
        }
        mode["id"] = json!("yolo");
        mode["name"] = json!("Yolo");
        mode["allows"] = json!("Runs commands and edits files without asking the person. Secrets, fenced files and delete or move tools still ask.");
        mode["source"] = json!(if chat.yolo_from_switch() { "agent_setting" } else { "this_chat" });
        if !under.is_null() {
            mode["agent_mode"] = under;
        }
    }
    out.insert("permission_mode".into(), mode);
    out.insert("effort".into(), json!(effort));
    out.insert("model".into(), json!(model));
    let pending = crate::agent_authority::consent::pending_mode(chat.pane_id(), crate::questions::now_ms());
    out.insert("permission_change_pending".into(), json!(pending.is_some()));
    if let Some(id) = pending {
        let name = if id == crate::agent_authority::consent::YOLO { "Yolo".to_string() } else { chat.permission_modes().map_or_else(|| id.clone(), |m| m.name_of(&id)) };
        out.insert("permission_change_requested".into(), json!({ "id": id, "name": name, "waiting_for": "the person's Allow on the card in that chat; nothing else can approve it" }));
    }
    out
}

/// The same for an agent that is not a chat: no mode the app can read or set applies.
fn terminal_fields() -> Map<String, Value> {
    let mut out = Map::new();
    out.insert("permission_mode".into(), json!({ "id": null, "name": null, "note": "No permission mode applies here: this agent runs in a terminal (or its chat has ended), where only the person changes its mode. permission_mode on followup_task is refused for it." }));
    out.insert("permission_change_pending".into(), json!(false));
    out
}

/// Fields for the agent behind `pane_id` (a chat, else a terminal).
pub fn pane_fields(pane_id: &str) -> Map<String, Value> {
    super::get(pane_id).map_or_else(terminal_fields, |chat| chat_fields(&chat))
}

/// Puts the fields on a run / worker object that has a `pane_id`. A null `model` leaves what the entry already said.
pub fn add_to(entry: &mut Value) {
    let Some(pane) = ["pane_id", "handle"].iter().find_map(|key| entry.get(*key).and_then(Value::as_str)).map(str::to_string) else { return };
    let Some(map) = entry.as_object_mut() else { return };
    for (key, value) in pane_fields(&pane) {
        if !(value.is_null() && map.get(&key).is_some_and(|old| !old.is_null())) {
            map.insert(key, value);
        }
    }
}

/// `add_to` for a tool result: the run itself, or each entry of `agents` / `workers`.
pub fn add_to_result(result: &mut Value) {
    if result.get("status").is_some() {
        add_to(result);
    }
    for key in ["agents", "workers"] {
        if let Some(list) = result.get_mut(key).and_then(Value::as_array_mut) {
            list.iter_mut().for_each(add_to);
        }
    }
}
