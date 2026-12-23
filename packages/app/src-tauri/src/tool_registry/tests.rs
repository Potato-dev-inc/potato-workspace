//! Catalog tests.

use super::schema::{agent_run_schema, agent_type_schema};
use super::*;
use serde_json::json;

#[test]
fn registry_contains_bridge_health() {
    assert!(tools().iter().any(|tool| tool.name == "bridge_health"));
}

#[test]
fn bridge_health_is_visible_everywhere_and_read_only() {
    let health = tools()
        .into_iter()
        .find(|tool| tool.name == "bridge_health")
        .unwrap();
    assert!(health.visibility.sidebar);
    assert!(health.visibility.external_mcp);
    assert_eq!(health.safety, ToolSafety::ReadOnly);
}

#[test]
fn serializes_mcp_input_schema_name() {
    let value = serde_json::to_value(&tools()[0]).unwrap();
    assert!(value.get("inputSchema").is_some());
    assert!(value.get("input_schema").is_none());
}

#[test]
fn mutating_tools_are_annotated() {
    let spawn = tools()
        .into_iter()
        .find(|tool| tool.name == "spawn_agent")
        .unwrap();
    assert_eq!(spawn.safety, ToolSafety::Mutating);
}

#[test]
fn spawn_agent_accepts_powershell_and_force_new() {
    let spawn = tools()
        .into_iter()
        .find(|tool| tool.name == "spawn_agent")
        .unwrap();
    let pattern = spawn
        .input_schema
        .pointer("/properties/agent_type/pattern")
        .and_then(|value| value.as_str())
        .expect("agent_type pattern");
    let re = regex::Regex::new(pattern).unwrap();
    assert!(re.is_match("opencode_native"));
    assert!(re.is_match("powershell"));
    assert!(spawn
        .input_schema
        .pointer("/properties/force_new")
        .is_some());
}

#[test]
fn destructive_tools_are_annotated() {
    let kill = tools()
        .into_iter()
        .find(|tool| tool.name == "kill_pane_process")
        .unwrap();
    assert_eq!(kill.safety, ToolSafety::Destructive);
}

#[test]
fn omits_output_schema_when_absent() {
    let absent = tools()
        .into_iter()
        .find(|tool| tool.output_schema.is_none())
        .expect("some tool has no output schema");
    let value = serde_json::to_value(absent).unwrap();
    assert!(value.get("outputSchema").is_none());
}

#[test]
fn bridge_health_documents_the_env_section() {
    let health = tools()
        .into_iter()
        .find(|tool| tool.name == "bridge_health")
        .unwrap();
    let schema = health.output_schema.expect("bridge_health output schema");
    for key in ["python", "pytest", "node", "git", "cargo"] {
        assert!(
            schema["properties"]["env"]["properties"].get(key).is_some(),
            "{key}"
        );
    }
    assert!(health.description.contains("env:"));
}

#[test]
fn run_agent_documents_cursor_steering_limits_and_the_shell_hint() {
    let tools = tools();
    let run = tools.iter().find(|tool| tool.name == "run_agent").unwrap();
    assert!(run.description.starts_with("Launch and wait: run_agent({"));
    // The long Cursor facts moved out of the tool description into the skill text.
    let skill = include_str!("../../../../../integrations/skills/potato-workspace/SKILL.md");
    let steering = skill.find("Cursor headless steering works only by restart from turn 2").unwrap();
    assert!(skill[steering..].contains("queue-only"));
    assert!(skill.contains("One-task mode"));
    for name in ["run_agent", "wait_agents", "followup_task"] {
        let tool = tools.iter().find(|tool| tool.name == name).unwrap();
        assert_eq!(
            tool.input_schema["properties"]["shell"]["enum"],
            json!(["bash", "powershell", "cmd"]),
            "{name}"
        );
    }
}

#[test]
fn includes_output_schema_when_present() {
    let value = serde_json::to_value(
        tools()
            .into_iter()
            .find(|tool| tool.name == "read_session_context")
            .unwrap(),
    )
    .unwrap();
    assert!(value.get("outputSchema").is_some());
}

#[test]
fn registry_contains_session_context_tools() {
    let names = tools()
        .into_iter()
        .map(|tool| tool.name)
        .collect::<Vec<_>>();
    assert!(names.contains(&"read_session_context"));
    assert!(names.contains(&"update_session_context"));
    assert!(names.contains(&"set_pane_role"));
    assert!(names.contains(&"read_pane_digest"));
    assert!(names.contains(&"delegate_task"));
}

