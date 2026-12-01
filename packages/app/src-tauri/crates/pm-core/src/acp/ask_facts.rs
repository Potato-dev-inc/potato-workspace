//! What a permission question says about the tool call: the command it would run and the files it names. Read from the
//! request itself (raw input, locations, diffs), so a rule (`agent_rules`) can judge a question the chat has not mapped
//! yet. Kept in the wait for the rules only: it is never serialised, shown or saved.

use super::types::ToolCallUpdate;
use serde_json::Value;

/// Above the length the risk rules read in full (4000), so a longer command is seen as too long to check, never silently cut to a safe-looking start.
const MAX_COMMAND_CHARS: usize = 8000;
const MAX_PATHS: usize = 20;

/// The command text of a tool call (`command` or `cmd`, a string or a list of words).
pub fn command_of(call: &ToolCallUpdate) -> Option<String> {
    command_in(call.raw_input.as_ref()?)
}

/// The same, from a raw input alone (what the chat kept of the tool call that came before the question).
pub fn command_in(input: &Value) -> Option<String> {
    let value = input.get("command").or_else(|| input.get("cmd"))?;
    let text = match value {
        Value::String(text) => text.clone(),
        Value::Array(words) => words.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" "),
        _ => return None,
    };
    let text: String = text.trim().chars().take(MAX_COMMAND_CHARS).collect();
    (!text.is_empty()).then_some(text)
}

/// The longest title read as a command.
const TITLE_COMMAND_MAX: usize = 2000;

/// Some agents (Agy) put the command only in the question's title (`dir`, `Run command: dir`, or a whole script) and send no
/// `rawInput`: for a command question the title then is the command text. A title that was cut (too long, or ending in an
/// ellipsis) is not the whole command, so it is none. The risk rules judge the text like any other.
pub fn title_command(kind: Option<&str>, title: &str) -> Option<String> {
    if kind != Some("execute") {
        return None;
    }
    let title = title.trim();
    let title = ["Run command:", "Run command", "Running command:"].iter().find_map(|p| title.strip_prefix(p)).unwrap_or(title).trim();
    if title.is_empty() || title.chars().count() > TITLE_COMMAND_MAX || title.ends_with('…') || title.ends_with("...") {
        return None;
    }
    Some(title.to_string())
}

/// The files a tool call names: its locations, the paths of its diffs and the usual path keys of its input.
pub fn paths_of(call: &ToolCallUpdate) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut add = |path: &str| {
        let path = path.trim();
        if !path.is_empty() && out.len() < MAX_PATHS && !out.iter().any(|known| known == path) {
            out.push(path.to_string());
        }
    };
    for location in call.locations.iter().flatten() {
        if let Some(path) = location.get("path").and_then(Value::as_str) {
            add(path);
        }
    }
    for block in call.content.iter().flatten() {
        if block.get("type").and_then(Value::as_str) == Some("diff") {
            if let Some(path) = block.get("path").and_then(Value::as_str) {
                add(path);
            }
        }
    }
    if let Some(input) = &call.raw_input {
        for path in crate::session_chat::detail::paths_from_input(input) {
            add(&path);
        }
    }
    out
}

const CHANGE_LINES: usize = 60;
const CHANGE_LINE_CHARS: usize = 200;

/// What a question's tool call would change, as plain lines ("- old", "+ new") for the permission card. It is the
/// agent's own text: bounded, stripped of control and direction-flipping characters, and only ever shown.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Change {
    pub text: String,
    /// Something was left out.
    pub cut: bool,
}

#[derive(Default)]
struct Lines {
    out: Vec<String>,
    cut: bool,
}

impl Lines {
    fn push(&mut self, sign: &str, line: &str) {
        if self.out.len() >= CHANGE_LINES {
            self.cut = true;
            return;
        }
        let mut chars = line.chars().map(|c| match c {
            '\t' => ' ',
            c if c.is_control() || matches!(c, '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}') => '\u{fffd}',
            c => c,
        });
        let kept: String = chars.by_ref().take(CHANGE_LINE_CHARS).collect();
        self.cut |= chars.next().is_some();
        self.out.push(format!("{sign}{kept}"));
    }

    /// Only what differs: the lines both texts start and end with are left out.
    fn pair(&mut self, old: &str, new: &str) {
        let (old, new): (Vec<&str>, Vec<&str>) = (old.lines().collect(), new.lines().collect());
        let head = old.iter().zip(&new).take_while(|(a, b)| a == b).count();
        let tail = old[head..].iter().rev().zip(new[head..].iter().rev()).take_while(|(a, b)| a == b).count();
        for line in &old[head..old.len() - tail] {
            self.push("- ", line);
        }
        for line in &new[head..new.len() - tail] {
            self.push("+ ", line);
        }
    }
}

