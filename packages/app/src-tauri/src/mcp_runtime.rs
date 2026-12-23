//! Resolve how CLI hosts should launch the Potato Workspace MCP stdio server.

use once_cell::sync::OnceCell;
use std::path::{Path, PathBuf};

static BUNDLED_MCP_SCRIPT: OnceCell<PathBuf> = OnceCell::new();
static BUNDLED_MCP_BINARY: OnceCell<PathBuf> = OnceCell::new();

pub fn set_bundled_mcp_script(path: PathBuf) {
    let _ = BUNDLED_MCP_SCRIPT.set(path);
}

pub fn bundled_mcp_script() -> Option<&'static Path> {
    BUNDLED_MCP_SCRIPT.get().map(|p| p.as_path())
}

pub fn set_bundled_mcp_binary(path: PathBuf) {
    let _ = BUNDLED_MCP_BINARY.set(path);
}

pub fn bundled_mcp_binary() -> Option<&'static Path> {
    BUNDLED_MCP_BINARY.get().map(|p| p.as_path())
}

/// The MCP binary's file name on this platform.
fn mcp_binary_name() -> &'static str {
    if cfg!(windows) {
        "potato-workspace-mcp.exe"
    } else {
        "potato-workspace-mcp"
    }
}

/// Where a dev build (no installed resource folder) may find the Rust MCP binary, best first: the
/// package's `dist` (where it is built), the staged `src-tauri/resources/bin`, `<exe dir>/bin` (what
/// Tauri's resource folder is in a dev run, e.g. `target/debug/bin`), and last the copy right next to the
/// running exe. An installed copy ships that one only (the MSI no longer carries `resources/bin/<mcp exe>`).
pub fn dev_mcp_binary_candidates(manifest_dir: &Path, exe_dir: Option<&Path>) -> Vec<PathBuf> {
    let name = mcp_binary_name();
    let mut list = vec![
        manifest_dir.join("../../mcp-server/dist").join(name),
        manifest_dir.join("resources/bin").join(name),
    ];
    if let Some(dir) = exe_dir {
        list.push(dir.join("bin").join(name));
        list.push(dir.join(name));
    }
    list
}

/// The MCP program an installed copy ships: right next to the app's own exe. A release build uses this before
/// any dev location, because the folder it was compiled in may still exist on the building PC (it did on the
/// founder's PC, so agents were pointed at a build folder instead of Program Files).
pub fn installed_mcp_binary(exe_dir: Option<&Path>) -> Option<PathBuf> {
    exe_dir.map(|dir| dir.join(mcp_binary_name())).filter(|path| path.is_file())
}

/// The first of [`dev_mcp_binary_candidates`] that exists.
pub fn dev_mcp_binary(manifest_dir: &Path, exe_dir: Option<&Path>) -> Option<PathBuf> {
    dev_mcp_binary_candidates(manifest_dir, exe_dir).into_iter().find(|path| path.is_file())
}

pub fn using_bundled_mcp() -> bool {
    bundled_mcp_binary().is_some() || bundled_mcp_script().is_some()
}

/// Where an installed copy keeps a bundled file named `rel` (relative to the `resources/` folder of tauri.conf.json),
/// best first: `<resource dir>/rel`, `<resource dir>/resources/rel` (the installer keeps the folder name, so this is
/// where a Windows MSI or a Linux package has it), then the same two next to the running exe. The first that is a file.
pub fn installed_resource(resource_dir: Option<&Path>, exe_dir: Option<&Path>, rel: &str) -> Option<PathBuf> {
    resource_candidates(resource_dir, exe_dir, rel).into_iter().find(|path| path.is_file())
}

/// Like [`installed_resource`], for a bundled folder (`pwa-dist`): the first candidate that is a directory.
pub fn installed_resource_dir(resource_dir: Option<&Path>, exe_dir: Option<&Path>, rel: &str) -> Option<PathBuf> {
    resource_candidates(resource_dir, exe_dir, rel).into_iter().find(|path| path.is_dir())
}

/// `path` without the Windows extended-length prefix: `\\?\C:\x` becomes `C:\x`, `\\?\UNC\h\s` becomes `\\h\s`.
/// Tauri's `resource_dir()` returns the prefixed spelling on Windows; node and npm (and `cmd.exe` behind npm's
/// install scripts) split it at the first space ("Program Files") and fail with `EISDIR ... lstat 'C:'`.
/// Any other path comes back unchanged.
pub fn without_verbatim_prefix(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    match text.strip_prefix(r"\\?\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => path.to_path_buf(),
    }
}

fn resource_candidates(resource_dir: Option<&Path>, exe_dir: Option<&Path>, rel: &str) -> Vec<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    for base in [resource_dir, exe_dir].into_iter().flatten() {
        let base = without_verbatim_prefix(base);
        for path in [base.join(rel), base.join("resources").join(rel)] {
            if !candidates.contains(&path) {
                candidates.push(path);
            }
        }
    }
    candidates
}

