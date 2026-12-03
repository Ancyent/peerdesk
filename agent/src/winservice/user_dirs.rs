//! The signed-in console user, seen from the SYSTEM session helper.
//!
//! The helper must not write into a user's folders as SYSTEM: the folder is
//! the user's to rearrange, so a planted junction, symlink or hardlink would
//! turn "save the file there" into "write anywhere". [`with_console_user`]
//! runs a closure while a fresh thread impersonates the console user, so
//! every path it touches is checked against that user's rights and every
//! file it creates is owned by them.

use std::path::PathBuf;

use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
use windows_sys::Win32::Security::{
    DuplicateTokenEx, RevertToSelf, SecurityImpersonation, TokenImpersonation, TOKEN_IMPERSONATE,
    TOKEN_QUERY,
};
use windows_sys::Win32::System::Com::CoTaskMemFree;
use windows_sys::Win32::System::RemoteDesktop::{WTSGetActiveConsoleSessionId, WTSQueryUserToken};
use windows_sys::Win32::System::Threading::{GetCurrentThread, OpenThreadToken, SetThreadToken};
use windows_sys::Win32::UI::Shell::{FOLDERID_Downloads, SHGetKnownFolderPath};

use crate::file_transfer::NO_USER_SIGNED_IN;

struct OwnedHandle(HANDLE);
impl Drop for OwnedHandle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CloseHandle(self.0) };
        }
    }
}

/// Primary token of the user signed in at the console, or `None` at the
/// sign-in screen (no session, or a session with no user in it).
fn console_user_token() -> Option<OwnedHandle> {
    unsafe {
        let session = WTSGetActiveConsoleSessionId();
        if session == u32::MAX {
            return None;
        }
        let mut token: HANDLE = std::ptr::null_mut();
        if WTSQueryUserToken(session, &mut token) == 0 {
            return None;
        }
        Some(OwnedHandle(token))
    }
}

/// The token this thread is impersonating, if any. Inside
/// [`with_console_user`] that is the console user; `WTSQueryUserToken` would
/// fail there, since the user lacks the SeTcbPrivilege it needs.
fn impersonated_token() -> Option<OwnedHandle> {
    unsafe {
        let mut token: HANDLE = std::ptr::null_mut();
        // OpenAsSelf: check access as the process (SYSTEM), not as the user.
        if OpenThreadToken(
            GetCurrentThread(),
            TOKEN_QUERY | TOKEN_IMPERSONATE,
            1,
            &mut token,
        ) == 0
        {
            return None;
        }
        Some(OwnedHandle(token))
    }
}

/// The console user's Downloads folder (honours a relocated Downloads), or
/// `None` when nobody is signed in. Works both as SYSTEM and inside
/// [`with_console_user`].
pub fn console_user_downloads() -> Option<PathBuf> {
    let token = impersonated_token().or_else(console_user_token)?;
    unsafe {
        let mut p: windows_sys::core::PWSTR = std::ptr::null_mut();
        let hr = SHGetKnownFolderPath(&FOLDERID_Downloads, 0, token.0, &mut p);
        if hr < 0 || p.is_null() {
            tracing::warn!(
                "SHGetKnownFolderPath(Downloads) failed: 0x{:08x}",
                hr as u32
            );
            if !p.is_null() {
                CoTaskMemFree(p as *const _);
            }
            return None;
        }
        let len = (0..).take_while(|&i| *p.add(i) != 0).count();
        let wide = std::slice::from_raw_parts(p, len);
        let path = <std::ffi::OsString as std::os::windows::ffi::OsStringExt>::from_wide(wide);
        CoTaskMemFree(p as *const _);
        Some(PathBuf::from(path))
    }
}

/// Reverts the current thread to the process token, also on panic.
struct RevertGuard;
impl Drop for RevertGuard {
    fn drop(&mut self) {
        if unsafe { RevertToSelf() } == 0 {
            // A thread stuck as someone else must not run anything further.
            std::process::abort();
        }
    }
}

/// Run `f` on a dedicated thread that impersonates the console user, and
/// return its result. The thread exists only for `f`, so the impersonation
/// can never leak into other work. Errors with [`NO_USER_SIGNED_IN`] when
/// nobody is signed in. Blocks; call from `spawn_blocking`.
pub fn with_console_user<T: Send>(f: impl FnOnce() -> T + Send) -> Result<T, String> {
    let primary = console_user_token().ok_or_else(|| NO_USER_SIGNED_IN.to_string())?;
    let imp = unsafe {
        let mut dup: HANDLE = std::ptr::null_mut();
        if DuplicateTokenEx(
            primary.0,
            TOKEN_IMPERSONATE | TOKEN_QUERY,
            std::ptr::null(),
            SecurityImpersonation,
            TokenImpersonation,
            &mut dup,
        ) == 0
        {
            return Err(format!(
                "cannot act as the signed-in user: {}",
                std::io::Error::last_os_error()
            ));
        }
        OwnedHandle(dup)
    };
    drop(primary);
    // HANDLE is a raw pointer (not Send); the scoped thread only borrows it
    // while `imp` keeps it open.
    let imp_raw = imp.0 as isize;

    std::thread::scope(|s| {
        s.spawn(move || {
            if unsafe { SetThreadToken(std::ptr::null(), imp_raw as HANDLE) } == 0 {
                return Err(format!(
                    "cannot act as the signed-in user: {}",
                    std::io::Error::last_os_error()
                ));
            }
            let _revert = RevertGuard;
            Ok(f())
        })
        .join()
        .unwrap_or_else(|_| Err("file transfer worker panicked".to_string()))
    })
}
