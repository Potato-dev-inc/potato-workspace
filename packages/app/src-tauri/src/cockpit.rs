//! Where a pane is shown, by UI mode (see `ui_mode.rs`), and the mode-switch window choreography.
//!
//! * Orchestration: panes live in the single cockpit window. Nothing creates a pop-out; a hidden
//!   warm window is destroyed when its pane is claimed. Only a person's action selects a pane in
//!   the cockpit (agent-spawned panes never steal focus).
//! * Individual: each pane has its own pop-out, as before.

use crate::ui_mode::UiMode;
use tauri::{AppHandle, Emitter, Manager};

/// Who caused a pane to be shown.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Origin {
    /// An agent run / bridge route spawned or claimed it. Never takes focus.
    Agent,
    /// The tray, a second launch or the "detach" action: a person asked from outside the cockpit.
    Tray,
    /// The cockpit's own "new pane" button: the cockpit is already on screen.
    CockpitUi,
    /// A companion's pane (always on, kept by Potato Workspace): never a window, never focus, in either mode.
    Background,
}

/// What presenting a pane has to do.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Placement {
    /// Open (or show) the pane's pop-out window.
    PopOut { focus: bool },
    /// Show and focus the cockpit and select the pane there.
    ShowCockpit,
    /// Only tell the (already visible) cockpit to select the pane.
    SelectOnly,
    /// Nothing visible: the pane just appears in `pty://panes-changed`.
    Nothing,
}

pub fn placement(mode: UiMode, origin: Origin) -> Placement {
    match (mode, origin) {
        (_, Origin::Background) => Placement::Nothing,
        (UiMode::Individual, Origin::Agent) => Placement::PopOut { focus: false },
        (UiMode::Individual, _) => Placement::PopOut { focus: true },
        (UiMode::Orchestration, Origin::Agent) => Placement::Nothing,
        (UiMode::Orchestration, Origin::Tray) => Placement::ShowCockpit,
        (UiMode::Orchestration, Origin::CockpitUi) => Placement::SelectOnly,
    }
}

pub fn emit_select(app: &AppHandle, pane_id: &str) {
    let _ = app.emit("cockpit://select", serde_json::json!({ "pane_id": pane_id }));
}

/// Show a pane the way the current mode says. In orchestration a hidden warm pop-out of this pane
/// (from a standby claim) is destroyed; the pane itself is never touched.
pub fn present_pane(app: &AppHandle, pane_id: &str, agent: &str, cols: u16, rows: u16, origin: Origin) {
    let mode = crate::ui_mode::current();
    if mode == UiMode::Orchestration {
        crate::app_windows::close_warm_pane_window(app, pane_id);
    }
    match placement(mode, origin) {
        Placement::PopOut { focus } => crate::app_windows::open_pane_window(app, pane_id, agent, cols, rows, focus),
        Placement::ShowCockpit => crate::app_windows::open_cockpit_window(app, Some(pane_id), true),
        Placement::SelectOnly => emit_select(app, pane_id),
        Placement::Nothing => {}
    }
}

/// `open_cockpit` command: show, unminimize and focus the cockpit; with a pane, select it too.
pub fn open_cockpit(app: &AppHandle, pane_id: Option<&str>) {
    crate::app_windows::open_cockpit_window(app, pane_id.filter(|id| !id.is_empty()), true);
}

/// Where Settings is shown, by UI mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SettingsPlacement {
    /// The separate Settings window (Individual mode: there is no main window to put it in).
    Window,
    /// Inside the cockpit's main area, sidebar kept (Orchestration mode).
    Inline,
}

pub fn settings_placement(mode: UiMode) -> SettingsPlacement {
    match mode {
        UiMode::Orchestration => SettingsPlacement::Inline,
        UiMode::Individual => SettingsPlacement::Window,
    }
}

/// Show Settings the way the current mode says (tray item, `open_settings` command): inline in the cockpit in
/// Orchestration, the Settings window in Individual. `tab` opens that page.
pub fn open_settings(app: &AppHandle, tab: Option<&str>) {
    match settings_placement(crate::ui_mode::current()) {
        SettingsPlacement::Inline => crate::app_windows::open_cockpit_settings(app, tab),
        SettingsPlacement::Window => crate::app_windows::open_settings_window(app, tab, true),
    }
}

/// Left-click on the tray and a plain second launch: the cockpit (the app's first page) in Orchestration; in
/// Individual the pop-outs and the mini bar come forward (the cockpit stays hidden there).
pub fn open_primary_window(app: &AppHandle) {
    if crate::ui_mode::current() == UiMode::Individual {
        // Individual keeps the cockpit hidden: bring the pop-outs and the mini bar forward instead.
        crate::mini_bar::bring_all_to_front(app);
        return;
    }
    open_cockpit(app, None);
}