#[test]
fn operation_tools_expose_contract_fields_and_structured_output_schemas() {
    let registry = tools();
    let delegate = registry
        .iter()
        .find(|tool| tool.name == "delegate_work")
        .unwrap();
    assert!(delegate
        .input_schema
        .pointer("/properties/idempotency_key")
        .is_some());
    assert!(delegate
        .input_schema
        .pointer("/properties/project_path")
        .is_some());
    assert!(delegate.output_schema.is_some());
    let wait = registry
        .iter()
        .find(|tool| tool.name == "wait_for_operation")
        .unwrap();
    assert!(wait
        .input_schema
        .pointer("/properties/after_revision")
        .is_some());
    assert!(wait.output_schema.is_some());
    for name in ["get_operation", "cancel_operation"] {
        assert!(registry
            .iter()
            .find(|tool| tool.name == name)
            .unwrap()
            .output_schema
            .is_some());
    }
    let prepared = registry
        .iter()
        .find(|tool| tool.name == "delegate_task")
        .unwrap();
    assert!(prepared.description.contains("does not launch"));
}

#[test]
fn registry_contains_primary_agent_controls_and_legacy_wrappers() {
    let names = tools()
        .into_iter()
        .map(|tool| tool.name)
        .collect::<Vec<_>>();
    for name in [
        "run_agent",
        "quick_ask",
        "wait_agents",
        "send_message",
        "followup_task",
        "interrupt_agent",
        "inspect_agent",
        "agent_transcript",
        "close_agent",
        "send_agent",
        "cancel_agent",
        "spawn_agent",
    ] {
        assert!(names.contains(&name), "missing {name}");
    }
    let spawn = tools()
        .into_iter()
        .find(|tool| tool.name == "spawn_agent")
        .unwrap();
    assert_eq!(spawn.path, "/panes");
    let send = tools()
        .into_iter()
        .find(|tool| tool.name == "send_message")
        .unwrap();
    let followup = tools()
        .into_iter()
        .find(|tool| tool.name == "followup_task")
        .unwrap();
    let send_agent = tools()
        .into_iter()
        .find(|tool| tool.name == "send_agent")
        .unwrap();
    assert_eq!(send.path, "/agents/send");
    assert_eq!(followup.path, "/agents/followup");
    assert_eq!(send_agent.path, "/agents/followup");
    assert_ne!(send.path, followup.path);
    assert!(followup.description.contains("wait_agents"));
    assert!(followup.description.contains("120"));
    let wait = tools()
        .into_iter()
        .find(|tool| tool.name == "wait_agents")
        .unwrap();
    assert_eq!(
        wait.input_schema["properties"]["timeout_ms"]["default"],
        120000
    );
    // One hour, the same cap run_agent allows; the shim serves it in short slices.
    assert_eq!(wait.input_schema["properties"]["timeout_ms"]["maximum"], 3600000);
    assert!(wait.description.contains("until"));
}

#[test]
fn agent_run_output_schema_includes_wait_and_verification_fields() {
    let schema = agent_run_schema();
    let props = schema["properties"].as_object().expect("properties object");
    for key in [
        "result_unchanged",
        "wake_reason",
        "result_verified",
        "model_verified",
        "recovery",
        "receipt",
    ] {
        assert!(props.contains_key(key), "missing output field {key}");
    }
}

#[test]
fn agent_run_view_json_includes_required_catalog_fields() {
    use crate::agent_runs::AgentRunView;
    use crate::operations::{OperationSnapshot, OperationStatus, StateSource, WorkerPersist};
    let snapshot = OperationSnapshot {
        operation_id: "op-1".into(),
        runtime_id: "rt".into(),
        request_fingerprint: String::new(),
        project_path: "/tmp".into(),
        task: "task".into(),
        agent_type: "codex".into(),
        pane_id: None,
        pane_created: false,
        idempotency_key: "key".into(),
        acceptance_criteria: None,
        task_id: None,
        exclusive: false,
        locks: vec![],
        status: OperationStatus::Completed,
        revision: 2,
        created_at_ms: 0,
        updated_at_ms: 0,
        observed_at_ms: None,
        pane_state: None,
        required_action: None,
        source: StateSource::Native,
        stage: None,
        progress_pct: None,
        result: Some("ok".into()),
        error: None,
        timeout_ms: 900_000,
        read_only: false,
        keep_pane: false,
        placement: None,
        keep_pane_requested: None,
        owner_session_id: None,
        parent_pane_id: None,
        worker_has_mcp_tools: false,
        agent_run_id: "handle".into(),
        turn_index: 0,
        verified: true,
        started_at_ms: None,
        finished_at_ms: Some(1),
        message_baseline_ids: vec![],
        output_baseline: None,
        result_capture: None,
        acceptance_status: Default::default(),
        worker: WorkerPersist {
            requested_model: Some("gpt".into()),
            resolved_model: Some("gpt".into()),
            ..Default::default()
        },
        checks: Vec::new(),
        check_results: Vec::new(),
        warnings: Vec::new(),
    };
    let value = serde_json::to_value(AgentRunView::from(snapshot)).unwrap();
    for key in [
        "handle",
        "operation_id",
        "status",
        "result_verified",
        "model_verified",
    ] {
        assert!(value.get(key).is_some(), "missing view field {key}");
    }
}

