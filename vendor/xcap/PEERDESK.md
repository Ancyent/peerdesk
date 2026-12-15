# xcap 0.9.6, as PeerDesk uses it

xcap 0.9.6 from crates.io (Apache-2.0, see LICENSE), used through
`[patch.crates-io]`. One change: on macOS the screen recorder leaves the mouse
pointer and click marks out of the picture (`src/macos/impl_video_recorder.rs`),
as the Windows recorder already does. The viewer draws the pointer itself.

Drop this copy once xcap can be told so.
