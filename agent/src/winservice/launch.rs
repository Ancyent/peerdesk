//! Launch `peerdesk-agent.exe --session-helper` into a console session with a
//! duplicate of the service's own SYSTEM token.
//!
//! Sequence (proved by the Task 0 spike on Win10): `OpenProcessToken(self)` →
//! `DuplicateTokenEx(TOKEN_ALL_ACCESS, TokenPrimary)` →
//! `SetTokenInformation(TokenSessionId)` → `CreateProcessAsUserW` on
//! `winsta0\default` with `CREATE_NO_WINDOW`. Only return values are checked:
//! `GetLastError` holds stale values after successful calls.
//!
//! The helper is placed in a kill-on-close job object owned by the service, so
//! it dies with the service even if the service crashes or is killed — the SCM
//! restart then cannot leave two hosts running with the same peer ID.

use anyhow::Result;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0};
use windows_sys::Win32::Security::{
    DuplicateTokenEx, SecurityImpersonation, SetTokenInformation, TokenPrimary, TokenSessionId,
    TOKEN_ALL_ACCESS,
};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{
    CreateProcessAsUserW, GetCurrentProcess, GetExitCodeProcess, OpenProcessToken, ResumeThread,
    TerminateProcess, WaitForSingleObject, CREATE_NO_WINDOW, CREATE_SUSPENDED,
    CREATE_UNICODE_ENVIRONMENT, PROCESS_INFORMATION, STARTUPINFOW,
};

/// A running helper process. Dropping it terminates the process (if still
/// alive) and closes its handles.
pub struct HelperProcess {
    process: HANDLE,
    pid: u32,
    job: HANDLE,
    started_at: Instant,
}

// The handles are plain kernel handles, usable from any thread.
unsafe impl Send for HelperProcess {}

impl HelperProcess {
    /// Process handle; signalled when the helper exits.
    pub fn handle(&self) -> HANDLE {
        self.process
    }

    pub fn pid(&self) -> u32 {
        self.pid
    }

    pub fn started_at(&self) -> Instant {
        self.started_at
    }

    /// Exit code, or `None` while still running.
    pub fn exit_code(&self) -> Option<u32> {
        let mut code = 0u32;
        // STILL_ACTIVE = 259
        if unsafe { GetExitCodeProcess(self.process, &mut code) } != 0 && code != 259 {
            Some(code)
        } else {
            None
        }
    }

    /// Kill the helper if it is still running and wait up to `grace` for the
    /// process to be gone. There is no polite stop channel yet; the helper holds
    /// no state that a hard stop can corrupt (config writes are rename-atomic).
    pub fn terminate(&self, grace: Duration) {
        unsafe {
            if WaitForSingleObject(self.process, 0) == WAIT_OBJECT_0 {
                return;
            }
            if TerminateProcess(self.process, 1) == 0 {
                tracing::warn!(pid = self.pid, "TerminateProcess failed");
            }
            let ms = grace.as_millis().min(u32::MAX as u128) as u32;
            if WaitForSingleObject(self.process, ms) != WAIT_OBJECT_0 {
                tracing::warn!(pid = self.pid, "helper still alive after terminate");
            }
        }
    }
}

impl Drop for HelperProcess {
    fn drop(&mut self) {
        self.terminate(Duration::from_secs(2));
        unsafe {
            CloseHandle(self.process);
            // Closing the last job handle kills anything still in the job.
            CloseHandle(self.job);
        }
    }
}

/// Closes a handle on drop (setup-path cleanup).
struct OwnedHandle(HANDLE);
impl Drop for OwnedHandle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CloseHandle(self.0) };
        }
    }
}

fn wide(s: &std::ffi::OsStr) -> Vec<u16> {
    s.encode_wide().chain(std::iter::once(0)).collect()
}

fn last_err(what: &str) -> anyhow::Error {
    anyhow::anyhow!("{what} failed: {}", std::io::Error::last_os_error())
}

/// Start `"<exe>" --session-helper` in console session `session`.
pub fn spawn_helper(session: u32, exe: &Path) -> Result<HelperProcess> {
    unsafe {
        let mut own: HANDLE = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_ALL_ACCESS, &mut own) == 0 {
            return Err(last_err("OpenProcessToken"));
        }
        let own = OwnedHandle(own);

        let mut dup: HANDLE = std::ptr::null_mut();
        if DuplicateTokenEx(
            own.0,
            TOKEN_ALL_ACCESS,
            std::ptr::null(),
            SecurityImpersonation,
            TokenPrimary,
            &mut dup,
        ) == 0
        {
            return Err(last_err("DuplicateTokenEx"));
        }
        let dup = OwnedHandle(dup);

        if SetTokenInformation(
            dup.0,
            TokenSessionId,
            &session as *const u32 as *const core::ffi::c_void,
            std::mem::size_of::<u32>() as u32,
        ) == 0
        {
            return Err(last_err("SetTokenInformation(TokenSessionId)"));
        }

        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return Err(last_err("CreateJobObjectW"));
        }
        let job = OwnedHandle(job);
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            job.0,
            JobObjectExtendedLimitInformation,
            &limits as *const _ as *const core::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        ) == 0
        {
            return Err(last_err("SetInformationJobObject"));
        }

        let app = wide(exe.as_os_str());
        let mut cmdline = wide(std::ffi::OsStr::new(&format!(
            "\"{}\" --session-helper",
            exe.display()
        )));
        let mut desktop = wide(std::ffi::OsStr::new("winsta0\\default"));
        let mut si: STARTUPINFOW = std::mem::zeroed();
        si.cb = std::mem::size_of::<STARTUPINFOW>() as u32;
        si.lpDesktop = desktop.as_mut_ptr();
        let mut pi: PROCESS_INFORMATION = std::mem::zeroed();

        if CreateProcessAsUserW(
            dup.0,
            app.as_ptr(),
            cmdline.as_mut_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            0,
            CREATE_NO_WINDOW | CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT,
            std::ptr::null(),
            std::ptr::null(),
            &si,
            &mut pi,
        ) == 0
        {
            return Err(last_err("CreateProcessAsUserW"));
        }
        let thread = OwnedHandle(pi.hThread);

        if AssignProcessToJobObject(job.0, pi.hProcess) == 0 {
            let err = last_err("AssignProcessToJobObject");
            TerminateProcess(pi.hProcess, 1);
            CloseHandle(pi.hProcess);
            return Err(err);
        }
        if ResumeThread(thread.0) == u32::MAX {
            let err = last_err("ResumeThread");
            TerminateProcess(pi.hProcess, 1);
            CloseHandle(pi.hProcess);
            return Err(err);
        }
        drop(thread);

        let job_handle = job.0;
        std::mem::forget(job); // ownership moves into HelperProcess
        Ok(HelperProcess {
            process: pi.hProcess,
            pid: pi.dwProcessId,
            job: job_handle,
            started_at: Instant::now(),
        })
    }
}