/// The change a tool call proposes: its `diff` blocks, else a unified diff or the old and new text in its raw input.
/// `None` when the agent gave none.
pub fn change_of(kind: Option<&str>, content: &[Value], raw_input: Option<&Value>) -> Option<Change> {
    let mut lines = Lines::default();
    let diffs: Vec<&Value> = content.iter().filter(|b| b.get("type").and_then(Value::as_str) == Some("diff")).collect();
    for block in &diffs {
        let text = |key: &str| block.get(key).and_then(Value::as_str).unwrap_or_default();
        if diffs.len() > 1 {
            lines.push("", text("path"));
        }
        lines.pair(text("oldText"), text("newText"));
    }
    if let Some(input) = raw_input.filter(|_| diffs.is_empty()) {
        let text = |keys: &[&str]| keys.iter().find_map(|k| input.get(*k).and_then(Value::as_str));
        let (old, new) = (text(&["old_string", "oldString"]), text(&["new_string", "newString"]));
        if let Some(patch) = text(&["diff"]) {
            // The file headers above the first hunk repeat the path the card already shows.
            let start = if patch.starts_with("@@") { 0 } else { patch.find("\n@@").map_or(0, |at| at + 1) };
            patch[start..].lines().for_each(|line| lines.push("", line));
        } else if old.is_some() || new.is_some() {
            lines.pair(old.unwrap_or_default(), new.unwrap_or_default());
        } else if kind == Some("edit") {
            lines.pair("", text(&["content"]).unwrap_or_default());
        }
    }
    (!lines.out.is_empty()).then(|| Change { text: lines.out.join("\n"), cut: lines.cut })
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_proposed_change_is_plain_bounded_lines() {
        use serde_json::json;
        let block = json!({ "type": "diff", "path": "list.txt", "oldText": "a\nb\n", "newText": "a\nb\n- eggs\u{202e}\n" });
        let change = super::change_of(Some("edit"), &[block], None).unwrap();
        assert_eq!((change.text.as_str(), change.cut), ("+ - eggs\u{fffd}", false));
        // OpenCode sends a unified diff in the raw input.
        let patch = json!({ "filepath": "list.txt", "diff": "Index: list.txt\n===\n--- list.txt\n+++ list.txt\n@@ -1 +1,2 @@\n a\n+- eggs\n" });
        assert_eq!(super::change_of(Some("edit"), &[], Some(&patch)).unwrap().text, "@@ -1 +1,2 @@\n a\n+- eggs");
        let long = json!({ "old_string": "", "new_string": "x\n".repeat(500) });
        let change = super::change_of(Some("edit"), &[], Some(&long)).unwrap();
        assert!(change.cut && change.text.lines().count() == super::CHANGE_LINES);
        assert_eq!(super::change_of(Some("fetch"), &[], Some(&json!({ "content": "page" }))), None);
    }

    use super::*;
    use serde_json::json;

    fn call(raw: Value, locations: Option<Vec<Value>>, content: Option<Vec<Value>>) -> ToolCallUpdate {
        ToolCallUpdate { tool_call_id: "t".into(), title: None, kind: None, status: None, content, locations, raw_input: Some(raw), raw_output: None }
    }

    #[test]
    fn the_command_is_read_from_a_string_or_a_list_of_words() {
        assert_eq!(command_of(&call(json!({"command": "ls -la"}), None, None)).as_deref(), Some("ls -la"));
        assert_eq!(command_of(&call(json!({"command": ["git", "status"]}), None, None)).as_deref(), Some("git status"));
        assert_eq!(command_of(&call(json!({"cmd": "  "}), None, None)), None);
        assert_eq!(command_of(&call(json!({"other": 1}), None, None)), None);
    }

    #[test]
    fn paths_come_from_locations_diffs_and_input_without_repeats() {
        let found = paths_of(&call(
            json!({"file_path": "src/a.rs"}),
            Some(vec![json!({"path": "src/a.rs"}), json!({"path": "src/b.rs"})]),
            Some(vec![json!({"type": "diff", "path": "src/c.rs", "newText": "x"})]),
        ));
        assert_eq!(found, ["src/a.rs", "src/b.rs", "src/c.rs"]);
    }
}
