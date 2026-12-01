//! The worktree helpers that need only git, processes and files. The app's `worktrees` re-exports them under their old names;
//! the folder, PR and service rows stay in the app (they read its panes and checks).

pub mod error;
pub mod git;
pub mod harden;
pub mod holders;
pub mod preset;
pub mod proc;

/// The origin project a working directory belongs to, when it lies inside
/// `<project>/.potato-workspace/worktrees/<name>/...`.
pub fn origin_of_cwd(cwd: &str) -> Option<String> {
    let normalized = cwd.replace('\\', "/");
    let marker = "/.potato-workspace/worktrees/";
    let at = normalized.find(marker)?;
    let origin = &normalized[..at];
    if origin.is_empty() {
        None
    } else {
        // keep the platform spelling the caller used for the prefix
        Some(cwd[..at].to_string())
    }
}
