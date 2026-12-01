//! Listed-surface tests: aliases and advanced tools are hidden from `tools/list` but stay callable.

use super::*;

/// The catalog version before the listed surface existed. It must have moved.
const CATALOG_VERSION_BEFORE_SURFACE: &str = "68-e4687e50f1687299";

fn names_for(mode: McpMode) -> Vec<&'static str> {
    tools_for_mode(mode)
        .into_iter()
        .map(|tool| tool.name)
        .collect()
}

#[test]
fn catalog_version_moved_when_the_listed_surface_was_introduced() {
    let version = catalog_version();
    assert_ne!(version, CATALOG_VERSION_BEFORE_SURFACE);
    // 68 tools before the Team tools were added (team_roster, team_events, team_wait, team_notify): 72, then 73 with companion_recall.
    // The five agent browser tools (browser_open, browser_read, browser_click, browser_type, browser_console) are the 77th to 81st (show_artifact is the 76th); the three project guide tools (read_guide_structure, read_guide_page, ask_guide) are the 82nd to 84th; workspace_config (app setup, plan then apply) is the 85th; message_parent (a spin-off writes to the agent that spun it off; listed only inside a spin-off) is the 86th; the four background terminal tools (start_terminal, read_terminal, wait_terminal, stop_terminal; listed by the shim for an agent in a Potato pane) are the 87th to 90th.
    assert!(version.starts_with("90-"), "{version}");
    assert_eq!(external_mcp_tool_count(), 90);
}

#[test]
fn catalog_version_covers_the_listing_tier() {
    // The tier code is part of the hash, so moving a tool between tiers moves the version.
    use super::surface::tier_code;
    assert_eq!(tier_code("run_agent"), 0);
    assert_eq!(tier_code("create_task"), 1);
    assert_eq!(tier_code("list_workers"), 2);
    assert_eq!(catalog_version(), catalog_version());
}

#[test]
fn aliases_are_hidden_from_tools_list_in_every_mode_but_all() {
    assert_eq!(
        ALIASES.iter().map(|(alias, _)| *alias).collect::<Vec<_>>(),
        [
            "list_workers",
            "send_agent",
            "cancel_agent",
            "wait_for_model",
            "wait_for_task",
            "wait_for_worker"
        ]
    );
    for mode in [McpMode::Agent, McpMode::Shell, McpMode::Both, McpMode::All] {
        let listed = names_for(mode);
        for (alias, _) in ALIASES {
            assert!(!listed.contains(alias), "{alias} is listed in {mode:?}");
        }
    }
    let all = names_for(McpMode::All);
    for (alias, canonical) in ALIASES {
        assert!(!all.contains(alias), "all mode must not list {alias}");
        assert!(
            callable_tools_for_mode(McpMode::All).iter().any(|t| t.name == *alias),
            "{alias} must stay callable by name"
        );
        assert!(
            all.contains(canonical),
            "{alias} points at unlisted {canonical}"
        );
    }
}

#[test]
fn aliases_stay_callable_exactly_where_they_were_before() {
    // Callable sets are untouched: agent mode keeps its three wrappers, shell keeps two waits,
    // and `both` / `all` can call every alias.
    for alias in ["list_workers", "send_agent", "cancel_agent"] {
        assert!(tool_visible_in_mode(alias, McpMode::Agent), "{alias} agent");
        assert!(!tool_visible_in_mode(alias, McpMode::Shell), "{alias} shell");
    }
    for alias in ["wait_for_model", "wait_for_worker"] {
        assert!(tool_visible_in_mode(alias, McpMode::Shell), "{alias} shell");
        assert!(!tool_visible_in_mode(alias, McpMode::Agent), "{alias} agent");
    }
    assert!(!tool_visible_in_mode("wait_for_task", McpMode::Agent));
    assert!(!tool_visible_in_mode("wait_for_task", McpMode::Shell));
    for (alias, _) in ALIASES {
        assert!(tool_visible_in_mode(alias, McpMode::Both), "{alias} both");
        assert!(tool_visible_in_mode(alias, McpMode::All), "{alias} all");
        assert!(
            callable_tools_for_mode(McpMode::Both)
                .iter()
                .any(|tool| tool.name == *alias),
            "{alias} must be in the callable set"
        );
    }
}

