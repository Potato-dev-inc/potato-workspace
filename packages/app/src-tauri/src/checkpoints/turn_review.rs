//! File-by-file review of the latest finished turn: which files it changed, and "Put back" for one of them.
//!
//! Put back returns ONE file to the state it had at the start of the turn (the checkpoint taken before it).
//! It only ever touches a path that differs between that checkpoint and the disk right now, always inside the
//! project folder, and it saves the current files as a checkpoint first, so Put back can itself be undone
//! (the undo bar puts the file back from that safety checkpoint). A file the checkpoints never tracked
//! (ignored, oversized, outside the folder) is never written or deleted. A file holding something newer than the turn
//! left (someone edited, made or deleted it since) is only replaced when the caller says so (`force`).

use std::path::Path;

use serde::Serialize;

use super::engine::{
    before_of, blob_ids, changes_between, disk_blob_ids, index_path, latest_turn, list_in, lock_for, name_status, prepare,
    remove_file_forced, safe_relative, snapshot_locked, unsaved, Checkpoint, CheckpointError, FileChange, Kind, Limits, Snapshot,
};
use super::git::{git_available, Shadow};

/// Files listed for one turn; more are cut (`truncated` says so).
const MAX_FILES: usize = 300;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewFile {
    pub path: String,
    /// `A` added, `M` modified, `D` deleted.
    pub status: String,
    pub added: u32,
    pub deleted: u32,
    pub binary: bool,
    /// The file's content id at the end of the turn (empty for a deleted file). "Changed since you looked" compares it.
    pub blob: String,
    /// The disk holds the file as it was before the turn (a Put back, or the same by hand): the turn's change is gone.
    pub put_back: bool,
    /// The disk holds neither the turn's start nor its end: the file was changed afterwards.
    pub changed_since: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnReview {
    pub turn: u32,
    /// The checkpoint the turn started from: Put back returns a file to it.
    pub before_id: String,
    pub after_id: String,
    pub files: Vec<ReviewFile>,
    /// More files changed than are listed.
    pub truncated: bool,
    /// Set when "Undo last turn" or a restore took this turn back and none of its work is on disk (`files` is then empty).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub undone_at_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PutBackReport {
    /// The checkpoint of the files as they were before Put back (what Undo returns the file from).
    pub safety_id: Option<String>,
    /// `written` (the old content is back), `removed` (the agent created it, so it is gone) or `nothing` (it already matched).
    pub action: String,
}

/// The files the newest finished turn of `pane` changed (an empty list: it changed nothing). `None`: no before/after
/// pair (never snapshotted, or the turn is still running for the first time).
pub fn turn_review(project: &Path, pane: &str) -> Result<Option<TurnReview>, CheckpointError> {
    if !git_available() {
        return Err(CheckpointError::GitMissing);
    }
    let shadow = Shadow::new(project);
    if !shadow.exists() {
        return Ok(None);
    }
    let items = list_in(&shadow, pane)?;
    let Some((before, after)) = latest_turn(&items) else { return Ok(None) };
    // A read-only turn is still a review, with no files: "none" would send the side panel back to the chat's older writes.
    let changes = changes_between(&shadow, &before.tree, &after.tree)?;
    if let Some(at) = undone_at(&shadow, &items, before, after, &changes)? {
        let (turn, before_id, after_id) = (after.turn, before.id.clone(), after.id.clone());
        return Ok(Some(TurnReview { turn, before_id, after_id, files: Vec::new(), truncated: false, undone_at_ms: Some(at) }));
    }
    let truncated = changes.len() > MAX_FILES;
    let kept: Vec<_> = changes.into_iter().take(MAX_FILES).collect();
    let blobs = blob_ids(&shadow, &after.tree, kept.iter().filter(|c| c.status != "D").map(|c| c.path.as_str()))?;
    let old = blob_ids(&shadow, &before.tree, kept.iter().filter(|c| c.status != "A").map(|c| c.path.as_str()))?;
    let disk = disk_blob_ids(&shadow, kept.iter().map(|c| c.path.as_str()))?;
    let files = kept
        .into_iter()
        .map(|c| {
            let blob = blobs.get(&c.path).cloned().unwrap_or_default();
            // `old != after` keeps a mode-only change from reading as put back.
            let put_back = disk.get(&c.path) == old.get(&c.path) && old.get(&c.path) != blobs.get(&c.path);
            let changed_since = disk.get(&c.path) != old.get(&c.path) && disk.get(&c.path) != blobs.get(&c.path);
            ReviewFile { path: c.path, status: c.status, added: c.added, deleted: c.deleted, binary: c.binary, blob, put_back, changed_since }
        })
        .collect();
    Ok(Some(TurnReview { turn: after.turn, before_id: before.id.clone(), after_id: after.id.clone(), files, truncated, undone_at_ms: None }))
}

/// The restore that left the files without this turn: `Some` when the save points say they were put back to (or before)
/// its start by "Undo last turn" or a restore. A Put back's safety point carries no target, so it never counts.
fn undo_of<'a>(items: &'a [Checkpoint], before: &Checkpoint, after: &Checkpoint) -> Option<&'a Checkpoint> {
    let id = |s: &str| s.parse::<u64>().unwrap_or(0);
    // Each restore after the turn, with whether the turn was already undone when its safety point was taken.
    let mut seen: Vec<(u64, bool)> = Vec::new();
    let (mut undone, mut last) = (false, None);
    for c in items.iter().filter(|c| id(&c.id) > id(&after.id) && c.kind == "undo" && !c.restored_to.is_empty()) {
        seen.push((id(&c.id), undone));
        let to = id(&c.restored_to);
        // A target made after the turn holds the files as they were then: undone or not, as at that moment.
        undone = to <= id(&before.id) || (to > id(&after.id) && seen.iter().find(|(at, _)| *at >= to).is_some_and(|(_, u)| *u));
        last = Some(c);
    }
    last.filter(|_| undone)
}

