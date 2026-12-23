//! The session record: what survives an app restart for each chat conversation.
//!
//! One record per conversation: which agent, the agent's own session id, the folder, how it is run, and the
//! last state it was in. The agent keeps the conversation itself (its own session files); this is only the
//! pointer back to it. Kept in `<app data>/acp/conversations.json`, written atomically.
//!
//! The file is read record by record: one record this build cannot read (written by a newer build) is
//! skipped and the others still load. Notices (history lost, handed over) live with the record so a viewer
//! that connects later still sees them.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::lane::RunLane;

const FILE: &str = "conversations.json";
const FILE_VERSION: u32 = 1;

/// Records kept, and notices kept per record. The oldest go first.
pub const MAX_RECORDS: usize = 200;
pub const MAX_NOTICES: usize = 20;

/// Where the conversation was when the app last wrote the record.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LastState {
    /// The chat has it (the adapter may be napping): brought back lazily after a restart.
    Live,
    /// Handed to a terminal pane. After a restart the pane is looked for; if it is gone the chat takes it back.
    Terminal,
    /// The person closed it. Not brought back.
    Closed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NoticeKind {
    /// The agent could not bring the earlier conversation back; a new one was started.
    HistoryLost,
    HandedToTerminal,
    BackInChat,
    /// The terminal pane ended by itself and the chat has the conversation again.
    TerminalEnded,
    /// The conversation could not be brought back after a restart (the agent is no longer available).
    RestoreFailed,
    /// The person removed Chat for this agent. The conversation stays; it opens in a terminal, or after Chat is added again.
    ChatRemoved,
}

/// A line the chat shows between messages. Plain words; no path and no chat text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Notice {
    pub kind: NoticeKind,
    pub text: String,
    pub at_ms: u64,
    #[serde(default)]
    pub seen: bool,
}

/// The link from a chat to its separate copy: a git worktree (`kind` `git`) or a plain copy of a folder without git
/// (`kind` `plain`, a trial run). `origin` is the project the copy came from; `handle` names the copy.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CopyLink {
    pub kind: String,
    pub origin: String,
    pub handle: String,
    /// Where a plain copy is kept (the app's data folder when absent).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub store: Option<String>,
}

/// Why a chat does not follow its agent's Yolo switch (Settings > Agents), weakest first: a stronger reason replaces a weaker one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum YoloBar {
    /// An agent put the chat in a stricter mode. Ends when an agent asks for Yolo again, or the switch is turned on anew.
    Agent,
    /// The person picked this chat's level by hand.
    Person,
    /// A read-only run, or a chat another person's computer started (helpers of such a chat too).
    Excluded,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConversationRecord {
    /// Ours: the key of the conversation in the app (also the key of its `AcpSession`).
    pub id: String,
    pub agent: String,
    /// The agent's own session id. `None` until the first start has created it.
    pub session_id: Option<String>,
    pub cwd: String,
    pub lane: RunLane,
    pub last_known_state: LastState,
    /// The terminal pane that has the conversation while `last_known_state` is `Terminal`.
    #[serde(default)]
    pub terminal_pane: Option<String>,
    #[serde(default)]
    pub notices: Vec<Notice>,
    /// The settings (model, mode, effort) the agent last offered, so a restored chat shows them before it starts.
    #[serde(default)]
    pub config_options: Vec<serde_json::Value>,
    /// The MCP session of the agent that started this chat (its owner-only control). `None`: the person started it.
    #[serde(default)]
    pub started_by: Option<String>,
    /// The pane that started this chat (its helper-of link). Restored on start when that pane is live.
    #[serde(default)]
    pub parent_pane_id: Option<String>,
    /// `minion` | `spin_off`: what the agent that started this chat made it (Two types mode). Absent on records
    /// from before the field: see [`ConversationRecord::effective_started_as`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_as: Option<String>,
    /// Why (`requested` | `default` | `person_setting` | `standby`), kept so a restored chat still says it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub as_reason: Option<String>,
    /// The account (`accounts::Store`) this chat runs under; `None`: the agent's own login. Kept so a restored chat
    /// starts under the same login.
    #[serde(default)]
    pub account: Option<String>,
    /// Which way `run_agent` chose this chat and why (`{lane_used, lane_reason}`), so a restored chat still says it.
    #[serde(default)]
    pub lane_note: Option<serde_json::Value>,
    /// The separate copy this chat works in ("Work on a copy"); `None`: it works in the project itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub copy: Option<CopyLink>,
    /// Settings the person changed in this chat (model, effort): put back when the chat starts again after an app restart.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub desired_config: std::collections::BTreeMap<String, serde_json::Value>,
    /// The chat's title (from the first request, or the person's own), kept across an app restart.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// The person named it: nothing derived replaces it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub title_user: bool,
    /// Why this chat does not follow the agent's Yolo switch. Kept, so a restart never turns Yolo on where it was off.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub yolo_bar: Option<YoloBar>,
    pub created_ms: u64,
    pub updated_ms: u64,
}

