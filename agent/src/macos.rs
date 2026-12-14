//! What macOS lets this app do on the person's behalf. Both are theirs to
//! allow, in System Settings, and both can be taken back there at any time.
//! Other systems ask nothing of the kind: there both read as allowed.

/// Others can see this screen ("Screen Recording").
pub fn can_show_screen() -> bool {
    imp::can_show_screen()
}

/// Others can use the mouse and keyboard ("Accessibility"). Without it macOS
/// drops what the session types and clicks, and says nothing.
pub fn can_control() -> bool {
    imp::can_control()
}

/// Has macOS ask about the screen. It asks once; after that, only its settings
/// page can change the answer.
pub fn ask_to_show_screen() {
    imp::ask_to_show_screen();
}

/// The same for the mouse and keyboard.
pub fn ask_to_control() {
    imp::ask_to_control();
}

#[cfg(target_os = "macos")]
mod imp {
    // macOS 10.15 and later. No crate in the tree wraps these four.
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn CGRequestScreenCaptureAccess() -> bool;
        fn CGPreflightPostEventAccess() -> bool;
        fn CGRequestPostEventAccess() -> bool;
    }

    // SAFETY, all four: they take nothing, return a C bool and may be called
    // from any thread.
    pub fn can_show_screen() -> bool {
        unsafe { CGPreflightScreenCaptureAccess() }
    }
    pub fn can_control() -> bool {
        unsafe { CGPreflightPostEventAccess() }
    }
    pub fn ask_to_show_screen() {
        unsafe { CGRequestScreenCaptureAccess() };
    }
    pub fn ask_to_control() {
        unsafe { CGRequestPostEventAccess() };
    }
}

#[cfg(not(target_os = "macos"))]
mod imp {
    pub fn can_show_screen() -> bool {
        true
    }
    pub fn can_control() -> bool {
        true
    }
    pub fn ask_to_show_screen() {}
    pub fn ask_to_control() {}
}