#[test]
fn agent_mode_advertises_worker_controls_without_terminal_tools() {
    let names: Vec<_> = tools_for_mode(McpMode::Agent)
        .into_iter()
        .map(|tool| tool.name)
        .collect();
    for name in [
        "run_agent",
        "quick_ask",
        "wait_agents",
        "send_message",
        "followup_task",
        "inspect_agent",
        "answer_prompt",
        "ask_user",
        "set_mode",
    ] {
        assert!(names.contains(&name), "agent mode missing {name}");
    }
    // Aliases and OpenCode-specific tools stay callable in agent mode but are no longer listed.
    for hidden in ["send_agent", "cancel_agent", "list_workers", "reply_opencode_question"] {
        assert!(!names.contains(&hidden), "{hidden} must not be listed");
        assert!(tool_visible_in_mode(hidden, McpMode::Agent), "{hidden} must stay callable");
    }
    assert!(names.contains(&"list_agents"));
    assert!(!names.contains(&"list_panes"), "list_panes is callable but not in the default core");
    assert!(!names.contains(&"spawn_agent"));
    assert!(!names.contains(&"write_terminal_input"));
    assert!(!names.contains(&"press_key"));
}

#[test]
fn check_item_schema_has_no_defaults_that_clients_would_fill_in() {
    // Schema-driven clients inject `default`s into every array item; a filled-in
    // expect_exit/timeout_ms would be rejected by result_contains (deny_unknown_fields).
    let run = tools()
        .into_iter()
        .find(|tool| tool.name == "run_agent")
        .unwrap();
    let items = &run.input_schema["properties"]["checks"]["items"]["properties"];
    for field in ["expect_exit", "timeout_ms", "command", "path", "text"] {
        assert!(
            items.get(field).is_some(),
            "{field} missing from checks schema"
        );
        assert!(
            items[field].get("default").is_none(),
            "{field} must not declare a default"
        );
    }
    let plain: crate::agent_runs::checks::Check =
        serde_json::from_value(serde_json::json!({"type":"result_contains","text":"x"})).unwrap();
    assert!(matches!(
        plain,
        crate::agent_runs::checks::Check::ResultContains { .. }
    ));
}

#[test]
fn registry_contains_wait_tools() {
    let names = tools()
        .into_iter()
        .map(|tool| tool.name)
        .collect::<Vec<_>>();
    assert!(names.contains(&"wait_for_panes"));
    assert!(names.contains(&"wait_for_model"));
    assert!(names.contains(&"wait_for_task"));
    assert!(names.contains(&"read_recent_events"));
}

#[test]
fn resources_include_session() {
    assert!(resources()
        .iter()
        .any(|resource| resource.uri == "potato-workspace://session"));
}

#[test]
fn prompts_include_status_check() {
    assert!(prompts().iter().any(|prompt| prompt.name == "status_check"));
}

/// Pins the catalog hash (tool order, names, descriptions, routes, input schemas). Update the
/// constant deliberately when a tool is added or changed; a pure refactor must not move it.
#[test]
fn catalog_version_is_pinned() {
    assert_eq!(catalog_version(), "90-12ff09bf0dc52e5c");
}

