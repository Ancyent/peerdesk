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

/// The mouse and keyboard were allowed while this program was running: macOS
/// keeps giving it the old answer until it is opened again.
pub fn control_needs_reopening() -> bool {
    imp::is_trusted() && !imp::can_control()
}

/// The mouse and keyboard are on in System Settings now, whether or not this
/// run of the program may use them yet.
pub fn control_listed() -> bool {
    imp::is_trusted()
}

/// Writes what macOS allows into the log: what it holds back it drops without a
/// word. `control` is the answer from when this program was opened, `listed`
/// the one in System Settings now.
pub fn log_access() {
    if cfg!(target_os = "macos") {
        tracing::info!(
            screen = can_show_screen(),
            control = can_control(),
            listed = imp::is_trusted(),
            "allowed by macOS"
        );
    }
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
    use std::ffi::c_void;

    // macOS 10.15 and later. No crate in the tree wraps these.
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn CGRequestScreenCaptureAccess() -> bool;
        fn CGPreflightPostEventAccess() -> bool;
    }

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        static kAXTrustedCheckOptionPrompt: *const c_void;
        fn AXIsProcessTrusted() -> u8;
        fn AXIsProcessTrustedWithOptions(options: *const c_void) -> u8;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        static kCFBooleanTrue: *const c_void;
        // Structs, only ever passed by address.
        static kCFTypeDictionaryKeyCallBacks: c_void;
        static kCFTypeDictionaryValueCallBacks: c_void;
        fn CFDictionaryCreate(
            allocator: *const c_void,
            keys: *const *const c_void,
            values: *const *const c_void,
            count: isize,
            key_callbacks: *const c_void,
            value_callbacks: *const c_void,
        ) -> *const c_void;
        fn CFRelease(what: *const c_void);
    }

    // SAFETY, of those that take nothing: they return a C bool (or Boolean, a
    // byte) and may be called from any thread.
    pub fn can_show_screen() -> bool {
        unsafe { CGPreflightScreenCaptureAccess() }
    }
    pub fn can_control() -> bool {
        unsafe { CGPreflightPostEventAccess() }
    }
    pub fn ask_to_show_screen() {
        unsafe { CGRequestScreenCaptureAccess() };
    }
    /// The answer as it is now, unlike `can_control`.
    pub fn is_trusted() -> bool {
        unsafe { AXIsProcessTrusted() != 0 }
    }
    /// Also puts this app on the Accessibility list.
    pub fn ask_to_control() {
        // SAFETY: one key and one value, both constants of the system, which
        // the dictionary keeps for itself; it is released once, here.
        unsafe {
            let (key, yes) = (kAXTrustedCheckOptionPrompt, kCFBooleanTrue);
            let options = CFDictionaryCreate(
                std::ptr::null(),
                &key,
                &yes,
                1,
                std::ptr::addr_of!(kCFTypeDictionaryKeyCallBacks),
                std::ptr::addr_of!(kCFTypeDictionaryValueCallBacks),
            );
            AXIsProcessTrustedWithOptions(options);
            if !options.is_null() {
                CFRelease(options);
            }
        }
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
    pub fn is_trusted() -> bool {
        true
    }
    pub fn ask_to_show_screen() {}
    pub fn ask_to_control() {}
}
