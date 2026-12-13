//! SCM entry point for `peerdesk-agent.exe --service` (session 0, LocalSystem).
//!
//! The service does no remote-access work itself: it keeps exactly one
//! `--session-helper` running in the active console session, driven by the
//! pure [`Supervisor`]. The loop waits on (helper process handle | control
//! event | timeout) and turns whichever fires into a supervisor `Event`.

use super::launch::{spawn_helper, HelperProcess};
use super::supervisor::{session_usable, Action, Event, Supervisor, LOGOFF_KILL_CODE};
use crate::service::SERVICE_NAME;
use anyhow::{Context, Result};
use std::collections::VecDeque;
use std::ffi::OsString;
use std::sync::mpsc;
use std::time::Duration;
use windows_service::service::{
    ServiceControl, ServiceControlAccept, ServiceExitCode, ServiceState, ServiceStatus,
    ServiceType, SessionChangeReason,
};
use windows_service::service_control_handler::{self, ServiceControlHandlerResult};
use windows_service::{define_windows_service, service_dispatcher};
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0};
use windows_sys::Win32::System::RemoteDesktop::WTSGetActiveConsoleSessionId;
use windows_sys::Win32::System::Threading::{CreateEventW, SetEvent, WaitForMultipleObjects};

/// How long a terminated helper gets to disappear before we move on.
const TERMINATE_GRACE: Duration = Duration::from_secs(5);
/// Poll interval after a successful launch (matches the supervisor's steady state).
const STEADY_POLL: Duration = Duration::from_secs(1);

define_windows_service!(ffi_service_main, service_main);

/// Hand the main thread to the SCM dispatcher. Blocks until the service stops.
pub fn run_dispatcher() -> Result<()> {
    service_dispatcher::start(SERVICE_NAME, ffi_service_main)
        .context("StartServiceCtrlDispatcher (run --service only from the SCM)")?;
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Ctl {
    Stop,
    /// Logon / console connect of this session.
    SessionStarted(u32),
    /// Logoff of this session.
    SessionEnded(u32),
    /// Console disconnect: re-poll.
    SessionChanged(u32),
    /// The update loop swapped in a new binary: restart into it.
    Updated,
}

/// Why [`supervise`] returned.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Exit {
    Stopped,
    Updated,
}

/// Auto-reset Win32 event used to wake the loop from the control handler.
struct WakeEvent(HANDLE);
unsafe impl Send for WakeEvent {}
unsafe impl Sync for WakeEvent {}
impl Drop for WakeEvent {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.0) };
    }
}

fn service_main(_args: Vec<OsString>) {
    // Always (re)secure the machine dir before anything in it is read or
    // written: someone may have planted it before the service was installed.
    let dir = crate::machine::default_dir();
    // The guard pins the dir for the whole service lifetime.
    let secured = super::acl::secure_machine_dir(&dir);
    // Never log into a dir we could not secure (it may be a planted junction).
    let _log_guard = match &secured {
        Ok(_) => crate::logging::init_file_at(&crate::machine::logs_dir(&dir), "service").ok(),
        Err(_) => None,
    };
    if let Err(e) = run_service(secured) {
        tracing::error!("service failed: {e:#}");
        // The file log may not exist (the dir could not be secured): the
        // Event Log is the one place this is always visible.
        super::eventlog::report_error(&format!("The PeerDesk service stopped: {e:#}"));
    }
}

/// Exit code reported to the SCM when the service stops because of an error.
/// Non-zero, so the recovery actions apply (with the failure-actions flag,
/// which `--install-service` sets).
const FAILURE_EXIT: u32 = 1;

