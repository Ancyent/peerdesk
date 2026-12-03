use anyhow::Result;
use std::path::{Path, PathBuf};
use tokio::sync::mpsc::{Receiver, Sender};

use crate::HostMode;

#[derive(Debug)]
pub enum FtMessage {
    /// JSON control message from viewer
    Control(String),
    /// Binary chunk data
    Chunk(Vec<u8>),
}

/// Sent back as the transfer's `ft_reject` reason when the service host has
/// nobody signed in at the console to receive the file.
pub const NO_USER_SIGNED_IN: &str =
    "No user is signed in on the remote computer; file transfer is unavailable.";

/// The service host found a signed-in user but could not resolve their
/// Downloads folder (for example it was redirected to a path that is gone).
pub const DOWNLOADS_NOT_FOUND: &str =
    "The signed-in user's Downloads folder could not be found on the remote computer.";

/// Sent back as the `ft_reject` reason when the service host's console is on
/// a secure desktop (lock, sign-in or UAC screen).
pub const REMOTE_LOCKED: &str =
    "The remote computer is locked; file transfer is unavailable.";

/// The service host refuses transfers while a secure desktop has the input:
/// whoever is at the viewer cannot see where the file lands, and the
/// signed-in user is not at their desktop. User-mode hosts are unaffected.
pub fn refuse_on_secure_desktop(
    mode: HostMode,
    on_secure_desktop: impl Fn() -> bool,
) -> Result<(), String> {
    match mode {
        HostMode::ServiceHelper if on_secure_desktop() => Err(REMOTE_LOCKED.to_string()),
        _ => Ok(()),
    }
}

/// Where an incoming file goes. `User` hosts keep today's behaviour (the
/// process owner's Downloads). The service helper runs as SYSTEM, whose
/// Downloads nobody would ever look in, so it uses the signed-in console
/// user's Downloads and refuses when there is no such user.
pub fn transfer_dir_for(
    mode: HostMode,
    console_downloads: impl Fn() -> Option<PathBuf>,
) -> Result<PathBuf, String> {
    match mode {
        HostMode::User => {
            Ok(dirs::download_dir().unwrap_or_else(|| PathBuf::from("/tmp/peerdesk-transfers")))
        }
        HostMode::ServiceHelper => console_downloads().ok_or_else(|| NO_USER_SIGNED_IN.to_string()),
    }
}

/// The `n`th name to try for `name`: the name itself, then "stem (1).ext",
/// "stem (2).ext", … — the way browsers avoid clobbering a download.
fn candidate_name(name: &str, n: u32) -> String {
    if n == 0 {
        return name.to_string();
    }
    let p = Path::new(name);
    match (p.file_stem(), p.extension()) {
        (Some(stem), Some(ext)) => {
            format!("{} ({n}).{}", stem.to_string_lossy(), ext.to_string_lossy())
        }
        _ => format!("{name} ({n})"),
    }
}

/// True for the names Windows maps to devices (CON, NUL, COM1, …) whatever
/// the extension: opening "nul.txt" there opens the NUL device, not a file.
fn is_reserved_device_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("");
    let stem = stem.trim_end_matches([' ', '.']).to_ascii_uppercase();
    match stem.as_str() {
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$" => true,
        s if s.len() == 4 && (s.starts_with("COM") || s.starts_with("LPT")) => {
            matches!(s.as_bytes()[3], b'1'..=b'9')
        }
        _ => false,
    }
}

/// The viewer-supplied `name` reduced to a bare basename, or why it can't
/// be saved under any name derived from it.
fn safe_basename(name: &str) -> Result<&str, String> {
    let base = Path::new(name)
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.is_empty() && !n.contains(':'))
        .ok_or_else(|| format!("unsafe file name: {name:?}"))?;
    if is_reserved_device_name(base) {
        return Err(format!("{base:?} is a reserved device name on Windows"));
    }
    Ok(base)
}

