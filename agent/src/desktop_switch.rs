//! Follow the input desktop (service helper).
//!
//! The helper runs as LocalSystem in the console session. When Windows shows
//! the lock screen, the sign-in screen or a UAC consent prompt, the input
//! desktop switches from `Default` to `Winlogon`. A thread only sees and drives
//! the desktop it is attached to, so the capture, input and cursor threads call
//! [`follow_input_desktop`] to re-attach to whichever desktop has the input.
//!
//! `SetThreadDesktop` fails on a thread that owns windows or hooks, which is
//! why it is only called from those dedicated threads.

/// True for the user's normal desktop (`Default`, any case).
pub fn is_default(name: &str) -> bool {
    name.eq_ignore_ascii_case("Default")
}

#[cfg(windows)]
mod imp {
    use std::cell::{Cell, RefCell};
    use windows_sys::Win32::Foundation::GENERIC_ALL;
    use windows_sys::Win32::System::StationsAndDesktops::{
        CloseDesktop, GetThreadDesktop, GetUserObjectInformationW, OpenInputDesktop,
        SetThreadDesktop, DESKTOP_READOBJECTS, HDESK, UOI_NAME,
    };
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;

    thread_local! {
        /// The desktop handle this thread was switched to by us (closed when
        /// the thread switches away from it again).
        static HELD: RefCell<Option<HDESK>> = const { RefCell::new(None) };
        /// A failure was already logged; stay quiet until the next success.
        static FAILING: Cell<bool> = const { Cell::new(false) };
    }

    fn desktop_name(h: HDESK) -> Option<String> {
        let mut buf = [0u16; 256];
        let mut needed = 0u32;
        let ok = unsafe {
            GetUserObjectInformationW(
                h,
                UOI_NAME,
                buf.as_mut_ptr().cast(),
                (buf.len() * 2) as u32,
                &mut needed,
            )
        };
        if ok == 0 {
            return None;
        }
        let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        Some(String::from_utf16_lossy(&buf[..len]))
    }

    fn fail_once(what: &str) {
        let err = std::io::Error::last_os_error();
        if !FAILING.with(|f| f.replace(true)) {
            tracing::warn!("desktop switch: {what} failed: {err}");
        }
    }

    pub fn input_desktop_name() -> Option<String> {
        let h = unsafe { OpenInputDesktop(0, 0, DESKTOP_READOBJECTS) };
        if h.is_null() {
            return None;
        }
        let name = desktop_name(h);
        unsafe { CloseDesktop(h) };
        name
    }

    pub fn follow_input_desktop() -> Option<String> {
        let input = unsafe { OpenInputDesktop(0, 0, GENERIC_ALL) };
        if input.is_null() {
            fail_once("OpenInputDesktop");
            return None;
        }
        let Some(input_name) = desktop_name(input) else {
            fail_once("GetUserObjectInformation(input desktop)");
            unsafe { CloseDesktop(input) };
            return None;
        };
        // The thread's desktop handle from GetThreadDesktop must not be closed.
        let current = unsafe { GetThreadDesktop(GetCurrentThreadId()) };
        let current_name = if current.is_null() {
            None
        } else {
            desktop_name(current)
        };
        if current_name
            .as_deref()
            .is_some_and(|c| c.eq_ignore_ascii_case(&input_name))
        {
            unsafe { CloseDesktop(input) };
            FAILING.with(|f| f.set(false));
            return None;
        }
        if unsafe { SetThreadDesktop(input) } == 0 {
            fail_once("SetThreadDesktop");
            unsafe { CloseDesktop(input) };
            return None;
        }
        FAILING.with(|f| f.set(false));
        // Keep the handle the thread is now attached to; release the previous one.
        if let Some(old) = HELD.with(|held| held.replace(Some(input))) {
            unsafe { CloseDesktop(old) };
        }
        Some(input_name)
    }

    /// Look up an exported function at run time (it may not exist on older
    /// Windows, so it must not be an import of the exe).
    unsafe fn proc_addr(
        dll: &str,
        name: &std::ffi::CStr,
    ) -> Option<unsafe extern "system" fn() -> isize> {
        use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
        let dll: Vec<u16> = dll.encode_utf16().chain(Some(0)).collect();
        let module = LoadLibraryW(dll.as_ptr());
        if module.is_null() {
            return None;
        }
        GetProcAddress(module, name.as_ptr().cast())
    }