/// When the turn was undone, and only if the disk agrees: every file it changed is as before the turn, or as the last
/// restore left it, and none holds what the turn left. A file a restore could not write, or one changed to something
/// else since, keeps the turn in review.
fn undone_at(shadow: &Shadow, items: &[Checkpoint], before: &Checkpoint, after: &Checkpoint, changes: &[FileChange]) -> Result<Option<u64>, CheckpointError> {
    let Some(undo) = undo_of(items, before, after).filter(|_| !changes.is_empty()) else { return Ok(None) };
    let target = items.iter().find(|c| c.id == undo.restored_to);
    // In pieces: Windows limits how long one git command line can be.
    for piece in changes.chunks(100) {
        let paths = || piece.iter().map(|c| c.path.as_str());
        let old = blob_ids(shadow, &before.tree, paths())?;
        let new = blob_ids(shadow, &after.tree, paths())?;
        let left = target.map(|t| blob_ids(shadow, &t.tree, paths())).transpose()?;
        let disk = disk_blob_ids(shadow, paths())?;
        let gone = paths().all(|p| disk.get(p) != new.get(p) && (disk.get(p) == old.get(p) || left.as_ref().is_some_and(|l| disk.get(p) == l.get(p))));
        if !gone {
            return Ok(None);
        }
    }
    Ok(Some(undo.at_ms))
}

fn is_undone(shadow: &Shadow, items: &[Checkpoint], before: &Checkpoint, after: &Checkpoint) -> bool {
    // Asked first: it needs no git call, and most turns were never restored.
    if undo_of(items, before, after).is_none() {
        return false;
    }
    // An unreadable answer is "not undone": the work stays listed.
    changes_between(shadow, &before.tree, &after.tree)
        .and_then(|changes| undone_at(shadow, items, before, after, &changes))
        .is_ok_and(|at| at.is_some())
}

