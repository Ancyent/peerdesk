//! Ctrl+Alt+Delete on Windows.
//!
//! Windows ignores that combination when a program injects it as keys: only
//! `SendSAS`, called by a service, brings up the security screen. The session
//! helper gets the viewer's keys but is not a service, so it signals an event
//! that the service waits on.
//!
//! Windows also has a policy for it, `SoftwareSASGeneration`. Where an
//! administrator set it, it is obeyed. Where nobody did, which means "no", the
//! service allows itself for the moment of the call and then removes the value.

/// What the machine's `SoftwareSASGeneration` policy lets the service do.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Policy {
    Allowed,
    /// Not configured.
    Unset,
    /// An administrator decided against it.
    Refused,
}

/// The value is a bit set: 1 services, 2 ease of access programs.
pub fn policy(value: Option<u32>) -> Policy {
    match value {
        None => Policy::Unset,
        Some(v) if v & 1 != 0 => Policy::Allowed,
        Some(_) => Policy::Refused,
    }
}

/// True when `key`, pressed with these modifiers held (DOM codes), completes
/// Ctrl+Alt+Delete.
pub fn completes<'a>(key: &str, held: impl IntoIterator<Item = &'a str>) -> bool {
    let (mut ctrl, mut alt) = (false, false);
    for code in held {
        ctrl |= code.starts_with("Control");
        alt |= code.starts_with("Alt");
    }
    key == "Delete" && ctrl && alt
}

#[cfg(windows)]
pub use imp::{request, spawn_listener};