#[cfg(test)]
thread_local! {
    static TEST_BUNDLED: std::cell::RefCell<Option<(String, Vec<String>)>> = const { std::cell::RefCell::new(None) };
}

/// Runs `f` as if this app's bundled MCP program were `command args` (this thread only), so a test needs no
/// process-wide state.
#[cfg(test)]
pub fn with_test_bundled<R>(command: &str, args: &[&str], f: impl FnOnce() -> R) -> R {
    TEST_BUNDLED.with(|slot| *slot.borrow_mut() = Some((command.to_string(), args.iter().map(|a| a.to_string()).collect())));
    let out = f();
    TEST_BUNDLED.with(|slot| *slot.borrow_mut() = None);
    out
}

#[cfg(test)]
fn test_bundled() -> Option<McpLaunchSpec> {
    TEST_BUNDLED.with(|slot| slot.borrow().clone()).map(|(command, args)| McpLaunchSpec { command, args })
}

#[cfg(not(test))]
fn test_bundled() -> Option<McpLaunchSpec> {
    None
}

pub struct McpLaunchSpec {
    pub command: String,
    pub args: Vec<String>,
}

pub fn npm_mcp_launch_spec() -> McpLaunchSpec {
    McpLaunchSpec {
        command: "npx".into(),
        args: vec!["-y".into(), "@potato-workspace/mcp".into()],
    }
}

/// The launch spec of a bundled program (the Rust MCP exe, else the Node bundle), or None when this install has
/// neither. Unlike [`mcp_launch_spec`] it never falls back to the npm package, which is not published.
pub fn bundled_launch_spec() -> Option<McpLaunchSpec> {
    if let Some(spec) = test_bundled() {
        return Some(spec);
    }
    if let Some(binary) = bundled_mcp_binary() {
        return Some(McpLaunchSpec { command: crate::app_paths::path_for_host_config(binary), args: vec![] });
    }
    bundled_mcp_script().map(|script| McpLaunchSpec {
        command: resolve_node_executable(),
        args: vec![crate::app_paths::path_for_host_config(script)],
    })
}

/// Command + args written into Claude / Codex / OpenCode MCP config.
pub fn mcp_launch_spec() -> McpLaunchSpec {
    if let Some(spec) = test_bundled() {
        return spec;
    }
    if let Some(binary) = bundled_mcp_binary() {
        return McpLaunchSpec {
            command: crate::app_paths::path_for_host_config(binary),
            args: vec![],
        };
    }
    if let Some(script) = bundled_mcp_script() {
        return McpLaunchSpec {
            command: resolve_node_executable(),
            args: vec![crate::app_paths::path_for_host_config(script)],
        };
    }
    npm_mcp_launch_spec()
}

fn resolve_node_executable() -> String {
    which_node_executable()
        .map(|path| crate::app_paths::path_for_host_config(Path::new(&path)))
        .unwrap_or_else(|| "node".into())
}

#[cfg(unix)]
fn which_node_executable() -> Option<String> {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
    let output = crate::proc_util::hidden_command(&shell)
        .args(["-l", "-c", "command -v node"])
        .env("PATH", crate::shell_env::path_for_spawn())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let path = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if path.is_empty() {
        None
    } else {
        Some(path)
    }
}

#[cfg(windows)]
fn which_node_executable() -> Option<String> {
    let output = crate::proc_util::hidden_command("cmd.exe")
        .args(["/C", "where node"])
        .env("Path", crate::shell_env::path_for_spawn())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .next()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(str::to_string)
}

#[cfg(all(not(unix), not(windows)))]
fn which_node_executable() -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fallback_uses_npx_when_no_bundle() {
        let spec = mcp_launch_spec();
        assert_eq!(spec.command, "npx");
        assert!(spec.args.contains(&"@potato-workspace/mcp".to_string()));
    }
}

#[cfg(test)]
mod dev_fallback_tests {
    use super::*;