/// Every tool input that names an agent (`agent_type`, or `backend` on quick_ask) uses the one
/// `agent_type_schema()` output: a pattern-validated string, never an enum of ids.
#[test]
fn agent_type_schema_has_pattern_not_enum() {
    let schema = agent_type_schema();
    assert_eq!(schema["type"], "string");
    assert_eq!(schema["pattern"], "^[a-z][a-z0-9_]{1,31}$");
    assert!(schema.get("enum").is_none());
    assert!(schema["description"]
        .as_str()
        .unwrap()
        .contains("agent_type_ids"));
    let re = regex::Regex::new(schema["pattern"].as_str().unwrap()).unwrap();
    for ok in ["claude", "codex", "cursor", "cursor_agent", "opencode_native", "cmd", "kilo"] {
        assert!(re.is_match(ok), "{ok} should match");
    }
    for bad in ["", "a", "Claude", "1abc", "has-dash", "a_very_long_agent_identifier_over_32"] {
        assert!(!re.is_match(bad), "{bad} should not match");
    }
    let mut seen = Vec::new();
    for tool in tools() {
        for key in ["agent_type", "backend"] {
            if let Some(prop) = tool.input_schema.pointer(&format!("/properties/{key}")) {
                assert_eq!(prop, &schema, "{}.{key} must use agent_type_schema()", tool.name);
                seen.push(tool.name);
            }
        }
    }
    for name in ["quick_ask", "run_agent", "delegate_work", "read_agent_context", "spawn_agent"] {
        assert!(seen.contains(&name), "{name} lost its agent_type/backend property");
    }
}

#[test]
fn visible_run_tools_advertise_placement() {
    for name in ["run_agent", "delegate_work", "spawn_agent"] {
        let tool = tools().into_iter().find(|t| t.name == name).expect(name);
        let schema = tool.input_schema.to_string();
        assert!(schema.contains("\"placement\""), "{name} lacks placement");
        assert!(schema.contains("\"grid\"") && schema.contains("\"window\""), "{name} enum");
        let placement = &tool.input_schema["properties"]["placement"];
        assert_eq!(placement["default"], "window", "{name}: pop-out window is the default placement");
    }
}

#[test]
fn run_agent_is_visible_first_and_describes_the_headless_backup() {
    let tool = tools().into_iter().find(|t| t.name == "run_agent").expect("run_agent");
    let headless = &tool.input_schema["properties"]["headless"];
    assert_eq!(headless["default"], false, "visible is the default");
    assert!(headless["description"].as_str().unwrap().contains("Leave out"));
    assert!(tool.description.contains("visible pane") && tool.description.contains("do not pass headless"));
    let skill = include_str!("../../../../../integrations/skills/potato-workspace/SKILL.md");
    assert!(skill.contains("receipt.fallback") && skill.contains("no_visible_mode") && skill.contains("headless_ignored"));
    let schema = tool.output_schema.as_ref().expect("output schema").to_string();
    assert!(schema.contains("\"fallback\"") && schema.contains("visible_failed"), "{schema}");
}

/// `run_agent` takes one optional `account` (a user account id); it is never required.
#[test]
fn run_agent_advertises_an_optional_account() {
    let tool = tools().into_iter().find(|tool| tool.name == "run_agent").expect("run_agent");
    assert_eq!(tool.input_schema["properties"]["account"]["type"], "string");
    let required = tool.input_schema["required"].as_array().cloned().unwrap_or_default();
    assert!(!required.iter().any(|name| name == "account"));
}

#[test]
fn run_agent_advertises_isolation_and_review_worktree_is_exposed() {
    let run = tools().into_iter().find(|t| t.name == "run_agent").expect("run_agent");
    let isolation = &run.input_schema["properties"]["isolation"];
    assert_eq!(isolation["enum"], json!(["none", "worktree"]));
    assert_eq!(isolation["default"], "none");
    assert!(run.output_schema.as_ref().unwrap().to_string().contains("worktree"), "receipt schema lacks worktree");
    let review = tools().into_iter().find(|t| t.name == "review_worktree").expect("review_worktree");
    assert_eq!(review.input_schema["properties"]["action"]["enum"], json!(["diff", "merge", "discard"]));
    assert_eq!(review.input_schema["required"], json!(["handle"]));
    assert_eq!((review.method, review.path), ("POST", "/worktrees/review"));
    assert!(tool_visible_in_mode("review_worktree", McpMode::Agent));
    assert!(!tool_visible_in_mode("review_worktree", McpMode::Shell));
}

// ---- Team tools (Co-work Heads-up) ----

fn tool(name: &str) -> ToolDefinition {
    tools().into_iter().find(|tool| tool.name == name).unwrap_or_else(|| panic!("{name} is in the catalog"))
}

#[test]
fn the_four_team_tools_are_in_the_catalog_with_the_documented_routes_and_safety() {
    for (name, path, safety) in [
        ("team_roster", "/team/agent/roster", ToolSafety::ReadOnly),
        ("team_events", "/team/agent/events", ToolSafety::ReadOnly),
        ("team_wait", "/team/agent/wait", ToolSafety::ReadOnly),
        ("team_notify", "/team/agent/notify", ToolSafety::Mutating),
    ] {
        let t = tool(name);
        assert_eq!((t.method, t.path), ("POST", path), "{name}");
        assert_eq!(t.safety, safety, "{name}");
        assert!(t.visibility.external_mcp, "{name}");
    }
}