#[cfg(windows)]
mod imp {
    use super::{policy, Policy};
    use crate::winservice::acl::Sd;
    use anyhow::{bail, Context, Result};
    use std::time::Duration;
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, ERROR_FILE_NOT_FOUND, ERROR_SUCCESS,
        HANDLE, WAIT_OBJECT_0,
    };
    use windows_sys::Win32::Security::SECURITY_ATTRIBUTES;
    use windows_sys::Win32::System::LibraryLoader::{
        GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32,
    };
    use windows_sys::Win32::System::Registry::{
        RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY_LOCAL_MACHINE, REG_DWORD,
        RRF_RT_REG_DWORD,
    };
    use windows_sys::Win32::System::Threading::{
        CreateEventW, OpenEventW, SetEvent, WaitForSingleObject, EVENT_MODIFY_STATE, INFINITE,
    };

    const EVENT_NAME: &str = r"Global\PeerDeskCtrlAltDel";
    /// LocalSystem only: the service waits, its helper signals.
    const EVENT_SDDL: &str = "D:P(A;;GA;;;SY)";
    const POLICY_KEY: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System";
    const POLICY_VALUE: &str = "SoftwareSASGeneration";
    /// Windows reads the policy a moment after the call returns.
    const POLICY_HOLD: Duration = Duration::from_millis(500);

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    struct Event(HANDLE);
    impl Drop for Event {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0) };
        }
    }

    /// Helper side: ask the service for the security screen.
    pub fn request() -> Result<()> {
        let name = wide(EVENT_NAME);
        let h = unsafe { OpenEventW(EVENT_MODIFY_STATE, 0, name.as_ptr()) };
        if h.is_null() {
            bail!("the service is not listening: {}", std::io::Error::last_os_error());
        }
        let event = Event(h);
        if unsafe { SetEvent(event.0) } == 0 {
            bail!("SetEvent: {}", std::io::Error::last_os_error());
        }
        Ok(())
    }

    /// Service side: answer requests for as long as the service runs.
    pub fn spawn_listener() {
        let spawned = std::thread::Builder::new().name("ctrl-alt-del".into()).spawn(|| {
            if let Err(e) = listen() {
                tracing::warn!("Ctrl+Alt+Delete is not available: {e:#}");
            }
        });
        if let Err(e) = spawned {
            tracing::warn!("Ctrl+Alt+Delete is not available: thread: {e}");
        }
    }

    fn listen() -> Result<()> {
        let event = create_event()?;
        loop {
            if unsafe { WaitForSingleObject(event.0, INFINITE) } != WAIT_OBJECT_0 {
                bail!("waiting: {}", std::io::Error::last_os_error());
            }
            match send() {
                Ok(()) => tracing::info!("Ctrl+Alt+Delete sent for the viewer"),
                Err(e) => tracing::warn!("Ctrl+Alt+Delete not sent: {e:#}"),
            }
        }
    }

    fn create_event() -> Result<Event> {
        let sd = Sd::from_sddl(EVENT_SDDL)?;
        let sa = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: sd.as_ptr(),
            bInheritHandle: 0,
        };
        let name = wide(EVENT_NAME);
        let h = unsafe { CreateEventW(&sa, 0, 0, name.as_ptr()) };
        let err = unsafe { GetLastError() };
        if h.is_null() {
            bail!("CreateEventW: {}", std::io::Error::from_raw_os_error(err as i32));
        }
        let event = Event(h);
        // Someone else made it first, with access rights of their own choosing.
        if err == ERROR_ALREADY_EXISTS {
            bail!("{EVENT_NAME} already exists");
        }
        Ok(event)
    }

    fn read_policy() -> Result<Option<u32>> {
        let (key, name) = (wide(POLICY_KEY), wide(POLICY_VALUE));
        let mut value = 0u32;
        let mut len = std::mem::size_of::<u32>() as u32;
        let r = unsafe {
            RegGetValueW(
                HKEY_LOCAL_MACHINE,
                key.as_ptr(),
                name.as_ptr(),
                RRF_RT_REG_DWORD,
                std::ptr::null_mut(),
                (&mut value as *mut u32).cast(),
                &mut len,
            )
        };
        match r {
            ERROR_SUCCESS => Ok(Some(value)),
            ERROR_FILE_NOT_FOUND => Ok(None),
            e => bail!("reading {POLICY_VALUE}: {}", std::io::Error::from_raw_os_error(e as i32)),
        }
    }

    /// The policy value, there only while this lives.
    struct Lent;
    impl Lent {
        fn new() -> Result<Lent> {
            let (key, name, value) = (wide(POLICY_KEY), wide(POLICY_VALUE), 1u32);
            let r = unsafe {
                RegSetKeyValueW(
                    HKEY_LOCAL_MACHINE,
                    key.as_ptr(),
                    name.as_ptr(),
                    REG_DWORD,
                    (&value as *const u32).cast(),
                    std::mem::size_of::<u32>() as u32,
                )
            };
            if r != ERROR_SUCCESS {
                bail!("setting {POLICY_VALUE}: {}", std::io::Error::from_raw_os_error(r as i32));
            }
            Ok(Lent)
        }
    }
    impl Drop for Lent {
        fn drop(&mut self) {
            let (key, name) = (wide(POLICY_KEY), wide(POLICY_VALUE));
            let r = unsafe { RegDeleteKeyValueW(HKEY_LOCAL_MACHINE, key.as_ptr(), name.as_ptr()) };
            if r != ERROR_SUCCESS {
                tracing::warn!(
                    "removing {POLICY_VALUE}: {}",
                    std::io::Error::from_raw_os_error(r as i32)
                );
            }
        }
    }

    fn send() -> Result<()> {
        let dll = wide("sas.dll");
        let module =
            unsafe { LoadLibraryExW(dll.as_ptr(), std::ptr::null_mut(), LOAD_LIBRARY_SEARCH_SYSTEM32) };
        if module.is_null() {
            bail!("sas.dll: {}", std::io::Error::last_os_error());
        }
        let proc = unsafe { GetProcAddress(module, c"SendSAS".as_ptr().cast()) }
            .context("sas.dll has no SendSAS")?;
        // VOID WINAPI SendSAS(BOOL AsUser). FALSE: called by a service.
        let send_sas: unsafe extern "system" fn(i32) = unsafe { std::mem::transmute(proc) };

        let _lent = match policy(read_policy()?) {
            Policy::Allowed => None,
            Policy::Unset => Some(Lent::new()?),
            Policy::Refused => bail!("the {POLICY_VALUE} policy on this machine does not allow it"),
        };
        unsafe { send_sas(0) };
        std::thread::sleep(POLICY_HOLD);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_administrators_policy_is_obeyed() {
        assert_eq!(policy(None), Policy::Unset);
        assert_eq!(policy(Some(0)), Policy::Refused);
        assert_eq!(policy(Some(1)), Policy::Allowed);
        assert_eq!(policy(Some(2)), Policy::Refused);
        assert_eq!(policy(Some(3)), Policy::Allowed);
    }

    #[test]
    fn only_the_whole_combination_counts() {
        assert!(completes("Delete", ["ControlLeft", "AltLeft"]));
        assert!(completes("Delete", ["AltRight", "ControlRight", "MetaLeft"]));
        assert!(!completes("Delete", ["ControlLeft"]));
        assert!(!completes("Delete", ["AltLeft"]));
        assert!(!completes("Backspace", ["ControlLeft", "AltLeft"]));
        assert!(!completes("Delete", []));
    }
}
