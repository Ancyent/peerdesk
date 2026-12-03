//! Windows Event Log reporting for failures the service cannot write to its
//! own log: the log lives in the machine dir, and a dir that could not be
//! secured must never be written to (it may be a planted junction). The
//! Event Log needs no file path at all, so it is always safe to use.
//!
//! install.ps1 registers the "PeerDesk" source (New-EventLog, which points it
//! at .NET's EventLogMessages.dll so the text shows as-is). Unregistered, the
//! event is still written and its text still shown, under a "description
//! cannot be found" preamble.

use windows_sys::Win32::System::EventLog::{
    DeregisterEventSource, RegisterEventSourceW, ReportEventW, EVENTLOG_ERROR_TYPE,
};

/// Source name (also used by install.ps1).
pub const SOURCE: &str = "PeerDesk";
/// Event ID of every service failure.
pub const SERVICE_FAILED_EVENT: u32 = 1;

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Write `message` as an Error event in the Application log. Best effort.
pub fn report_error(message: &str) {
    let source = wide(SOURCE);
    let text = wide(message);
    unsafe {
        let h = RegisterEventSourceW(std::ptr::null(), source.as_ptr());
        if h.is_null() {
            return;
        }
        let strings = [text.as_ptr()];
        ReportEventW(
            h,
            EVENTLOG_ERROR_TYPE,
            0,
            SERVICE_FAILED_EVENT,
            std::ptr::null_mut(),
            1,
            0,
            strings.as_ptr(),
            std::ptr::null(),
        );
        DeregisterEventSource(h);
    }
}
