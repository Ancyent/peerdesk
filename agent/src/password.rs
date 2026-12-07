//! Rules for a connect password a person chooses (the desktop app's
//! "permanent password" and `peerdesk-agent --set-password`), and reading one
//! from stdin so it never appears on a command line other users can list.
//!
//! Installers keep passing `--password=` unchecked: these rules apply only to
//! the two interactive paths above.

use std::io::BufRead;

/// Same length as the passwords the desktop app generates.
pub const MIN_PASSWORD_CHARS: usize = 8;
/// bcrypt only uses the first 72 bytes (and newer bcrypt releases refuse
/// longer input), so a longer password would not be what is checked.
pub const MAX_PASSWORD_BYTES: usize = 72;

/// Why a chosen password is refused. `code()` is the stable identifier the
/// desktop app maps to a localized message.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PasswordError {
    TooShort,
    TooLong,
    /// Leading or trailing whitespace: invisible when typed, and easy to lose
    /// when the password is copied or read out.
    EdgeWhitespace,
    /// A control character (tab, newline, ...): cannot be typed in a viewer.
    ControlChar,
    /// The two entries differ.
    Mismatch,
}

impl PasswordError {
    pub fn code(self) -> &'static str {
        match self {
            PasswordError::TooShort => "password_too_short",
            PasswordError::TooLong => "password_too_long",
            PasswordError::EdgeWhitespace => "password_edge_whitespace",
            PasswordError::ControlChar => "password_control_char",
            PasswordError::Mismatch => "password_mismatch",
        }
    }
}

impl std::fmt::Display for PasswordError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PasswordError::TooShort => {
                write!(f, "the password must be at least {MIN_PASSWORD_CHARS} characters long")
            }
            PasswordError::TooLong => {
                write!(f, "the password must be at most {MAX_PASSWORD_BYTES} bytes long")
            }
            PasswordError::EdgeWhitespace => {
                write!(f, "the password must not start or end with a space")
            }
            PasswordError::ControlChar => {
                write!(f, "the password must not contain tabs, line breaks or other control characters")
            }
            PasswordError::Mismatch => write!(f, "the two passwords do not match"),
        }
    }
}

impl std::error::Error for PasswordError {}

/// Check a password a person chose.
pub fn validate(password: &str) -> Result<(), PasswordError> {
    if password.chars().any(char::is_control) {
        return Err(PasswordError::ControlChar);
    }
    if password.trim() != password {
        return Err(PasswordError::EdgeWhitespace);
    }
    if password.chars().count() < MIN_PASSWORD_CHARS {
        return Err(PasswordError::TooShort);
    }
    if password.len() > MAX_PASSWORD_BYTES {
        return Err(PasswordError::TooLong);
    }
    Ok(())
}

/// Check a password and its confirmation.
pub fn validate_pair(password: &str, confirm: &str) -> Result<(), PasswordError> {
    validate(password)?;
    if password != confirm {
        return Err(PasswordError::Mismatch);
    }
    Ok(())
}

/// Read one line and drop its line ending (`\n` or `\r\n`) only: every other
/// character belongs to the password. `None` at end of input.
pub fn read_line(reader: &mut impl BufRead) -> std::io::Result<Option<String>> {
    let mut line = String::new();
    if reader.read_line(&mut line)? == 0 {
        return Ok(None);
    }
    if line.ends_with('\n') {
        line.pop();
        if line.ends_with('\r') {
            line.pop();
        }
    }
    Ok(Some(line))
}

/// The password piped to `--set-password` (`echo pw | peerdesk-agent
/// --set-password`): its first line, checked. No confirmation: a script
/// already knows what it sends.
pub fn read_piped(reader: &mut impl BufRead) -> anyhow::Result<String> {
    let pw = read_line(reader)?
        .ok_or_else(|| anyhow::anyhow!("no password on standard input"))?;
    validate(&pw)?;
    Ok(pw)
}

/// Ask for the new password twice on the terminal, without echoing it.
pub fn prompt_new_password() -> anyhow::Result<String> {
    let first = read_hidden("New password: ")?;
    validate(&first)?;
    let second = read_hidden("Repeat the new password: ")?;
    validate_pair(&first, &second)?;
    Ok(first)
}

/// The password for `--set-password`: prompted twice (hidden) when stdin is a
/// terminal, otherwise the first line of stdin.
pub fn read_new_password() -> anyhow::Result<String> {
    use std::io::IsTerminal;
    if std::io::stdin().is_terminal() {
        prompt_new_password()
    } else {
        read_piped(&mut std::io::stdin().lock())
    }
}

