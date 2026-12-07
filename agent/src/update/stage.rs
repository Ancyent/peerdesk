//! Download, verify and preflight a new agent binary.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, Context};

use super::verify::{trusted_keys, verify};
use super::{decide, this_variant, Decision, ReleaseAsset, AGENT_VERSION};

const PREFLIGHT_TIMEOUT: Duration = Duration::from_secs(10);

pub struct Staged {
    pub path: PathBuf,
    pub version: String,
}

fn sibling(exe: &Path, suffix: &str) -> PathBuf {
    let name = if cfg!(windows) {
        format!("peerdesk-agent.{suffix}.exe")
    } else {
        format!("peerdesk-agent.{suffix}")
    };
    exe.with_file_name(name)
}

/// Where a downloaded binary is staged (same directory as `exe`).
pub fn new_path(exe: &Path) -> PathBuf {
    sibling(exe, "new")
}

/// Where the previous binary is kept after a swap.
pub fn old_path(exe: &Path) -> PathBuf {
    sibling(exe, "old")
}

/// Verify `asset` against `sig`, write it beside `exe` as `.new`, and run it with
/// `--version`. The staged file is removed on any failure.
pub fn stage_from_bytes(
    asset: &[u8],
    sig: &str,
    expected_version: &str,
    exe: &Path,
    keys: &[[u8; 32]],
) -> anyhow::Result<Staged> {
    if !verify(asset, sig, keys) {
        bail!("signature verification failed");
    }
    let path = new_path(exe);
    let _ = std::fs::remove_file(&path);
    let result = write_and_preflight(asset, &path, expected_version);
    if result.is_err() {
        let _ = std::fs::remove_file(&path);
    }
    result?;
    Ok(Staged { path, version: expected_version.to_string() })
}

fn write_and_preflight(asset: &[u8], path: &Path, expected_version: &str) -> anyhow::Result<()> {
    {
        use std::io::Write;
        let mut f = std::fs::File::create(path).context("creating staged binary")?;
        f.write_all(asset).context("writing staged binary")?;
        f.sync_all().context("syncing staged binary")?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755))?;
    }
    preflight(path, expected_version, PREFLIGHT_TIMEOUT)
}

/// Run `path --version`; its stdout must contain `expected_version`.
pub(crate) fn preflight(path: &Path, expected_version: &str, timeout: Duration) -> anyhow::Result<()> {
    use std::io::Read;
    use std::process::{Command, Stdio};

    let mut cmd = Command::new(path);
    cmd.arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = spawn_retrying_busy(&mut cmd).context("starting staged binary")?;
    let start = Instant::now();
    let status = loop {
        if let Some(s) = child.try_wait()? {
            break s;
        }
        if start.elapsed() >= timeout {
            let _ = child.kill();
            let _ = child.wait();
            bail!("preflight timed out");
        }
        std::thread::sleep(Duration::from_millis(25));
    };
    let mut out = String::new();
    if let Some(mut so) = child.stdout.take() {
        let _ = so.by_ref().take(64 * 1024).read_to_string(&mut out);
    }
    if !status.success() {
        bail!("preflight exited with {status}");
    }
    if out.split_whitespace().last() != Some(expected_version) {
        bail!("preflight reported '{}', expected {expected_version}", out.trim());
    }
    Ok(())
}

/// `spawn`, retried briefly on ETXTBSY. The file was just written; if another
/// thread forked in that window, its child still holds the write descriptor until
/// it execs, and executing the file fails with "text file busy" for a moment.
fn spawn_retrying_busy(cmd: &mut std::process::Command) -> std::io::Result<std::process::Child> {
    #[cfg(unix)]
    {
        const ETXTBSY: i32 = 26;
        for _ in 0..20 {
            match cmd.spawn() {
                Err(e) if e.raw_os_error() == Some(ETXTBSY) => {
                    std::thread::sleep(Duration::from_millis(25));
                }
                other => return other,
            }
        }
    }
    cmd.spawn()
}