#[test]
fn every_alias_really_duplicates_its_canonical_tool() {
    let registry = tools();
    let find = |name: &str| registry.iter().find(|tool| tool.name == name).unwrap();
    // Same route and method: the bridge cannot tell the two apart.
    for (alias, canonical) in [
        ("list_workers", "list_agents"),
        ("send_agent", "followup_task"),
        ("cancel_agent", "interrupt_agent"),
    ] {
        let (a, c) = (find(alias), find(canonical));
        assert_eq!((a.method, a.path), (c.method, c.path), "{alias} vs {canonical}");
        assert_eq!(a.safety, c.safety, "{alias} vs {canonical}");
    }
    // send_agent is NOT a sibling of send_message: it starts a new turn like followup_task.
    assert_ne!(find("send_agent").path, find("send_message").path);
    assert!(find("send_agent").description.contains("followup_task"));
    // The wait aliases are presets of wait_for_panes on their own sub-routes.
    for alias in ["wait_for_model", "wait_for_task", "wait_for_worker"] {
        assert!(find(alias).path.starts_with("/panes/wait/"), "{alias}");
        assert!(
            find(alias).description.to_lowercase().contains("alias of wait_for_panes"),
            "{alias}"
        );
    }
    assert_eq!(alias_of("send_agent"), Some("followup_task"));
    assert_eq!(alias_of("run_agent"), None);
}

#[test]
fn listed_tool_count_per_mode_is_pinned() {
    assert_eq!(names_for(McpMode::Agent).len(), 12, "{:?}", names_for(McpMode::Agent));
    assert_eq!(names_for(McpMode::Shell).len(), 16, "{:?}", names_for(McpMode::Shell));
    assert_eq!(names_for(McpMode::Both).len(), 12, "{:?}", names_for(McpMode::Both));
    // The full list behind mode `all`: every tool except the six aliases.
    assert_eq!(names_for(McpMode::All).len(), 90 - ALIASES.len());
    assert_eq!(names_for(McpMode::All).len() + ALIASES.len(), external_mcp_tool_count());
}

#[test]
fn default_tools_list_is_exactly_the_core() {
    let mut expected = vec![
        "quick_ask", "run_agent", "wait_agents", "followup_task", "send_message",
        "list_agents", "inspect_agent", "answer_prompt", "close_agent", "review_worktree", "ask_user", "set_mode",
    ];
    expected.sort();
    for mode in [McpMode::Agent, McpMode::Both] {
        let mut got = names_for(mode);
        got.sort();
        assert_eq!(got, expected, "{mode:?}");
    }
}

#[test]
fn default_surfaces_stay_small_and_inside_the_callable_set() {
    assert!(names_for(McpMode::Agent).len() <= 40);
    assert!(names_for(McpMode::Both).len() <= 40);
    for mode in [McpMode::Agent, McpMode::Shell, McpMode::Both, McpMode::All] {
        let callable: Vec<_> = callable_tools_for_mode(mode)
            .into_iter()
            .map(|tool| tool.name)
            .collect();
        for name in names_for(mode) {
            assert!(callable.contains(&name), "{name} is listed but not callable in {mode:?}");
        }
    }
}

#[test]
fn unlisted_advanced_tools_are_still_callable_where_they_were() {
    for name in [
        "reply_opencode_question",
        "reply_opencode_permission",
        "read_opencode_messages",
        "read_opencode_worker_status",
        "session_identity",
        "attach_agents",
        "release_lease",
        "transfer_agent",
    ] {
        assert_eq!(tool_tier(name), ToolTier::Advanced, "{name}");
        assert!(
            tool_visible_in_mode(name, McpMode::Agent),
            "{name} must stay callable in agent mode"
        );
        assert!(!names_for(McpMode::Agent).contains(&name), "{name} should be unlisted");
        assert!(names_for(McpMode::All).contains(&name), "{name} is in the full list");
    }
    // The task board and friends were only ever callable in `both`; still so, still unlisted.
    for name in ["create_task", "claim_task", "acquire_resource_lock", "set_pane_role"] {
        assert!(tool_visible_in_mode(name, McpMode::Both), "{name}");
        assert!(!names_for(McpMode::Both).contains(&name), "{name}");
    }
}