fn run_service(secured: Result<super::acl::MachineDirGuard>) -> Result<()> {
    let wake = unsafe { CreateEventW(std::ptr::null(), 0, 0, std::ptr::null()) };
    if wake.is_null() {
        anyhow::bail!("CreateEventW failed: {}", std::io::Error::last_os_error());
    }
    let wake = std::sync::Arc::new(WakeEvent(wake));
    let (tx, rx) = mpsc::channel::<Ctl>();
    let update_tx = tx.clone();

    let handler_wake = wake.clone();
    let handler = move |control: ServiceControl| -> ServiceControlHandlerResult {
        let ctl = match control {
            ServiceControl::Stop | ServiceControl::Shutdown => Some(Ctl::Stop),
            ServiceControl::SessionChange(p) => match p.reason {
                SessionChangeReason::ConsoleConnect | SessionChangeReason::SessionLogon => {
                    Some(Ctl::SessionStarted(p.notification.session_id))
                }
                SessionChangeReason::SessionLogoff => {
                    Some(Ctl::SessionEnded(p.notification.session_id))
                }
                SessionChangeReason::ConsoleDisconnect => {
                    Some(Ctl::SessionChanged(p.notification.session_id))
                }
                // Lock/unlock (and remote-session churn) keep the same console
                // session: the helper follows the desktop switch itself.
                _ => None,
            },
            ServiceControl::Interrogate => return ServiceControlHandlerResult::NoError,
            _ => return ServiceControlHandlerResult::NotImplemented,
        };
        if let Some(c) = ctl {
            let _ = tx.send(c);
            unsafe { SetEvent(handler_wake.0) };
        }
        ServiceControlHandlerResult::NoError
    };

    let status = service_control_handler::register(SERVICE_NAME, handler)
        .context("RegisterServiceCtrlHandlerEx")?;
    let set = |state: ServiceState, accept: ServiceControlAccept, exit_code: ServiceExitCode| {
        status.set_service_status(ServiceStatus {
            service_type: ServiceType::OWN_PROCESS,
            current_state: state,
            controls_accepted: accept,
            exit_code,
            checkpoint: 0,
            wait_hint: if state == ServiceState::Stopped {
                Duration::ZERO
            } else {
                Duration::from_secs(10)
            },
            process_id: None,
        })
    };

    let result = (|| -> Result<Exit> {
        let _dir_guard = secured.context("secure machine dir")?;
        set(
            ServiceState::Running,
            ServiceControlAccept::STOP
                | ServiceControlAccept::SHUTDOWN
                | ServiceControlAccept::SESSION_CHANGE,
            ServiceExitCode::Win32(0),
        )
        .context("set RUNNING")?;
        tracing::info!("service started (pid {})", std::process::id());
        // No helper runs yet: a viewer_active (or connected) left by one that
        // died with the previous service run is stale, and would hold back
        // updates until a new helper rewrites status.json.
        mark_offline();
        let exe = std::env::current_exe().context("current_exe")?;
        crate::update::boot::remove_bad_image(&exe);
        if count_start_or_roll_back(&exe) {
            return Ok(Exit::Updated);
        }
        super::sas::spawn_listener();
        spawn_update_thread(wake.clone(), update_tx);
        let r = supervise(wake.0, &rx, &exe);
        let _ = set(ServiceState::StopPending, ServiceControlAccept::empty(), ServiceExitCode::Win32(0));
        r
    })();

    tracing::info!("service stopping");
    // Every error path ends here with a non-zero exit code, so the SCM
    // counts it as a failure and runs the recovery actions.
    // An update exits non-zero too: the recovery action (restart) then starts
    // the new binary.
    let exit_code = match &result {
        Ok(Exit::Stopped) => ServiceExitCode::Win32(0),
        Ok(Exit::Updated) => {
            ServiceExitCode::ServiceSpecific(crate::update::UPDATE_RESTART_EXIT_CODE as u32)
        }
        Err(_) => ServiceExitCode::ServiceSpecific(FAILURE_EXIT),
    };
    if matches!(result, Ok(Exit::Updated)) {
        spawn_restarter();
    }
    let _ = set(ServiceState::Stopped, ServiceControlAccept::empty(), exit_code);
    result.map(|_| ())
}