/// Print `prompt` to stderr and read a line from the terminal with echo off.
fn read_hidden(prompt: &str) -> anyhow::Result<String> {
    use std::io::Write;
    let mut err = std::io::stderr();
    write!(err, "{prompt}")?;
    err.flush()?;
    let line = {
        let _echo = EchoOff::new();
        read_line(&mut std::io::stdin().lock())?
    };
    // The Enter the user typed was not echoed either.
    writeln!(err)?;
    line.ok_or_else(|| anyhow::anyhow!("no password entered"))
}

/// Turns terminal echo off for its lifetime (best effort: when the terminal
/// cannot be switched the input is simply echoed).
struct EchoOff {
    #[cfg(unix)]
    saved: Option<libc::termios>,
    #[cfg(windows)]
    saved: Option<(windows_sys::Win32::Foundation::HANDLE, u32)>,
}

impl EchoOff {
    #[cfg(unix)]
    fn new() -> Self {
        // SAFETY: tcgetattr/tcsetattr on the stdin descriptor with a properly
        // sized, zero-initialised termios that tcgetattr fills in.
        unsafe {
            let mut t: libc::termios = std::mem::zeroed();
            if libc::tcgetattr(libc::STDIN_FILENO, &mut t) != 0 {
                return EchoOff { saved: None };
            }
            let saved = t;
            t.c_lflag &= !libc::ECHO;
            if libc::tcsetattr(libc::STDIN_FILENO, libc::TCSANOW, &t) != 0 {
                return EchoOff { saved: None };
            }
            EchoOff { saved: Some(saved) }
        }
    }

    #[cfg(windows)]
    fn new() -> Self {
        use windows_sys::Win32::System::Console::{
            GetConsoleMode, GetStdHandle, SetConsoleMode, ENABLE_ECHO_INPUT, STD_INPUT_HANDLE,
        };
        // SAFETY: plain console API calls on the process's own stdin handle.
        unsafe {
            let h = GetStdHandle(STD_INPUT_HANDLE);
            let mut mode = 0u32;
            if GetConsoleMode(h, &mut mode) == 0 {
                return EchoOff { saved: None };
            }
            if SetConsoleMode(h, mode & !ENABLE_ECHO_INPUT) == 0 {
                return EchoOff { saved: None };
            }
            EchoOff { saved: Some((h, mode)) }
        }
    }

    #[cfg(not(any(unix, windows)))]
    fn new() -> Self {
        EchoOff {}
    }
}

impl Drop for EchoOff {
    fn drop(&mut self) {
        #[cfg(unix)]
        if let Some(t) = self.saved.take() {
            // SAFETY: restores the settings read in `new`.
            unsafe {
                libc::tcsetattr(libc::STDIN_FILENO, libc::TCSANOW, &t);
            }
        }
        #[cfg(windows)]
        if let Some((h, mode)) = self.saved.take() {
            // SAFETY: restores the mode read in `new` on the same handle.
            unsafe {
                windows_sys::Win32::System::Console::SetConsoleMode(h, mode);
            }
        }
    }
}

/// The program of a Windows service command line: `"C:\x y\a.exe" --service`
/// gives `C:\x y\a.exe`, an unquoted one its first word.
pub fn program_of_command_line(cmd: &str) -> Option<&str> {
    let c = cmd.trim_start();
    let program = match c.strip_prefix('"') {
        Some(rest) => rest.split_once('"').map(|(p, _)| p)?,
        None => c.split_whitespace().next()?,
    };
    (!program.is_empty()).then_some(program)
}

