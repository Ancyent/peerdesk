//! "Open when I log in": this app's own entry among the programs the system
//! starts with the user's session. Per user, nothing that needs an
//! administrator.

use peerdesk_agent::config::AppSettings;
use std::path::{Path, PathBuf};

/// Given by the entry: the app was not opened by a person, so it stays in the
/// tray instead of putting a window in front of them.
const BACKGROUND: &str = "--background";

pub fn started_in_background() -> bool {
    std::env::args().skip(1).any(|a| a == BACKGROUND)
}

/// What to start. An AppImage runs from a temporary mount that is gone after
/// it exits: its own file is in the environment.
fn program() -> std::io::Result<PathBuf> {
    #[cfg(target_os = "linux")]
    if let Some(image) = std::env::var_os("APPIMAGE") {
        return Ok(image.into());
    }
    std::env::current_exe()
}

/// The person turned it on or off.
pub fn set(on: bool, name: &str) -> std::io::Result<()> {
    if on {
        imp::write(name, &program()?)
    } else {
        imp::remove(name)
    }
}

/// At every start: the entry follows a program that moved or was updated. An
/// entry the person switched off in the system's own list stays off there.
pub fn refresh(settings: &AppSettings, name: &str) {
    if !settings.start_on_boot {
        return;
    }
    if let Err(e) = program().and_then(|p| imp::refresh(name, &p)) {
        tracing::warn!("could not keep the start-at-login entry: {e}");
    }
}

/// The quotes matter: a path with a space would otherwise be cut at it, and
/// something else could be started instead.
#[cfg_attr(not(windows), allow(dead_code))]
fn command_line(program: &Path) -> String {
    format!("\"{}\" {BACKGROUND}", program.display())
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn desktop_entry(name: &str, program: &Path) -> String {
    // Inside quotes the format escapes these four, then every backslash once
    // more as part of a string value; `%` starts a field code.
    let mut path = String::new();
    for c in program.display().to_string().chars() {
        match c {
            '\\' => path.push_str("\\\\\\\\"),
            '"' | '`' | '$' => {
                path.push_str("\\\\");
                path.push(c);
            }
            '%' => path.push_str("%%"),
            _ => path.push(c),
        }
    }
    format!("[Desktop Entry]\nType=Application\nName={name}\nExec=\"{path}\" {BACKGROUND}\nTerminal=false\n")
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn launch_agent(label: &str, program: &Path) -> String {
    let path = program
        .display()
        .to_string()
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
         <!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n\
         <plist version=\"1.0\"><dict>\
         <key>Label</key><string>{label}</string>\
         <key>ProgramArguments</key><array><string>{path}</string><string>{BACKGROUND}</string></array>\
         <key>RunAtLoad</key><true/>\
         </dict></plist>\n"
    )
}

#[cfg(windows)]
mod imp {
    use super::*;
    use winreg::enums::{HKEY_CURRENT_USER, KEY_SET_VALUE};
    use winreg::RegKey;

    const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    /// Where Task Manager keeps what the person switched off there.
    const APPROVED: &str =
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

    fn remove_value(key: &str, name: &str) -> std::io::Result<()> {
        match RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey_with_flags(key, KEY_SET_VALUE)
            .and_then(|k| k.delete_value(name))
        {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        }
    }

    pub fn refresh(name: &str, program: &Path) -> std::io::Result<()> {
        RegKey::predef(HKEY_CURRENT_USER)
            .create_subkey(RUN)?
            .0
            .set_value(name, &command_line(program))
    }

    pub fn write(name: &str, program: &Path) -> std::io::Result<()> {
        // Asked for here: that also undoes a "Disabled" set in Task Manager.
        remove_value(APPROVED, name)?;
        refresh(name, program)
    }

    pub fn remove(name: &str) -> std::io::Result<()> {
        remove_value(RUN, name)
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;

    #[cfg(target_os = "macos")]
    fn entry(name: &str, program: &Path) -> std::io::Result<(PathBuf, String)> {
        let label = format!("{}.login", name.replace(|c: char| !c.is_ascii_alphanumeric(), "-"));
        let dir = dirs::home_dir().ok_or(std::io::ErrorKind::NotFound)?.join("Library/LaunchAgents");
        let content = launch_agent(&label, program);
        Ok((dir.join(format!("{label}.plist")), content))
    }
    #[cfg(not(target_os = "macos"))]
    fn entry(name: &str, program: &Path) -> std::io::Result<(PathBuf, String)> {
        let dir = dirs::config_dir().ok_or(std::io::ErrorKind::NotFound)?.join("autostart");
        Ok((dir.join(format!("{}.desktop", name.replace('/', "-"))), desktop_entry(name, program)))
    }

    pub fn write(name: &str, program: &Path) -> std::io::Result<()> {
        let (path, content) = entry(name, program)?;
        std::fs::create_dir_all(path.parent().unwrap_or(Path::new(".")))?;
        std::fs::write(path, content)
    }

    /// Desktops switch an entry off by writing `Hidden` or an `-enabled` key
    /// into it; that file is theirs from then on.
    pub fn refresh(name: &str, program: &Path) -> std::io::Result<()> {
        let (path, _) = entry(name, program)?;
        let switched_off = std::fs::read_to_string(path)
            .is_ok_and(|s| s.contains("Hidden=true") || s.contains("enabled=false"));
        if switched_off { Ok(()) } else { write(name, program) }
    }

    pub fn remove(name: &str) -> std::io::Result<()> {
        match std::fs::remove_file(entry(name, Path::new(""))?.0) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_with_spaces_stays_one_program() {
        assert_eq!(
            command_line(Path::new(r"C:\Program Files\B&B Support\app.exe")),
            r#""C:\Program Files\B&B Support\app.exe" --background"#
        );
        assert!(desktop_entry("My App", Path::new("/opt/my app/100%/run"))
            .contains("Exec=\"/opt/my app/100%%/run\" --background\n"));
        assert!(desktop_entry("X", Path::new("/a$b")).contains(r#"Exec="/a\\$b" "#));
        assert!(launch_agent("X.login", Path::new("/Applications/B&B.app/x"))
            .contains("<string>/Applications/B&amp;B.app/x</string><string>--background</string>"));
    }
}