/// After an update (or a rollback): start a detached `cmd` that starts the
/// service again once this process is gone, so the new binary does not wait
/// for the SCM recovery escalation. The non-zero exit still triggers the
/// recovery action as a fallback; whichever comes second finds the service
/// already running.
fn spawn_restarter() {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    let Some((prog, args)) = crate::update::service_restart_command(&root, SERVICE_NAME) else {
        tracing::warn!("auto-update: cannot build the restart command; the SCM recovery restarts the service");
        return;
    };
    match std::process::Command::new(&prog)
        .raw_arg(&args)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
    {
        Ok(c) => tracing::info!("auto-update: restarter started (pid {})", c.id()),
        Err(e) => tracing::warn!("auto-update: starting the restarter failed: {e}; the SCM recovery restarts the service"),
    }
}

/// How often the service re-reads the update policy the helper persists from
/// the server's heartbeat answer.
const POLICY_REFRESH: Duration = Duration::from_secs(60);

/// Run the update loop on its own thread and runtime. When a new binary has
/// been swapped in, wake [`supervise`] with [`Ctl::Updated`]. The helper is
/// not self-updating; the policy and session state come from the machine
/// files it keeps (config.json, status.json).
fn spawn_update_thread(wake: std::sync::Arc<WakeEvent>, tx: mpsc::Sender<Ctl>) {
    let dir = crate::machine::default_dir();
    let config_path = crate::Config::path_for(&crate::config::ConfigLocation::Machine(dir.clone()));
    let cfg = match crate::Config::load(&config_path) {
        Ok(c) => c,
        Err(e) => {
            tracing::warn!("auto-update: cannot read {}: {e:#}; not updating", config_path.display());
            return;
        }
    };
    let Some(server_base) = cfg.server_base() else {
        tracing::info!("auto-update: no server configured; not updating");
        return;
    };
    let exe = match crate::update::usable_exe(std::env::current_exe()) {
        Ok(exe) => exe,
        Err(e) => {
            tracing::warn!("auto-update: {e}; not updating");
            return;
        }
    };
    let spawned = std::thread::Builder::new().name("auto-update".into()).spawn(move || {
        let rt = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
            Ok(rt) => rt,
            Err(e) => {
                tracing::warn!("auto-update: runtime: {e}; not updating");
                return;
            }
        };
        let staged = rt.block_on(async move {
            let (policy_tx, policy_rx) = tokio::sync::watch::channel(cfg.update_policy());
            tokio::spawn(async move {
                loop {
                    tokio::time::sleep(POLICY_REFRESH).await;
                    match crate::Config::load(&config_path) {
                        Ok(c) => {
                            policy_tx.send_if_modified(|p| {
                                let new = c.update_policy();
                                let changed = *p != new;
                                *p = new;
                                changed
                            });
                        }
                        Err(e) => tracing::debug!("auto-update: re-reading policy: {e:#}"),
                    }
                }
            });
            let stager = crate::update::runner::ReleaseStager { server_base, exe };
            crate::update::runner::run_update_loop(policy_rx, stager, move || {
                crate::machine::viewer_active_at(&dir)
            })
            .await
        });
        tracing::info!("updated to v{}, restarting", staged.version);
        let _ = tx.send(Ctl::Updated);
        unsafe { SetEvent(wake.0) };
    });
    if let Err(e) = spawned {
        tracing::warn!("auto-update: thread: {e}; not updating");
    }
}

/// `WTS_CONNECTSTATE_CLASS` of a session, or `None` if it cannot be queried
/// (for example because it is already gone).
fn connect_state(session: u32) -> Option<i32> {
    use windows_sys::Win32::System::RemoteDesktop::{
        WTSConnectState, WTSFreeMemory, WTSQuerySessionInformationW,
    };
    let mut buf: windows_sys::core::PWSTR = std::ptr::null_mut();
    let mut len = 0u32;
    let ok = unsafe {
        WTSQuerySessionInformationW(std::ptr::null_mut(), session, WTSConnectState, &mut buf, &mut len)
    };
    if ok == 0 || buf.is_null() {
        return None;
    }
    let state = if len as usize >= std::mem::size_of::<i32>() {
        Some(unsafe { std::ptr::read_unaligned(buf as *const i32) })
    } else {
        None
    };
    unsafe { WTSFreeMemory(buf.cast()) };
    state
}

