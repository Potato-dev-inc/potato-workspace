//! The person's OWN way in, when it is not the agent's login: an API key, a gateway address or a cloud provider they set up
//! for the agent on this PC (shell variables, or the agent's own settings file). The terminal honours these; a chat must too,
//! and no screen may ask such a person to sign in. Founder decision 2026-12-27 (it replaces "never a key" of 2026-11-01).
//!
//! Each profile answers from a [`Shell`] (`TuiProfile::own_way`), pure: tests never read the real machine. The answer holds
//! variable NAMES only; `acp::launch::resolve_spawn` copies their values from the app's environment into that agent's own
//! process and nowhere else. Never used for a borrowed sign-in, an extra account or a chat on another computer.

use std::path::PathBuf;

/// The app's environment and the person's home folder.
#[derive(Clone, Default)]
pub struct Shell {
    pub vars: Vec<(String, String)>,
    pub home: Option<PathBuf>,
}

impl Shell {
    pub fn real() -> Self {
        let vars = std::env::vars_os().filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?))).collect();
        Self { vars, home: crate::app_paths::home_dir() }
    }

    /// A variable that is set to something.
    pub fn get(&self, name: &str) -> Option<&str> {
        let same = |n: &str| if cfg!(windows) { n.eq_ignore_ascii_case(name) } else { n == name };
        self.vars.iter().find(|(n, _)| same(n)).map(|(_, v)| v.trim()).filter(|v| !v.is_empty())
    }

    /// The names that are set to something and start with one of `prefixes`.
    pub fn names_with(&self, prefixes: &[&str]) -> Vec<String> {
        self.vars.iter().filter(|(n, v)| !v.trim().is_empty() && prefixes.iter().any(|p| n.to_ascii_uppercase().starts_with(p))).map(|(n, _)| n.clone()).collect()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Way {
    /// A key or token of the person's own.
    Key,
    /// Their own gateway, cloud account or model server.
    Provider,
}

impl Way {
    pub fn id(self) -> &'static str {
        match self {
            Way::Key => "key",
            Way::Provider => "provider",
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct OwnWay {
    /// What the agent works on instead of its login. `None`: its login (or nothing) decides.
    pub way: Option<Way>,
    /// The variables the agent needs from the app's environment.
    pub env: Vec<String>,
}