    #[test]
    fn a_dev_build_finds_the_mcp_binary_in_the_staged_resources_folder() {
        // VERIFY-R13 #3: the exe sat in src-tauri/resources/bin only, so Hook Lane stayed inactive.
        let root = std::env::temp_dir().join(format!("pm-mcp-dev-{}", uuid::Uuid::new_v4()));
        let manifest = root.join("packages/app/src-tauri");
        let staged = manifest.join("resources/bin");
        std::fs::create_dir_all(&staged).unwrap();
        assert_eq!(dev_mcp_binary(&manifest, None), None, "nothing built or staged yet");
        std::fs::write(staged.join(mcp_binary_name()), "x").unwrap();
        assert_eq!(dev_mcp_binary(&manifest, None), Some(manifest.join("resources/bin").join(mcp_binary_name())));
        // The exe-side `bin` folder (a dev run's resource dir) counts too, after the other two.
        let exe_dir = root.join("target/debug");
        std::fs::create_dir_all(exe_dir.join("bin")).unwrap();
        std::fs::write(exe_dir.join("bin").join(mcp_binary_name()), "x").unwrap();
        let only_exe = root.join("elsewhere");
        assert_eq!(dev_mcp_binary(&only_exe, Some(&exe_dir)), Some(exe_dir.join("bin").join(mcp_binary_name())));
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn an_install_with_only_the_copy_next_to_the_app_finds_the_mcp_binary() {
        let install = std::env::temp_dir().join(format!("pm-mcp-one-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(install.join("resources/bin")).unwrap();
        std::fs::write(install.join("resources/bin/cloudflared.exe"), "x").unwrap();
        let elsewhere = install.join("no-source-tree");
        assert_eq!(dev_mcp_binary(&elsewhere, Some(&install)), None, "no copy at all yet");
        std::fs::write(install.join(mcp_binary_name()), "x").unwrap();
        assert_eq!(installed_resource(Some(&install), Some(&install), &format!("bin/{}", mcp_binary_name())), None);
        assert_eq!(dev_mcp_binary(&elsewhere, Some(&install)), Some(install.join(mcp_binary_name())));
        std::fs::remove_dir_all(&install).ok();
    }
}

#[cfg(test)]
mod installed_layout_tests {
    use super::*;

    #[test]
    fn a_bundled_folder_is_found_under_the_installers_resources_folder() {
        let install = std::env::temp_dir().join(format!("pm-mcp-folder-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(install.join("resources/pwa-dist/assets")).unwrap();
        assert_eq!(installed_resource_dir(Some(&install), Some(&install), "pwa-dist"), Some(install.join("resources/pwa-dist")));
        assert_eq!(installed_resource_dir(Some(&install), None, "nope"), None);
        // A file is not a folder.
        std::fs::write(install.join("resources/plain"), "x").unwrap();
        assert_eq!(installed_resource_dir(Some(&install), None, "plain"), None);
    }

    /// Tauri spells the resource folder with the `\\?\` prefix on Windows; a path handed to node or npm must not have it.
    #[cfg(windows)]
    #[test]
    fn a_verbatim_resource_dir_comes_back_as_a_plain_path() {
        let install = std::env::temp_dir().join(format!("pm mcp verbatim {}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(install.join("resources/node")).unwrap();
        let verbatim = std::path::PathBuf::from(format!(r"\\?\{}", install.display()));
        let found = installed_resource_dir(Some(&verbatim), None, "node").unwrap();
        assert_eq!(found, install.join("resources/node"));
        assert!(!found.to_string_lossy().starts_with(r"\\?\"));
    }

    /// The 1.0.6 MSI layout: tauri.conf.json lists `resources/bin/*` and `resources/mcp-stdio.bundle.cjs`, and the
    /// installer keeps that folder name, so the files are under `<install>/resources/`, not next to the exe.
    #[test]
    fn an_installed_copy_finds_its_tools_under_the_resources_folder() {
        let install = std::env::temp_dir().join(format!("pm-mcp-install-{}", uuid::Uuid::new_v4()));
        let bin = install.join("resources/bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join(mcp_binary_name()), "x").unwrap();
        std::fs::write(install.join("resources/mcp-stdio.bundle.cjs"), "x").unwrap();
        let rel = format!("bin/{}", mcp_binary_name());

        // Tauri's resource dir on Windows is the exe's folder: the old lookup (`<resource dir>/bin/...`) found nothing.
        assert!(!install.join(&rel).is_file());
        assert_eq!(installed_resource(Some(&install), Some(&install), &rel), Some(install.join("resources").join(&rel)));
        assert_eq!(
            installed_resource(None, Some(&install), "mcp-stdio.bundle.cjs"),
            Some(install.join("resources/mcp-stdio.bundle.cjs"))
        );
        assert_eq!(installed_resource(Some(&install), Some(&install), "missing.bin"), None);
        std::fs::remove_dir_all(&install).ok();
    }

    #[test]
    fn a_resource_dir_that_already_holds_the_file_directly_still_works() {
        let dir = std::env::temp_dir().join(format!("pm-mcp-flat-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.cjs"), "x").unwrap();
        assert_eq!(installed_resource(Some(&dir), None, "a.cjs"), Some(dir.join("a.cjs")));
        std::fs::remove_dir_all(&dir).ok();
    }
}

#[cfg(test)]
mod installed_binary_tests {
    use super::*;

    #[test]
    fn an_installed_copy_uses_the_program_next_to_the_app_and_nothing_else() {
        let dir = std::env::temp_dir().join(format!("pm-installed-mcp-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(installed_mcp_binary(Some(&dir)), None, "missing: none");
        let exe = dir.join(mcp_binary_name());
        std::fs::write(&exe, b"x").unwrap();
        assert_eq!(installed_mcp_binary(Some(&dir)), Some(exe));
        assert_eq!(installed_mcp_binary(None), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
