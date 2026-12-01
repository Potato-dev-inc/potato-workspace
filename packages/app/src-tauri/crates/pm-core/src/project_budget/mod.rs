//! A budget for each project: how much a project may use in one day, next to the budgets of single agent runs
//! (`crate::budgets`). Off by default; a project with no limits is never held back.
//!
//! - Limits: turns a day, agent minutes a day, and optionally a share of the plan (percent) the agent's plan may
//!   have used. Each is optional.
//! - Counting: a turn counts when it starts, its minutes when it ends, whether or not the project has a limit yet
//!   (a limit set later sees the whole day). The day is the local calendar day; at midnight the counters start again.
//!   Nothing is sent anywhere.
//! - When a limit is reached the NEXT turn of a chat in that project does not start (the chat says why and the
//!   banner offers "Raise" / "Wait until tomorrow"). A turn that is running always finishes.
//!
//! `store` keeps the limits and the day's counters in one small file; `gate` decides; this file is the live
//! entry points the chat and the commands call.

mod gate;
mod store;
#[cfg(test)]
mod tests;

pub use gate::{Reached, Status};
#[cfg(test)]
use gate::judge;
pub use store::{Limits, Store};

use once_cell::sync::Lazy;

pub const FILE_NAME: &str = "project-budgets.json";
pub const MAX_TURNS: u32 = 10_000;
pub const MAX_MINUTES: u32 = 24 * 60;

static STORE: Lazy<Store> = Lazy::new(|| {
    if cfg!(any(test, feature = "test-util")) {
        Store::in_memory()
    } else {
        Store::at(&crate::app_paths::app_data_dir().join(FILE_NAME))
    }
});

/// A project as a key (same spelling rules as the project's pins and fences). A separate copy is never a project:
/// a chat in one counts against, and sets the limits of, the project the copy came from.
pub fn key_of(project: &str) -> String {
    let comparable = |p: &str| crate::project_path::comparable_project_path(std::path::Path::new(p));
    let mut key = comparable(project);
    if let Some(origin) = crate::acp::chat::trial::origin_of(std::path::Path::new(&key)) {
        key = comparable(&origin);
    }
    // After `comparable`, so the slashes and letter case of the copy's path do not matter.
    match crate::worktrees::origin_of_cwd(&key) {
        Some(origin) => comparable(&origin),
        None => key,
    }
}

pub fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

/// The highest "used" percent of the plan windows of this agent's sign-ins, from the last usage reading. `None`
/// when nothing is known (nothing is read or fetched here).
pub fn plan_percent_of(agent_id: &str) -> Option<f64> {
    crate::hooks::get().usage_plan_percent(agent_id)
}

pub fn limits(project: &str) -> Limits {
    STORE.limits(&key_of(project))
}

pub fn set_limits(project: &str, limits: Limits) {
    STORE.set_limits(&key_of(project), limits.clamped());
}

/// Where the project stands today. `plan_percent` is the agent's plan use, when known.
pub fn status(project: &str, plan_percent: Option<f64>) -> Status {
    STORE.status(&key_of(project), &today(), plan_percent)
}

/// A turn starts in the project.
pub fn note_turn_started(project: &str) {
    STORE.add_turn(&key_of(project), &today());
}

/// A turn ended after `ms` milliseconds.
pub fn note_turn_ended(project: &str, ms: u64) {
    STORE.add_ms(&key_of(project), &today(), ms);
}

/// "Raise": gives the reached limits more room (see `raise_step`). Returns the new status.
pub fn raise(project: &str, plan_percent: Option<f64>) -> Status {
    let key = key_of(project);
    STORE.raise(&key, &today(), plan_percent);
    STORE.status(&key, &today(), plan_percent)
}

/// The plain sentence for a project that has used up its day (the chat line and the refused send), `None` while it
/// may start turns.
pub fn sentence(status: &Status) -> Option<String> {
    let reached = status.reached?;
    let s = |n: u32| if n == 1 { "" } else { "s" };
    let what = match reached {
        Reached::Turns => {
            let n = status.limits.turns_per_day.unwrap_or(0);
            format!("{n} turn{}", s(n))
        }
        Reached::Minutes => {
            let n = status.limits.minutes_per_day.unwrap_or(0);
            format!("{n} minute{} of agent time", s(n))
        }
        Reached::Plan => format!("{}% of the plan", status.limits.plan_percent.unwrap_or(0)),
    };
    Some(format!("Project budget reached: {what} for today. New turns in this project wait until tomorrow, unless you raise the limit."))
}