/// The active console session, if a helper may run in it now. A session that
/// is not Active/Connected (being torn down, or gone) counts as none.
fn console_session(last: &mut Option<(u32, Option<i32>)>) -> Option<u32> {
    let id = match unsafe { WTSGetActiveConsoleSessionId() } {
        0xFFFF_FFFF => {
            *last = None;
            return None;
        }
        id => id,
    };
    let state = connect_state(id);
    if *last != Some((id, state)) {
        tracing::info!("console session {id}, connect state {state:?}");
        *last = Some((id, state));
    }
    state.filter(|s| session_usable(*s)).map(|_| id)
}

enum Woke {
    Control,
    HelperExited,
    Timeout,
}

fn wait(wake: HANDLE, helper: Option<&HelperProcess>, timeout: Duration) -> Woke {
    let mut handles = vec![wake];
    if let Some(h) = helper {
        handles.push(h.handle());
    }
    let ms = timeout.as_millis().min(u32::MAX as u128 - 1) as u32;
    let r = unsafe { WaitForMultipleObjects(handles.len() as u32, handles.as_ptr(), 0, ms) };
    match r {
        x if x == WAIT_OBJECT_0 => Woke::Control,
        x if x == WAIT_OBJECT_0 + 1 => Woke::HelperExited,
        // WAIT_TIMEOUT, or WAIT_FAILED (should not happen; re-poll after the timeout).
        _ => {
            if r != windows_sys::Win32::Foundation::WAIT_TIMEOUT {
                tracing::warn!(
                    "WaitForMultipleObjects returned {r:#x}: {}",
                    std::io::Error::last_os_error()
                );
                std::thread::sleep(timeout.max(Duration::from_millis(100)));
            }
            Woke::Timeout
        }
    }
}

fn launch(
    session: u32,
    exe: &std::path::Path,
    helper: &mut Option<HelperProcess>,
    queue: &mut VecDeque<Event>,
) {
    match spawn_helper(session, exe) {
        Ok(h) => {
            tracing::info!("helper launched in session {session} (pid {})", h.pid());
            *helper = Some(h);
        }
        Err(e) => {
            tracing::warn!("helper launch in session {session} failed: {e:#}");
            // A failed launch counts as an immediate exit so the backoff applies.
            queue.push_back(Event::HelperExited {
                uptime: Duration::ZERO,
                logoff_kill: false,
            });
        }
    }
}

fn stop_helper(helper: &mut Option<HelperProcess>, why: &str) {
    if let Some(h) = helper.take() {
        tracing::info!("terminating helper pid {} ({why})", h.pid());
        h.terminate(TERMINATE_GRACE);
        mark_offline();
    }
}

/// A helper that is killed or crashes never gets to say it disconnected, so
/// its last `connected:true` would stay in status.json. Informational, like
/// every status write: failures are logged, never fatal.
fn mark_offline() {
    let dir = crate::machine::default_dir();
    match crate::machine::mark_disconnected(&dir) {
        Ok(false) => {}
        Ok(true) => {
            // The rename in write_status leaves the dir's SY/BA-only ACL.
            if let Err(e) = super::acl::make_status_readable(&dir.join("status.json")) {
                tracing::warn!("failed to make status.json readable: {e}");
            }
        }
        Err(e) => tracing::warn!("failed to mark status.json disconnected: {e}"),
    }
}

/// Count one unconfirmed start (service start or early helper crash) of a
/// freshly updated binary. On the last allowed one the previous binary is put
/// back; `true` then means: exit so the SCM recovery action starts it.
fn count_start_or_roll_back(exe: &std::path::Path) -> bool {
    use crate::update::boot;
    match boot::on_start(exe, crate::update::AGENT_VERSION) {
        boot::Verdict::RollBack(p) => match boot::roll_back(exe, &p) {
            Ok(()) => {
                tracing::info!("auto-update: rolled back to v{}, restarting", p.from);
                true
            }
            Err(e) => {
                tracing::error!("auto-update: rollback failed: {e:#}");
                false
            }
        },
        _ => false,
    }
}