/// Turn a decision into something to fetch. `NoSignature` and an unknown (0) size are
/// refused with a warning.
pub(crate) fn plan(d: &Decision) -> Option<(String, ReleaseAsset)> {
    match d {
        Decision::Fetch { tag, asset } => {
            if asset.size == 0 {
                tracing::warn!("update {tag}: release manifest has no asset size, skipping");
                return None;
            }
            Some((tag.clone(), asset.clone()))
        }
        Decision::NoSignature => {
            tracing::warn!("update available but its signature file is missing, skipping");
            None
        }
        Decision::NoAsset => {
            tracing::info!("update available but no asset for this platform");
            None
        }
        Decision::UpToDate => {
            tracing::info!("auto-update: up to date (v{AGENT_VERSION})");
            None
        }
    }
}

const SIG_MAX_BYTES: u64 = 4096;

/// GET `url`, reading at most `size` bytes; any other final length is an error.
async fn download(client: &reqwest::Client, url: &str, size: u64) -> anyhow::Result<Vec<u8>> {
    download_capped(client, url, size, true).await
}

/// Streamed GET that stops once more than `cap` bytes arrived. With `exact`, the final
/// length must equal `cap`.
async fn download_capped(
    client: &reqwest::Client,
    url: &str,
    cap: u64,
    exact: bool,
) -> anyhow::Result<Vec<u8>> {
    let mut resp = client.get(url).send().await?.error_for_status()?;
    let mut buf: Vec<u8> = Vec::with_capacity(cap.min(64 * 1024 * 1024) as usize);
    while let Some(chunk) = resp.chunk().await? {
        if buf.len() as u64 + chunk.len() as u64 > cap {
            bail!("download is larger than the allowed {cap} bytes");
        }
        buf.extend_from_slice(&chunk);
    }
    if exact && buf.len() as u64 != cap {
        bail!("download is {} bytes, expected {cap}", buf.len());
    }
    Ok(buf)
}

