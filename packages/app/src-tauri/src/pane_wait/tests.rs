use super::*;

#[test]
fn parses_wait_triggers() {
    assert_eq!(
        WaitUntil::parse("waiting").unwrap(),
        WaitUntil::WaitingInput
    );
    assert_eq!(
        WaitUntil::parse("task_completed").unwrap(),
        WaitUntil::TaskCompleted
    );
    assert_eq!(WaitUntil::parse("settled").unwrap(), WaitUntil::Settled);
    assert_eq!(
        WaitUntil::parse("tui_prompt").unwrap(),
        WaitUntil::TuiPrompt
    );
    assert_eq!(WaitUntil::parse("running").unwrap(), WaitUntil::Running);
}

#[test]
fn live_running_pane_is_dispatchable_after_readiness_timeout() {
    assert!(live_enough_for_dispatch(Some("running")));
    assert!(live_enough_for_dispatch(Some("idle")));
    assert!(live_enough_for_dispatch(Some("waiting_input")));
    assert!(!live_enough_for_dispatch(Some("error")));
    assert!(!live_enough_for_dispatch(None));
}

#[test]
fn dispatch_ready_accepts_running_claude_pane_with_output() {
    let registry = Arc::new(Mutex::new(crate::pty::PaneRegistry::new()));
    let pane = crate::pty::PaneRegistry::test_pane_stub("claude-1");
    pane.scrollback
        .lock()
        .push_chunk(b"Claude loaded\nLogin expired\n");
    registry.lock().panes.insert("claude-1".into(), pane);
    let result = wait_for_dispatch_ready(&registry, "claude-1", 1_000).expect("wait");
    assert_eq!(result.reason, "running");
    assert_eq!(result.status.as_deref(), Some("running"));
}

#[test]
fn pane_info_uses_live_status_lock_not_spawn_snapshot() {
    let registry = Arc::new(Mutex::new(crate::pty::PaneRegistry::new()));
    let pane = crate::pty::PaneRegistry::test_pane_stub("live-status");
    *pane.status.lock() = crate::pty::status::PaneStatus::Idle;
    registry.lock().panes.insert("live-status".into(), pane);
    let info = pane_info(&registry, "live-status").expect("pane");
    assert_eq!(info.status, "idle");
    assert_ne!(
        info.status,
        registry.lock().panes["live-status"].info.status
    );
}

#[test]
fn the_retired_api_worker_triggers_are_skipped_not_refused() {
    let raw = |values: &[&str]| values.iter().map(|v| v.to_string()).collect::<Vec<_>>();
    assert_eq!(WaitUntil::parse_all(&raw(&["tui_ready", "Permission", "idle"])).unwrap(), vec![WaitUntil::Idle]);
    assert_eq!(WaitUntil::parse_all(&raw(&["model_ready"])).unwrap(), default_until());
    assert!(WaitUntil::parse_all(&raw(&["nonsense"])).is_err());
}

#[test]
fn hints_follow_the_agent_type_not_opencode_presence() {
    let cursor = tui_hint_for("cursor_agent", "waiting_input", Some("waiting_input")).unwrap();
    assert!(cursor["tools"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t == "press_key"));
    assert!(!cursor.to_string().contains("opencode"));
    let shell = tui_hint_for("powershell", "idle", Some("idle")).unwrap();
    assert_eq!(shell["action"], "shell_exec");
    assert!(tui_hint_for("powershell", "waiting_input", Some("waiting_input")).is_none());
}
