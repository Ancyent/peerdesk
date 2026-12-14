pub mod acl_policy;
pub mod host_events;
pub mod sas;
pub mod supervisor;

#[cfg(windows)]
pub mod acl;
#[cfg(windows)]
pub mod eventlog;
#[cfg(windows)]
pub mod launch;
#[cfg(windows)]
pub mod scm;
#[cfg(windows)]
pub mod user_dirs;

/// True when this process runs as LocalSystem (token user SID is S-1-5-18).
/// The session helper refuses to host otherwise: it reads the machine
/// identity and auto-approves viewers, which only the service may do.
#[cfg(windows)]
pub fn is_system() -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::Security::{
        GetTokenInformation, IsWellKnownSid, TokenUser, WinLocalSystemSid, TOKEN_QUERY,
        TOKEN_USER,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    unsafe {
        let mut token: HANDLE = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return false;
        }
        // TOKEN_USER is followed by the SID it points into; 256 bytes is ample
        // (max SID is 68 bytes). u64 storage keeps it pointer-aligned.
        let mut buf = [0u64; 32];
        let mut len = 0u32;
        let ok = GetTokenInformation(
            token,
            TokenUser,
            buf.as_mut_ptr().cast(),
            std::mem::size_of_val(&buf) as u32,
            &mut len,
        );
        CloseHandle(token);
        if ok == 0 {
            return false;
        }
        let user = &*(buf.as_ptr() as *const TOKEN_USER);
        IsWellKnownSid(user.User.Sid, WinLocalSystemSid) != 0
    }
}