    /// The process's effective DPI awareness: 0 unaware, 1 system, 2 per-monitor.
    fn current_awareness() -> Option<i32> {
        type GetCtx = unsafe extern "system" fn() -> isize;
        type FromCtx = unsafe extern "system" fn(isize) -> i32;
        unsafe {
            let get: GetCtx =
                std::mem::transmute(proc_addr("user32.dll", c"GetThreadDpiAwarenessContext")?);
            let from: FromCtx = std::mem::transmute(proc_addr(
                "user32.dll",
                c"GetAwarenessFromDpiAwarenessContext",
            )?);
            let awareness = from(get());
            (awareness >= 0).then_some(awareness)
        }
    }

    /// Per-monitor DPI awareness for the whole process, so GDI capture,
    /// `GetSystemMetrics` and `SendInput` all work in the physical pixels xcap
    /// reports. Falls back to per-monitor v1 (shcore) and then to system DPI
    /// awareness on older Windows. Logs the awareness the process ends up with.
    pub fn enable_per_monitor_dpi_awareness() {
        use windows_sys::Win32::UI::HiDpi::DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2;
        use windows_sys::Win32::UI::WindowsAndMessaging::SetProcessDPIAware;
        type SetCtx = unsafe extern "system" fn(isize) -> i32;
        type SetAwareness = unsafe extern "system" fn(i32) -> i32;
        const PROCESS_PER_MONITOR_DPI_AWARE: i32 = 2;
        unsafe {
            if let Some(f) = proc_addr("user32.dll", c"SetProcessDpiAwarenessContext") {
                let set: SetCtx = std::mem::transmute(f);
                if set(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 as isize) != 0 {
                    tracing::info!("DPI awareness: per-monitor v2");
                    return;
                }
                // ERROR_ACCESS_DENIED means the awareness is already set (seen
                // for helpers started as a console session is created); the
                // effective awareness is logged below either way.
                tracing::debug!(
                    "SetProcessDpiAwarenessContext failed: {}",
                    std::io::Error::last_os_error()
                );
            }
            if current_awareness() != Some(2) {
                if let Some(f) = proc_addr("shcore.dll", c"SetProcessDpiAwareness") {
                    let set: SetAwareness = std::mem::transmute(f);
                    let hr = set(PROCESS_PER_MONITOR_DPI_AWARE);
                    if hr != 0 {
                        tracing::warn!("SetProcessDpiAwareness failed: 0x{:08x}", hr as u32);
                    }
                }
            }
            if current_awareness().is_none_or(|a| a == 0) && SetProcessDPIAware() == 0 {
                tracing::warn!("SetProcessDPIAware failed");
            }
            let names = ["unaware", "system aware", "per-monitor aware"];
            match current_awareness() {
                Some(a) => tracing::info!(
                    "DPI awareness: {}",
                    names.get(a as usize).copied().unwrap_or("unknown")
                ),
                None => tracing::info!("DPI awareness: unknown (pre-1607 Windows)"),
            }
        }
    }
}

#[cfg(windows)]
pub use imp::{enable_per_monitor_dpi_awareness, follow_input_desktop, input_desktop_name};

/// Name of the desktop that currently receives input (`Default`, `Winlogon`…).
#[cfg(not(windows))]
pub fn input_desktop_name() -> Option<String> {
    None
}

/// Attach this thread to the input desktop if it changed; returns the new name.
#[cfg(not(windows))]
pub fn follow_input_desktop() -> Option<String> {
    None
}

/// True when the input is on a secure desktop (lock, sign-in, UAC) or the
/// input desktop cannot be opened (which is what a user-mode agent sees there).
pub fn on_secure_desktop() -> bool {
    if cfg!(windows) {
        input_desktop_name().is_none_or(|n| !is_default(&n))
    } else {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::is_default;

    #[test]
    fn is_default_case_insensitive() {
        assert!(is_default("Default"));
        assert!(is_default("default"));
        assert!(!is_default("Winlogon"));
    }
}