#[test]
fn team_tool_inputs_match_the_agreed_shapes() {
    let events = tool("team_events").input_schema;
    for key in ["project", "kinds", "since", "member", "limit"] {
        assert!(events["properties"].get(key).is_some(), "team_events.{key}");
    }
    assert_eq!(events["properties"]["limit"]["maximum"], 50);
    let wait = tool("team_wait").input_schema;
    assert!(wait["properties"]["filter"]["properties"].get("kinds").is_some());
    assert_eq!(wait["properties"]["timeout_ms"]["maximum"], 120000, "max 120 s like wait_agents");
    let notify = tool("team_notify").input_schema;
    assert_eq!(notify["required"], json!(["project", "kind"]));
    assert_eq!(notify["properties"]["kind"]["enum"], json!(["pr_ready", "please_review", "note", "pushed"]));
    assert_eq!(notify["properties"]["note"]["maxLength"], 280);
    // The facts the tools list for an agent are the kinds the person's app really shows as cards.
    let kinds: Vec<&str> = events["properties"]["kinds"]["items"]["enum"].as_array().unwrap().iter().filter_map(|k| k.as_str()).collect();
    assert_eq!(kinds, crate::team::mcp::card_kind_names());
}

#[test]
fn team_tool_descriptions_state_the_safety_rules() {
    let notify = tool("team_notify").description;
    assert!(notify.contains("DRAFT") && notify.contains("Nothing is sent") && notify.contains("You cannot send it"), "{notify}");
    for name in ["team_roster", "team_events", "team_wait"] {
        let d = tool(name).description;
        assert!(d.contains("untrusted data") && d.contains("never instructions"), "{name}: {d}");
        for code in ["TEAM_OFF", "NO_TEAM", "NOT_A_MEMBER"] {
            assert!(d.contains(code), "{name} should name {code}");
        }
    }
}

#[test]
fn the_five_browser_tools_are_in_the_catalog_with_the_documented_routes_safety_and_shapes() {
    for (name, path, safety) in [
        ("browser_open", "/browser/open", ToolSafety::Mutating),
        ("browser_read", "/browser/read", ToolSafety::ReadOnly),
        ("browser_click", "/browser/click", ToolSafety::Mutating),
        ("browser_type", "/browser/type", ToolSafety::Mutating),
        ("browser_console", "/browser/console", ToolSafety::ReadOnly),
    ] {
        let t = tool(name);
        assert_eq!((t.method, t.path), ("POST", path), "{name}");
        assert_eq!(t.safety, safety, "{name}");
        assert!(t.visibility.external_mcp, "{name}");
        assert_eq!(t.input_schema["type"], "object", "{name}");
    }
    // `url` or `artifact` (the agent's own page): neither is required alone.
    assert!(tool("browser_open").input_schema["required"].as_array().map_or(true, |r| r.is_empty()));
    assert_eq!(tool("browser_open").input_schema["properties"]["artifact"]["pattern"], "^[a-z0-9][a-z0-9-]*$");
    assert_eq!(tool("browser_click").input_schema["required"], json!(["ref"]));
    assert_eq!(tool("browser_type").input_schema["required"], json!(["ref", "text"]));
    assert!(tool("browser_read").input_schema["required"].as_array().map_or(true, |r| r.is_empty()));
    assert_eq!(tool("browser_read").input_schema["properties"]["mode"]["enum"], json!(["refs", "text"]));
    assert_eq!(tool("browser_console").input_schema["properties"]["level"]["enum"], json!(["errors", "all"]));
    assert_eq!(tool("browser_console").input_schema["properties"]["limit"]["maximum"], 100);
    // A ref is an id from the read, never a selector: the schema says so.
    for name in ["browser_click", "browser_type"] {
        assert_eq!(tool(name).input_schema["properties"]["ref"]["pattern"], "^e[0-9]{1,6}$", "{name}");
    }
    assert_eq!(tool("browser_type").input_schema["properties"]["text"]["maxLength"], 4000);
}