/// Write `bytes` into `dir` under the viewer-supplied `name`, reduced to a
/// bare basename. The file is always created new (`create_new` refuses any
/// existing entry, including a dangling or planted symlink, junction or
/// hardlink); on a collision the next "name (n).ext" is tried, so nothing
/// already there is ever followed or overwritten.
pub fn write_new(dir: &Path, name: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    use std::io::Write;

    let base = safe_basename(name)?;
    std::fs::create_dir_all(dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    for n in 0..10_000 {
        let path = dir.join(candidate_name(base, n));
        if !path.starts_with(dir) {
            return Err(format!("unsafe file name: {name:?}"));
        }
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(mut f) => {
                if let Err(e) = f.write_all(bytes).and_then(|_| f.flush()) {
                    drop(f);
                    // Our own fresh file: don't leave a truncated copy behind.
                    let _ = std::fs::remove_file(&path);
                    return Err(format!("cannot write {}: {e}", path.display()));
                }
                return Ok(path);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            // Windows reports a name held by a directory or junction as
            // access denied; any entry already there means "try the next name".
            Err(e)
                if e.kind() == std::io::ErrorKind::PermissionDenied
                    && std::fs::symlink_metadata(&path).is_ok() =>
            {
                continue
            }
            Err(e) => return Err(format!("cannot create {}: {e}", path.display())),
        }
    }
    Err(format!("no free name for {base:?} in {}", dir.display()))
}

/// Run `f` with the destination directory, in the security context the
/// files must be written in. For the service helper that is the console
/// user, impersonated on a dedicated thread: SYSTEM must never touch a
/// user-writable folder by path, or a planted link would turn the transfer
/// into a write anywhere on the machine.
fn in_target_context<T: Send>(
    mode: HostMode,
    f: impl FnOnce(&Path) -> Result<T, String> + Send,
) -> Result<T, String> {
    match mode {
        HostMode::User => f(&transfer_dir_for(mode, || None)?),
        HostMode::ServiceHelper => service_context(f),
    }
}

#[cfg(windows)]
fn service_context<T: Send>(
    f: impl FnOnce(&Path) -> Result<T, String> + Send,
) -> Result<T, String> {
    use crate::winservice::user_dirs;
    // `with_console_user` already refuses when nobody is signed in, so a
    // failed lookup in here means the folder itself is missing.
    user_dirs::with_console_user(|| {
        let dir = transfer_dir_for(HostMode::ServiceHelper, user_dirs::console_user_downloads)
            .map_err(|_| DOWNLOADS_NOT_FOUND.to_string())?;
        f(&dir)
    })?
}

#[cfg(not(windows))]
fn service_context<T: Send>(
    f: impl FnOnce(&Path) -> Result<T, String> + Send,
) -> Result<T, String> {
    f(&transfer_dir_for(HostMode::ServiceHelper, || None)?)
}

async fn reject(control_tx: &Sender<String>, id: &str, reason: &str) {
    let _ = control_tx
        .send(serde_json::json!({"type":"ft_reject","id":id,"reason":reason}).to_string())
        .await;
}

/// Receives transfers for one session until the viewer stops sending or
/// `session_end` turns true (or its sender is gone), then returns, dropping
/// any half-received transfer.
pub async fn run(
    mut rx: Receiver<FtMessage>,
    control_tx: Sender<String>,
    mode: HostMode,
    mut session_end: tokio::sync::watch::Receiver<bool>,
) -> Result<()> {
    // (id, name, expected_size, accumulated_bytes)
    let mut active: Option<(String, String, u64, Vec<u8>)> = None;

    loop {
        let msg = tokio::select! {
            m = rx.recv() => match m {
                Some(m) => m,
                None => break,
            },
            _ = session_end.wait_for(|e| *e) => break,
        };
        match msg {
            FtMessage::Control(json) => {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&json) {
                    match v["type"].as_str().unwrap_or("") {
                        "ft_offer" => {
                            let id = v["id"].as_str().unwrap_or("").to_string();
                            let name = v["name"].as_str().unwrap_or("file").to_string();
                            let size = v["size"].as_u64().unwrap_or(0);

                            if size > 1_073_741_824 {
                                reject(&control_tx, &id, "file too large (max 1 GB)").await;
                                continue;
                            }
                            if let Err(reason) = safe_basename(&name) {
                                reject(&control_tx, &id, &reason).await;
                                continue;
                            }
                            // Resolved per transfer: a user may sign in or out
                            // while the session is open.
                            let ready = tokio::task::spawn_blocking(move || {
                                // Nobody signed in is the more precise reason
                                // at the sign-in screen, so it is checked first.
                                in_target_context(mode, |_| Ok(()))?;
                                // As SYSTEM, not inside the user impersonation
                                // (the user cannot open the Winlogon desktop).
                                refuse_on_secure_desktop(
                                    mode,
                                    crate::desktop_switch::on_secure_desktop,
                                )
                            })
                            .await
                            .unwrap_or_else(|e| Err(format!("transfer check failed: {e}")));
                            if let Err(reason) = ready {
                                tracing::warn!("Refused file transfer {:?}: {}", name, reason);
                                reject(&control_tx, &id, &reason).await;
                                continue;
                            }
                            let cap = (size as usize).min(16 * 1024 * 1024);
                            active = Some((id.clone(), name, size, Vec::with_capacity(cap)));
                            let _ = control_tx
                                .send(serde_json::json!({"type":"ft_accept","id":id}).to_string())
                                .await;
                        }
                        "ft_cancel" => {
                            active = None;
                        }
                        _ => {}
                    }
                }
            }
            FtMessage::Chunk(data) => {
                let mut complete = false;
                if let Some((ref id, _, size, ref mut buf)) = active {
                    buf.extend_from_slice(&data);
                    let received = buf.len() as u64;

                    // Send progress every ~1 MB
                    if buf.len() % (1024 * 1024) < data.len() {
                        let _ = control_tx.send(
                            serde_json::json!({"type":"ft_progress","id":id,"received":received}).to_string()
                        ).await;
                    }
                    complete = received >= size;
                }
                if complete {
                    let (id, name, _, buf) = active.take().expect("checked above");
                    let received = buf.len();
                    let shown = name.clone();
                    let saved = tokio::task::spawn_blocking(move || {
                        in_target_context(mode, |dir| write_new(dir, &name, &buf))
                    })
                    .await
                    .unwrap_or_else(|e| Err(format!("file write failed: {e}")));
                    match saved {
                        Ok(path) => {
                            tracing::info!(
                                "File transfer complete: {:?} ({} bytes)",
                                path,
                                received
                            );
                            let _ = control_tx
                                .send(serde_json::json!({"type":"ft_done","id":id}).to_string())
                                .await;
                        }
                        Err(reason) => {
                            tracing::error!("Failed to save transfer {:?}: {}", shown, reason);
                            reject(&control_tx, &id, &reason).await;
                        }
                    }
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transfer_dir_is_valid_path() {
        let dir = dirs::download_dir().unwrap_or_else(|| PathBuf::from("/tmp/peerdesk-transfers"));
        assert!(!dir.as_os_str().is_empty());
    }

    #[test]
    fn service_mode_refuses_on_secure_desktop() {
        let err =
            refuse_on_secure_desktop(crate::HostMode::ServiceHelper, || true).unwrap_err();
        assert_eq!(err, REMOTE_LOCKED);
        assert!(refuse_on_secure_desktop(crate::HostMode::ServiceHelper, || false).is_ok());
    }

    #[test]
    fn user_mode_ignores_secure_desktop() {
        // A user-mode host keeps today's behaviour; the state is not even read.
        assert!(refuse_on_secure_desktop(crate::HostMode::User, || panic!("queried")).is_ok());
    }

    #[test]
    fn service_mode_without_user_refuses() {
        let err = transfer_dir_for(crate::HostMode::ServiceHelper, || None).unwrap_err();
        assert!(err.contains("No user is signed in"), "{err}");
        assert_eq!(err, NO_USER_SIGNED_IN);
    }

    #[test]
    fn service_mode_uses_console_downloads() {
        let dir = transfer_dir_for(crate::HostMode::ServiceHelper, || {
            Some(PathBuf::from("/tmp/u/Downloads"))
        })
        .unwrap();
        assert_eq!(dir, PathBuf::from("/tmp/u/Downloads"));
    }

    #[test]
    fn user_mode_unchanged() {
        let dir = transfer_dir_for(crate::HostMode::User, || {
            panic!("user mode must not ask for the console user's folder")
        })
        .unwrap();
        let today =
            dirs::download_dir().unwrap_or_else(|| PathBuf::from("/tmp/peerdesk-transfers"));
        assert_eq!(dir, today);
    }

    #[test]
    fn candidate_name_starts_with_the_name_itself() {
        assert_eq!(candidate_name("a.txt", 0), "a.txt");
    }

    #[test]
    fn candidate_name_appends_counter_before_extension() {
        assert_eq!(candidate_name("a.txt", 1), "a (1).txt");
        assert_eq!(candidate_name("a.txt", 2), "a (2).txt");
    }

    #[test]
    fn candidate_name_without_extension() {
        assert_eq!(candidate_name("README", 1), "README (1)");
        assert_eq!(candidate_name(".bashrc", 1), ".bashrc (1)");
    }

    #[test]
    fn write_new_never_overwrites() {
        let dir = tempfile::tempdir().unwrap();
        let first = write_new(dir.path(), "a.txt", b"one").unwrap();
        let second = write_new(dir.path(), "a.txt", b"two").unwrap();
        assert_eq!(first, dir.path().join("a.txt"));
        assert_eq!(second, dir.path().join("a (1).txt"));
        assert_eq!(std::fs::read(&first).unwrap(), b"one");
        assert_eq!(std::fs::read(&second).unwrap(), b"two");
    }

    #[cfg(unix)]
    #[test]
    fn write_new_does_not_follow_a_planted_link() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let victim = outside.path().join("victim");
        std::fs::write(&victim, b"keep").unwrap();
        std::os::unix::fs::symlink(&victim, dir.path().join("evil.txt")).unwrap();
        let written = write_new(dir.path(), "evil.txt", b"payload").unwrap();
        assert_eq!(written, dir.path().join("evil (1).txt"));
        assert_eq!(std::fs::read(&victim).unwrap(), b"keep");
    }

    #[test]
    fn write_new_rejects_reserved_device_names() {
        let dir = tempfile::tempdir().unwrap();
        for name in [
            "CON",
            "prn",
            "Aux",
            "nul.txt",
            "NUL.tar.gz",
            "com1",
            "COM9.log",
            "lpt1",
            "Lpt9.txt",
            "CONIN$",
            "conout$.txt",
        ] {
            let err = write_new(dir.path(), name, b"z").unwrap_err();
            assert!(err.contains("reserved"), "{name}: {err}");
        }
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
        // Look-alikes are ordinary names.
        for name in [
            "console.txt",
            "com10.txt",
            "lpt0",
            "nul_report.txt",
            "aux-notes",
        ] {
            write_new(dir.path(), name, b"z").unwrap_or_else(|e| panic!("{name}: {e}"));
        }
    }

    #[test]
    fn write_new_rejects_names_that_escape() {
        let dir = tempfile::tempdir().unwrap();
        let w = write_new(dir.path(), "../../etc/x.txt", b"z").unwrap();
        assert_eq!(w, dir.path().join("x.txt"));
        assert!(write_new(dir.path(), "..", b"z").is_err());
        assert!(write_new(dir.path(), "", b"z").is_err());
    }
}