/// A normal start. Saved Individual with live panes reopens their pop-outs and the mini bar; with no panes it
/// starts in Orchestration for this launch only (the saved choice stays) and the cockpit says so.
pub fn open_startup_windows(app: &AppHandle) {
    let saved = crate::ui_mode::current();
    let all = app.state::<crate::AppState>().registry.lock().list_including_remote();
    let panes = all.into_iter().filter(gets_window_on_switch).collect::<Vec<_>>();
    match crate::mini_bar::launch_decision(saved, panes.len()) {
        crate::mini_bar::Launch::Cockpit => open_cockpit(app, None),
        crate::mini_bar::Launch::IndividualWindows => {
            for pane in panes {
                crate::app_windows::open_pane_window(app, &pane.id, &pane.agent_type, pane.cols, pane.rows, false);
            }
            crate::mini_bar::show(app);
        }
        crate::mini_bar::Launch::FallBackToOrchestration => {
            // This launch only: the saved `ui_mode` is not rewritten.
            crate::ui_mode::set_current(UiMode::Orchestration);
            crate::mini_bar::note_fallback();
            open_cockpit(app, None);
        }
    }
}

/// The argument that starts the app without its window (scripts, tests, a launch that must stay
/// off the screen). The env var `POTATO_WORKSPACE_NO_WINDOW=1` does the same.
pub const NO_WINDOW_ARG: &str = "--no-window";
pub const NO_WINDOW_ENV: &str = "POTATO_WORKSPACE_NO_WINDOW";

/// Whether a normal start opens the primary window. The app starts like any other app: its window
/// is on screen and focused. Three starts stay window-free: a sign-in start (`--background`, tray
/// only), a standalone `--worker` host (it opens its own single-terminal window and nothing else)
/// and an explicit headless start (`--no-window`, or `POTATO_WORKSPACE_NO_WINDOW` set to `1`/`true`).
pub fn startup_window(args: &[String], worker: bool, no_window_env: Option<&str>) -> bool {
    let env_off = no_window_env.is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));
    !(worker
        || env_off
        || crate::autostart::is_background_start(args)
        || args.iter().any(|a| a == NO_WINDOW_ARG))
}

/// The live panes that get a window on the switch, in layout order (the cockpit's order: active pane first).
pub(crate) fn panes_for_switch(app: &AppHandle) -> Vec<crate::pty::PaneInfo> {
    let all = app.state::<crate::AppState>().registry.lock().list_including_remote();
    let panes = all.into_iter().filter(gets_window_on_switch).collect();
    crate::window_layout::order_panes(panes, |p: &crate::pty::PaneInfo| p.id.as_str())
}

pub(crate) fn gets_window_on_switch(pane: &crate::pty::PaneInfo) -> bool {
    // The standby list is read only for a standby's chat, and never under the registry lock.
    let opened = pane.standby_seat.is_some() && crate::standby::helpers::view().helpers.iter().any(|h| [&h.open_pane, &h.pane_id].iter().any(|id| id.as_deref() == Some(pane.id.as_str())));
    listed_in_sidebar(&pane.id, pane.started_as.as_deref(), pane.standby_seat.is_some(), opened)
}

/// Only a chat the sidebar lists gets a window: not a companion, not a minion (it lives under its agent), and not a
/// standby's own chat unless a sidebar standby row stands for it (the person opened it, or it is working on a task).
fn listed_in_sidebar(pane_id: &str, started_as: Option<&str>, standby_chat: bool, opened: bool) -> bool {
    !crate::companion::service::is_pane_id(pane_id) && started_as != Some("minion") && (!standby_chat || opened)
}