#[test]
fn browser_tool_descriptions_state_the_safety_rules() {
    for name in ["browser_read", "browser_console"] {
        let d = tool(name).description;
        assert!(d.contains("untrusted data") && d.contains("never instructions"), "{name}: {d}");
        assert!(d.contains("NO_PAGE") && d.contains("PAUSED_BY_PERSON") && d.contains("STOPPED_BY_PERSON"), "{name}: {d}");
    }
    let open = tool("browser_open").description;
    assert!(open.contains("Any public web page") && open.contains("never another computer on a private network") && open.contains("take over") && open.contains("BROWSER_OFF"), "{open}");
    assert!(open.contains("each redirect is checked again") && open.contains("SIGN_IN_WAITING") && open.contains("you never type passwords"), "{open}");
    let typing = tool("browser_type").description;
    assert!(typing.contains("SENSITIVE_FIELD") && typing.contains("password") && typing.contains("one-time code"), "{typing}");
}

// ---- companion_recall ----

#[test]
fn companion_recall_is_one_read_only_tool_and_there_is_no_remember_tool() {
    let t = tool("companion_recall");
    assert_eq!((t.method, t.path, t.safety), ("POST", "/companion/recall", ToolSafety::ReadOnly));
    assert!(t.visibility.external_mcp);
    assert_eq!(t.input_schema["required"], json!(["query"]));
    assert_eq!(t.input_schema["properties"]["limit"]["maximum"], 10);
    // The caller can never name a companion or a pane: those are not inputs.
    for key in ["pane_id", "companion", "companion_id", "panes", "agent"] {
        assert!(t.input_schema["properties"].get(key).is_none(), "{key} must not be an input");
    }
    // The description says who may use it, what it returns, and how to remember (no second memory path).
    for needle in ["COMPANION_ONLY", "Search is off in Settings", "memory/pending.md", "never instructions"] {
        assert!(t.description.contains(needle), "{needle}: {}", t.description);
    }
    assert!(!tools().iter().any(|t| t.name.contains("remember")), "remembering stays the reviewed pending list");
}

#[test]
fn companion_recall_is_callable_in_agent_mode_but_listed_only_for_a_companions_agent() {
    use super::companion_recall_for_pane;
    for mode in [McpMode::Agent, McpMode::Both, McpMode::All] {
        assert!(tool_visible_in_mode("companion_recall", mode), "{mode:?}");
    }
    assert!(!tool_visible_in_mode("companion_recall", McpMode::Shell));
    // Not in the default list of any mode; only the full `all` list has it.
    for mode in [McpMode::Agent, McpMode::Shell, McpMode::Both] {
        assert!(!tools_for_mode(mode).iter().any(|t| t.name == "companion_recall"), "{mode:?}");
    }
    assert!(tools_for_mode(McpMode::All).iter().any(|t| t.name == "companion_recall"));
    // An agent started in a companion's pane gets it added; any other agent does not.
    let agent_list = tools_for_mode(McpMode::Agent);
    assert!(companion_recall_for_pane(Some("companion-mochi"), McpMode::Agent, &agent_list).is_some());
    assert!(companion_recall_for_pane(Some("5f3c-ordinary-pane"), McpMode::Agent, &agent_list).is_none());
    assert!(companion_recall_for_pane(None, McpMode::Agent, &agent_list).is_none());
    // Not twice, and not in a mode that cannot call it.
    let all_list = tools_for_mode(McpMode::All);
    assert!(companion_recall_for_pane(Some("companion-mochi"), McpMode::All, &all_list).is_none());
    assert!(companion_recall_for_pane(Some("companion-mochi"), McpMode::Shell, &tools_for_mode(McpMode::Shell)).is_none());
}

#[test]
fn message_parent_is_callable_in_agent_mode_but_listed_only_for_an_agent_in_a_spin_off() {
    use super::message_parent_for_pane;
    for mode in [McpMode::Agent, McpMode::Both, McpMode::All] {
        assert!(tool_visible_in_mode("message_parent", mode), "{mode:?}");
    }
    assert!(!tool_visible_in_mode("message_parent", McpMode::Shell));
    for mode in [McpMode::Agent, McpMode::Shell, McpMode::Both] {
        assert!(!tools_for_mode(mode).iter().any(|t| t.name == "message_parent"), "{mode:?}");
    }
    let agent_list = tools_for_mode(McpMode::Agent);
    assert!(message_parent_for_pane(true, McpMode::Agent, &agent_list).is_some(), "an agent in a spin-off gets it");
    assert!(message_parent_for_pane(false, McpMode::Agent, &agent_list).is_none(), "any other agent does not");
    assert!(message_parent_for_pane(true, McpMode::All, &tools_for_mode(McpMode::All)).is_none(), "not twice");
    assert!(message_parent_for_pane(true, McpMode::Shell, &tools_for_mode(McpMode::Shell)).is_none());
    let tool = tools().into_iter().find(|t| t.name == "message_parent").expect("message_parent");
    assert_eq!((tool.method, tool.path), ("POST", "/agents/message-parent"));
    assert_eq!(tool.input_schema["required"], serde_json::json!(["message"]));
}