/// Of the turns of `pane` that started at `starts`, those that were undone (Review Desk does not list them).
pub fn undone_turns(project: &Path, pane: &str, starts: &[u64]) -> Vec<u64> {
    let shadow = Shadow::new(project);
    if !git_available() || !shadow.exists() {
        return Vec::new();
    }
    let Ok(items) = list_in(&shadow, pane) else { return Vec::new() };
    let gone = |started: u64| {
        let before = before_of(&items, started)?;
        let end = items.iter().find(|c| c.kind == "after" && c.at_ms > started)?;
        // The last end point of that turn: an agent that flickered to idle left earlier ones.
        let after = items.iter().rev().find(|c| c.kind == "after" && c.turn == end.turn)?;
        Some(is_undone(&shadow, &items, before, after))
    };
    starts.iter().copied().filter(|s| gone(*s) == Some(true)).collect()
}

/// The newest end-of-turn save point whose turn was not undone (the end of the work Review Desk shows).
pub fn last_standing_after(project: &Path, pane: &str) -> Option<String> {
    let shadow = Shadow::new(project);
    let items = list_in(&shadow, pane).ok()?;
    let mut upto = items.len();
    loop {
        let at = items[..upto].iter().rposition(|c| c.kind == "after")?;
        match latest_turn(&items[..=at]) {
            Some((before, after)) if is_undone(&shadow, &items, before, after) => {
                upto = items.iter().position(|c| c.kind == "after" && c.turn == after.turn)?;
            }
            _ => return Some(items[at].id.clone()),
        }
    }
}

/// Whether `rel` stays inside the work tree once the folders on its way are resolved (a link out of the folder is refused).
fn stays_inside(work_tree: &Path, rel: &Path) -> bool {
    let Ok(root) = work_tree.canonicalize() else { return false };
    let mut dir = work_tree.join(rel);
    // The nearest folder that exists is the one a link could redirect.
    while !dir.exists() {
        match dir.parent() {
            Some(p) => dir = p.to_path_buf(),
            None => return false,
        }
    }
    let Ok(real) = dir.canonicalize() else { return false };
    real.starts_with(&root)
}

/// Biggest diff of one file the review shows.
const PATCH_MAX_BYTES: usize = 300_000;

/// The unified diff of one file between two checkpoints of `pane` (what the turn did to it). Empty when it did not change.
pub fn file_patch(project: &Path, pane: &str, from_id: &str, to_id: &str, path: &str) -> Result<String, CheckpointError> {
    if !git_available() {
        return Err(CheckpointError::GitMissing);
    }
    let shadow = Shadow::new(project);
    if !shadow.exists() {
        return Err(CheckpointError::NotFound);
    }
    let items = list_in(&shadow, pane)?;
    let from = items.iter().find(|c| c.id == from_id).ok_or(CheckpointError::NotFound)?;
    let to = items.iter().find(|c| c.id == to_id).ok_or(CheckpointError::NotFound)?;
    super::engine::patch_between_trees(project, &from.tree, &to.tree, path, PATCH_MAX_BYTES).map(|(patch, _)| patch)
}

