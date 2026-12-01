//! A file the chat mentions: find it, show it in the file manager, or open a document in its default program.
//! The path is agent text, so it is untrusted. Unlike the Files card it may be anywhere on this PC (a download, a
//! scratch file), but never a network or device address, and only document and picture kinds are ever opened.

use super::{canonical_root, plain, resolve_in_root, show_in_manager, start_default, OPENABLE};
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Mentioned {
    /// The full path, without the `\\?\` prefix.
    pub path: String,
    pub is_dir: bool,
    pub in_project: bool,
    /// "Open" may start it in its default program.
    pub openable: bool,
}

/// Pictures and logs, on top of `OPENABLE`.
const ALSO_OPENABLE: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "bmp", "log", "json"];

fn refused() -> String {
    "FILES_REFUSED: That path cannot be opened from here.".to_string()
}

fn locate(root: &str, given: &str) -> Result<(PathBuf, Mentioned), String> {
    // Checked on the text, before the disk is touched: merely looking at `\\server\file` signs in to that server.
    let two_slashes = given.chars().take(2).filter(|c| matches!(c, '/' | '\\')).count() == 2;
    if given.trim().is_empty() || two_slashes || given.chars().any(|c| c.is_control() || c == '"') {
        return Err(refused());
    }
    let bytes = given.as_bytes();
    let drive = cfg!(windows) && bytes.len() > 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && matches!(bytes[2], b'/' | b'\\');
    // Any other `:` is a drive-relative path, a file stream or an address.
    if cfg!(windows) && given[if drive { 2 } else { 0 }..].contains(':') {
        return Err(refused());
    }
    let (file, in_project) = if Path::new(given).is_absolute() {
        let file = fs::canonicalize(given).map_err(|_| "FILES_NOT_FOUND: That file is not there any more.".to_string())?;
        let in_project = canonical_root(root).is_ok_and(|r| file.starts_with(r));
        (file, in_project)
    } else {
        (resolve_in_root(root, given)?.1, true)
    };
    let is_dir = file.is_dir();
    let ext = file.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    // A macro workbook is a program in a document's clothes, and this one was named by an agent.
    let openable = file.is_file() && ext != "xlsm" && (OPENABLE.contains(&ext.as_str()) || ALSO_OPENABLE.contains(&ext.as_str()));
    let path = plain(&file);
    Ok((file, Mentioned { path, is_dir, in_project, openable }))
}

/// What the mentioned path is on this PC (relative ones are looked for in `root`).
pub fn find_mentioned(root: &str, given: &str) -> Result<Mentioned, String> {
    locate(root, given).map(|(_, found)| found)
}

/// Shows it in the file manager, selected. Nothing is run.
pub fn reveal_mentioned(root: &str, given: &str) -> Result<(), String> {
    show_in_manager(&locate(root, given)?.0)
}

/// Opens a document or picture in its default program. A program or script is refused.
pub fn open_mentioned(root: &str, given: &str) -> Result<(), String> {
    let (file, found) = locate(root, given)?;
    if !found.openable {
        return Err("FILES_NOT_OPENABLE: That kind of file is not opened from here.".to_string());
    }
    start_default(&file)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_mentioned_file_is_found_anywhere_local_but_never_a_network_path_or_a_program_to_open() {
        let base = std::env::temp_dir().join(format!("potato-mentioned-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let (root, other) = (base.join("project"), base.join("down loads, new"));
        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir_all(&other).unwrap();
        fs::write(root.join("src/a.txt"), "a").unwrap();
        let root = root.to_str().unwrap();

        let inside = find_mentioned(root, "src/a.txt").unwrap();
        assert!(inside.in_project && inside.openable && !inside.is_dir, "{inside:?}");
        for (name, openable) in [("n.txt", true), ("p.PNG", true), ("x.exe", false), ("x.bat", false), ("x.ps1", false), ("x.js", false), ("x.lnk", false), ("x.xlsm", false), ("noext", false)] {
            fs::write(other.join(name), "x").unwrap();
            let found = find_mentioned(root, other.join(name).to_str().unwrap()).unwrap();
            assert_eq!((found.openable, found.in_project), (openable, false), "{name}");
            // Only the refused kinds: the others would really open a window.
            if !openable {
                let err = open_mentioned(root, &found.path).unwrap_err();
                assert!(err.starts_with("FILES_NOT_OPENABLE"), "{name}: {err}");
            }
        }
        for path in [r"\\server\share\a.txt", "//server/share/a.txt", r"\/server\a", r"\\?\C:\a.txt", r"\\.\pipe\x","a\"b", "", "a\nb"] {
            assert!(find_mentioned(root, path).unwrap_err().starts_with("FILES_REFUSED"), "{path:?}");
        }
        #[cfg(windows)]
        for path in ["C:a.txt", r"C:\a.txt:stream", "src/a.txt:s", "https://x.test/a"] {
            assert!(find_mentioned(root, path).unwrap_err().starts_with("FILES_REFUSED"), "{path}");
        }
        assert!(find_mentioned(root, "../down loads, new/n.txt").unwrap_err().starts_with("FILES_OUTSIDE"));
        assert!(find_mentioned(root, "src/gone.txt").unwrap_err().starts_with("FILES_NOT_FOUND"));
        assert!(find_mentioned(root, other.join("gone.txt").to_str().unwrap()).unwrap_err().starts_with("FILES_NOT_FOUND"));
        let _ = fs::remove_dir_all(&base);
    }
}