impl ConversationRecord {
    pub fn push_notice(&mut self, kind: NoticeKind, text: impl Into<String>, at_ms: u64) {
        self.notices.push(Notice { kind, text: text.into(), at_ms, seen: false });
        let extra = self.notices.len().saturating_sub(MAX_NOTICES);
        self.notices.drain(..extra);
        self.updated_ms = at_ms;
    }

    /// What the agent that started this chat made it. A record from before `started_as` that has a parent link is a
    /// helper chat the person could already type into, so it is a **spin-off** (plan section 7); no link, no kind.
    pub fn effective_started_as(&self) -> Option<crate::agent_run_mode::StartedAs> {
        self.started_as
            .as_deref()
            .and_then(crate::agent_run_mode::StartedAs::parse)
            .or_else(|| self.parent_pane_id.is_some().then(|| crate::agent_run_mode::legacy_kind(true, false)))
    }
}

#[derive(Debug, Clone)]
pub struct RecordStore {
    path: PathBuf,
}

impl RecordStore {
    pub fn at(path: impl AsRef<Path>) -> Self {
        Self { path: path.as_ref().to_path_buf() }
    }

    /// Where the chat journals live: next to the record file, one `<conversation id>.jsonl` each (`journal.rs`).
    pub fn journal_path(&self, id: &str) -> PathBuf {
        let safe: String = id.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect();
        self.path.parent().map(Path::to_path_buf).unwrap_or_default().join("journals").join(format!("{safe}.jsonl"))
    }

    /// Removes the journal of every record that `save` drops past the cap.
    pub(super) fn drop_journals(&self, dropped: &[ConversationRecord]) {
        for r in dropped {
            let path = self.journal_path(&r.id);
            let _ = std::fs::remove_file(path.with_extension("prev.jsonl"));
            let _ = std::fs::remove_file(path);
        }
    }

    /// Removes journals that no record owns (after the 200-record cap or a deleted record). Only regular files
    /// directly inside the journals folder named `<id>.jsonl` or `<id>.prev.jsonl` with a plain id; links, folders
    /// and every other name are left alone. Records in any state (also "chat removed") keep their journal.
    pub fn sweep_orphan_journals(&self, records: &[ConversationRecord]) -> usize {
        let dir = self.journal_path("x").parent().map(Path::to_path_buf).unwrap_or_default();
        let Ok(entries) = std::fs::read_dir(&dir) else { return 0 };
        let owned: std::collections::HashSet<String> = records
            .iter()
            .map(|r| self.journal_path(&r.id).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default())
            .collect();
        let mut removed = 0;
        for entry in entries.flatten() {
            // `DirEntry::file_type` does not follow links: a link is neither a file nor a folder here.
            if !entry.file_type().is_ok_and(|t| t.is_file() && !t.is_symlink()) {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            let Some(stem) = name.strip_suffix(".prev.jsonl").or_else(|| name.strip_suffix(".jsonl")) else { continue };
            if stem.is_empty() || !stem.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') || owned.contains(stem) {
                continue;
            }
            if std::fs::remove_file(entry.path()).is_ok() {
                removed += 1;
            }
        }
        removed
    }

