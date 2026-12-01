//! Real git, real temp folders: the file-by-file review of a turn and Put back.

use std::path::{Path, PathBuf};

use super::*;
use crate::checkpoints::{test_snapshot, TestKind};

struct Tmp(PathBuf);

impl Tmp {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("pm-ckpt-review-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        Tmp(dir)
    }
    fn p(&self) -> &Path {
        &self.0
    }
    fn write(&self, rel: &str, text: &str) {
        let path = self.0.join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }
    fn read(&self, rel: &str) -> Option<String> {
        std::fs::read_to_string(self.0.join(rel)).ok()
    }
}

impl Drop for Tmp {
    fn drop(&mut self) {
        // git object files are read-only on Windows.
        fn unlock(dir: &Path) {
            if let Ok(rd) = std::fs::read_dir(dir) {
                for e in rd.flatten() {
                    let p = e.path();
                    if p.is_dir() {
                        unlock(&p);
                    } else if let Ok(m) = std::fs::metadata(&p) {
                        let mut perms = m.permissions();
                        #[allow(clippy::permissions_set_readonly_false)]
                        perms.set_readonly(false);
                        let _ = std::fs::set_permissions(&p, perms);
                    }
                }
            }
        }
        unlock(&self.0);
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn snap(t: &Tmp, kind: TestKind, at: u64) -> String {
    match test_snapshot(t.p(), "p1", kind, None, at, &Limits::default()).expect("snapshot") {
        Snapshot::Created(c) => c.id,
        Snapshot::Unchanged(Some(c)) => c.id,
        Snapshot::Unchanged(None) => panic!("no checkpoint"),
    }
}

/// A turn that edits `a.txt`, adds `new.txt` and deletes `gone.txt`; `keep.txt` is untouched.
fn one_turn() -> (Tmp, String) {
    let t = Tmp::new();
    t.write("a.txt", "one\n");
    t.write("gone.txt", "bye\n");
    t.write("keep.txt", "same\n");
    let before = snap(&t, TestKind::Before, 1_000);
    t.write("a.txt", "two\n");
    t.write("new.txt", "made by the agent\n");
    std::fs::remove_file(t.p().join("gone.txt")).unwrap();
    snap(&t, TestKind::After, 2_000);
    (t, before)
}

fn go(t: &Tmp, before: &str, path: &str) -> Result<PutBackReport, CheckpointError> {
    put_back(t.p(), "p1", before, path, false, 3_000, &Limits::default(), false)
}

#[test]
fn the_review_lists_the_files_of_the_last_turn_with_content_ids() {
    let (t, before) = one_turn();
    let review = turn_review(t.p(), "p1").unwrap().expect("a review");
    assert_eq!(review.before_id, before);
    let names: Vec<(&str, &str)> = review.files.iter().map(|f| (f.path.as_str(), f.status.as_str())).collect();
    assert_eq!(names, vec![("a.txt", "M"), ("gone.txt", "D"), ("new.txt", "A")]);
    assert!(review.files.iter().find(|f| f.path == "a.txt").unwrap().blob.len() >= 40);
    assert!(review.files.iter().find(|f| f.path == "gone.txt").unwrap().blob.is_empty());
}

#[test]
fn no_review_when_the_turn_changed_nothing() {
    let t = Tmp::new();
    t.write("a.txt", "one\n");
    snap(&t, TestKind::Before, 1_000);
    snap(&t, TestKind::After, 2_000);
    assert!(turn_review(t.p(), "p1").unwrap().expect("a review").files.is_empty());
}

#[test]
fn put_back_returns_only_that_file_and_undo_brings_the_agents_version_back() {
    let (t, before) = one_turn();
    let report = go(&t, &before, "a.txt").unwrap();
    assert_eq!(report.action, "written");
    assert_eq!(t.read("a.txt").as_deref(), Some("one\n"));
    // The other files of the turn stay as the agent left them.
    assert_eq!(t.read("new.txt").as_deref(), Some("made by the agent\n"));
    assert!(t.read("gone.txt").is_none());
    // Undo: the file comes back from the safety checkpoint.
    let safety = report.safety_id.expect("a safety checkpoint");
    let undone = go(&t, &safety, "a.txt").unwrap();
    assert_eq!(undone.action, "written");
    assert_eq!(t.read("a.txt").as_deref(), Some("two\n"));
}

#[test]
fn put_back_of_a_deleted_file_writes_it_again() {
    let (t, before) = one_turn();
    let report = go(&t, &before, "gone.txt").unwrap();
    assert_eq!(report.action, "written");
    assert_eq!(t.read("gone.txt").as_deref(), Some("bye\n"));
}

#[test]
fn put_back_of_a_file_the_agent_created_removes_only_that_file() {
    let (t, before) = one_turn();
    // Someone else's file made after the turn: never touched.
    t.write("mine.txt", "not the agent's\n");
    let report = go(&t, &before, "new.txt").unwrap();
    assert_eq!(report.action, "removed");
    assert!(t.read("new.txt").is_none());
    assert_eq!(t.read("mine.txt").as_deref(), Some("not the agent's\n"));
    assert_eq!(t.read("keep.txt").as_deref(), Some("same\n"));
}

#[test]
fn put_back_refuses_a_file_the_turn_did_not_change() {
    let (t, before) = one_turn();
    t.write("mine.txt", "not the agent's\n");
    assert!(go(&t, &before, "mine.txt").is_err());
    assert!(go(&t, &before, "keep.txt").is_err());
    assert_eq!(t.read("mine.txt").as_deref(), Some("not the agent's\n"));
}

#[test]
fn put_back_never_leaves_the_project_folder() {
    let (t, before) = one_turn();
    let outside = t.p().parent().unwrap().join(format!("pm-outside-{}.txt", uuid::Uuid::new_v4()));
    std::fs::write(&outside, "outside").unwrap();
    for bad in ["../outside.txt", "..", "/etc/passwd", "C:/Windows/win.ini", "a/../../x", "a\\b", ""] {
        assert!(go(&t, &before, bad).is_err(), "{bad} must be refused");
    }
    let absolute = outside.to_string_lossy().replace('\\', "/");
    assert!(go(&t, &before, &absolute).is_err());
    assert_eq!(std::fs::read_to_string(&outside).unwrap(), "outside");
    let _ = std::fs::remove_file(outside);
}

#[test]
fn put_back_is_refused_while_the_agent_works() {
    let (t, before) = one_turn();
    let err = put_back(t.p(), "p1", &before, "a.txt", true, 3_000, &Limits::default(), false).unwrap_err();
    assert!(matches!(err, CheckpointError::Running));
    assert_eq!(t.read("a.txt").as_deref(), Some("two\n"));
}

#[test]
fn put_back_with_an_unknown_save_point_is_refused() {
    let (t, _) = one_turn();
    assert!(matches!(go(&t, "999", "a.txt").unwrap_err(), CheckpointError::NotFound));
}

/// The agent's status flickered to idle mid-turn: two "after" points for one turn. The file made before the flicker is still the turn's.
#[test]
fn a_file_made_before_a_mid_turn_after_point_stays_in_the_review_as_added() {
    let t = Tmp::new();
    t.write("a.txt", "one\n");
    let before = snap(&t, TestKind::Before, 1_000);
    t.write("b.txt", "hello\n");
    snap(&t, TestKind::After, 2_000);
    t.write("a.txt", "one\nline3\n");
    snap(&t, TestKind::After, 3_000);
    let review = turn_review(t.p(), "p1").unwrap().expect("a review");
    assert_eq!(review.before_id, before);
    let names: Vec<(&str, &str)> = review.files.iter().map(|f| (f.path.as_str(), f.status.as_str())).collect();
    assert_eq!(names, vec![("a.txt", "M"), ("b.txt", "A")]);
}

/// "Undo last turn" puts the files back to the turn's start: the review is gone, and the "Before undo" row exists even
/// though the files equalled the newest save point (so the dialog's promise is true).
#[test]
fn undoing_the_turn_clears_the_review_and_saves_a_before_undo_row() {
    let (t, before) = one_turn();
    let report = super::super::engine::restore(t.p(), "p1", &before, false, 3_000, &Limits::default()).unwrap();
    assert!(report.paths.contains(&"new.txt".to_string()) && report.paths.contains(&"a.txt".to_string()));
    let items = super::super::engine::list(t.p(), "p1").unwrap();
    let safety = items.iter().find(|c| Some(&c.id) == report.safety_id.as_ref()).expect("safety row");
    assert_eq!(safety.kind, "undo");
    assert_eq!(safety.restored_to, before);
    // The row counts what the restore changed (new.txt and a.txt), not zero.
    assert!(safety.files >= 2, "files: {}", safety.files);
    assert!(report.safety_made.is_some());
    let gone = turn_review(t.p(), "p1").unwrap().expect("a review that says undone");
    assert!(gone.undone_at_ms == Some(3_000) && gone.files.is_empty());
    // A file of the turn is on disk again: not undone any more.
    t.write("new.txt", "made by the agent\n");
    let shown = turn_review(t.p(), "p1").unwrap().unwrap();
    assert!(shown.undone_at_ms.is_none() && !shown.files.is_empty());
    std::fs::remove_file(t.p().join("new.txt")).unwrap();
    // Undo of the undo: the turn is back, and so is its review.
    super::super::engine::restore(t.p(), "p1", report.safety_id.as_ref().unwrap(), false, 4_000, &Limits::default()).unwrap();
    assert!(turn_review(t.p(), "p1").unwrap().unwrap().undone_at_ms.is_none());
}

/// Undo last turn, then a turn that only reads: undoing THAT turn must not bring the first undone edit back.
#[test]
fn a_read_only_turn_after_an_undo_starts_from_the_files_as_they_are() {
    let (t, before) = one_turn();
    super::super::engine::restore(t.p(), "p1", &before, false, 3_000, &Limits::default()).unwrap();
    assert_eq!(t.read("a.txt").as_deref(), Some("one
"));
    let before2 = snap(&t, TestKind::Before, 4_000);
    snap(&t, TestKind::After, 5_000);
    let items = super::super::engine::list(t.p(), "p1").unwrap();
    let (start, _) = super::super::engine::latest_turn(&items).unwrap();
    assert_eq!(start.id, before2, "the read-only turn starts at its own Before row");
    super::super::engine::restore(t.p(), "p1", &start.id, false, 6_000, &Limits::default()).unwrap();
    assert_eq!(t.read("a.txt").as_deref(), Some("one
"));
    assert!(t.read("new.txt").is_none());
}

/// A Put back keeps the review of the other files of the turn.
#[test]
fn put_back_does_not_clear_the_review() {
    let (t, before) = one_turn();
    go(&t, &before, "new.txt").unwrap();
    assert!(turn_review(t.p(), "p1").unwrap().is_some());
}

/// The review says what is on disk: a file reads "put back" only while the disk holds its pre-turn state, for an edited,
/// an added and a deleted file, with CRLF text and a `.gitattributes` in the folder.
#[test]
fn the_review_says_which_files_are_put_back_on_disk() {
    for attributes in [None, Some("* text eol=crlf\n")] {
        let t = Tmp::new();
        if let Some(rules) = attributes {
            t.write(".gitattributes", rules);
        }
        t.write("a.txt", "one\r\n");
        t.write("gone.txt", "bye\r\n");
        let before = snap(&t, TestKind::Before, 1_000);
        t.write("a.txt", "one\r\ntwo\r\n");
        t.write("new.txt", "made\r\n");
        std::fs::remove_file(t.p().join("gone.txt")).unwrap();
        let after = snap(&t, TestKind::After, 2_000);
        let flags = || -> Vec<bool> { turn_review(t.p(), "p1").unwrap().unwrap().files.iter().map(|f| f.put_back).collect() };
        assert_eq!(flags(), vec![false, false, false], "{attributes:?}");
        for path in ["a.txt", "gone.txt", "new.txt"] {
            go(&t, &before, path).unwrap();
        }
        assert_eq!(flags(), vec![true, true, true], "{attributes:?}");
        // Undo after a reload: the end of the turn brings the agent's version back.
        for path in ["a.txt", "gone.txt", "new.txt"] {
            go(&t, &after, path).unwrap();
        }
        assert_eq!(flags(), vec![false, false, false], "{attributes:?}");
        assert!(t.read("a.txt").unwrap().contains("two"));
        assert!(t.read("gone.txt").is_none());
    }
}

// ---- R23-2: a turn that changed nothing is still the latest turn ----

use crate::checkpoints::runtime::{Env, PaneFacts, Runtime, Settings};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};

/// A live pane with the tracker's turn numbers, on a clock the test moves.
struct Pane {
    dir: String,
    now: AtomicU64,
    turn: AtomicU32,
}

impl Env for Pane {
    fn pane(&self, _: &str) -> Option<PaneFacts> {
        Some(PaneFacts { cwd: self.dir.clone(), agent_type: "opencode".into(), status: "idle".into() })
    }
    fn settings(&self) -> Settings {
        Settings { enabled: true, keep: 50 }
    }
    fn now_ms(&self) -> u64 {
        self.now.load(Ordering::SeqCst)
    }
    fn agent_takes_part(&self, _: &str) -> bool {
        true
    }
    fn turn_hint(&self, _: &str, _: TestKind) -> Option<u32> {
        Some(self.turn.load(Ordering::SeqCst))
    }
}

/// One short turn (seconds apart, as seen live), `work` being what the agent does in it.
fn short_turn(rt: &Runtime, env: &Pane, work: impl FnOnce()) -> u64 {
    env.turn.fetch_add(1, Ordering::SeqCst);
    env.now.fetch_add(1_000, Ordering::SeqCst);
    let started = env.now_ms();
    rt.capture("p1", TestKind::Before, None);
    work();
    env.now.fetch_add(1_000, Ordering::SeqCst);
    rt.capture("p1", TestKind::After, None);
    started
}

fn live_pane(t: &Tmp) -> (std::sync::Arc<Pane>, Runtime) {
    let env = std::sync::Arc::new(Pane { dir: t.p().to_string_lossy().into(), now: AtomicU64::new(100_000), turn: AtomicU32::new(0) });
    (env.clone(), Runtime::new(env))
}

#[test]
fn a_later_turn_that_changed_nothing_never_shows_an_older_turn() {
    for with_git in [false, true] {
        let t = Tmp::new();
        if with_git {
            assert!(crate::proc_util::hidden_command("git").args(["init", "-q"]).current_dir(t.p()).status().unwrap().success());
        }
        t.write("t.txt", "tea: green\n");
        let (env, rt) = live_pane(&t);
        let started = short_turn(&rt, &env, || t.write("t.txt", "tea: oolong\n"));
        assert_eq!(rt.turn_review("p1").unwrap().expect("turn 1").files.len(), 1);
        assert_eq!(rt.turn_changes("p1", started).unwrap().unwrap().len(), 1, "git {with_git}");

        let started = short_turn(&rt, &env, || {});
        assert!(rt.turn_review("p1").unwrap().expect("a review").files.is_empty(), "read-only turn, git {with_git}");
        assert!(rt.turn_changes("p1", started).unwrap().unwrap().is_empty());
        assert!(rt.last_turn_patch("p1", 10_000).unwrap().is_none());

        // Changed outside the chat, then another read-only turn: not the agent's.
        t.write("t.txt", "tea: black\n");
        std::fs::remove_file(t.p().join("t.txt")).unwrap();
        t.write("mine.txt", "mine\n");
        let started = short_turn(&rt, &env, || {});
        assert!(rt.turn_review("p1").unwrap().expect("a review").files.is_empty(), "outside change, git {with_git}");
        assert!(rt.turn_changes("p1", started).unwrap().unwrap().is_empty());
        // "Undo last turn" of a turn that changed nothing touches nothing, and never reaches back to an older one.
        rt.undo_last_turn("p1").unwrap();
        assert!(t.read("t.txt").is_none());
        assert_eq!(t.read("mine.txt").as_deref(), Some("mine\n"));
    }
}

/// The person edits a file seconds after a turn ended and sends the next prompt: the edit is not the next turn's.
#[test]
fn an_edit_between_two_quick_turns_is_not_credited_to_the_agent() {
    let t = Tmp::new();
    t.write("a.txt", "one\n");
    t.write("b.txt", "b\n");
    let (env, rt) = live_pane(&t);
    short_turn(&rt, &env, || t.write("a.txt", "two\n"));
    t.write("b.txt", "edited by me\n");
    short_turn(&rt, &env, || t.write("a.txt", "three\n"));
    let names: Vec<String> = rt.turn_review("p1").unwrap().unwrap().files.into_iter().map(|f| f.path).collect();
    assert_eq!(names, vec!["a.txt"]);
}

// ---- R23-3: newer content is never replaced without a confirm ----

fn force(t: &Tmp, before: &str, path: &str) -> Result<PutBackReport, CheckpointError> {
    put_back(t.p(), "p1", before, path, false, 4_000, &Limits::default(), true)
}

/// Edited, created and deleted by the agent, then changed by someone else (CRLF text too): refused until forced, and the
/// forced Put back can be undone back to the newer content.
#[test]
fn put_back_asks_before_replacing_content_changed_after_the_turn() {
    for ending in ["\n", "\r\n"] {
        let t = Tmp::new();
        let line = |s: &str| format!("{s}{ending}");
        t.write("a.txt", &line("one"));
        t.write("gone.txt", &line("bye"));
        let before = snap(&t, TestKind::Before, 1_000);
        t.write("a.txt", &line("two"));
        t.write("new.txt", &line("made"));
        std::fs::remove_file(t.p().join("gone.txt")).unwrap();
        snap(&t, TestKind::After, 2_000);
        for path in ["a.txt", "gone.txt", "new.txt"] {
            t.write(path, &line("mine, newer"));
        }
        let review = turn_review(t.p(), "p1").unwrap().unwrap();
        assert!(review.files.iter().all(|f| f.changed_since && !f.put_back), "{ending:?}");
        for path in ["a.txt", "gone.txt", "new.txt"] {
            assert!(matches!(go(&t, &before, path), Err(CheckpointError::ChangedSince(_))), "{path} {ending:?}");
            assert_eq!(t.read(path), Some(line("mine, newer")), "{path} must be left alone");
            let report = force(&t, &before, path).unwrap();
            // Undo of the forced Put back brings the newer content back without asking: the disk holds the turn's start.
            go(&t, report.safety_id.as_ref().unwrap(), path).unwrap();
            assert_eq!(t.read(path), Some(line("mine, newer")), "{path}");
        }
        // Deleted by the person after the turn: writing it again asks too.
        std::fs::remove_file(t.p().join("a.txt")).unwrap();
        assert!(matches!(go(&t, &before, "a.txt"), Err(CheckpointError::ChangedSince(_))));
        assert!(t.read("a.txt").is_none());
    }
}

/// The Undo of a Put back must not write over what the person typed in between.
#[test]
fn undo_of_a_put_back_asks_when_the_file_changed_in_between() {
    let (t, before) = one_turn();
    let report = go(&t, &before, "a.txt").unwrap();
    t.write("a.txt", "mine, newer\n");
    assert!(matches!(go(&t, report.safety_id.as_ref().unwrap(), "a.txt"), Err(CheckpointError::ChangedSince(_))));
    assert_eq!(t.read("a.txt").as_deref(), Some("mine, newer\n"));
}

/// A file that grew past the size limit has no safety copy: even a confirmed Put back leaves it.
#[test]
fn a_file_too_big_for_the_safety_copy_is_never_replaced() {
    let (t, before) = one_turn();
    t.write("a.txt", &"x".repeat(2_000));
    let small = Limits { max_file_bytes: 1_000, ..Limits::default() };
    assert!(put_back(t.p(), "p1", &before, "a.txt", false, 4_000, &small, true).is_err());
    super::super::engine::restore(t.p(), "p1", &before, false, 5_000, &small).unwrap();
    assert_eq!(t.read("a.txt").unwrap().len(), 2_000);
}

/// Undo of the whole turn: edits made afterwards (also to files the agent never touched) are named, nothing is written
/// until it is forced, and the Undo of that undo needs no confirm.
#[test]
fn undoing_the_turn_asks_before_replacing_later_edits() {
    let t = Tmp::new();
    t.write("a.txt", "one\n");
    t.write("other.txt", "o\n");
    let (env, rt) = live_pane(&t);
    short_turn(&rt, &env, || t.write("a.txt", "two\n"));
    t.write("a.txt", "mine\n");
    t.write("other.txt", "also mine\n");
    let Err(CheckpointError::ChangedSince(files)) = rt.undo_last_turn("p1") else { panic!("must ask") };
    assert_eq!(files, vec!["a.txt", "other.txt"]);
    assert_eq!(t.read("a.txt").as_deref(), Some("mine\n"));
    assert!(rt.list("p1").unwrap().iter().all(|c| c.kind != "undo"), "a refused undo leaves no row");
    let start = crate::checkpoints::runtime::last_turn_start(&rt.list("p1").unwrap()).unwrap().id.clone();
    let report = rt.restore_with("p1", &start, true).unwrap();
    assert_eq!(t.read("a.txt").as_deref(), Some("one\n"));
    rt.restore("p1", report.safety_id.as_ref().unwrap()).unwrap();
    assert_eq!(t.read("a.txt").as_deref(), Some("mine\n"));
}

/// The second turn changed files while its "before" equalled the first turn's end: Undo starts there.
#[test]
fn undo_of_a_turn_without_its_own_before_point_starts_at_the_previous_end() {
    let t = Tmp::new();
    t.write("a.txt", "one\n");
    let (env, rt) = live_pane(&t);
    short_turn(&rt, &env, || t.write("a.txt", "two\n"));
    short_turn(&rt, &env, || t.write("a.txt", "three\n"));
    rt.undo_last_turn("p1").unwrap();
    assert_eq!(t.read("a.txt").as_deref(), Some("two\n"));
    assert!(rt.turn_review("p1").unwrap().unwrap().undone_at_ms.is_some());
}

/// Review Desk's questions, with turns numbered as in the app: the second turn has no start point of its own.
#[test]
fn only_the_undone_turn_leaves_the_desk() {
    let t = Tmp::new();
    t.write("a.txt", "one
");
    let (env, rt) = live_pane(&t);
    let first = short_turn(&rt, &env, || t.write("a.txt", "two
"));
    let end_of_first = rt.last_after_id("p1").expect("end of turn 1");
    env.now.fetch_add(60_000, Ordering::SeqCst);
    let second = short_turn(&rt, &env, || t.write("n.txt", "new
"));
    assert!(super::undone_turns(t.p(), "p1", &[first, second]).is_empty());
    assert_ne!(rt.last_after_id("p1"), Some(end_of_first.clone()));
    rt.undo_last_turn("p1").unwrap();
    assert_eq!(t.read("a.txt").as_deref(), Some("two
"));
    assert_eq!(super::undone_turns(t.p(), "p1", &[first, second]), [second]);
    assert_eq!(rt.last_after_id("p1"), Some(end_of_first));
}