/// Switch mode: persist it, announce `ui://mode-changed`, then move the windows.
/// Individual: a pop-out for every live pane, then hide the cockpit. Orchestration: destroy every
/// pop-out (without killing panes) and show the cockpit.
///
/// When the cockpit (or the pop-outs) are on screen the windows move with the animation from `switch_anim`;
/// otherwise, and whenever the cockpit or the overlay does not answer, they move at once. Either way the mode itself
/// flips first, so the windows opened below already own their panes. A second switch while one is moving cancels it
/// (it jumps to its end state) and then runs.
///
/// Switches are serialized by the switch turn, and each one moves the windows to the mode that is requested when it
/// gets its turn (not the one it was asked for), so a burst of requests always ends with the windows of the last one,
/// whatever order the threads run in. Asking for the mode already set re-applies the windows if they disagree with it.
pub fn set_mode(app: &AppHandle, mode: UiMode) -> Result<(), String> {
    let previous = crate::ui_mode::current();
    // Ownership flips first, so the windows opened below already own their panes.
    crate::ui_mode::set_current(mode);
    // Saved off the click path (a file write must not hold the first frame back); serial, and always the latest mode.
    persist_in_background(app);
    let app = app.clone();
    if previous == mode {
        announce_mode(&app);
        // Self-heal: only when no switch is moving (one that is will end on the mode that is set now).
        std::thread::spawn(move || {
            if let Some(turn) = crate::switch_anim::try_turn() {
                settle(&TauriLayer(&app), crate::ui_mode::current, &turn);
                announce_mode(&app);
            }
        });
        return Ok(());
    }
    // Orchestration tells the cockpit now, so its tiles are mounted when the motion needs them. Individual tells it when
    // the windows have moved: the tiles must stay up until then (the overlay draws from them).
    if mode == UiMode::Orchestration {
        announce_mode(&app);
    }
    if mode == UiMode::Individual {
        crate::mini_bar::note_switch();
    } else {
        crate::mini_bar::clear_switch();
    }
    std::thread::spawn(move || {
        let turn = crate::switch_anim::take_turn();
        settle(&TauriLayer(&app), crate::ui_mode::current, &turn);
        announce_mode(&app);
    });
    Ok(())
}

/// The windows a switch moves, so the "last request wins" rule can be tested without opening any.
trait Layer {
    fn agrees(&self, mode: UiMode) -> bool;
    fn apply(&self, mode: UiMode, turn: &crate::switch_anim::Turn);
}

/// With the turn held: read the mode that is requested NOW and move the windows to it unless they already are there.
fn settle(layer: &impl Layer, requested: impl Fn() -> UiMode, turn: &crate::switch_anim::Turn) -> UiMode {
    let mode = requested();
    if !layer.agrees(mode) {
        layer.apply(mode, turn);
    }
    mode
}

struct TauriLayer<'a>(&'a AppHandle);

impl Layer for TauriLayer<'_> {
    fn agrees(&self, mode: UiMode) -> bool {
        crate::switch_anim::glue::agrees(self.0, mode)
    }

    fn apply(&self, mode: UiMode, turn: &crate::switch_anim::Turn) {
        let app = self.0;
        crate::switch_anim::glue::run(app, mode, turn, || match mode {
            UiMode::Individual => {
                announce_mode(app);
                switch_to_individual_now(app);
            }
            UiMode::Orchestration => switch_to_orchestration_now(app),
        });
    }
}

static PERSIST_LOCK: parking_lot::Mutex<()> = parking_lot::const_mutex(());

fn persist_in_background(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let _serial = PERSIST_LOCK.lock();
        if let Err(e) = crate::ui_mode::persist(&app, crate::ui_mode::current()) {
            // The switch still applies for this run; it just will not survive a restart.
            tracing::warn!(error = %e, "ui_mode not persisted");
        }
    });
}

/// `ui://mode-changed` with the mode that is true right now.
fn announce_mode(app: &AppHandle) {
    let _ = app.emit("ui://mode-changed", serde_json::json!({ "mode": crate::ui_mode::current().as_str() }));
}

/// The plain switch to Individual: a pop-out for every live pane, the mini bar, the cockpit hidden.
fn switch_to_individual_now(app: &AppHandle) {
    let panes = panes_for_switch(app);
    let plan = crate::mini_bar::switch_plan(UiMode::Individual, panes.len());
    if plan.pop_out_panes {
        if crate::window_layout::grid_active(app) {
            // Side by side: every pop-out gets its cell from the one layout call (the cockpit is still there for its monitor).
            let first = crate::app_windows::reserve_slots(panes.len());
            let grids: Vec<(u16, u16)> = panes.iter().map(|p| (p.cols, p.rows)).collect();
            for (pane, placement) in panes.iter().zip(crate::window_layout::switch_placements(app, first, &grids)) {
                crate::app_windows::open_pane_window_hidden(app, &pane.id, &pane.agent_type, pane.cols, pane.rows, placement);
                crate::app_windows::show_pop_out(app, &pane.id, &pane.agent_type, pane.cols, pane.rows, Some(placement));
            }
        } else {
            for pane in &panes {
                crate::app_windows::open_pane_window(app, &pane.id, &pane.agent_type, pane.cols, pane.rows, false);
            }
        }
    }
    // The bar sits on the monitor the cockpit was on, so read that before hiding it.
    crate::mini_bar::remember_cockpit_monitor(app);
    if plan.show_mini_bar {
        crate::mini_bar::show_now(app);
    }
    if plan.hide_cockpit {
        crate::app_windows::hide_cockpit_window(app);
    }
}

