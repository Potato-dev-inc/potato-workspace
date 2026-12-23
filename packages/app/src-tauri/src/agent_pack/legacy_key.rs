//! Entries this app recorded under its old tool-server key `puppet-master` (see `mcp_install/legacy.rs`).

use super::plan::{format_of, write_atomic};
use super::record::{Entry, Record};
use crate::toolbelt::edit::{self, Op};
use std::fs;
use std::path::{Path, PathBuf};

/// An entry this app recorded under the old key `puppet-master` and the person has not changed since: take it out
/// (the current key is written by the normal apply). One that differs from what was recorded is theirs and stays.
pub(super) fn drop_old_key_entries(rec: &mut Record, state_dir: &Path) -> Vec<String> {
    let mut done = Vec::new();
    let mut gone = Vec::new();
    for entry in &rec.entries {
        let Entry::Mcp { path, format, key_path, written, .. } = entry else { continue };
        let segs: Vec<&str> = key_path.split('.').collect();
        let (parent, key) = segs.split_at(segs.len() - 1);
        if key[0] != crate::mcp_install::legacy::LEGACY_MCP_SERVER_NAME || written.is_null() {
            continue;
        }
        let fmt = format_of(format);
        let p = PathBuf::from(path);
        let Ok(text) = fs::read_to_string(&p) else { continue };
        let Ok(members) = edit::members(fmt, &text, parent) else { continue };
        match members.iter().find(|(k, _)| k == key[0]) {
            None => gone.push(entry.clone()),
            Some((_, v)) if v == written => {
                if edit::apply(fmt, &text, parent, &[Op::Remove { key: key[0].to_string() }]).and_then(|t| write_atomic(&p, &t)).is_ok() {
                    done.push(path.clone());
                    gone.push(entry.clone());
                }
            }
            Some(_) => {}
        }
    }
    if !gone.is_empty() {
        for e in &gone {
            rec.remove(e);
        }
        let _ = rec.save(state_dir);
    }
    done
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_recorded_old_key_entry_is_taken_out_only_if_unedited() {
        let old = serde_json::json!({"command": "C:/Program Files/Potato Workspace/puppet-master-mcp.exe"});
        for edited in [false, true] {
            let dir = std::env::temp_dir().join(format!("pm-oldkey-{}-{edited}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            let path = dir.join("mcp.json");
            let shown = if edited { serde_json::json!({"command": "C:/mine/other.exe"}) } else { old.clone() };
            fs::write(&path, format!("{{\"mcpServers\": {{\"puppet-master\": {shown}, \"other\": {{\"command\": \"node\"}}}}}}")).unwrap();
            let mut rec = Record {
                entries: vec![Entry::Mcp {
                    path: path.to_string_lossy().into_owned(),
                    format: "json".into(),
                    key_path: "mcpServers.puppet-master".into(),
                    file_created: false,
                    created_dirs: vec![],
                    backup: None,
                    written: old.clone(),
                    written_file_sha: String::new(),
                }],
            };
            let done = drop_old_key_entries(&mut rec, &dir);
            let text = fs::read_to_string(&path).unwrap();
            assert!(text.contains("\"other\""), "{text}");
            assert_eq!(text.contains("puppet-master"), edited, "edited={edited}: {text}");
            assert_eq!((done.len(), rec.entries.len()), if edited { (0, 1) } else { (1, 0) });
            let _ = fs::remove_dir_all(&dir);
        }
    }
}