    pub fn in_app_data() -> Self {
        Self::at(crate::app_paths::app_data_dir().join("acp").join(FILE))
    }

    /// Every record this build can read. A missing or broken file is an empty list.
    pub fn load(&self) -> Vec<ConversationRecord> {
        let Ok(text) = std::fs::read_to_string(&self.path) else { return Vec::new() };
        let Ok(file) = serde_json::from_str::<Value>(&text) else { return Vec::new() };
        let Some(items) = file.get("conversations").and_then(Value::as_array) else { return Vec::new() };
        items.iter().filter_map(|item| serde_json::from_value(item.clone()).ok()).collect()
    }

    pub fn save(&self, records: &[ConversationRecord]) -> Result<(), String> {
        let skip = records.len().saturating_sub(MAX_RECORDS);
        let body = serde_json::json!({ "version": FILE_VERSION, "conversations": &records[skip..] });
        let text = serde_json::to_vec_pretty(&body).map_err(|e| e.to_string())?;
        crate::write_atomic::write_atomic(&self.path, &text).map_err(|e| format!("could not save: {e}"))?;
        self.drop_journals(&records[..skip]);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(id: &str) -> ConversationRecord {
        ConversationRecord {
            id: id.into(),
            agent: "codex".into(),
            session_id: Some("0123456789abcdef".into()),
            cwd: "D:\\work".into(),
            lane: RunLane::Acp,
            last_known_state: LastState::Live,
            terminal_pane: None,
            notices: Vec::new(),
            config_options: Vec::new(),
            started_by: None,
            parent_pane_id: None,
            started_as: None,
            as_reason: None,
            account: None,
            lane_note: None, copy: None, desired_config: Default::default(), title: None, title_user: false, yolo_bar: None,
            created_ms: 1,
            updated_ms: 1,
        }
    }

    fn temp_store() -> (RecordStore, PathBuf) {
        let dir = std::env::temp_dir().join(format!("pm-acp-records-{}", uuid::Uuid::new_v4()));
        (RecordStore::at(dir.join(FILE)), dir)
    }

    #[test]
    fn records_survive_a_save_and_a_load() {
        let (store, dir) = temp_store();
        assert!(store.load().is_empty(), "no file is an empty list");
        let mut a = record("a");
        a.push_notice(NoticeKind::HistoryLost, "the earlier chat could not be restored", 5);
        store.save(&[a.clone(), record("b")]).unwrap();
        let back = RecordStore::at(dir.join(FILE)).load();
        assert_eq!(back, vec![a, record("b")]);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_helper_link_survives_a_save_and_a_load() {
        let (store, dir) = temp_store();
        let mut helper = record("helper");
        helper.started_by = Some("session-A".into());
        helper.parent_pane_id = Some("pane-parent".into());
        store.save(&[helper.clone()]).unwrap();
        let back = RecordStore::at(dir.join(FILE)).load();
        assert_eq!(back[0].started_by.as_deref(), Some("session-A"));
        assert_eq!(back[0].parent_pane_id.as_deref(), Some("pane-parent"));
        assert_eq!(back, vec![helper]);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn an_old_record_without_the_helper_link_still_loads() {
        let (store, dir) = temp_store();
        std::fs::create_dir_all(&dir).unwrap();
        // Written by a build before the link fields existed: no `started_by`, no `parent_pane_id`.
        let mut old = serde_json::to_value(record("old")).unwrap();
        old.as_object_mut().unwrap().remove("started_by");
        old.as_object_mut().unwrap().remove("parent_pane_id");
        std::fs::write(dir.join(FILE), serde_json::json!({ "version": 1, "conversations": [old] }).to_string()).unwrap();
        let back = store.load();
        assert_eq!(back.len(), 1, "the old record is kept");
        assert_eq!(back[0].id, "old");
        assert_eq!(back[0].started_by, None);
        assert_eq!(back[0].parent_pane_id, None);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_kind_survives_a_save_and_a_load() {
        let (store, dir) = temp_store();
        let mut minion = record("minion");
        minion.parent_pane_id = Some("pane-parent".into());
        minion.started_as = Some("minion".into());
        minion.as_reason = Some("default".into());
        store.save(&[minion.clone()]).unwrap();
        let back = RecordStore::at(dir.join(FILE)).load();
        assert_eq!(back, vec![minion]);
        assert_eq!(back[0].effective_started_as(), Some(crate::agent_run_mode::StartedAs::Minion));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn an_old_helper_record_loads_as_a_spin_off() {
        let (store, dir) = temp_store();
        std::fs::create_dir_all(&dir).unwrap();
        // Written before `started_as` existed: a helper (has a parent link) and a chat the person started.
        let mut helper = serde_json::to_value({
            let mut r = record("helper");
            r.parent_pane_id = Some("pane-parent".into());
            r
        })
        .unwrap();
        helper.as_object_mut().unwrap().remove("started_as");
        helper.as_object_mut().unwrap().remove("as_reason");
        let mut own = serde_json::to_value(record("own")).unwrap();
        own.as_object_mut().unwrap().remove("started_as");
        std::fs::write(dir.join(FILE), serde_json::json!({ "version": 1, "conversations": [helper, own] }).to_string()).unwrap();
        let back = store.load();
        assert_eq!(back.len(), 2);
        assert_eq!(back[0].started_as, None, "nothing is rewritten");
        assert_eq!(back[0].effective_started_as(), Some(crate::agent_run_mode::StartedAs::SpinOff));
        assert_eq!(back[1].effective_started_as(), None, "a chat the person started has no kind");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn one_unreadable_record_does_not_cost_the_others() {
        let (store, dir) = temp_store();
        store.save(&[record("a")]).unwrap();
        let text = std::fs::read_to_string(dir.join(FILE)).unwrap();
        let mut value: Value = serde_json::from_str(&text).unwrap();
        value["conversations"].as_array_mut().unwrap().insert(0, serde_json::json!({"id": "future", "last_known_state": "hologram"}));
        std::fs::write(dir.join(FILE), value.to_string()).unwrap();
        let back = store.load();
        assert_eq!(back.len(), 1);
        assert_eq!(back[0].id, "a");
        std::fs::write(dir.join(FILE), "{ not json").unwrap();
        assert!(store.load().is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_oldest_notices_and_records_go_first() {
        let mut r = record("a");
        for i in 0..(MAX_NOTICES + 5) {
            r.push_notice(NoticeKind::BackInChat, format!("n{i}"), i as u64);
        }
        assert_eq!(r.notices.len(), MAX_NOTICES);
        assert_eq!(r.notices[0].text, "n5");
        let (store, dir) = temp_store();
        let many: Vec<_> = (0..MAX_RECORDS + 3).map(|i| record(&format!("c{i}"))).collect();
        store.save(&many).unwrap();
        let back = store.load();
        assert_eq!(back.len(), MAX_RECORDS);
        assert_eq!(back[0].id, "c3");
        let _ = std::fs::remove_dir_all(dir);
    }
}

#[cfg(test)]
mod journal_sweep_tests {
    use super::*;

    fn rec(id: &str, state: LastState) -> ConversationRecord {
        ConversationRecord {
            id: id.into(), agent: "codex".into(), session_id: None, cwd: "D:/w".into(), lane: RunLane::Acp,
            last_known_state: state, terminal_pane: None, notices: Vec::new(), config_options: Vec::new(), started_by: None, parent_pane_id: None, started_as: None, as_reason: None, account: None, lane_note: None, copy: None, desired_config: Default::default(), title: None, title_user: false, yolo_bar: None, created_ms: 1, updated_ms: 1,
        }
    }

    fn store() -> (RecordStore, PathBuf) {
        let dir = std::env::temp_dir().join(format!("pm-acp-sweep-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("journals")).unwrap();
        (RecordStore::at(dir.join(FILE)), dir)
    }

    fn touch(store: &RecordStore, id: &str) -> PathBuf {
        let p = store.journal_path(id);
        std::fs::write(&p, "x\n").unwrap();
        p
    }

    #[test]
    fn a_record_dropped_by_the_cap_takes_its_journal_with_it() {
        let (store, dir) = store();
        let many: Vec<_> = (0..MAX_RECORDS + 2).map(|i| rec(&format!("c{i}"), LastState::Live)).collect();
        let (old, kept) = (touch(&store, "c0"), touch(&store, "c5"));
        store.save(&many).unwrap();
        assert!(!old.exists(), "the dropped record's journal is gone");
        assert!(kept.exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn at_start_orphans_go_but_removed_chats_and_other_files_stay() {
        let (store, dir) = store();
        let removed_chat = rec("gone", LastState::Closed);
        let owned = touch(&store, "gone");
        let orphan = touch(&store, "orphan");
        let orphan_prev = store.journal_path("orphan").with_extension("prev.jsonl");
        std::fs::write(&orphan_prev, "x").unwrap();
        let other = dir.join("journals").join("notes.txt");
        std::fs::write(&other, "keep").unwrap();
        let odd = dir.join("journals").join("not a journal.jsonl");
        std::fs::write(&odd, "keep").unwrap();
        let folder = dir.join("journals").join("sub.jsonl");
        std::fs::create_dir_all(&folder).unwrap();
        // A link to a file outside the folder: never followed, never removed.
        let outside = dir.join("outside.jsonl");
        std::fs::write(&outside, "keep").unwrap();
        let link = dir.join("journals").join("linked.jsonl");
        #[cfg(windows)]
        let linked = std::os::windows::fs::symlink_file(&outside, &link).is_ok();
        #[cfg(not(windows))]
        let linked = std::os::unix::fs::symlink(&outside, &link).is_ok();

        assert_eq!(store.sweep_orphan_journals(&[removed_chat]), 2);
        assert!(owned.exists() && !orphan.exists() && !orphan_prev.exists());
        assert!(other.exists() && odd.exists() && folder.exists() && outside.exists());
        if linked {
            assert!(std::fs::symlink_metadata(&link).is_ok(), "the link is left alone");
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_title_is_kept_in_the_record_and_old_records_still_load() {
        let mut r = rec("c1", LastState::Live);
        (r.title, r.title_user) = (Some("fix login".into()), true);
        let back: ConversationRecord = serde_json::from_str(&serde_json::to_string(&r).unwrap()).unwrap();
        assert_eq!((back.title.as_deref(), back.title_user), (Some("fix login"), true));
        let old = serde_json::to_value(rec("c2", LastState::Live)).unwrap();
        assert!(old.get("title").is_none() && old.get("title_user").is_none());
        let old = serde_json::from_value::<ConversationRecord>(old).unwrap();
        assert_eq!((old.title, old.title_user), (None, false));
    }

    #[test]
    fn a_picked_model_is_kept_in_the_record_and_old_records_still_load() {
        let mut r = rec("c1", LastState::Live);
        r.desired_config.insert("model".into(), serde_json::json!("haiku"));
        let back: ConversationRecord = serde_json::from_str(&serde_json::to_string(&r).unwrap()).unwrap();
        assert_eq!(back.desired_config.get("model"), Some(&serde_json::json!("haiku")));
        let mut old = serde_json::to_value(rec("c2", LastState::Live)).unwrap();
        old.as_object_mut().unwrap().remove("desired_config");
        assert!(serde_json::from_value::<ConversationRecord>(old).unwrap().desired_config.is_empty());
    }
}
