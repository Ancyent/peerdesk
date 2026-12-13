//! What the person at a service-hosted machine decides about the live session.
//!
//! The service's helper hosts as SYSTEM and shows nothing; the app they see
//! runs as them. The app learns who is connected from `status.json` and answers
//! by setting one of these events, which the helper waits on. They carry no
//! data, so there is nothing in them to trust beyond who may set them: people
//! signed in to this machine, never someone over the network.

/// One decision, one event.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostEvent {
    EndSession,
    /// The viewer's mouse and keyboard are ignored from now on.
    TakeControl,
    GiveControl,
}

impl HostEvent {
    pub const ALL: [HostEvent; 3] =
        [HostEvent::EndSession, HostEvent::TakeControl, HostEvent::GiveControl];

    pub fn name(self) -> &'static str {
        match self {
            HostEvent::EndSession => r"Global\PeerDeskEndSession",
            HostEvent::TakeControl => r"Global\PeerDeskTakeControl",
            HostEvent::GiveControl => r"Global\PeerDeskGiveControl",
        }
    }

    pub fn apply(self, gate: &crate::session_gate::SessionGate) {
        match self {
            HostEvent::EndSession => gate.request_end(),
            HostEvent::TakeControl => gate.set_paused(true),
            HostEvent::GiveControl => gate.set_paused(false),
        }
    }
}

#[cfg(windows)]
pub use imp::{signal, spawn_listener};

#[cfg(windows)]
mod imp {
    use super::HostEvent;
    use crate::session_gate::SessionGate;
    use crate::winservice::acl::Sd;
    use anyhow::{bail, Result};
    use std::sync::Arc;
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE, WAIT_OBJECT_0,
    };
    use windows_sys::Win32::Security::SECURITY_ATTRIBUTES;
    use windows_sys::Win32::System::Threading::{
        CreateEventW, OpenEventW, SetEvent, WaitForMultipleObjects, EVENT_MODIFY_STATE, INFINITE,
    };

    const RETRY: std::time::Duration = std::time::Duration::from_secs(1);
    /// SYSTEM owns the events; people signed in here (IU) may only set them
    /// (0x2 is EVENT_MODIFY_STATE).
    const SDDL: &str = "D:P(A;;GA;;;SY)(A;;0x2;;;IU)";

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    struct Event(HANDLE);
    impl Drop for Event {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0) };
        }
    }

    /// App side. Fails when the service is not hosting, or is older than this.
    /// Success means the event was set, not that the service acted on it.
    pub fn signal(event: HostEvent) -> Result<()> {
        let name = wide(event.name());
        let h = unsafe { OpenEventW(EVENT_MODIFY_STATE, 0, name.as_ptr()) };
        if h.is_null() {
            bail!("the service is not listening: {}", std::io::Error::last_os_error());
        }
        let h = Event(h);
        if unsafe { SetEvent(h.0) } == 0 {
            bail!("SetEvent: {}", std::io::Error::last_os_error());
        }
        Ok(())
    }

    /// Helper side: carry decisions out for as long as this process hosts.
    pub fn spawn_listener(gate: Arc<SessionGate>) {
        let spawned = std::thread::Builder::new().name("host-events".into()).spawn(move || {
            if let Err(e) = listen(&gate) {
                tracing::warn!("the app cannot end sessions on this machine: {e:#}");
            }
        });
        if let Err(e) = spawned {
            tracing::warn!("the app cannot end sessions on this machine: thread: {e}");
        }
    }

    fn listen(gate: &SessionGate) -> Result<()> {
        let events = HostEvent::ALL.iter().map(|e| claim(*e)).collect::<Result<Vec<_>>>()?;
        let handles: Vec<HANDLE> = events.iter().map(|e| e.0).collect();
        loop {
            let r = unsafe {
                WaitForMultipleObjects(handles.len() as u32, handles.as_ptr(), 0, INFINITE)
            };
            match HostEvent::ALL.get(r.wrapping_sub(WAIT_OBJECT_0) as usize) {
                Some(event) => {
                    tracing::info!("the person at this machine asked: {event:?}");
                    event.apply(gate);
                }
                None => bail!("waiting: {}", std::io::Error::last_os_error()),
            }
        }
    }

    /// Waits for the name to be free. The previous helper may not be quite
    /// gone; anyone else who holds it would decide who hears the event, so it
    /// is never shared.
    fn claim(event: HostEvent) -> Result<Event> {
        let mut told = false;
        loop {
            match create(event) {
                Ok(Some(e)) => return Ok(e),
                Err(e) if !told => tracing::warn!("{e:#}; trying again"),
                Ok(None) if !told => tracing::warn!("{} is held by another program; trying again", event.name()),
                _ => {}
            }
            told = true;
            std::thread::sleep(RETRY);
        }
    }

    /// `None`: the name is taken.
    fn create(event: HostEvent) -> Result<Option<Event>> {
        let sd = Sd::from_sddl(SDDL)?;
        let sa = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: sd.as_ptr(),
            bInheritHandle: 0,
        };
        let name = wide(event.name());
        let h = unsafe { CreateEventW(&sa, 0, 0, name.as_ptr()) };
        if h.is_null() {
            bail!("CreateEventW {}: {}", event.name(), std::io::Error::last_os_error());
        }
        let taken = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
        let h = Event(h);
        Ok((!taken).then_some(h))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session_gate::SessionGate;

    #[test]
    fn each_event_does_its_own_thing() {
        let gate = SessionGate::default();
        let session = gate.begin(true);
        gate.connected(session);
        HostEvent::TakeControl.apply(&gate);
        assert!(gate.is_paused());
        HostEvent::GiveControl.apply(&gate);
        assert!(!gate.is_paused());
        let end = gate.end_requests();
        HostEvent::EndSession.apply(&gate);
        assert_eq!(*end.borrow(), session);
    }
}
