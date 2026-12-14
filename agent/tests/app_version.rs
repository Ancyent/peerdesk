//! In a file of its own: the version is set once for the whole process.
use peerdesk_agent::update::{reported_version, set_app_version, AGENT_VERSION};

#[test]
fn an_app_reports_its_own_version() {
    assert_eq!(reported_version(), AGENT_VERSION);
    set_app_version("1.2.3".into());
    assert_eq!(reported_version(), "1.2.3");
}
