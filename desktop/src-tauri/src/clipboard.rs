//! The local system clipboard for the desktop viewer's clipboard sync.
//!
//! The viewer reads and writes the clipboard through these commands instead
//! of the webview's `navigator.clipboard`, which WebKitGTK and WebView2 only
//! allow while the page has focus and, for reading, behind a user gesture or
//! prompt. Through Rust, sync works both ways with no prompts.
//!
//! Android has no arboard backend: `clipboard_native` says so and the viewer
//! falls back to the webview's clipboard API (manual sync from the panel).

/// Whether the commands below work on this platform.
#[tauri::command]
pub fn clipboard_native() -> bool {
    cfg!(not(target_os = "android"))
}

#[cfg(not(target_os = "android"))]
mod imp {
    use std::sync::Mutex;

    /// One long-lived instance: on X11 the process serves the text it wrote
    /// for as long as an instance lives, so a per-call instance would make a
    /// write vanish (or block on clipboard-manager handover) when dropped.
    static CLIPBOARD: Mutex<Option<arboard::Clipboard>> = Mutex::new(None);

    pub fn with<R>(f: impl FnOnce(&mut arboard::Clipboard) -> Result<R, arboard::Error>) -> Result<R, String> {
        let mut guard = CLIPBOARD.lock().map_err(|_| "clipboard lock poisoned".to_string())?;
        if guard.is_none() {
            *guard = Some(arboard::Clipboard::new().map_err(|e| e.to_string())?);
        }
        let cb = guard.as_mut().expect("just set");
        f(cb).map_err(|e| e.to_string())
    }

    pub fn read() -> Result<String, String> {
        with(|cb| match cb.get_text() {
            // Empty, or not text (an image, files): nothing to sync.
            Err(arboard::Error::ContentNotAvailable) => Ok(String::new()),
            other => other,
        })
    }

    pub fn write(text: &str) -> Result<(), String> {
        with(|cb| cb.set_text(text))
    }
}

/// The clipboard's text, or "" when it holds none.
#[tauri::command]
pub async fn clipboard_read_text() -> Result<String, String> {
    #[cfg(not(target_os = "android"))]
    {
        tauri::async_runtime::spawn_blocking(imp::read)
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(target_os = "android")]
    {
        Err("no native clipboard on this platform".to_string())
    }
}

#[tauri::command]
pub async fn clipboard_write_text(text: String) -> Result<(), String> {
    #[cfg(not(target_os = "android"))]
    {
        tauri::async_runtime::spawn_blocking(move || imp::write(&text))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(target_os = "android")]
    {
        let _ = text;
        Err("no native clipboard on this platform".to_string())
    }
}