/// The supervision loop. Returns when a Stop/Shutdown control arrives, or
/// when the update loop has swapped in a new binary (or a failed one was rolled back).
fn supervise(wake: HANDLE, rx: &mpsc::Receiver<Ctl>, exe: &std::path::Path) -> Result<Exit> {
    let exe = exe.to_path_buf();
    let version = crate::update::AGENT_VERSION;
    let mut unconfirmed = crate::update::boot::is_pending(&exe, version);
    let service_started = std::time::Instant::now();
    let mut sup = Supervisor::new();
    let mut helper: Option<HelperProcess> = None;
    let mut console = None;
    let mut queue: VecDeque<Event> =
        VecDeque::from([Event::ConsoleSession(console_session(&mut console))]);
    let mut timeout = Duration::ZERO;

    loop {
        if let Some(ev) = queue.pop_front() {
            match sup.handle(ev) {
                Action::Launch { session } => {
                    timeout = STEADY_POLL;
                    launch(session, &exe, &mut helper, &mut queue);
                }
                Action::TerminateThenLaunch { session } => {
                    timeout = STEADY_POLL;
                    stop_helper(&mut helper, "console session changed");
                    launch(session, &exe, &mut helper, &mut queue);
                }
                Action::Terminate => {
                    timeout = Duration::ZERO;
                    stop_helper(&mut helper, "its session logged off");
                }
                Action::Wait(d) => timeout = d,
                Action::TerminateAndExit => {
                    stop_helper(&mut helper, "service stop");
                    return Ok(Exit::Stopped);
                }
            }
            continue;
        }

        match wait(wake, helper.as_ref(), timeout) {
            Woke::Control => {
                let ctls: Vec<Ctl> = rx.try_iter().collect();
                if ctls.contains(&Ctl::Stop) {
                    queue.push_front(Event::Stop);
                } else if ctls.contains(&Ctl::Updated) {
                    stop_helper(&mut helper, "agent updated");
                    return Ok(Exit::Updated);
                } else {
                    for ctl in ctls {
                        tracing::info!("session change notified: {ctl:?}");
                        queue.push_back(match ctl {
                            Ctl::SessionStarted(id) => Event::SessionStarted(id),
                            Ctl::SessionEnded(id) => Event::SessionEnded(id),
                            Ctl::SessionChanged(_) | Ctl::Stop | Ctl::Updated => {
                                Event::SessionChanged
                            }
                        });
                    }
                }
            }
            Woke::HelperExited => {
                if let Some(h) = helper.take() {
                    mark_offline();
                    let uptime = h.started_at().elapsed();
                    let code = h.exit_code().unwrap_or(0);
                    tracing::info!(
                        "helper pid {} exited (code {:#x}) after {:.1}s",
                        h.pid(),
                        code,
                        uptime.as_secs_f32()
                    );
                    if unconfirmed
                        && uptime < crate::update::boot::STABLE_AFTER
                        && code != LOGOFF_KILL_CODE
                        && count_start_or_roll_back(&exe)
                    {
                        return Ok(Exit::Updated);
                    }
                    queue.push_back(Event::HelperExited {
                        uptime,
                        logoff_kill: code == LOGOFF_KILL_CODE,
                    });
                }
            }
            Woke::Timeout => queue.push_back(Event::ConsoleSession(console_session(&mut console))),
        }
        if unconfirmed
            && crate::update::boot::service_is_stable(
                helper.as_ref().map(|h| h.started_at().elapsed()),
                console.is_some(),
                service_started.elapsed(),
            )
        {
            crate::update::boot::confirm(&exe, version);
            unconfirmed = false;
        }
    }
}
