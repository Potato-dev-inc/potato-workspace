//! Who is on the other end of a watch connection: is that program running as the same Windows user as this app?
//!
//! The process that owns the client end of the socket comes from the OS table (`companion::peer::SystemTcp`), its
//! user from the process token. Users are compared by security id (SID), never by name: two accounts can share a
//! name on a localised Windows. Anything that cannot be decided is `Unknown`, and the listener refuses it.
//!
//! The check runs at accept, before a byte of the request is read, and the process must have started no later than the
//! connection was created: a process that started after it cannot be the one that connected (its pid was reused).

use crate::companion::peer::Peer;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    Same,
    Other,
    Unknown,
}

/// The decision, in one place for the tests: both SIDs known and equal is `Same`, both known and different is `Other`.
pub fn judge_sids(app: Option<&[u8]>, owner: Option<&[u8]>) -> Verdict {
    match (app, owner) {
        (Some(a), Some(o)) if !a.is_empty() && !o.is_empty() => {
            if a == o {
                Verdict::Same
            } else {
                Verdict::Other
            }
        }
        _ => Verdict::Unknown,
    }
}

/// The pid-reuse rule, in one place for the tests: the process started no later than the connection was created.
/// Either time unknown is `false`.
pub fn started_before(process_started: Option<u64>, connection_created: Option<u64>) -> bool {
    matches!((process_started, connection_created), (Some(p), Some(c)) if c != 0 && p <= c)
}

/// What the listener asks about each connection.
pub trait SameUser: Send + Sync {
    fn verdict(&self, peer: &Peer) -> Verdict;
}

/// The real check.
pub struct SystemOwner;

impl SameUser for SystemOwner {
    fn verdict(&self, peer: &Peer) -> Verdict {
        static APP_SID: std::sync::OnceLock<Option<Vec<u8>>> = std::sync::OnceLock::new();
        let app = APP_SID.get_or_init(|| user_sid_of(std::process::id()));
        let Some((pid, created)) = connection_owner(peer) else { return Verdict::Unknown };
        let Some((sid, started)) = process_facts(pid) else { return Verdict::Unknown };
        if !started_before(Some(started), Some(created)) {
            return Verdict::Unknown;
        }
        judge_sids(app.as_deref(), Some(&sid))
    }
}

#[cfg(windows)]
fn connection_owner(peer: &Peer) -> Option<(u32, u64)> {
    crate::companion::peer::owner_with_created(peer)
}

#[cfg(not(windows))]
fn connection_owner(_peer: &Peer) -> Option<(u32, u64)> {
    None
}

/// The user SID (as bytes) in a process's token.
pub fn user_sid_of(pid: u32) -> Option<Vec<u8>> {
    process_facts(pid).map(|(sid, _)| sid)
}

/// The user SID (as bytes) in a process's token and when the process started (FILETIME), both from ONE open handle.
/// `None` when the process is gone or its token cannot be read (a process of a higher integrity level, or another session's).
#[cfg(windows)]
pub fn process_facts(pid: u32) -> Option<(Vec<u8>, u64)> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::Security::{GetLengthSid, GetTokenInformation, IsValidSid, TokenUser, TOKEN_QUERY, TOKEN_USER};
    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::System::Threading::{GetProcessTimes, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION};

    // SAFETY: plain Win32 calls; every handle opened here is closed on every path, the buffer is sized by the OS's own answer,
    // and the SID is copied out before the buffer goes away.
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process == 0 {
            return None;
        }
        let zero = FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 };
        let (mut created, mut exited, mut kernel, mut user) = (zero, zero, zero, zero);
        let timed = GetProcessTimes(process, &mut created, &mut exited, &mut kernel, &mut user);
        let mut token = 0;
        let opened = OpenProcessToken(process, TOKEN_QUERY, &mut token);
        CloseHandle(process);
        if timed == 0 {
            if opened != 0 {
                CloseHandle(token);
            }
            return None;
        }
        if opened == 0 {
            return None;
        }
        let mut need = 0u32;
        GetTokenInformation(token, TokenUser, std::ptr::null_mut(), 0, &mut need);
        let mut words: Vec<u64> = vec![0; (need as usize).div_ceil(8).max(1)];
        let ok = need != 0 && GetTokenInformation(token, TokenUser, words.as_mut_ptr().cast(), (words.len() * 8) as u32, &mut need) != 0;
        CloseHandle(token);
        if !ok {
            return None;
        }
        let user = &*(words.as_ptr() as *const TOKEN_USER);
        let sid = user.User.Sid;
        if sid.is_null() || IsValidSid(sid) == 0 {
            return None;
        }
        let len = GetLengthSid(sid) as usize;
        let started = (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime);
        Some((std::slice::from_raw_parts(sid as *const u8, len).to_vec(), started))
    }
}

#[cfg(not(windows))]
pub fn process_facts(_pid: u32) -> Option<(Vec<u8>, u64)> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sids_are_compared_not_names() {
        let me = [1u8, 5, 0, 0, 0, 0, 0, 5, 21, 0, 0, 0, 7];
        let mut other = me;
        other[12] = 8; // same shape, a different account
        assert_eq!(judge_sids(Some(&me), Some(&me)), Verdict::Same);
        assert_eq!(judge_sids(Some(&me), Some(&other)), Verdict::Other);
        assert_eq!(judge_sids(Some(&me), None), Verdict::Unknown);
        assert_eq!(judge_sids(None, Some(&me)), Verdict::Unknown);
        assert_eq!(judge_sids(Some(&[]), Some(&[])), Verdict::Unknown);
    }

    #[test]
    fn a_process_that_started_after_the_connection_was_created_is_not_the_one_that_made_it() {
        assert!(started_before(Some(10), Some(10)) && started_before(Some(9), Some(10)));
        assert!(!started_before(Some(11), Some(10)), "pid reuse: the process is newer than the connection");
        assert!(!started_before(None, Some(10)) && !started_before(Some(1), None) && !started_before(Some(1), Some(0)));
    }

    #[cfg(windows)]
    #[test]
    fn this_process_has_a_readable_sid_and_a_dead_pid_has_none() {
        let mine = user_sid_of(std::process::id()).expect("own token");
        assert!(mine.len() >= 8 && mine[0] == 1, "a SID starts with revision 1");
        assert_eq!(judge_sids(Some(&mine), user_sid_of(std::process::id()).as_deref()), Verdict::Same);
        assert_eq!(user_sid_of(0), None);
        // the System process belongs to another account (or cannot be read): never the same
        assert_ne!(judge_sids(Some(&mine), user_sid_of(4).as_deref()), Verdict::Same);
    }

    #[cfg(windows)]
    #[test]
    fn a_real_loopback_connection_from_this_process_is_the_same_user() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let client = std::net::TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (_server_side, _) = listener.accept().unwrap();
        let peer = Peer { local: listener.local_addr().unwrap(), remote: client.local_addr().unwrap() };
        assert_eq!(SystemOwner.verdict(&peer), Verdict::Same);
        // a connection the table does not show is unknown, never same
        let stray = Peer { local: listener.local_addr().unwrap(), remote: "127.0.0.1:9".parse().unwrap() };
        assert_eq!(SystemOwner.verdict(&stray), Verdict::Unknown);
    }
}