/// Return the file `path` to its state in checkpoint `before_id`. Refused while the pane is working, and with
/// `ChangedSince` when newer content would be replaced and `force` is off.
#[allow(clippy::too_many_arguments)]
pub fn put_back(
    project: &Path,
    pane: &str,
    before_id: &str,
    path: &str,
    pane_running: bool,
    now_ms: u64,
    limits: &Limits,
    force: bool,
) -> Result<PutBackReport, CheckpointError> {
    if pane_running {
        return Err(CheckpointError::Running);
    }
    let Some(rel) = safe_relative(path).filter(|_| !path.contains('\\')) else {
        return Err(CheckpointError::Other("That file name is not allowed.".into()));
    };
    let shadow = prepare(project)?;
    let gate = lock_for(&shadow);
    let _held = gate.lock();
    let items = list_in(&shadow, pane)?;
    let target = items.iter().find(|c| c.id == before_id).ok_or(CheckpointError::NotFound)?.clone();
    if !stays_inside(&shadow.work_tree, &rel) {
        return Err(CheckpointError::Other("That file is outside the project folder.".into()));
    }
    // Only a file the newest turn changed: a file the agent never touched (or one made later by someone else) is not ours to move.
    let (turn_before, turn_after) = latest_turn(&items).ok_or(CheckpointError::NotFound)?;
    if !changes_between(&shadow, &turn_before.tree, &turn_after.tree)?.iter().any(|c| c.path == path) {
        return Err(CheckpointError::Other("The agent did not change that file in its last turn.".into()));
    }
    if !force {
        // Replaceable without asking: the disk already says what is wanted, or still holds what this turn started or
        // ended with. A save point from before the latest turn ended (an old list, an old Undo) always asks.
        let number = |c: &Checkpoint| c.id.parse::<u64>().unwrap_or(0);
        let current_pair = target.id == turn_before.id || number(&target) >= number(turn_after);
        let disk = disk_blob_ids(&shadow, std::iter::once(path))?.remove(path);
        let holds = |tree: &str| -> Result<bool, CheckpointError> { Ok(blob_ids(&shadow, tree, std::iter::once(path))?.remove(path) == disk) };
        if !holds(&target.tree)? && !(current_pair && (holds(&turn_before.tree)? || holds(&turn_after.tree)?)) {
            return Err(CheckpointError::ChangedSince(vec![path.to_string()]));
        }
    }
    let safety = snapshot_locked(&shadow, pane, Kind::Undo, None, now_ms, limits, None)?;
    let safety_id = match &safety {
        Snapshot::Created(c) => Some(c.id.clone()),
        Snapshot::Unchanged(c) => c.as_ref().map(|c| c.id.clone()),
    };
    let index = index_path(&shadow, pane);
    // The index mirrors the disk after the safety snapshot, so this tree is "what is there now".
    let current = shadow.run(&["write-tree"], Some(&index), None, &[])?.text();
    let status = name_status(&shadow, &current, &target.tree)?.into_iter().find(|(_, p)| p == path).map(|(s, _)| s);
    let abs = shadow.work_tree.join(&rel);
    if status.is_some() && !unsaved(&shadow, &current, std::iter::once(path), limits)?.is_empty() {
        return Err(CheckpointError::Other("That file is too big to save a copy of first, so it was left as it is.".into()));
    }
    let action = match status {
        None => "nothing",
        // In the folder now, not in the checkpoint: the agent created it. It is a file the checkpoints track
        // (an ignored file is in neither tree), so removing it takes back only what the turn added.
        Some('D') => {
            remove_file_forced(&abs).map_err(|_| CheckpointError::Other("Could not remove that file. Is it open in another program?".into()))?;
            shadow.run(&["--literal-pathspecs", "update-index", "--force-remove", "--", path], Some(&index), None, &[])?;
            let mut dir = abs.parent().map(Path::to_path_buf);
            while let Some(d) = dir {
                if d == shadow.work_tree || std::fs::remove_dir(&d).is_err() {
                    break;
                }
                dir = d.parent().map(Path::to_path_buf);
            }
            "removed"
        }
        Some(kind) => {
            let listing = shadow.run(&["--literal-pathspecs", "ls-tree", "-z", target.tree.as_str(), "--", path], None, None, &[])?;
            let line = String::from_utf8_lossy(listing.stdout.split(|b| *b == 0).next().unwrap_or_default()).to_string();
            let (meta, name) = line.split_once('\t').ok_or(CheckpointError::NotFound)?;
            let mut fields = meta.split_whitespace();
            let (Some(mode), Some(object_kind), Some(object)) = (fields.next(), fields.next(), fields.next()) else {
                return Err(CheckpointError::NotFound);
            };
            if name != path || object_kind != "blob" {
                return Err(CheckpointError::Other("That file cannot be put back.".into()));
            }
            if kind == 'T' {
                let _ = remove_file_forced(&abs);
            }
            let info = format!("{mode},{object},{path}");
            shadow.run(&["--literal-pathspecs", "update-index", "--add", "--cacheinfo", info.as_str()], Some(&index), None, &[])?;
            shadow
                .run(&["--literal-pathspecs", "checkout-index", "-f", "--", path], Some(&index), None, &[])
                .map_err(|_| CheckpointError::Other("Could not write that file. Is it open in another program?".into()))?;
            "written"
        }
    };
    Ok(PutBackReport { safety_id, action: action.into() })
}

#[cfg(test)]
#[path = "turn_review_tests.rs"]
mod tests;