/// The command an administrator runs to set the service's password, for an
/// agent at `program`: PowerShell syntax on Windows, sudo elsewhere. The
/// password is then typed at the prompt, never on the command line.
pub fn set_password_command(program: &str, windows: bool) -> String {
    if windows {
        format!("& \"{program}\" --set-password")
    } else {
        format!("sudo \"{program}\" --set-password")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_a_reasonable_password() {
        assert_eq!(validate("correct horse"), Ok(()));
        assert_eq!(validate("abcd2345"), Ok(()));
        // Characters, not bytes, count towards the minimum.
        assert_eq!(validate("éèüöéèüö"), Ok(()));
    }

    #[test]
    fn refuses_a_short_password() {
        assert_eq!(validate(""), Err(PasswordError::TooShort));
        assert_eq!(validate("abc2345"), Err(PasswordError::TooShort));
    }

    #[test]
    fn refuses_more_than_bcrypt_checks() {
        assert_eq!(validate(&"a".repeat(MAX_PASSWORD_BYTES)), Ok(()));
        assert_eq!(validate(&"a".repeat(MAX_PASSWORD_BYTES + 1)), Err(PasswordError::TooLong));
        // 37 two-byte characters = 74 bytes.
        assert_eq!(validate(&"é".repeat(37)), Err(PasswordError::TooLong));
    }

    #[test]
    fn refuses_edge_whitespace_and_control_characters() {
        assert_eq!(validate(" abcdefgh"), Err(PasswordError::EdgeWhitespace));
        assert_eq!(validate("abcdefgh "), Err(PasswordError::EdgeWhitespace));
        assert_eq!(validate("abcd\tefgh"), Err(PasswordError::ControlChar));
        assert_eq!(validate("abcdefgh\n"), Err(PasswordError::ControlChar));
    }

    #[test]
    fn pair_must_match() {
        assert_eq!(validate_pair("abcdefgh", "abcdefgh"), Ok(()));
        assert_eq!(validate_pair("abcdefgh", "abcdefgX"), Err(PasswordError::Mismatch));
        // The password itself is checked first.
        assert_eq!(validate_pair("short", "other"), Err(PasswordError::TooShort));
    }

    #[test]
    fn codes_are_stable() {
        assert_eq!(PasswordError::TooShort.code(), "password_too_short");
        assert_eq!(PasswordError::TooLong.code(), "password_too_long");
        assert_eq!(PasswordError::EdgeWhitespace.code(), "password_edge_whitespace");
        assert_eq!(PasswordError::ControlChar.code(), "password_control_char");
        assert_eq!(PasswordError::Mismatch.code(), "password_mismatch");
    }

    #[test]
    fn piped_password_is_the_first_line_without_its_ending() {
        let mut lf = std::io::Cursor::new("s3cret-pw\nignored\n");
        assert_eq!(read_piped(&mut lf).unwrap(), "s3cret-pw");
        let mut crlf = std::io::Cursor::new("s3cret-pw\r\n");
        assert_eq!(read_piped(&mut crlf).unwrap(), "s3cret-pw");
        let mut no_ending = std::io::Cursor::new("s3cret-pw");
        assert_eq!(read_piped(&mut no_ending).unwrap(), "s3cret-pw");
    }

    #[test]
    fn piped_password_is_checked() {
        let mut empty = std::io::Cursor::new("");
        assert!(read_piped(&mut empty).unwrap_err().to_string().contains("no password"));
        let mut short = std::io::Cursor::new("abc\n");
        let err = read_piped(&mut short).unwrap_err();
        assert_eq!(err.downcast_ref::<PasswordError>(), Some(&PasswordError::TooShort));
        // Inner spaces are kept; a trailing one is refused, not trimmed.
        let mut spaced = std::io::Cursor::new("two words\n");
        assert_eq!(read_piped(&mut spaced).unwrap(), "two words");
        let mut trailing = std::io::Cursor::new("abcdefgh \n");
        assert!(read_piped(&mut trailing).is_err());
    }

    #[test]
    fn program_of_quoted_and_bare_command_lines() {
        assert_eq!(
            program_of_command_line(r#""C:\Program Files\PeerDesk\peerdesk-agent.exe" --service"#),
            Some(r"C:\Program Files\PeerDesk\peerdesk-agent.exe")
        );
        assert_eq!(
            program_of_command_line(r"C:\PeerDesk\peerdesk-agent.exe --service"),
            Some(r"C:\PeerDesk\peerdesk-agent.exe")
        );
        assert_eq!(program_of_command_line(""), None);
        assert_eq!(program_of_command_line(r#""unterminated"#), None);
    }

    #[test]
    fn set_password_command_never_holds_a_password() {
        assert_eq!(
            set_password_command(r"C:\Program Files\PeerDesk\peerdesk-agent.exe", true),
            r#"& "C:\Program Files\PeerDesk\peerdesk-agent.exe" --set-password"#
        );
        assert_eq!(
            set_password_command("/usr/local/bin/peerdesk-agent", false),
            r#"sudo "/usr/local/bin/peerdesk-agent" --set-password"#
        );
    }
}
