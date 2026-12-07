//! The decisions of the host side of clipboard sync, without a clipboard.
//!
//! `last` is the text both sides are known to agree on: what the host's
//! clipboard held when the session started (never sent — a clipboard filled
//! before the viewer connected is the host user's, not the session's), what
//! the viewer last sent and the agent wrote, or what the agent last sent.
//! A local read equal to it is not a change, which is what stops a text the
//! viewer sent from bouncing straight back to it.

use super::protocol::MAX_TEXT_BYTES;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LocalAction {
    Nothing,
    Send(String),
    /// Changed, but over the cap: tell the viewer instead of sending it.
    TooLarge(usize),
}

#[derive(Debug, Default)]
pub struct SyncState {
    last: Option<String>,
    /// A changed value seen once. It is sent when the next poll still sees it:
    /// the debounce, so an app that rewrites the clipboard several times in a
    /// row (some do while a copy is being rendered) costs one message.
    candidate: Option<String>,
}

impl SyncState {
    /// `initial` is the host's clipboard when the session starts.
    pub fn new(initial: Option<String>) -> Self {
        Self { last: initial, candidate: None }
    }

    /// One poll of the host clipboard. `None` means it holds no text (empty,
    /// an image, or unreadable right now) — never a change worth sending.
    pub fn observe_local(&mut self, current: Option<String>) -> LocalAction {
        let Some(current) = current.filter(|t| !t.is_empty()) else {
            self.candidate = None;
            return LocalAction::Nothing;
        };
        if self.last.as_deref() == Some(current.as_str()) {
            self.candidate = None;
            return LocalAction::Nothing;
        }
        if self.candidate.as_deref() != Some(current.as_str()) {
            self.candidate = Some(current);
            return LocalAction::Nothing;
        }
        self.candidate = None;
        let size = current.len();
        self.last = Some(current.clone());
        if size > MAX_TEXT_BYTES {
            LocalAction::TooLarge(size)
        } else {
            LocalAction::Send(current)
        }
    }

    /// A change is waiting for its confirming poll, so the clipboard must be
    /// read again even if the platform says nothing changed since.
    pub fn has_candidate(&self) -> bool {
        self.candidate.is_some()
    }

    /// Whether text from the viewer needs writing: not when the host already
    /// holds exactly it.
    pub fn should_write_remote(&self, text: &str) -> bool {
        self.last.as_deref() != Some(text)
    }

    /// The viewer's text is now on the host clipboard. Called only after a
    /// successful write: if the write failed, the host still holds its old
    /// text, and recording the new one would make the next poll "see" the old
    /// text as a change and send it back over what the viewer just copied.
    pub fn remote_written(&mut self, text: String) {
        self.candidate = None;
        self.last = Some(text);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(t: &str) -> Option<String> {
        Some(t.to_string())
    }

    #[test]
    fn the_clipboard_at_session_start_is_never_sent() {
        let mut st = SyncState::new(s("host secret from before"));
        assert_eq!(st.observe_local(s("host secret from before")), LocalAction::Nothing);
        assert_eq!(st.observe_local(s("host secret from before")), LocalAction::Nothing);
    }

    #[test]
    fn a_change_is_sent_once_it_holds_for_two_polls() {
        let mut st = SyncState::new(s("old"));
        assert_eq!(st.observe_local(s("new")), LocalAction::Nothing, "debounced");
        assert_eq!(st.observe_local(s("new")), LocalAction::Send("new".into()));
        assert_eq!(st.observe_local(s("new")), LocalAction::Nothing, "sent once");
    }

    #[test]
    fn a_value_that_flickers_past_is_not_sent() {
        let mut st = SyncState::new(s("old"));
        assert_eq!(st.observe_local(s("partial")), LocalAction::Nothing);
        assert_eq!(st.observe_local(s("final")), LocalAction::Nothing);
        assert_eq!(st.observe_local(s("final")), LocalAction::Send("final".into()));
    }

    #[test]
    fn text_written_for_the_viewer_is_not_echoed_back() {
        let mut st = SyncState::new(s("old"));
        assert!(st.should_write_remote("from viewer"));
        st.remote_written("from viewer".into());
        assert_eq!(st.observe_local(s("from viewer")), LocalAction::Nothing);
        assert_eq!(st.observe_local(s("from viewer")), LocalAction::Nothing);
    }

    #[test]
    fn text_the_host_already_holds_is_not_rewritten() {
        let st = SyncState::new(s("same"));
        assert!(!st.should_write_remote("same"));
    }

    #[test]
    fn a_failed_write_does_not_send_the_old_text_back() {
        // The write failed, so remote_written was never called: the host still
        // holds "old", which is what `last` says, so nothing is sent.
        let mut st = SyncState::new(s("old"));
        assert!(st.should_write_remote("new from viewer"));
        assert_eq!(st.observe_local(s("old")), LocalAction::Nothing);
        assert_eq!(st.observe_local(s("old")), LocalAction::Nothing);
    }

    #[test]
    fn empty_or_non_text_clipboards_are_not_sent() {
        let mut st = SyncState::new(s("old"));
        for _ in 0..3 {
            assert_eq!(st.observe_local(None), LocalAction::Nothing);
            assert_eq!(st.observe_local(s("")), LocalAction::Nothing);
        }
    }

    #[test]
    fn an_oversized_change_is_reported_once_not_sent() {
        let big = "x".repeat(MAX_TEXT_BYTES + 1);
        let mut st = SyncState::new(None);
        assert_eq!(st.observe_local(Some(big.clone())), LocalAction::Nothing);
        assert_eq!(st.observe_local(Some(big.clone())), LocalAction::TooLarge(big.len()));
        assert_eq!(st.observe_local(Some(big)), LocalAction::Nothing);
    }

    #[test]
    fn copying_the_same_text_again_after_the_viewer_changed_it_is_sent() {
        let mut st = SyncState::new(s("a"));
        st.observe_local(s("b"));
        assert_eq!(st.observe_local(s("b")), LocalAction::Send("b".into()));
        st.remote_written("c".into());
        st.observe_local(s("b"));
        assert_eq!(st.observe_local(s("b")), LocalAction::Send("b".into()));
    }
}
