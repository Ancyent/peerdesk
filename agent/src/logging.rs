use anyhow::Result;
use tracing_appender::non_blocking::WorkerGuard;

/// Path to agent log file.
/// Linux: /var/log/peerdesk-agent.log if /var/log is writable, else ~/.local/share/peerdesk/agent.log
/// Windows: %APPDATA%\peerdesk\agent.log
pub fn log_file_path() -> std::path::PathBuf {
    #[cfg(unix)]
    {
        let system_log = std::path::Path::new("/var/log/peerdesk-agent.log");
        if std::fs::OpenOptions::new()
            .append(true)
            .create(true)
            .open(system_log)
            .is_ok()
        {
            return system_log.to_path_buf();
        }
    }
    dirs::data_local_dir()
        .unwrap_or_else(|| std::path::PathBuf::from("."))
        .join("peerdesk")
        .join("agent.log")
}

/// Initialize logging to stdout (default mode).
pub fn init_stdout() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::from_default_env()
                .add_directive(tracing::Level::INFO.into()),
        )
        .init();
}

/// Initialize logging to file (silent mode).
/// Returns a WorkerGuard — must stay alive for the duration of the process to flush logs.
pub fn init_file() -> Result<WorkerGuard> {
    let path = log_file_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let dir = path
        .parent()
        .ok_or_else(|| anyhow::anyhow!("log path has no parent: {}", path.display()))?;
    let filename = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| anyhow::anyhow!("log path has invalid filename: {}", path.display()))?;

    let file_appender = tracing_appender::rolling::never(dir, filename);
    let (non_blocking, guard) = tracing_appender::non_blocking(file_appender);

    tracing_subscriber::fmt()
        .with_writer(non_blocking)
        .with_env_filter(
            tracing_subscriber::EnvFilter::from_default_env()
                .add_directive(tracing::Level::INFO.into()),
        )
        .init();

    Ok(guard)
}

/// Log to `<dir>/<prefix>.log.<YYYY-MM-DD>`, rolled daily (14 files kept).
/// Used by the Windows service and session helper, which always log to file.
/// Returns a WorkerGuard that must stay alive to flush logs.
pub fn init_file_at(dir: &std::path::Path, prefix: &str) -> Result<WorkerGuard> {
    std::fs::create_dir_all(dir)?;
    let appender = tracing_appender::rolling::RollingFileAppender::builder()
        .rotation(tracing_appender::rolling::Rotation::DAILY)
        .filename_prefix(format!("{prefix}.log"))
        .max_log_files(14)
        .build(dir)
        .map_err(|e| anyhow::anyhow!("log appender in {}: {e}", dir.display()))?;
    let (non_blocking, guard) = tracing_appender::non_blocking(appender);
    tracing_subscriber::fmt()
        .with_writer(non_blocking)
        .with_ansi(false)
        .with_env_filter(
            tracing_subscriber::EnvFilter::from_default_env()
                .add_directive(tracing::Level::INFO.into()),
        )
        .try_init()
        .map_err(|e| anyhow::anyhow!("init logging: {e}"))?;
    Ok(guard)
}