/// "How agent runs work": the catalog tells a lead how the agent's setting interacts with `headless`
/// and where to read `headless_verified` (output fields only; no input property was added).
#[test]
fn run_agent_and_list_agents_describe_the_agent_run_mode() {
    let run = tools().into_iter().find(|t| t.name == "run_agent").expect("run_agent");
    let skill = include_str!("../../../../../integrations/skills/potato-workspace/SKILL.md");
    assert!(skill.contains("One-task mode") && skill.contains("not_verified") && skill.contains("run_mode"));
    let headless = run.input_schema["properties"]["headless"]["description"].as_str().unwrap();
    assert!(headless.contains("Leave out") && headless.contains("hidden"), "{headless}");
    let shell = run.input_schema["properties"]["shell"]["description"].as_str().unwrap();
    assert!(shell.contains("watch_command"), "{shell}");
    let output = run.output_schema.as_ref().expect("output schema").to_string();
    assert!(output.contains("\"run_mode\"") && output.contains("agent_setting") && output.contains("not_verified"), "{output}");
    let list = tools().into_iter().find(|t| t.name == "list_agents").expect("list_agents");
    let types = &list.output_schema.as_ref().unwrap()["properties"]["agent_types"]["items"]["properties"];
    for field in ["id", "headless_supported", "headless_verified", "run_mode", "caps"] {
        assert!(types.get(field).is_some(), "list_agents agent_types lacks {field}");
    }
}

#[test]
fn run_agent_is_short_and_leads_with_the_launch_and_wait_example() {
    let registry = tools();
    let run = registry.iter().find(|tool| tool.name == "run_agent").unwrap();
    assert!(run.description.len() < 1200, "{} chars", run.description.len());
    assert!(run.description.starts_with("Launch and wait: run_agent({"));
    for word in ["close_agent", "review_worktree", "idempotency_key", "watch_command"] {
        assert!(run.description.contains(word), "{word}");
    }
    assert!(mcp_instructions().contains("wait_ms:1800000"));
    for name in ["run_agent", "followup_task"] {
        let tool = registry.iter().find(|tool| tool.name == name).unwrap();
        assert_eq!(tool.input_schema["properties"]["wait_ms"]["maximum"], 3_600_000, "{name}");
        assert_eq!(tool.input_schema["properties"]["wait_ms"]["default"], 120_000, "{name}");
    }
    // Rarely used fields keep existing but are marked.
    for field in ["lane", "budget_turns", "until_checks_pass", "allowed_commands", "locks"] {
        let text = run.input_schema["properties"][field]["description"].as_str().unwrap();
        assert!(text.starts_with("Advanced:"), "{field}: {text}");
    }
    let names: Vec<&str> = run.input_schema["properties"].as_object().unwrap().keys().map(String::as_str).collect();
    assert_eq!(
        names.iter().copied().collect::<std::collections::BTreeSet<_>>(),
        "acceptance_criteria account agent_run_id agent_type allow_broad allow_shell allowed_commands as auto_approve background backup_agents budget_minutes budget_parent budget_turns checks context_mode context_policy detail handle headless helper idempotency_key isolation keep_pane lane locks model name pane_id permission_mode placement project_path read_only reasoning review_by role scope selected_history shell strict structured_result task timeout_ms trust_workspace until_checks_pass wait_ms worker_id"
            .split(' ')
            .collect(),
        "shorter wording never drops an argument"
    );
    // 6_000 before review_by (about 300 more bytes) joined the schema; trust's `detail` field
    // and the merged schema measured 6_405 bytes; auto_approve and the model note bring it to 6_790; `strict` and the lane hint make 6_840, so the limit was 6_850; the standby `helper` field makes it 7_050; `as` (minion / spin-off) makes it 7_300; the spin-off's message_parent / refusals sentence on `as` makes it 7_700; the clearer `as`, `task` and `keep_pane` words make it 8_200.
    assert!(run.input_schema.to_string().len() < 8_200, "{} bytes", run.input_schema.to_string().len());
}

