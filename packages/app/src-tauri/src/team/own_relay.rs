//! The team's relay on this PC, for a team that goes through the person's own domain (Connect > Devices >
//! My domain > Direct: their https address already leads here).
//!
//! The relay (`pm_relay`, Team routes only) listens on a free loopback port. Teammates reach it through
//! the phone server, which forwards a short list of its routes for that domain (`pwa_server/team_relay.rs`);
//! this app dials it directly ([`dial_for`]), and only this app can register a team on it. The team's
//! saved address stays the public one: it is what invites carry.

use parking_lot::Mutex;
use pm_relay::{Cidr, Config};
use serde::Serialize;
use std::net::SocketAddr;
use std::path::Path;
use tokio::sync::oneshot;

pub const DB_FILE: &str = "own-relay.sqlite";

/// The running relay: its address and what stops it (dropping it does).
static RUNNING: Mutex<Option<(SocketAddr, oneshot::Sender<()>)>> = Mutex::new(None);

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct MyDomain {
    /// `https://host[:port]`.
    pub address: String,
    /// `host[:port]`.
    pub host: String,
}

/// Tests name the domain here: they never read this computer's link settings.
#[cfg(test)]
pub(crate) static TEST_DOMAIN: Mutex<Option<String>> = Mutex::new(None);

/// One test at a time uses [`TEST_DOMAIN`] and the one running relay.
#[cfg(test)]
pub(crate) static TEST_TURN: Mutex<()> = Mutex::new(());

/// The domain of "My domain" + Direct, only after it passed a Check. An Address book name does not
/// carry traffic to this PC, so it is not one.
fn direct_domain(mode: &crate::worker_origins::LinkMode) -> Option<&str> {
    use crate::worker_origins::{LinkChoice, LinkRoute};
    (mode.choice == LinkChoice::Domain && mode.route == LinkRoute::Direct).then(|| mode.proven_domain()).flatten()
}

pub fn my_domain() -> Option<MyDomain> {
    #[cfg(not(test))]
    let address = direct_domain(&crate::worker_origins::link_mode()).map(str::to_string);
    #[cfg(test)]
    let address = TEST_DOMAIN.lock().clone();
    let address = address?;
    let host = address.split_once("://")?.1.to_string();
    Some(MyDomain { address, host })
}

/// `relay` is this PC's own domain.
pub fn is_own(relay: &str) -> bool {
    my_domain().is_some_and(|d| d.address.eq_ignore_ascii_case(relay.trim().trim_end_matches('/')))
}

/// Start the relay (nothing happens when it already runs). Its mailbox is kept in `dir`.
pub fn enable(dir: &Path) -> Result<(), String> {
    let mut running = RUNNING.lock();
    if running.is_some() {
        return Ok(());
    }
    let failed = |e: std::io::Error| format!("Couldn't start the team relay on this PC: {e}");
    std::fs::create_dir_all(dir).map_err(failed)?;
    // A reverse proxy or tunnel on this PC names the visitor in X-Forwarded-For (for the per-address limits).
    let trusted_proxies = ["127.0.0.0/8", "::1"].iter().filter_map(|range| Cidr::parse(range).ok()).collect();
    let config = Config { db: Some(dir.join(DB_FILE)), trusted_proxies, ..Config::default() };
    *running = Some(pm_relay::start_local(config).map_err(failed)?);
    Ok(())
}

pub fn disable() {
    RUNNING.lock().take();
}

/// This app dials the relay on loopback, so that proves nothing about teammates: ask through the domain too.
/// Tests never go to the network.
pub fn check_public(address: &str) -> Result<(), String> {
    if cfg!(test) || crate::own_domain::relay_answers(address) {
        return Ok(());
    }
    Err(format!("{address} did not pass the team connection through to this PC. Check that your address forwards every path (including /v1) and keeps its host name, then try again."))
}

/// At app start.
pub fn start_if_enabled(on: bool, dir: &Path) {
    if on {
        if let Err(error) = enable(dir) {
            tracing::warn!(%error, "team: own relay not started");
        }
    }
}

fn running() -> Option<SocketAddr> {
    RUNNING.lock().as_ref().map(|(addr, _)| *addr)
}

/// Where this app connects for `relay`: the loopback port when it is the relay running here.
pub fn dial_for(relay: &str) -> String {
    match running() {
        Some(addr) if is_own(relay) => format!("http://{addr}"),
        _ => relay.to_string(),
    }
}

/// The relay a visitor who asked for `host` (their `Host` header) is forwarded to: only while it runs,
/// and only under the verified domain.
pub fn upstream_for(host: &str) -> Option<SocketAddr> {
    let addr = running()?;
    let host = host.trim();
    let host = host.strip_suffix(":443").unwrap_or(host).trim_end_matches('.');
    my_domain().is_some_and(|d| d.host.eq_ignore_ascii_case(host)).then_some(addr)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::worker_origins::{LinkChoice, LinkMode, LinkRoute};

    #[test]
    fn only_a_verified_direct_domain_counts() {
        let name = "https://pm.example.com".to_string();
        let on = LinkMode { choice: LinkChoice::Domain, domain: Some(name.clone()), verified: Some(name.clone()), verified_route: LinkRoute::Direct, route: LinkRoute::Direct, last_routes: Vec::new() };
        assert_eq!(direct_domain(&on), Some(name.as_str()));
        assert_eq!(direct_domain(&LinkMode { route: LinkRoute::Book, verified_route: LinkRoute::Book, ..on.clone() }), None, "an Address book");
        assert_eq!(direct_domain(&LinkMode { verified: None, ..on.clone() }), None, "not checked");
        assert_eq!(direct_domain(&LinkMode { choice: LinkChoice::Temporary, ..on }), None, "another link is on");
    }
}