/// The plain switch to Orchestration: the bar goes, the pop-outs are destroyed (panes kept), the cockpit comes back.
fn switch_to_orchestration_now(app: &AppHandle) {
    crate::mini_bar::hide(app);
    let destroyed = crate::app_windows::destroy_pane_windows(app);
    tracing::info!(destroyed, "ui mode -> orchestration: pop-outs destroyed, panes kept");
    // A Settings window on screen moves into the cockpit (it names its page back through
    // `open_settings`, which hides it): never a window AND an inline view.
    if crate::app_windows::ask_settings_to_move_inline(app) {
        tracing::info!("ui mode -> orchestration: Settings window asked to move into the cockpit");
    }
    crate::app_windows::open_cockpit_window_now(app, None, true);
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    /// Two windows moved in two steps with a pause between, so two switches moving at once would visibly interleave.
    #[derive(Default)]
    struct Fake {
        requested: parking_lot::Mutex<Option<UiMode>>,
        cockpit: parking_lot::Mutex<bool>,
        bar: parking_lot::Mutex<bool>,
        moving: AtomicUsize,
        overlaps: AtomicUsize,
        applied: AtomicUsize,
    }

    impl Layer for Fake {
        fn agrees(&self, mode: UiMode) -> bool {
            let (cockpit, bar) = (*self.cockpit.lock(), *self.bar.lock());
            match mode {
                UiMode::Individual => !cockpit && bar,
                UiMode::Orchestration => cockpit && !bar,
            }
        }

        fn apply(&self, mode: UiMode, _turn: &crate::switch_anim::Turn) {
            if self.moving.fetch_add(1, Ordering::SeqCst) != 0 {
                self.overlaps.fetch_add(1, Ordering::SeqCst);
            }
            self.applied.fetch_add(1, Ordering::SeqCst);
            let (first, second) = match mode {
                UiMode::Individual => (&self.bar, &self.cockpit),
                UiMode::Orchestration => (&self.cockpit, &self.bar),
            };
            *first.lock() = true;
            std::thread::sleep(std::time::Duration::from_millis(2));
            *second.lock() = false;
            self.moving.fetch_sub(1, Ordering::SeqCst);
        }
    }

    fn fake_mode(f: &Fake) -> UiMode {
        f.requested.lock().unwrap()
    }

    #[test]
    fn a_burst_of_switch_requests_ends_with_the_windows_of_the_last_one() {
        for round in 0..8u64 {
            let fake = Arc::new(Fake::default());
            *fake.requested.lock() = Some(UiMode::Orchestration);
            *fake.cockpit.lock() = true;
            let mut threads = Vec::new();
            for i in 0..20u64 {
                let mode = if (i + round) % 2 == 0 { UiMode::Individual } else { UiMode::Orchestration };
                *fake.requested.lock() = Some(mode);
                let f = fake.clone();
                // The threads reach the turn lock in any order, as they do when requests land faster than a hand clicks.
                let jitter = (i * 7 + round * 3) % 5;
                threads.push(std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_micros(jitter * 700));
                    let turn = crate::switch_anim::take_turn();
                    settle(&*f, || fake_mode(&f), &turn);
                }));
            }
            for t in threads {
                t.join().unwrap();
            }
            assert_eq!(fake.overlaps.load(Ordering::SeqCst), 0, "round {round}: two switches moved windows at once");
            let last = fake_mode(&fake);
            assert!(fake.agrees(last), "round {round}: windows do not match the final mode {last:?}");
        }
    }

    #[test]
    fn asking_for_the_mode_already_set_re_applies_windows_that_disagree_and_leaves_matching_ones() {
        let fake = Fake::default();
        *fake.requested.lock() = Some(UiMode::Individual);
        // The stuck state: Individual is set, the cockpit is up and the bar is gone.
        *fake.cockpit.lock() = true;
        let turn = crate::switch_anim::take_turn();
        settle(&fake, || fake_mode(&fake), &turn);
        assert!(fake.agrees(UiMode::Individual));
        assert_eq!(fake.applied.load(Ordering::SeqCst), 1);
        settle(&fake, || fake_mode(&fake), &turn);
        assert_eq!(fake.applied.load(Ordering::SeqCst), 1, "matching windows are left alone");
    }

    #[test]
    fn the_window_rule_names_what_each_mode_looks_like() {
        use crate::switch_anim::{windows_agree, WindowState};
        let st = |cockpit_visible, visible_pop_outs| WindowState { cockpit_exists: true, cockpit_visible, cockpit_minimized: false, visible_pop_outs, panes: 2 };
        assert!(windows_agree(UiMode::Individual, &st(false, 2), true));
        assert!(!windows_agree(UiMode::Individual, &st(true, 0), false), "the stuck state");
        assert!(!windows_agree(UiMode::Individual, &st(false, 1), true), "a pop-out missing");
        assert!(windows_agree(UiMode::Orchestration, &st(true, 0), false));
        assert!(!windows_agree(UiMode::Orchestration, &st(true, 0), true), "bar left behind");
        assert!(!windows_agree(UiMode::Orchestration, &st(false, 0), false));
    }

    #[test]
    fn settings_is_inline_in_orchestration_and_a_window_in_individual() {
        assert_eq!(settings_placement(UiMode::Orchestration), SettingsPlacement::Inline);
        assert_eq!(settings_placement(UiMode::Individual), SettingsPlacement::Window);
    }

    #[test]
    fn orchestration_creates_no_pop_out_and_agents_never_steal_focus() {
        for origin in [Origin::Agent, Origin::Tray, Origin::CockpitUi] {
            assert!(!matches!(placement(UiMode::Orchestration, origin), Placement::PopOut { .. }));
        }
        assert_eq!(placement(UiMode::Orchestration, Origin::Agent), Placement::Nothing);
        assert_eq!(placement(UiMode::Orchestration, Origin::Tray), Placement::ShowCockpit);
        assert_eq!(placement(UiMode::Orchestration, Origin::CockpitUi), Placement::SelectOnly);
    }

    fn argv(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn a_normal_start_opens_the_primary_window() {
        assert!(startup_window(&argv(&["puppet_master_app.exe"]), false, None));
        assert!(startup_window(&argv(&["puppet_master_app.exe", "--new-pane", "claude"]), false, None));
        // An env var that is not an opt-out does not count.
        assert!(startup_window(&argv(&["puppet_master_app.exe"]), false, Some("0")));
        assert!(startup_window(&argv(&["puppet_master_app.exe"]), false, Some("")));
    }

    #[test]
    fn a_sign_in_start_stays_in_the_tray() {
        assert!(!startup_window(&argv(&["puppet_master_app.exe", "--background"]), false, None));
        assert!(!startup_window(&argv(&["puppet_master_app.exe", "--new-pane", "x", "--background"]), false, None));
        // A similar word is not the flag.
        assert!(startup_window(&argv(&["puppet_master_app.exe", "--background-task"]), false, None));
    }

    #[test]
    fn a_worker_host_opens_no_extra_window() {
        assert!(!startup_window(&argv(&["puppet_master_app.exe", "--worker"]), true, None));
        assert!(!startup_window(&argv(&["puppet_master_app.exe"]), true, None));
    }

    #[test]
    fn a_headless_flag_or_env_opens_no_window() {
        assert!(!startup_window(&argv(&["puppet_master_app.exe", "--no-window"]), false, None));
        assert!(!startup_window(&argv(&["puppet_master_app.exe"]), false, Some("1")));
        assert!(!startup_window(&argv(&["puppet_master_app.exe"]), false, Some("TRUE")));
    }

    #[test]
    fn the_switch_to_individual_opens_only_what_the_sidebar_lists() {
        assert!(!listed_in_sidebar("companion-mochi", None, false, false));
        assert!(listed_in_sidebar("pane-1", None, false, false));
        assert!(listed_in_sidebar("pane-2", Some("spin_off"), false, false));
        assert!(!listed_in_sidebar("pane-3", Some("minion"), false, false));
        assert!(!listed_in_sidebar("pane-4", None, true, false), "a standby's idle chat");
        assert!(listed_in_sidebar("pane-4", None, true, true), "one its sidebar row stands for");
    }

    #[test]
    fn individual_mode_keeps_todays_pop_out_focus_rules() {
        assert_eq!(placement(UiMode::Individual, Origin::Agent), Placement::PopOut { focus: false });
        assert_eq!(placement(UiMode::Individual, Origin::Tray), Placement::PopOut { focus: true });
        assert_eq!(placement(UiMode::Individual, Origin::CockpitUi), Placement::PopOut { focus: true });
    }

    #[test]
    fn a_companion_pane_never_opens_a_window_or_takes_focus_in_either_mode() {
        assert_eq!(placement(UiMode::Orchestration, Origin::Background), Placement::Nothing);
        assert_eq!(placement(UiMode::Individual, Origin::Background), Placement::Nothing);
    }
}