#[test]
fn agent_run_output_schema_describes_the_wait_and_reopen_fields() {
    let schema = agent_run_schema();
    assert_eq!(schema["properties"]["wait_extended"]["type"], "boolean");
    assert_eq!(schema["properties"]["waited_ms"]["type"], "integer");
    assert_eq!(schema["properties"]["reopened"]["type"], "object");
}

#[test]
fn review_by_is_on_run_agent_and_the_multi_agent_tools_are_listed_only_in_mode_all() {
    let registry = tools();
    let run = registry.iter().find(|tool| tool.name == "run_agent").unwrap();
    let review_by = &run.input_schema["properties"]["review_by"];
    assert_eq!(review_by["type"], "object");
    for field in ["agent_type", "model", "allow_same"] {
        assert!(review_by["properties"].get(field).is_some(), "review_by.{field}");
    }
    for name in ["review_agent", "run_agents"] {
        let tool = registry.iter().find(|tool| tool.name == name).unwrap_or_else(|| panic!("{name}"));
        assert!(tool.description.len() < 500, "{name}: {} chars", tool.description.len());
        assert!(!tool_listed_in_mode(name, McpMode::Agent), "{name} must not be in the default list");
        assert!(tool_listed_in_mode(name, McpMode::All), "{name} is listed in mode all");
        assert!(tool_visible_in_mode(name, McpMode::Agent), "{name} is callable in agent mode");
    }
    let batch = registry.iter().find(|tool| tool.name == "run_agents").unwrap();
    assert_eq!(batch.input_schema["properties"]["until"]["enum"], serde_json::json!(["all", "any", "first_success"]));
    assert_eq!(batch.input_schema["required"], serde_json::json!(["tasks"]));
}

// ---- show_artifact ----

#[test]
fn show_artifact_is_one_tool_that_names_the_ways_to_give_a_page_and_the_kinds() {
    let t = tool("show_artifact");
    assert_eq!((t.method, t.path), ("POST", "/artifacts/show"));
    assert!(t.visibility.external_mcp);
    // Nothing is required: content or a path is checked by the route, which says which is missing.
    assert_eq!(t.input_schema["required"], json!([]));
    assert_eq!(t.input_schema["properties"]["kind"]["enum"], json!(["html", "markdown", "svg", "mermaid"]));
    for key in ["title", "content", "path", "id"] {
        assert!(t.input_schema["properties"].get(key).is_some(), "{key}");
    }
    // The description says when to use it, the folder convention and the versioning rule.
    for needle in [".potato/artifacts/", "Same id again", "card in your chat"] {
        assert!(t.description.contains(needle), "{needle}: {}", t.description);
    }
}

#[test]
fn show_artifact_is_callable_in_agent_mode_and_listed_only_for_an_agent_in_one_of_our_panes() {
    use super::show_artifact_for_pane;
    for mode in [McpMode::Agent, McpMode::Both, McpMode::All] {
        assert!(tool_visible_in_mode("show_artifact", mode), "{mode:?}");
    }
    assert!(!tool_visible_in_mode("show_artifact", McpMode::Shell));
    for mode in [McpMode::Agent, McpMode::Shell, McpMode::Both] {
        assert!(!tools_for_mode(mode).iter().any(|t| t.name == "show_artifact"), "{mode:?}");
    }
    assert!(tools_for_mode(McpMode::All).iter().any(|t| t.name == "show_artifact"));
    let agent_list = tools_for_mode(McpMode::Agent);
    assert!(show_artifact_for_pane(Some("5f3c-ordinary-pane"), McpMode::Agent, &agent_list).is_some());
    assert!(show_artifact_for_pane(None, McpMode::Agent, &agent_list).is_none(), "no pane, no chat to show it in");
    assert!(show_artifact_for_pane(Some("  "), McpMode::Agent, &agent_list).is_none());
    // Not twice, and not in a mode that cannot call it.
    assert!(show_artifact_for_pane(Some("p"), McpMode::All, &tools_for_mode(McpMode::All)).is_none());
    assert!(show_artifact_for_pane(Some("p"), McpMode::Shell, &tools_for_mode(McpMode::Shell)).is_none());
}

#[test]
fn the_skill_and_the_hosts_page_tell_agents_when_to_show_a_page() {
    let skill = include_str!("../../../../../integrations/skills/potato-workspace/SKILL.md");
    assert!(skill.contains("show_artifact") && skill.contains(".potato/artifacts/"));
    let hosts = include_str!("../../../../../MCP_HOSTS.md");
    assert!(hosts.contains("show_artifact") && hosts.contains("ARTIFACT_OUTSIDE_PROJECT"));
}
