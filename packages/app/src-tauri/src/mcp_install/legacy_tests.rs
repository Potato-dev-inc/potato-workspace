use super::*;

const CURRENT: &str = "C:/Program Files/Potato Workspace/potato-workspace-mcp.exe";
const OURS_OLD_NAME: &str = "C:/Program Files/Potato Workspace/puppet-master-mcp.exe";
const OTHER_PRODUCT: &str = "C:/Program Files/Puppet Master/puppet-master-mcp.exe";

fn current() -> McpLaunchSpec {
    McpLaunchSpec { command: CURRENT.into(), args: vec![] }
}

fn temp(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("pm-legacy-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn only_this_apps_programs_count_as_ours() {
    assert!(command_is_ours(CURRENT, &current()));
    assert!(command_is_ours(OURS_OLD_NAME, &current()));
    assert!(command_is_ours("C:\\Program Files\\Potato Workspace\\puppet-master-mcp.exe", &current()));
    assert!(!command_is_ours(OTHER_PRODUCT, &current()));
    assert!(!command_is_ours("npx", &current()));
    assert!(!command_is_ours("C:/Program Files/Potato Workspace/node.exe", &current()));
    assert!(!command_is_ours("", &current()));
}

#[test]
fn our_old_entries_go_and_the_other_products_stay() {
    let home = temp("ours");
    fs::write(
        home.join(".claude.json"),
        json!({"mcpServers": {"puppet-master": {"command": OURS_OLD_NAME}, "other": {"command": "node"}}}).to_string(),
    )
    .unwrap();
    fs::create_dir_all(home.join(".codex")).unwrap();
    fs::write(
        home.join(".codex").join("config.toml"),
        format!("model = \"keep\"\n\n[mcp_servers.puppet-master]\ncommand = \"{OURS_OLD_NAME}\"\n\n[mcp_servers.other]\ncommand = \"x\"\n"),
    )
    .unwrap();
    let opencode = home.join("opencode.json");
    fs::write(&opencode, json!({"mcp": {"puppet-master": {"command": [OURS_OLD_NAME]}, "keep": {"command": ["y"]}}}).to_string()).unwrap();

    let done = migrate_legacy_in(&current(), Some(&home), &Some(opencode.clone()));
    assert_eq!(done, Migrated { claude: true, codex: true, opencode: true });
    let claude: Value = serde_json::from_str(&fs::read_to_string(home.join(".claude.json")).unwrap()).unwrap();
    assert!(claude["mcpServers"].get("puppet-master").is_none() && claude["mcpServers"]["other"].is_object());
    let codex = fs::read_to_string(home.join(".codex").join("config.toml")).unwrap();
    assert!(codex.contains("model = \"keep\"") && codex.contains("[mcp_servers.other]") && !codex.contains("puppet-master"), "{codex}");
    let oc: Value = serde_json::from_str(&fs::read_to_string(&opencode).unwrap()).unwrap();
    assert!(oc["mcp"].get("puppet-master").is_none() && oc["mcp"]["keep"].is_object());
    assert_eq!(migrate_legacy_in(&current(), Some(&home), &Some(opencode)), Migrated::default());
    let _ = fs::remove_dir_all(&home);
}

#[test]
fn an_entry_that_is_not_ours_is_never_removed() {
    let home = temp("theirs");
    let claude = json!({"mcpServers": {"puppet-master": {"command": OTHER_PRODUCT}}}).to_string();
    fs::write(home.join(".claude.json"), &claude).unwrap();
    fs::create_dir_all(home.join(".codex")).unwrap();
    let codex = format!("[mcp_servers.puppet-master]\ncommand = \"{OTHER_PRODUCT}\"\n");
    fs::write(home.join(".codex").join("config.toml"), &codex).unwrap();
    assert_eq!(migrate_legacy_in(&current(), Some(&home), &None), Migrated::default());
    assert_eq!(fs::read_to_string(home.join(".claude.json")).unwrap(), claude);
    assert_eq!(fs::read_to_string(home.join(".codex").join("config.toml")).unwrap(), codex);
    let _ = fs::remove_dir_all(&home);
}

#[test]
fn a_project_file_loses_our_old_entry_only_when_it_is_being_rewritten_anyway() {
    // Rewritten (the current entry is missing): our old entry goes, the other product's and others stay.
    let mut doc = json!({"mcpServers": {"puppet-master": {"command": OURS_OLD_NAME}, "other": {"command": "node"}}});
    drop_legacy_entry(&mut doc, &current());
    assert!(doc["mcpServers"].get("puppet-master").is_none() && doc["mcpServers"]["other"].is_object());
    let mut theirs = json!({"mcpServers": {"puppet-master": {"command": OTHER_PRODUCT}}});
    let before = theirs.clone();
    drop_legacy_entry(&mut theirs, &current());
    assert_eq!(theirs, before);

    // End to end: a file that is already complete is never touched, even with an old entry in it.
    let cwd = temp("project");
    let mcp = cwd.join(".mcp.json");
    let mut full = json!({});
    crate::mcp_install::claude::merge_mcp_servers(&mut full, McpLaunchSource::Auto);
    let ours_old = OURS_OLD_NAME;
    full["mcpServers"]["puppet-master"] = json!({"command": ours_old});
    write_json_pretty(&mcp, &full).unwrap();
    let text = fs::read_to_string(&mcp).unwrap();
    let r = ensure_claude_mcp(&cwd, McpLaunchSource::Auto).unwrap();
    if !crate::mcp_install::claude::claude_mcp_needs_refresh(&cwd, McpLaunchSource::Auto) {
        assert_eq!(fs::read_to_string(&mcp).unwrap(), text, "no surprise edit: {r:?}");
    }
    // Missing the current entry: the file is rewritten, and our old entry leaves with it.
    write_json_pretty(&mcp, &json!({"mcpServers": {"puppet-master": {"command": ours_old}, "other": {"command": "node"}}})).unwrap();
    ensure_claude_mcp(&cwd, McpLaunchSource::Auto).unwrap();
    let doc = read_json_safe(&mcp).unwrap();
    assert!(doc["mcpServers"].get("puppet-master").is_none() && doc["mcpServers"]["other"].is_object() && doc["mcpServers"]["potato-workspace"].is_object(), "{doc}");
    let _ = fs::remove_dir_all(&cwd);
}