#[test]
fn nothing_became_callable_or_uncallable_in_agent_and_shell_modes() {
    // The callable sets of agent and shell are the pre-change lists (33 and 18 names, with
    // set_mode counted in agent mode only through its always-visible rule), plus the four Team
    // tools in agent mode only. companion_recall (agent, both, all) is the 73rd; run_agents and review_agent are the 74th and 75th; show_artifact (agent, both, all) is the 76th; the five browser tools (agent, both, all) are the 77th to 81st; the three project guide tools (agent, both, all) are the 82nd to 84th; workspace_config (agent, both, all) is the 85th; message_parent (agent, both, all; listed by the shim only inside a spin-off) is the 86th; the four background terminal tools (agent, both, all) are the 87th to 90th.
    assert_eq!(callable_tools_for_mode(McpMode::Agent).len(), 55);
    assert_eq!(callable_tools_for_mode(McpMode::Shell).len(), 19);
    assert_eq!(callable_tools_for_mode(McpMode::Both).len(), 90);
    assert_eq!(callable_tools_for_mode(McpMode::All).len(), 90);
}

#[test]
fn the_five_tool_happy_path_is_listed_in_agent_mode() {
    let listed = names_for(McpMode::Agent);
    for name in ["quick_ask", "run_agent", "wait_agents", "followup_task", "list_agents", "set_mode"] {
        assert!(listed.contains(&name), "{name}");
        assert_eq!(tool_tier(name), ToolTier::Core);
    }
}

#[test]
fn set_mode_accepts_all_and_it_is_never_hidden() {
    assert_eq!(McpMode::parse("all"), Some(McpMode::All));
    assert_eq!(McpMode::All.as_str(), "all");
    let set_mode = tools()
        .into_iter()
        .find(|tool| tool.name == "set_mode")
        .unwrap();
    let modes = set_mode.input_schema["properties"]["mode"]["enum"]
        .as_array()
        .unwrap();
    assert!(modes.iter().any(|v| v == "all"));
    for mode in [McpMode::Agent, McpMode::Shell, McpMode::Both, McpMode::All] {
        assert!(names_for(mode).contains(&"set_mode"));
    }
}