/// Check the server for a newer release and stage it. `Ok(None)` when there is nothing
/// (safe) to install.
pub async fn stage_update(server_base: &str, exe: &Path) -> anyhow::Result<Option<Staged>> {
    let base = server_base.trim_end_matches('/');
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(600))
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    let latest: serde_json::Value = client
        .get(format!("{base}/api/releases/latest"))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    let Some((tag, asset)) = plan(&decide(&latest, this_variant(), AGENT_VERSION)) else {
        return Ok(None);
    };
    if super::boot::is_bad(exe, tag.trim_start_matches('v')) {
        tracing::info!("auto-update: {tag} was rolled back on this machine; waiting for a newer release");
        return Ok(None);
    }
    let url = format!("{base}/api/releases/download/{}", asset.name);
    let bytes = download(&client, &url, asset.size).await?;
    let sig_bytes = download_capped(&client, &format!("{url}.sig"), SIG_MAX_BYTES, false).await?;
    let sig = String::from_utf8(sig_bytes).map_err(|_| anyhow!("signature is not text"))?;
    let version = tag.trim_start_matches('v').to_string();
    let exe = exe.to_path_buf();
    let staged = tokio::task::spawn_blocking(move || {
        stage_from_bytes(&bytes, &sig, &version, &exe, &trusted_keys())
    })
    .await??;
    Ok(Some(staged))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::update::ReleaseAsset;
    use base64::{engine::general_purpose::STANDARD, Engine};
    use ed25519_dalek::{Signer, SigningKey};

    fn signed(bytes: &[u8]) -> (String, Vec<[u8; 32]>) {
        let sk = SigningKey::from_bytes(&[7u8; 32]);
        (
            STANDARD.encode(sk.sign(bytes).to_bytes()),
            vec![sk.verifying_key().to_bytes()],
        )
    }

    #[cfg(unix)]
    fn stub(version: &str) -> Vec<u8> {
        format!("#!/bin/sh\necho peerdesk-agent {version}\n").into_bytes()
    }

    #[cfg(unix)]
    #[test]
    fn good_bytes_and_sig_stage() {
        let d = tempfile::tempdir().unwrap();
        let exe = d.path().join("peerdesk-agent");
        let bytes = stub("1.2.3");
        let (sig, keys) = signed(&bytes);
        let st = stage_from_bytes(&bytes, &sig, "1.2.3", &exe, &keys).unwrap();
        assert_eq!(st.path, new_path(&exe));
        assert!(st.path.exists());
        assert_eq!(st.version, "1.2.3");
    }

    #[cfg(unix)]
    #[test]
    fn bad_sig_rejected_no_new() {
        let d = tempfile::tempdir().unwrap();
        let exe = d.path().join("peerdesk-agent");
        let bytes = stub("1.2.3");
        let (_, keys) = signed(&bytes);
        let (sig_other, _) = signed(b"something else");
        assert!(stage_from_bytes(&bytes, &sig_other, "1.2.3", &exe, &keys).is_err());
        assert!(!new_path(&exe).exists());
    }

    #[cfg(unix)]
    #[test]
    fn wrong_version_rejected_and_removed() {
        let d = tempfile::tempdir().unwrap();
        let exe = d.path().join("peerdesk-agent");
        let bytes = stub("0.0.1");
        let (sig, keys) = signed(&bytes);
        assert!(stage_from_bytes(&bytes, &sig, "1.2.3", &exe, &keys).is_err());
        assert!(!new_path(&exe).exists());
    }

    #[cfg(unix)]
    #[test]
    fn version_must_match_exactly() {
        let d = tempfile::tempdir().unwrap();
        let exe = d.path().join("peerdesk-agent");
        let bytes = stub("1.2.30");
        let (sig, keys) = signed(&bytes);
        assert!(stage_from_bytes(&bytes, &sig, "1.2.3", &exe, &keys).is_err());
        assert!(!new_path(&exe).exists());
    }

    #[tokio::test]
    async fn sig_download_is_capped() {
        let c = reqwest::Client::new();
        assert!(download_capped(&c, &serve_once(vec![b'a'; 5000]).await, SIG_MAX_BYTES, false).await.is_err());
        assert!(download_capped(&c, &serve_once(vec![b'a'; 100]).await, SIG_MAX_BYTES, false).await.is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn preflight_times_out_and_kills() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("slow");
        std::fs::write(&p, "#!/bin/sh\nsleep 30\n").unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        let t = std::time::Instant::now();
        assert!(preflight(&p, "1", Duration::from_millis(300)).is_err());
        assert!(t.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn names_are_beside_exe() {
        let exe = Path::new("/opt/x/peerdesk-agent");
        assert_eq!(new_path(exe).parent(), exe.parent());
        assert_eq!(old_path(exe).parent(), exe.parent());
        assert!(new_path(exe).to_string_lossy().contains(".new"));
        assert!(old_path(exe).to_string_lossy().contains(".old"));
    }

    #[test]
    fn no_signature_decision_is_none() {
        assert!(plan(&Decision::NoSignature).is_none());
        assert!(plan(&Decision::UpToDate).is_none());
        assert!(plan(&Decision::NoAsset).is_none());
    }

    #[test]
    fn unknown_size_refused_known_size_planned() {
        let a = |size| Decision::Fetch {
            tag: "v1.0.0".into(),
            asset: ReleaseAsset { name: "n".into(), size },
        };
        assert!(plan(&a(0)).is_none());
        assert_eq!(plan(&a(10)).unwrap().0, "v1.0.0");
    }

    async fn serve_once(body: Vec<u8>) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut s, _) = l.accept().await.unwrap();
            let mut b = [0u8; 2048];
            let _ = s.read(&mut b).await;
            let head = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
            let _ = s.write_all(head.as_bytes()).await;
            let _ = s.write_all(&body).await;
        });
        format!("http://{addr}/x")
    }

    #[tokio::test]
    async fn download_enforces_declared_size() {
        let c = reqwest::Client::new();
        assert_eq!(download(&c, &serve_once(vec![1; 10]).await, 10).await.unwrap().len(), 10);
        assert!(download(&c, &serve_once(vec![1; 11]).await, 10).await.is_err());
        assert!(download(&c, &serve_once(vec![1; 9]).await, 10).await.is_err());
    }
}