#[test]
fn instructions_lead_with_the_five_tool_happy_path_in_order() {
    let text = mcp_instructions();
    let positions: Vec<usize> = [
        "1. quick_ask(",
        "2. run_agent(",
        "3. wait_agents(",
        "4. followup_task(",
        "5. list_agents()",
    ]
    .iter()
    .map(|name| text.find(name).unwrap_or_else(|| panic!("{name} missing")))
    .collect();
    assert!(positions.windows(2).all(|pair| pair[0] < pair[1]), "{positions:?}");
    // The lead is a launch-and-wait example; the numbered five-tool list follows it.
    assert!(text.find("wait_ms:1800000").unwrap() < positions[0]);
    assert!(text.starts_with("For a subagent or delegated task beyond a one-shot lookup, use run_agent"));
    assert!(text.contains("
Potato Workspace MCP"));
    // 3200 before the agent browser tools were named here (about 115 characters); 3300 before the standbys line (about 160).
    // 3500 before the seat and start-and-wake lines (about 250 more); 3950 once the wake line gave way to how a helper's
    // result and its questions come back (answer_prompt).
    // The standby seat lines had already taken it past 3950 (4083 on night/integration); 4250 once workspace_config is named (136 more); 4300 once run_agent names `as` (minion / spin-off); 4600 once the agent terminal tools (start/read/wait/stop_terminal) are named (4501 after merging feat/agent-terms).
    // 4800 once the ask_user line is in (about 170 more).
    assert!(text.len() < 4800,"instructions go out every session: {}", text.len());
    assert!(text.contains("Five tools"));
    assert!(text.contains("SCHEMA_DRIFT"));
    assert!(text.contains("Rebuild or reinstall the Potato Workspace MCP"));
    for (alias, _) in ALIASES {
        assert!(text.contains(alias), "instructions should name the hidden alias {alias}");
    }
}

#[test]
fn the_browser_tools_are_callable_by_name_in_agent_mode_but_not_listed_by_default() {
    let names = ["browser_open", "browser_read", "browser_click", "browser_type", "browser_console"];
    for name in names {
        assert_eq!(tool_tier(name), ToolTier::Advanced, "{name}");
        assert!(tool_visible_in_mode(name, McpMode::Agent), "{name} agent");
        assert!(tool_visible_in_mode(name, McpMode::Both), "{name} both");
        assert!(tool_visible_in_mode(name, McpMode::All), "{name} all");
        assert!(!tool_visible_in_mode(name, McpMode::Shell), "{name} shell: a terminal-control session does not drive a browser");
        assert!(!names_for(McpMode::Agent).contains(&name), "{name} listed in agent mode");
        assert!(!names_for(McpMode::Both).contains(&name), "{name} listed in both");
        assert!(names_for(McpMode::All).contains(&name), "{name} missing from all");
        // The instructions name them, so an agent can find them without a long tool list.
        assert!(mcp_instructions().contains(name), "{name}");
    }
}

#[test]
fn the_team_tools_are_callable_by_name_in_agent_mode_but_not_listed_by_default() {
    for name in ["team_roster", "team_events", "team_wait", "team_notify"] {
        assert_eq!(tool_tier(name), ToolTier::Advanced, "{name}");
        assert!(tool_visible_in_mode(name, McpMode::Agent), "{name} agent");
        assert!(tool_visible_in_mode(name, McpMode::Both), "{name} both");
        assert!(tool_visible_in_mode(name, McpMode::All), "{name} all");
        assert!(!tool_visible_in_mode(name, McpMode::Shell), "{name} shell: a terminal-control session has no business with the team");
        assert!(!names_for(McpMode::Agent).contains(&name), "{name} listed in agent mode");
        assert!(!names_for(McpMode::Both).contains(&name), "{name} listed in both");
        assert!(names_for(McpMode::All).contains(&name), "{name} missing from all");
    }
    // The instructions say they exist, so an orchestrator on a team can find them.
    for name in ["team_roster", "team_events", "team_wait", "team_notify"] {
        assert!(mcp_instructions().contains(name), "{name}");
    }
    assert!(mcp_instructions().contains("untrusted data"));
}

#[test]
fn workspace_config_is_one_advanced_mutating_tool_on_the_config_route() {
    let tool = tools().into_iter().find(|t| t.name == "workspace_config").expect("the tool exists");
    assert_eq!((tool.method, tool.path), ("POST", "/config/op"));
    assert_eq!(tool.safety, ToolSafety::Mutating);
    assert_eq!(tool_tier("workspace_config"), ToolTier::Advanced);
    assert!(tool_visible_in_mode("workspace_config", McpMode::Agent));
    assert!(tool_visible_in_mode("workspace_config", McpMode::Both));
    assert!(tool_visible_in_mode("workspace_config", McpMode::All));
    assert!(!tool_visible_in_mode("workspace_config", McpMode::Shell), "a terminal-control session has no business with app setup");
    assert!(!names_for(McpMode::Agent).contains(&"workspace_config"), "callable, not listed by default");
    assert!(!names_for(McpMode::Both).contains(&"workspace_config"));
    assert!(names_for(McpMode::All).contains(&"workspace_config"));
    // The agent is told the person says Allow, and what the safety limits are.
    for needle in ["Allow", "CONSENT_PENDING", "plan_id", "Logins, lending, devices and secrets cannot be changed"] {
        assert!(tool.description.contains(needle), "{needle}");
    }
    assert!(mcp_instructions().contains("workspace_config"));
    // The input is the three operations, nothing that carries a secret.
    assert_eq!(tool.input_schema["properties"]["op"]["enum"], serde_json::json!(["plan", "apply", "read"]));
}
