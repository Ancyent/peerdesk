mod video_track;

use crate::capture::FrameData;
use crate::encode::{
    choice::{self, Way},
    VideoEncoder,
};
use crate::input::InputEvent;
use crate::signaling::SignalingMessage;
use anyhow::Result;
use sha2::{Digest, Sha256};
use std::sync::Arc;
use tokio::sync::mpsc::{Receiver, Sender};
use video_track::VideoTrack;
use webrtc::{
    api::{interceptor_registry, media_engine::MediaEngine, APIBuilder},
    ice_transport::ice_server::RTCIceServer,
    media::Sample,
    peer_connection::{
        configuration::RTCConfiguration, sdp::session_description::RTCSessionDescription,
        RTCPeerConnection,
    },
    rtp_transceiver::{rtp_codec::RTCRtpCodecCapability, rtp_sender::RTCRtpSender},
    track::track_local::track_local_static_sample::TrackLocalStaticSample,
};

/// Whether a data channel with this label may be wired for this session.
///
/// Labels that are not permission-gated are always allowed — denying every
/// permission must not disable quality control or the cursor feed.
pub(crate) fn label_allowed(label: &str, p: crate::permissions::Permissions) -> bool {
    match label {
        "input" => p.input,
        "filetransfer" => p.file_transfer,
        "terminal" => p.terminal,
        "clipboard" => p.clipboard,
        _ => true,
    }
}

pub struct PeerConnection {
    pc: Arc<RTCPeerConnection>,
    /// This connection's place in the session gate.
    pub generation: u64,
    gate: Arc<crate::session_gate::SessionGate>,
    /// The viewer's `control` channel: how it is told what the person here
    /// decided even when its link to the server is gone.
    control_dc: Arc<tokio::sync::watch::Sender<Option<Arc<webrtc::data_channel::RTCDataChannel>>>>,
    pub to_signaling_tx: Sender<SignalingMessage>,
    pub from_signaling_rx: Option<Receiver<SignalingMessage>>,
    pub ft_in_tx: tokio::sync::mpsc::Sender<crate::file_transfer::FtMessage>,
    pub security_code: Arc<std::sync::Mutex<Option<String>>>,
    /// Set when the session ends (close or drop). Stops the file-transfer
    /// worker and its reply forwarder, which the `filetransfer` channel's own
    /// handlers would otherwise keep alive.
    session_end: Arc<tokio::sync::watch::Sender<bool>>,
    /// Set when the session is over for clipboard sync: closed, dropped, or
    /// the connection failed. Stops the clipboard worker, which otherwise
    /// polls the host clipboard until the next viewer replaces this session.
    clipboard_stop: Arc<std::sync::atomic::AtomicBool>,
    /// The video and how it is encoded, settled by the offer. `None` when this
    /// session has no video.
    video: Option<Arc<VideoTrack>>,
    /// Aborts the per-session video encode/send task when this PeerConnection is
    /// dropped (on reconnect), so old encoders don't pile up.
    video_task: tokio::task::AbortHandle,
    /// Set when the session is over for host audio: closed, dropped, or the
    /// connection failed. Stops the capture worker (and with it the recorder
    /// process or the loopback stream).
    audio_stop: Arc<std::sync::atomic::AtomicBool>,
    /// The audio track and what feeds it, until the offer says whether the
    /// viewer wants audio. `None` when this session has no audio track.
    audio: std::sync::Mutex<Option<AudioPlan>>,
    /// The task writing encoded audio to the track, once started.
    audio_task: std::sync::Mutex<Option<tokio::task::AbortHandle>>,
}

/// A session's audio track, waiting for the offer to start its capture.
struct AudioPlan {
    track: Arc<TrackLocalStaticSample>,
    capture: crate::audio::Capture,
}

/// A message to the viewer must not hold up what it announces.
const TELL_TIMEOUT: std::time::Duration = std::time::Duration::from_millis(500);

/// Encoded audio queued between the capture thread and the track: 0.5 s. A
/// longer queue only means later audio; the worker drops frames when full.
const AUDIO_QUEUE: usize = 25;

/// The audio track's codec, matching what browsers offer for Opus.
fn opus_capability() -> RTCRtpCodecCapability {
    RTCRtpCodecCapability {
        mime_type: "audio/opus".to_owned(),
        clock_rate: crate::audio::SAMPLE_RATE,
        channels: crate::audio::CHANNELS as u16,
        sdp_fmtp_line: "minptime=10;useinbandfec=1".to_owned(),
        rtcp_feedback: vec![],
    }
}

impl PeerConnection {
    // GUI/terminal mode plus media + 4 channels genuinely need this many; grouping
    // them adds indirection without clarity.
    #[allow(clippy::too_many_arguments)]
    pub async fn new(
        mode: crate::mode::SessionMode,
        frame_rx: tokio::sync::broadcast::Receiver<std::sync::Arc<FrameData>>,
        input_tx: Sender<InputEvent>,
        ice_servers: Vec<RTCIceServer>,
        quality_tx: tokio::sync::watch::Sender<crate::quality::QualitySettings>,
        cursor_tx: tokio::sync::watch::Sender<(f32, f32)>,
        pty_output: tokio::sync::broadcast::Sender<Vec<u8>>,
        pty_input_tx: tokio::sync::mpsc::Sender<crate::terminal::ClientMsg>,
        permissions: crate::permissions::Permissions,
        host_mode: crate::HostMode,
        session_active: Arc<crate::session_gate::SessionGate>,
        clipboard_backend: crate::clipboard::BackendFactory,
        audio_capture: crate::audio::Capture,
    ) -> Result<Self> {
        let mut media_engine = MediaEngine::default();
        media_engine.register_default_codecs()?;

        let registry = interceptor_registry::register_default_interceptors(
            webrtc::interceptor::registry::Registry::new(),
            &mut media_engine,
        )?;

        let api = APIBuilder::new()
            .with_media_engine(media_engine)
            .with_interceptor_registry(registry)
            .build();

        let config = RTCConfiguration {
            ice_servers,
            ..Default::default()
        };

        let pc = Arc::new(api.new_peer_connection(config).await?);

        let keyframe_wanted = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let video = if mode == crate::mode::SessionMode::Gui {
            // Until the offer says what the viewer plays.
            let t = Arc::new(VideoTrack::new(choice::first(false)));
            let sender = pc.add_track(
                Arc::clone(&t) as Arc<dyn webrtc::track::track_local::TrackLocal + Send + Sync>
            )
            .await?;
            tokio::spawn(read_video_feedback(sender, Arc::clone(&keyframe_wanted)));
            Some(t)
        } else {
            None
        };

        // Host audio: a track only when this session may have it, so a denied
        // session's answer offers the viewer nothing to play. Its own stream
        // id keeps it out of the video's MediaStream: the viewers play it
        // through a separate element with its own mute control. Capture waits
        // for the offer (`handle_offer`): a viewer older than audio support
        // asks for none, and nothing should be recorded for nobody.
        let audio_plan = if mode == crate::mode::SessionMode::Gui && permissions.audio {
            let track = Arc::new(TrackLocalStaticSample::new(
                opus_capability(),
                "audio".to_owned(),
                "peerdesk-audio".to_owned(),
            ));
            pc.add_track(
                Arc::clone(&track) as Arc<dyn webrtc::track::track_local::TrackLocal + Send + Sync>
            )
            .await?;
            Some(AudioPlan { track, capture: audio_capture })
        } else {
            None
        };
        let audio_stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let audio_stop_state = Arc::clone(&audio_stop);
        // This object outlives its viewer, until the next one comes; what
        // captures the screen goes by who still takes frames.
        let video_stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let video_stop_state = Arc::clone(&video_stop);

        // A lost or closed connection must not leave keys or buttons held on
        // the host: the input loop is shared by every session and never sees
        // one end. The same transitions mark the viewer session active/over
        // for the updater, which must not swap the binary mid-session.
        let release_tx = input_tx.clone();
        // Only this connection's own generation: a late end from a replaced
        // peer must not clear the session of the viewer that replaced it.
        let generation = session_active.begin(permissions.input);
        let gate = Arc::clone(&session_active);
        let gate_dc = Arc::clone(&session_active);
        let control_dc = Arc::new(tokio::sync::watch::channel(None).0);
        let control_slot = Arc::clone(&control_dc);
        let clipboard_stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let clipboard_stop_state = Arc::clone(&clipboard_stop);
        pc.on_ice_connection_state_change(Box::new(|state| {
            tracing::info!("link to the viewer: {state}");
            Box::pin(async {})
        }));
        pc.on_peer_connection_state_change(Box::new(move |state| {
            tracing::info!("session with the viewer: {state}");
            if state == webrtc::peer_connection::peer_connection_state::RTCPeerConnectionState::Connected {
                session_active.connected(generation);
            } else if ends_session(state) {
                session_active.ended(generation);
                clipboard_stop_state.store(true, std::sync::atomic::Ordering::Release);
                audio_stop_state.store(true, std::sync::atomic::Ordering::Release);
                video_stop_state.store(true, std::sync::atomic::Ordering::Release);
            }
            if releases_input(state) {
                request_release_all(&release_tx);
            }
            Box::pin(async {})
        }));

        // Handle incoming data channels from viewer (input events, clipboard, file transfer)
        let input_tx_clone = input_tx.clone();
        // Taken by the session's first clipboard channel: one worker per
        // session, however many channels a viewer opens.
        let clipboard_backend = Arc::new(std::sync::Mutex::new(Some(clipboard_backend)));
        let clipboard_stop_dc = Arc::clone(&clipboard_stop);
        let (ft_in_tx, ft_in_rx) =
            tokio::sync::mpsc::channel::<crate::file_transfer::FtMessage>(32);
        let (ft_control_tx, ft_control_rx) = tokio::sync::mpsc::channel::<String>(32);
        // The worker's replies go out on the viewer's `filetransfer` channel;
        // the first such channel takes the receiver.
        let ft_control_rx = Arc::new(std::sync::Mutex::new(Some(ft_control_rx)));
        let (session_end, session_end_rx) = tokio::sync::watch::channel(false);
        let session_end = Arc::new(session_end);
        let ft_in_tx_clone = ft_in_tx.clone();
        let quality_tx_dc = quality_tx.clone();
        let cursor_tx_dc = cursor_tx.clone();
        let pty_out_dc = pty_output.clone();
        let pty_in_dc = pty_input_tx.clone();
        let perms_dc = permissions;
        let ft_control_dc = Arc::clone(&ft_control_rx);
        let session_end_dc = Arc::clone(&session_end);
        let this_pc = Arc::downgrade(&pc);
        pc.on_data_channel(Box::new(move |dc| {
            let this_pc = this_pc.clone();
            let ft_control = Arc::clone(&ft_control_dc);
            let session_end = Arc::clone(&session_end_dc);
            let input_tx = input_tx_clone.clone();
            let gate = Arc::clone(&gate_dc);
            let control_slot = Arc::clone(&control_slot);
            let clipboard_backend = Arc::clone(&clipboard_backend);
            let clipboard_stop = Arc::clone(&clipboard_stop_dc);
            let ft_tx = ft_in_tx_clone.clone();
            let quality_tx = quality_tx_dc.clone();
            let cursor_tx = cursor_tx_dc.clone();
            let pty_output = pty_out_dc.clone();
            let pty_input = pty_in_dc.clone();
            let perms = perms_dc;
            Box::pin(async move {
                if !label_allowed(dc.label(), perms) {
                    tracing::debug!(
                        "refusing data channel '{}': the host has that capability turned off",
                        dc.label()
                    );
                    // Calling dc.close() right here is a no-op: this handler runs
                    // before the SCTP accept loop calls handle_open (webrtc-0.11.0
                    // sctp_transport/mod.rs accept_data_channels), so
                    // RTCDataChannel::data_channel is still None. close() would set
                    // ready_state to Closing, notify zero waiters, and return
                    // Ok(()) without ever touching the SCTP stream — then
                    // handle_open runs immediately after, unconditionally flips
                    // ready_state back to Open, and spawns a read loop for the
                    // whole session. The viewer would see onopen and never onclose.
                    // Deferring the close to on_open lets it run after handle_open
                    // has populated data_channel, so it finds a real channel to
                    // close and the viewer gets a genuine onclose.
                    let dc2 = dc.clone();
                    dc.on_open(Box::new(move || {
                        Box::pin(async move {
                            let _ = dc2.close().await;
                        })
                    }));
                    return;
                }
                match dc.label() {
                    "input" => {
                        let close_tx = input_tx.clone();
                        dc.on_close(Box::new(move || {
                            request_release_all(&close_tx);
                            Box::pin(async {})
                        }));
                        dc.on_message(Box::new(move |msg| {
                            let tx = input_tx.clone();
                            let data = msg.data.to_vec();
                            let paused = gate.input_held();
                            gate.activity();
                            Box::pin(async move {
                                if paused {
                                    return;
                                }
                                if let Ok(text) = std::str::from_utf8(&data) {
                                    if let Ok(event) = serde_json::from_str::<InputEvent>(text) {
                                        let _ = tx.send(event).await;
                                    }
                                }
                            })
                        }));
                    }
                    "clipboard" => {
                        let backend = clipboard_backend.lock().ok().and_then(|mut b| b.take());
                        if let Some(backend) = backend {
                            crate::clipboard::serve_channel(dc, backend, clipboard_stop);
                        }
                    }
                    "filetransfer" => {
                        let replies = ft_control.lock().ok().and_then(|mut r| r.take());
                        if let Some(mut replies) = replies {
                            // Weak: the channel owns its message handler, which
                            // owns a sender to the worker; a strong reference
                            // here would keep channel, worker and forwarder
                            // alive in a cycle after the session ends.
                            let dc_weak = Arc::downgrade(&dc);
                            let mut ended = session_end.subscribe();
                            let busy = Arc::clone(&gate);
                            tokio::spawn(async move {
                                loop {
                                    let text = tokio::select! {
                                        t = replies.recv() => match t {
                                            Some(t) => t,
                                            None => break,
                                        },
                                        _ = ended.wait_for(|e| *e) => break,
                                    };
                                    let Some(dc) = dc_weak.upgrade() else { break };
                                    busy.activity();
                                    if dc.send_text(text).await.is_err() {
                                        break;
                                    }
                                }
                            });
                        }
                        // The viewer closing the channel ends file transfer for
                        // this session.
                        let on_close_end = Arc::clone(&session_end);
                        dc.on_close(Box::new(move || {
                            on_close_end.send_replace(true);
                            Box::pin(async {})
                        }));
                        dc.on_message(Box::new(move |msg| {
                            let tx = ft_tx.clone();
                            let data = msg.data.to_vec();
                            let is_binary = !msg.is_string;
                            gate.activity();
                            Box::pin(async move {
                                if is_binary {
                                    let _ =
                                        tx.send(crate::file_transfer::FtMessage::Chunk(data)).await;
                                } else if let Ok(text) = std::str::from_utf8(&data) {
                                    let _ = tx
                                        .send(crate::file_transfer::FtMessage::Control(
                                            text.to_string(),
                                        ))
                                        .await;
                                }
                            })
                        }));
                    }
                    "control" => {
                        let qtx = quality_tx.clone();
                        let open = Arc::downgrade(&dc);
                        dc.on_open(Box::new(move || {
                            control_slot.send_replace(open.upgrade());
                            Box::pin(async {})
                        }));
                        // Every viewer keeps this channel for as long as it
                        // stays, so its end is a viewer that hung up. ICE takes
                        // another half a minute to notice, and all that time the
                        // person here would read that somebody is connected.
                        dc.on_close(Box::new(move || {
                            gate.hung_up(generation);
                            let pc = this_pc.upgrade();
                            Box::pin(async move {
                                if let Some(pc) = pc {
                                    tokio::spawn(async move {
                                        let _ = pc.close().await;
                                    });
                                }
                            })
                        }));
                        dc.on_message(Box::new(move |msg| {
                            let qtx = qtx.clone();
                            let input_tx = input_tx.clone();
                            let data = msg.data.to_vec();
                            Box::pin(async move {
                                use crate::quality::{ControlMessage, QualitySettings};
                                match serde_json::from_slice(&data) {
                                    Ok(ControlMessage::SetQuality { bitrate_kbps, fps, max_height }) => {
                                        let q = QualitySettings { bitrate_kbps, fps, max_height };
                                        let _ = qtx.send(q.clamped());
                                    }
                                    Ok(ControlMessage::OwnPointer { on }) if perms_dc.input => {
                                        let _ = input_tx.send(InputEvent::OwnPointer(on)).await;
                                    }
                                    _ => {}
                                }
                            })
                        }));
                    }
                    "cursor" => {
                        let mut rx = cursor_tx.subscribe();
                        let dc2 = dc.clone();
                        tokio::spawn(async move {
                            while rx.changed().await.is_ok() {
                                let (x, y) = *rx.borrow();
                                if dc2
                                    .send_text(format!("{{\"x\":{:.4},\"y\":{:.4}}}", x, y))
                                    .await
                                    .is_err()
                                {
                                    break;
                                }
                            }
                        });
                    }
                    "terminal" => {
                        let to_pty = pty_input.clone();
                        dc.on_message(Box::new(move |msg| {
                            let to_pty = to_pty.clone();
                            let typed = crate::terminal::parse_client_msg(&msg.data);
                            let held = gate.input_held();
                            gate.activity();
                            Box::pin(async move {
                                // A shell is control too; its size is not.
                                if held && matches!(typed, crate::terminal::ClientMsg::Bytes(_)) {
                                    return;
                                }
                                let _ = to_pty.send(typed).await;
                            })
                        }));
                        let mut rx = pty_output.subscribe();
                        let dc2 = dc.clone();
                        tokio::spawn(async move {
                            while let Ok(buf) = rx.recv().await {
                                if dc2.send(&bytes::Bytes::from(buf)).await.is_err() {
                                    break;
                                }
                            }
                        });
                    }
                    _ => {}
                }
            })
        }));

        // Refusing the label above is the gate that matters; not starting the
        // worker is what keeps a denied session from carrying a task with
        // nothing to do.
        if permissions.file_transfer {
            tokio::spawn(crate::file_transfer::run(
                ft_in_rx,
                ft_control_tx,
                host_mode,
                session_end_rx,
            ));
        } else {
            drop(ft_in_rx);
        }

        // Spawn video frame sender (GUI mode only; terminal mode adds no video track)
        let video_task = match &video {
            Some(video) => {
                let video = Arc::clone(video);
                let video_quality_rx = quality_tx.subscribe();
                tokio::spawn(
                    async move { send_video_frames(frame_rx, video, video_quality_rx, keyframe_wanted, video_stop).await },
                )
                .abort_handle()
            }
            None => {
                drop(frame_rx);
                tokio::spawn(async {}).abort_handle()
            }
        };

        let (to_sig_tx, to_sig_rx) = tokio::sync::mpsc::channel::<SignalingMessage>(32);

        // Forward ICE candidates to signaling
        let to_sig = to_sig_tx.clone();
        pc.on_ice_candidate(Box::new(move |c| {
            let tx = to_sig.clone();
            Box::pin(async move {
                if let Some(candidate) = c {
                    // The kind, not the address: no "relay" here is why two
                    // networks do not find each other.
                    tracing::info!("this side can be reached by: {} ({})", candidate.typ, candidate.protocol);
                    if let Ok(json) = candidate.to_json() {
                        let val = serde_json::to_value(json).unwrap_or_default();
                        let _ = tx
                            .send(SignalingMessage::IceCandidate { candidate: val })
                            .await;
                    }
                }
            })
        }));

        Ok(Self {
            pc,
            generation,
            gate,
            control_dc,
            to_signaling_tx: to_sig_tx,
            from_signaling_rx: Some(to_sig_rx), // receiver for ICE+Answer outbound to signaling
            ft_in_tx,
            security_code: Arc::new(std::sync::Mutex::new(None)),
            session_end,
            clipboard_stop,
            video,
            video_task,
            audio_stop,
            audio: std::sync::Mutex::new(audio_plan),
            audio_task: std::sync::Mutex::new(None),
        })
    }

    /// Starts host audio for this session if it has an audio track and the
    /// viewer's offer asked for audio. Called once the answer is out.
    fn start_audio(&self, offer_sdp: &str) {
        let Some(plan) = self.audio.lock().ok().and_then(|mut a| a.take()) else {
            return;
        };
        if !crate::audio::offer_wants_audio(offer_sdp) {
            tracing::info!("audio: the viewer asked for no audio (an older viewer); nothing captured");
            return;
        }
        if self.audio_stop.load(std::sync::atomic::Ordering::Acquire) {
            return;
        }
        let (tx, rx) = tokio::sync::mpsc::channel::<Vec<u8>>(AUDIO_QUEUE);
        if !crate::audio::spawn_worker(plan.capture, tx, Arc::clone(&self.audio_stop)) {
            return;
        }
        let task = tokio::spawn(send_audio_packets(rx, plan.track));
        if let Ok(mut slot) = self.audio_task.lock() {
            *slot = Some(task.abort_handle());
        }
    }

    /// Ends host audio for this session: the worker sees the flag within one
    /// read, releases the device, and closes the queue, which ends the sender.
    fn stop_audio(&self) {
        self.audio_stop.store(true, std::sync::atomic::Ordering::Release);
        if let Ok(mut slot) = self.audio_task.lock() {
            if let Some(task) = slot.take() {
                task.abort();
            }
        }
    }

    pub async fn handle_offer(&self, sdp: String) -> Result<()> {
        let offer = RTCSessionDescription::offer(sdp.clone())?;
        self.pc.set_remote_description(offer).await?;
        if let Some(video) = &self.video {
            let way = choice::first(choice::offers_av1(&sdp));
            tracing::info!("the picture goes out as {way:?}");
            video.set_way(way);
        }
        let answer = self.pc.create_answer(None).await?;
        self.pc.set_local_description(answer.clone()).await?;
        self.to_signaling_tx
            .send(SignalingMessage::Answer {
                sdp: answer.sdp.clone(),
            })
            .await?;
        // Derive security code from DTLS fingerprints in SDP
        let local_fp = extract_fingerprint(&answer.sdp).unwrap_or_default();
        let remote_fp = extract_fingerprint(&sdp).unwrap_or_default();
        if !local_fp.is_empty() && !remote_fp.is_empty() {
            let code = derive_security_code(&local_fp, &remote_fp);
            tracing::info!("Security code: {}", code);
            if let Ok(mut guard) = self.security_code.lock() {
                *guard = Some(code);
            }
        }
        self.start_audio(&sdp);
        Ok(())
    }

    pub async fn add_ice_candidate(&self, candidate: serde_json::Value) -> Result<()> {
        use webrtc::ice_transport::ice_candidate::RTCIceCandidateInit;
        let init: RTCIceCandidateInit = serde_json::from_value(candidate)?;
        let kind = init.candidate.split(" typ ").nth(1).and_then(|rest| rest.split(' ').next());
        tracing::info!("the viewer can be reached by: {}", kind.unwrap_or("unknown"));
        self.pc.add_ice_candidate(init).await?;
        Ok(())
    }

    /// Tells the viewer what the person here decided, directly and through the
    /// server: either path may be down, and an older viewer hears only the second.
    pub async fn tell_viewer(&self, msg: SignalingMessage) {
        let direct = async {
            let mut open = self.control_dc.subscribe();
            let dc = open.wait_for(|dc| dc.is_some()).await.ok().and_then(|dc| dc.clone());
            if let (Some(dc), Ok(text)) = (dc, serde_json::to_string(&msg)) {
                let _ = dc.send_text(text).await;
            }
        };
        let _ = tokio::time::timeout(TELL_TIMEOUT, direct).await;
        let _ = tokio::time::timeout(TELL_TIMEOUT, self.to_signaling_tx.send(msg)).await;
    }

    /// Close the peer connection. Called when a new viewer session starts so the
    /// previous DTLS/ICE state is torn down rather than reused (a reused PC can't
    /// renegotiate DTLS with a reconnecting browser → no video).
    pub async fn close(&self) -> Result<()> {
        self.session_end.send_replace(true);
        self.clipboard_stop.store(true, std::sync::atomic::Ordering::Release);
        self.stop_audio();
        // Before its channels close, which would read as a viewer hanging up;
        // and a failed close() may never report Closed.
        self.gate.ended(self.generation);
        Ok(self.pc.close().await?)
    }
}

impl Drop for PeerConnection {
    fn drop(&mut self) {
        // Stop the per-session video encode/send loop so a reconnect doesn't
        // leave an orphan H.264 encoder running.
        self.video_task.abort();
        self.session_end.send_replace(true);
        self.clipboard_stop.store(true, std::sync::atomic::Ordering::Release);
        self.stop_audio();
        // A connection that is only dropped lives on inside webrtc-rs, with the
        // viewer's mouse and keyboard still reaching this machine.
        if let Ok(rt) = tokio::runtime::Handle::try_current() {
            let pc = Arc::clone(&self.pc);
            rt.spawn(async move {
                let _ = pc.close().await;
            });
        }
    }
}

/// Connection states that let go of every key and button the viewer holds.
/// Disconnected counts too: a viewer that is killed or loses its network sits
/// there ~5 s in, while Failed takes another ~25 s, and that long a held key
/// repeats or a held button drags on the host. If ICE recovers, the viewer's
/// next events press again; only a key held through the blip is let go.
fn releases_input(
    state: webrtc::peer_connection::peer_connection_state::RTCPeerConnectionState,
) -> bool {
    use webrtc::peer_connection::peer_connection_state::RTCPeerConnectionState as S;
    matches!(state, S::Disconnected | S::Failed | S::Closed)
}

/// Connection states after which the viewer session is over (for the updater).
/// Disconnected is not one: ICE can still recover from it.
fn ends_session(
    state: webrtc::peer_connection::peer_connection_state::RTCPeerConnectionState,
) -> bool {
    use webrtc::peer_connection::peer_connection_state::RTCPeerConnectionState as S;
    matches!(state, S::Failed | S::Closed)
}

/// Ask the input loop to release everything held. Called from webrtc-rs
/// callbacks, which must not block on a full channel: `try_send`, and only
/// when the queue is full hand the send to a task so the release still lands.
fn request_release_all(tx: &Sender<InputEvent>) {
    use tokio::sync::mpsc::error::TrySendError;
    if let Err(TrySendError::Full(ev)) = tx.try_send(InputEvent::ReleaseAll) {
        let tx = tx.clone();
        tokio::spawn(async move {
            let _ = tx.send(ev).await;
        });
    }
}

pub fn derive_security_code(local_fp: &str, remote_fp: &str) -> String {
    let mut fps = [local_fp, remote_fp];
    fps.sort();
    let combined = format!("{}|{}", fps[0], fps[1]);
    let hash = Sha256::digest(combined.as_bytes());
    let num = u32::from_be_bytes([hash[0], hash[1], hash[2], hash[3]]);
    format!("{:06}", num % 1_000_000)
}

fn extract_fingerprint(sdp: &str) -> Option<String> {
    sdp.lines()
        .find(|l| l.starts_with("a=fingerprint:"))
        .map(|l| l.trim_start_matches("a=fingerprint:").to_string())
}

/// Writes the capture worker's Opus packets to the audio track, one 20 ms
/// sample each, until the worker closes the queue (session over or capture
/// given up). The worker sends silence through quiet stretches, so the RTP
/// timestamps stay in step with the wall clock.
async fn send_audio_packets(
    mut packets: tokio::sync::mpsc::Receiver<Vec<u8>>,
    track: Arc<TrackLocalStaticSample>,
) {
    while let Some(packet) = packets.recv().await {
        let _ = track
            .write_sample(&Sample {
                data: packet.into(),
                duration: crate::audio::FRAME_DURATION,
                ..Default::default()
            })
            .await;
    }
}

/// What the viewer says about the video, until the connection closes.
///
/// It asks for a complete picture when it has none to build on: at the start
/// (the first one is encoded before the connection is up, and lost) and after
/// packets that never arrived. Reading is also what lets the library answer
/// its requests for lost packets.
async fn read_video_feedback(
    sender: Arc<RTCRtpSender>,
    keyframe_wanted: Arc<std::sync::atomic::AtomicBool>,
) {
    while let Ok((packets, _)) = sender.read_rtcp().await {
        if packets.iter().any(|p| asks_for_keyframe(p.as_ref())) {
            keyframe_wanted.store(true, std::sync::atomic::Ordering::Release);
        }
    }
}

fn asks_for_keyframe(packet: &(dyn webrtc::rtcp::packet::Packet + Send + Sync)) -> bool {
    use webrtc::rtcp::payload_feedbacks::{
        full_intra_request::FullIntraRequest, picture_loss_indication::PictureLossIndication,
    };
    let p = packet.as_any();
    p.is::<PictureLossIndication>() || p.is::<FullIntraRequest>()
}

async fn send_video_frames(
    mut frame_rx: tokio::sync::broadcast::Receiver<std::sync::Arc<FrameData>>,
    video: Arc<VideoTrack>,
    quality_rx: tokio::sync::watch::Receiver<crate::quality::QualitySettings>,
    keyframe_wanted: Arc<std::sync::atomic::AtomicBool>,
    stop: Arc<std::sync::atomic::AtomicBool>,
) {
    let mut encoder: Option<VideoEncoder> = None;
    let mut enc_key = None; // way, w, h, fps, bitrate_bps
    let mut pace = choice::Pace::new();
    loop {
        let frame = match frame_rx.recv().await {
            Ok(f) => f,
            Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
            Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
        };
        if stop.load(std::sync::atomic::Ordering::Acquire) {
            break;
        }
        let q = *quality_rx.borrow();
        let way = choice::kept_up(video.way(), frame.width, frame.height, q.fps);
        video.set_way(way);
        let key = Some((way, frame.width, frame.height, q.fps, q.bitrate_bps()));
        if enc_key != key {
            encoder = None;
            pace = choice::Pace::new();
        }
        if encoder.is_none() {
            match VideoEncoder::new(way, frame.width, frame.height, q.fps, q.bitrate_bps()) {
                Ok(enc) => {
                    encoder = Some(enc);
                    enc_key = key;
                }
                Err(e) => {
                    tracing::error!("{way:?} encoder init failed: {e}");
                    if way == Way::Av1 {
                        video.set_way(Way::H264Screen);
                    }
                    continue;
                }
            }
        }
        let enc = encoder.as_mut().unwrap();
        if keyframe_wanted.swap(false, std::sync::atomic::Ordering::AcqRel) {
            enc.request_keyframe();
        }
        let started = std::time::Instant::now();
        match enc.encode_rgba(&frame.data) {
            Ok(data) => {
                // Remembered, so the next frame finds it through `kept_up`.
                let _ = pace.frame(way, started.elapsed(), frame.width, frame.height, q.fps);
                if !data.is_empty() {
                    let _ = video.send(way, data).await;
                }
            }
            Err(e) => {
                // Drop the encoder so it re-inits on the next frame.
                tracing::warn!("encode_rgba failed, resetting encoder: {}", e);
                encoder = None;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_dropped_viewer_releases_input_without_waiting_for_failed() {
        use webrtc::peer_connection::peer_connection_state::RTCPeerConnectionState as S;
        assert!(releases_input(S::Disconnected), "a killed viewer only reaches Failed ~30 s later");
        assert!(releases_input(S::Failed));
        assert!(releases_input(S::Closed));
        assert!(!releases_input(S::Connected));
        assert!(!releases_input(S::Connecting));
        assert!(!releases_input(S::New));
    }

    #[cfg(feature = "gui-capture")]
    #[tokio::test]
    async fn no_more_frames_are_taken_once_the_viewer_is_gone() {
        let (frames, rx) = tokio::sync::broadcast::channel(4);
        let video = Arc::new(VideoTrack::new(Way::H264Fast));
        let quality = tokio::sync::watch::channel(crate::quality::QualitySettings::default()).1;
        let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let sending = tokio::spawn(send_video_frames(rx, video, quality, Arc::default(), Arc::clone(&stop)));
        let frame = || Arc::new(FrameData { width: 64, height: 64, data: vec![0; 64 * 64 * 4] });
        assert!(frames.send(frame()).is_ok());
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        assert_eq!(frames.receiver_count(), 1);
        stop.store(true, std::sync::atomic::Ordering::Release);
        assert!(frames.send(frame()).is_ok());
        tokio::time::timeout(std::time::Duration::from_secs(2), sending).await.unwrap().unwrap();
        assert_eq!(frames.receiver_count(), 0);
    }

    #[test]
    fn a_viewer_without_a_picture_gets_a_whole_one() {
        use webrtc::rtcp::{
            payload_feedbacks::{
                full_intra_request::FullIntraRequest, picture_loss_indication::PictureLossIndication,
            },
            receiver_report::ReceiverReport,
        };
        assert!(asks_for_keyframe(&PictureLossIndication::default()));
        assert!(asks_for_keyframe(&FullIntraRequest::default()));
        assert!(!asks_for_keyframe(&ReceiverReport::default()));
    }

    #[test]
    fn only_failed_or_closed_ends_the_session() {
        use webrtc::peer_connection::peer_connection_state::RTCPeerConnectionState as S;
        assert!(!ends_session(S::Disconnected), "ICE can recover from Disconnected");
        assert!(ends_session(S::Failed));
        assert!(ends_session(S::Closed));
        assert!(!ends_session(S::Connected));
        assert!(!ends_session(S::Connecting));
        assert!(!ends_session(S::New));
    }
    use crate::permissions::Permissions;

    #[tokio::test]
    async fn creates_peer_connection() {
        let (_frame_tx, frame_rx) =
            tokio::sync::broadcast::channel::<std::sync::Arc<crate::capture::FrameData>>(1);
        let (input_tx, _input_rx) = tokio::sync::mpsc::channel(10);
        let (qtx, _qrx) = tokio::sync::watch::channel(crate::quality::QualitySettings::default());
        let (ctx, _crx) = tokio::sync::watch::channel((0.5_f32, 0.5_f32));
        let (pty_out, _pty_out_rx) = tokio::sync::broadcast::channel::<Vec<u8>>(16);
        let (pty_in_tx, _pty_in_rx) = tokio::sync::mpsc::channel::<crate::terminal::ClientMsg>(16);
        let result = PeerConnection::new(
            crate::mode::SessionMode::Gui,
            frame_rx,
            input_tx,
            vec![],
            qtx,
            ctx,
            pty_out,
            pty_in_tx,
            crate::permissions::Permissions::default(),
            crate::HostMode::User,
            Arc::new(crate::session_gate::SessionGate::default()),
            crate::clipboard::testing::FakeClipboard::default().factory(),
            crate::audio::testing::FakeAudio::default().capture(),
        )
        .await;
        assert!(
            result.is_ok(),
            "PeerConnection creation failed: {:?}",
            result.err()
        );
    }

    /// Builds a `PeerConnection` with the given `file_transfer` permission and
    /// returns its `ft_in_tx` — the sender any `"filetransfer"` data channel
    /// message eventually funnels into. Shared by the pair of tests below
    /// that prove the `if permissions.file_transfer { spawn } else { drop }`
    /// branch in `PeerConnection::new` actually took the arm it should have.
    async fn peer_connection_ft_in_tx(
        file_transfer: bool,
    ) -> (PeerConnection, tokio::sync::mpsc::Sender<crate::file_transfer::FtMessage>) {
        let (_frame_tx, frame_rx) =
            tokio::sync::broadcast::channel::<std::sync::Arc<crate::capture::FrameData>>(1);
        let (input_tx, _input_rx) = tokio::sync::mpsc::channel(10);
        let (qtx, _qrx) = tokio::sync::watch::channel(crate::quality::QualitySettings::default());
        let (ctx, _crx) = tokio::sync::watch::channel((0.5_f32, 0.5_f32));
        let (pty_out, _pty_out_rx) = tokio::sync::broadcast::channel::<Vec<u8>>(16);
        let (pty_in_tx, _pty_in_rx) = tokio::sync::mpsc::channel::<crate::terminal::ClientMsg>(16);
        let permissions = Permissions { input: true, file_transfer, terminal: true, clipboard: true, audio: false };
        let pc = PeerConnection::new(
            crate::mode::SessionMode::Gui,
            frame_rx,
            input_tx,
            vec![],
            qtx,
            ctx,
            pty_out,
            pty_in_tx,
            permissions,
            crate::HostMode::User,
            Arc::new(crate::session_gate::SessionGate::default()),
            crate::clipboard::testing::FakeClipboard::default().factory(),
            crate::audio::testing::FakeAudio::default().capture(),
        )
        .await
        .expect("PeerConnection should construct regardless of the file_transfer permission");
        // `PeerConnection` implements `Drop` (it aborts the video task and ends
        // the file-transfer worker), so its `ft_in_tx` field can't be moved
        // out — clone the sender, and hand `pc` back so the session stays
        // alive while the caller probes the worker.
        let tx = pc.ft_in_tx.clone();
        (pc, tx)
    }

    #[tokio::test]
    async fn denies_the_file_transfer_worker_when_permission_is_off() {
        // The `if permissions.file_transfer { spawn(...) } else { drop(ft_in_rx) }`
        // branch runs unconditionally at construction time, before any data
        // channel ever opens — so this needs no WebRTC signaling to exercise
        // the `drop` arm. Once `ft_in_rx` is dropped, every clone of the
        // sender (including this one) gets a channel-closed error the moment
        // something tries to send, regardless of how many sender clones are
        // still alive elsewhere — that's what proves no worker is listening.
        let (_pc, ft_in_tx) = peer_connection_ft_in_tx(false).await;
        let sent = ft_in_tx
            .send(crate::file_transfer::FtMessage::Control("probe".to_string()))
            .await;
        assert!(
            sent.is_err(),
            "ft_in_tx accepted a message with file_transfer permission off — \
             the worker's receiver should have been dropped, not spawned"
        );
    }

    #[tokio::test]
    async fn spawns_the_file_transfer_worker_when_permission_is_on() {
        // Mirror of the test above: without it, a change that dropped the
        // receiver unconditionally (denying file transfer even when
        // permitted) would leave the suite just as green as the bug this
        // pair was added to catch.
        let (_pc, ft_in_tx) = peer_connection_ft_in_tx(true).await;
        let sent = ft_in_tx
            .send(crate::file_transfer::FtMessage::Control("probe".to_string()))
            .await;
        assert!(
            sent.is_ok(),
            "ft_in_tx rejected a message with file_transfer permission on — \
             the worker should have been spawned and listening"
        );
    }

    #[test]
    fn security_code_is_6_digits() {
        let code = derive_security_code("sha-256 AA:BB:CC", "sha-256 DD:EE:FF");
        assert_eq!(code.len(), 6);
        assert!(code.chars().all(|c| c.is_ascii_digit()));
    }

    #[test]
    fn security_code_is_symmetric() {
        let code_ab = derive_security_code("fp_a", "fp_b");
        let code_ba = derive_security_code("fp_b", "fp_a");
        assert_eq!(code_ab, code_ba);
    }

    // Each gated label gets its own denial test, built from a fixture where
    // that label alone is off and its two neighbours are on. This is
    // deliberately one test per label rather than folding them together: the
    // point is that a future reader can see at a glance that all three
    // denials are proven, instead of having to check which labels a shared
    // fixture happened to touch. (A prior version of this suite used one
    // fixture — `input: false, file_transfer: true, terminal: false` — for
    // both the input and terminal cases, which left file_transfer's denial
    // unproven: replacing `"filetransfer" => p.file_transfer` with
    // `"filetransfer" => true` passed the whole suite.) The allowed side of
    // all three labels is covered separately, below, by
    // `permitting_everything_allows_every_gated_label`.

    #[test]
    fn input_denial_is_specific_to_input() {
        let only_input_denied =
            Permissions { input: false, file_transfer: true, terminal: true, clipboard: true, audio: false };
        assert!(!label_allowed("input", only_input_denied));
        assert!(label_allowed("filetransfer", only_input_denied));
        assert!(label_allowed("terminal", only_input_denied));
    }

    #[test]
    fn file_transfer_denial_is_specific_to_file_transfer() {
        let only_file_transfer_denied =
            Permissions { input: true, file_transfer: false, terminal: true, clipboard: true, audio: false };
        assert!(label_allowed("input", only_file_transfer_denied));
        assert!(!label_allowed("filetransfer", only_file_transfer_denied));
        assert!(label_allowed("terminal", only_file_transfer_denied));
    }

    #[test]
    fn terminal_denial_is_specific_to_terminal() {
        let only_terminal_denied =
            Permissions { input: true, file_transfer: true, terminal: false, clipboard: true, audio: false };
        assert!(label_allowed("input", only_terminal_denied));
        assert!(label_allowed("filetransfer", only_terminal_denied));
        assert!(!label_allowed("terminal", only_terminal_denied));
    }

    #[test]
    fn clipboard_denial_is_specific_to_clipboard() {
        let only_clipboard_denied =
            Permissions { input: true, file_transfer: true, terminal: true, clipboard: false, audio: false };
        assert!(!label_allowed("clipboard", only_clipboard_denied));
        assert!(label_allowed("input", only_clipboard_denied));
        assert!(label_allowed("filetransfer", only_clipboard_denied));
        assert!(label_allowed("terminal", only_clipboard_denied));
        let only_input_denied =
            Permissions { input: false, file_transfer: true, terminal: true, clipboard: true, audio: false };
        assert!(label_allowed("clipboard", only_input_denied));
    }

    #[test]
    fn ungated_labels_are_always_allowed() {
        // Quality control and the cursor feed are not permissions; denying
        // everything must not take them down too.
        let nothing =
            Permissions { input: false, file_transfer: false, terminal: false, clipboard: false, audio: false };
        assert!(label_allowed("control", nothing));
        assert!(label_allowed("cursor", nothing));
        assert!(label_allowed("something-new", nothing));
    }

    #[test]
    fn permitting_everything_allows_every_gated_label() {
        let all = Permissions { input: true, file_transfer: true, terminal: true, clipboard: true, audio: false };
        for label in ["input", "filetransfer", "terminal", "clipboard"] {
            assert!(label_allowed(label, all), "{label} should be allowed");
        }
    }

    // --- Loopback: prove the gate discriminates, not just the predicate ---
    //
    // `label_allowed` is a pure function; the tests above only prove it
    // returns the right bool. They would stay green even if the `if
    // !label_allowed(...)` block above were deleted entirely, or if the
    // `file_transfer` worker were spawned unconditionally again — nothing
    // exercises the actual wiring from a real data channel down to the
    // channel that a permission-gated worker reads from. These two tests
    // stand up a real second `RTCPeerConnection` (the "viewer"), connect it
    // to an agent-side `PeerConnection` over loopback WebRTC exactly as a
    // real browser would, open an `"input"` data channel, and check what
    // actually lands in `input_rx`.

    /// A bare `RTCPeerConnection` with default codecs/interceptors, playing
    /// the viewer's role — the counterpart to what `PeerConnection::new`
    /// builds for the agent side.
    async fn new_viewer_peer_connection() -> RTCPeerConnection {
        let mut media_engine = MediaEngine::default();
        media_engine.register_default_codecs().unwrap();
        let registry = interceptor_registry::register_default_interceptors(
            webrtc::interceptor::registry::Registry::new(),
            &mut media_engine,
        )
        .unwrap();
        let api = APIBuilder::new()
            .with_media_engine(media_engine)
            .with_interceptor_registry(registry)
            .build();
        api.new_peer_connection(RTCConfiguration::default())
            .await
            .unwrap()
    }

    /// A real viewer `RTCPeerConnection` wired to an agent `PeerConnection`
    /// (no signaling server: SDP and ICE are handed across directly), with
    /// one viewer-created data channel `label`, returned once it is open.
    /// The agent's `input_rx` is returned too. The peers are returned so they
    /// stay alive for the caller.
    async fn open_viewer_channel(
        permissions: Permissions,
        mode: crate::mode::SessionMode,
        host_mode: crate::HostMode,
        label: &str,
    ) -> (
        Arc<RTCPeerConnection>,
        Arc<PeerConnection>,
        Arc<webrtc::data_channel::RTCDataChannel>,
        tokio::sync::mpsc::Receiver<InputEvent>,
    ) {
        open_viewer_channel_with_clipboard(
            permissions,
            mode,
            host_mode,
            label,
            crate::clipboard::testing::FakeClipboard::default().factory(),
        )
        .await
    }

    /// `open_viewer_channel`, with the host clipboard the agent will use.
    async fn open_viewer_channel_with_clipboard(
        permissions: Permissions,
        mode: crate::mode::SessionMode,
        host_mode: crate::HostMode,
        label: &str,
        clipboard: crate::clipboard::BackendFactory,
    ) -> (
        Arc<RTCPeerConnection>,
        Arc<PeerConnection>,
        Arc<webrtc::data_channel::RTCDataChannel>,
        tokio::sync::mpsc::Receiver<InputEvent>,
    ) {
        let viewer_pc = new_viewer_peer_connection().await;

        let (_frame_tx, frame_rx) =
            tokio::sync::broadcast::channel::<std::sync::Arc<crate::capture::FrameData>>(1);
        let (input_tx, input_rx) = tokio::sync::mpsc::channel(10);
        let (qtx, _qrx) = tokio::sync::watch::channel(crate::quality::QualitySettings::default());
        let (ctx, _crx) = tokio::sync::watch::channel((0.5_f32, 0.5_f32));
        let (pty_out, _pty_out_rx) = tokio::sync::broadcast::channel::<Vec<u8>>(16);
        let (pty_in_tx, _pty_in_rx) = tokio::sync::mpsc::channel::<crate::terminal::ClientMsg>(16);

        let mut agent_pc = PeerConnection::new(
            mode,
            frame_rx,
            input_tx,
            vec![],
            qtx,
            ctx,
            pty_out,
            pty_in_tx,
            permissions,
            host_mode,
            Arc::new(crate::session_gate::SessionGate::default()),
            clipboard,
            crate::audio::testing::FakeAudio::default().capture(),
        )
        .await
        .expect("agent PeerConnection should construct");

        let mut from_agent = agent_pc
            .from_signaling_rx
            .take()
            .expect("agent PeerConnection should hand back its outbound signaling receiver");

        let viewer_pc = Arc::new(viewer_pc);
        let agent_pc = Arc::new(agent_pc);

        // There is no real signaling server in this test, so wire the two
        // peers' ICE candidates and SDP directly to each other.
        {
            // Weak: the agent itself hands out no second owner either.
            let agent_pc = Arc::downgrade(&agent_pc);
            viewer_pc.on_ice_candidate(Box::new(move |c| {
                let agent_pc = agent_pc.upgrade();
                Box::pin(async move {
                    if let Some(candidate) = c {
                        if let Ok(init) = candidate.to_json() {
                            let val = serde_json::to_value(init).unwrap_or_default();
                            if let Some(agent_pc) = agent_pc {
                                let _ = agent_pc.add_ice_candidate(val).await;
                            }
                        }
                    }
                })
            }));
        }

        let (answer_tx, answer_rx) = tokio::sync::oneshot::channel::<String>();
        {
            let viewer_pc = Arc::clone(&viewer_pc);
            tokio::spawn(async move {
                let mut answer_tx = Some(answer_tx);
                while let Some(msg) = from_agent.recv().await {
                    match msg {
                        SignalingMessage::IceCandidate { candidate } => {
                            if let Ok(init) = serde_json::from_value::<
                                webrtc::ice_transport::ice_candidate::RTCIceCandidateInit,
                            >(candidate)
                            {
                                let _ = viewer_pc.add_ice_candidate(init).await;
                            }
                        }
                        SignalingMessage::Answer { sdp } => {
                            if let Some(tx) = answer_tx.take() {
                                let _ = tx.send(sdp);
                            }
                        }
                        _ => {}
                    }
                }
            });
        }

        let dc_viewer = viewer_pc
            .create_data_channel(label, None)
            .await
            .expect("viewer should be able to open the data channel");

        let (open_tx, open_rx) = tokio::sync::oneshot::channel::<()>();
        dc_viewer.on_open(Box::new(move || {
            let _ = open_tx.send(());
            Box::pin(async {})
        }));

        let offer = viewer_pc.create_offer(None).await.expect("create_offer");
        viewer_pc
            .set_local_description(offer.clone())
            .await
            .expect("viewer set_local_description");

        agent_pc
            .handle_offer(offer.sdp.clone())
            .await
            .expect("agent should answer the offer");

        let answer_sdp = tokio::time::timeout(std::time::Duration::from_secs(5), answer_rx)
            .await
            .expect("timed out waiting for the agent's answer")
            .expect("answer channel closed early");
        let answer =
            RTCSessionDescription::answer(answer_sdp).expect("agent's answer should parse");
        viewer_pc
            .set_remote_description(answer)
            .await
            .expect("viewer set_remote_description");

        tokio::time::timeout(std::time::Duration::from_secs(5), open_rx)
            .await
            .expect("viewer's data channel never opened")
            .expect("open signal dropped");

        (viewer_pc, agent_pc, dc_viewer, input_rx)
    }

    /// Connects a viewer to an agent built with
    /// `Permissions { input: input_allowed, .. }`, opens an `"input"` data
    /// channel from the viewer side, sends one input event on it, and reports
    /// whether the agent's `input_rx` received it within a bounded wait.
    async fn probe_input_gate(input_allowed: bool) -> bool {
        let permissions = Permissions {
            input: input_allowed,
            file_transfer: false,
            terminal: false,
            clipboard: false,
            audio: false,
        };
        let (_viewer_pc, _agent_pc, dc_viewer, mut input_rx) = open_viewer_channel(
            permissions,
            crate::mode::SessionMode::Terminal,
            crate::HostMode::User,
            "input",
        )
        .await;

        // The payload only needs to be well-formed for the allowed case —
        // the denied case's gate is that no `on_message` handler was ever
        // installed on the agent side, so nothing is listening regardless of
        // what arrives or when.
        let _ = dc_viewer
            .send_text(r#"{"type":"mouse_move","x":1.0,"y":2.0}"#)
            .await;

        tokio::time::timeout(std::time::Duration::from_secs(2), input_rx.recv())
            .await
            .map(|received| received.is_some())
            .unwrap_or(false)
    }

    #[tokio::test]
    async fn a_denied_input_channel_never_reaches_the_input_worker() {
        assert!(
            !probe_input_gate(false).await,
            "input_rx received a message despite Permissions.input == false"
        );
    }

    #[tokio::test]
    async fn a_permitted_input_channel_reaches_the_input_worker() {
        assert!(
            probe_input_gate(true).await,
            "input_rx received nothing despite Permissions.input == true \
             — the gate broke the pipe, not just the denial"
        );
    }

    /// A connected viewer whose session someone at the host follows
    /// (`follow_host`), and what the viewer hears on its `control` channel.
    async fn followed_session(label: &str) -> (
        Arc<RTCPeerConnection>,
        Arc<PeerConnection>,
        Arc<webrtc::data_channel::RTCDataChannel>,
        tokio::sync::mpsc::Receiver<InputEvent>,
        tokio::sync::mpsc::UnboundedReceiver<serde_json::Value>,
    ) {
        let permissions =
            Permissions { input: true, file_transfer: false, terminal: false, clipboard: false, audio: false };
        let (viewer, agent, dc, input_rx) = open_viewer_channel(
            permissions,
            crate::mode::SessionMode::Terminal,
            crate::HostMode::User,
            label,
        )
        .await;
        let (heard_tx, heard) = tokio::sync::mpsc::unbounded_channel();
        dc.on_message(Box::new(move |m| {
            let _ = heard_tx.send(serde_json::from_slice(&m.data).unwrap());
            Box::pin(async {})
        }));
        let (release, _released) = tokio::sync::mpsc::channel(10);
        tokio::spawn(crate::follow_host(
            Arc::downgrade(&agent),
            Arc::clone(&agent.gate),
            release,
            false,
            move |paused| SignalingMessage::Capabilities {
                input: !paused,
                file_transfer: false,
                terminal: false,
                profile: crate::config::PermissionProfile::Attended,
                clipboard: false,
                audio: false,
                ctrl_alt_del: false,
                own_pointer: false,
                os: None,
            },
        ));
        // Connected is reported on its own, a moment around the channel opening.
        let mut visitor = agent.gate.visitor();
        tokio::time::timeout(std::time::Duration::from_secs(5), visitor.wait_for(|v| v.is_some()))
            .await
            .expect("the session never counted as live")
            .unwrap();
        (viewer, agent, dc, input_rx, heard)
    }

    async fn next(heard: &mut tokio::sync::mpsc::UnboundedReceiver<serde_json::Value>) -> serde_json::Value {
        tokio::time::timeout(std::time::Duration::from_secs(5), heard.recv()).await.expect("heard nothing").unwrap()
    }

    #[tokio::test]
    async fn ending_the_session_tells_the_viewer_and_closes() {
        let (viewer, agent, _dc, _input, mut heard) = followed_session("control").await;
        agent.gate.request_end();
        assert_eq!(next(&mut heard).await["type"], "session_ended");
        let mut visitor = agent.gate.visitor();
        tokio::time::timeout(std::time::Duration::from_secs(5), visitor.wait_for(|v| v.is_none()))
            .await
            .expect("the session stayed live after it was ended")
            .unwrap();
        drop(viewer);
    }

    #[tokio::test]
    async fn a_dropped_session_no_longer_controls_this_machine() {
        let (_viewer, agent, dc, mut input_rx, _heard) = followed_session("input").await;
        let gate = Arc::clone(&agent.gate);
        drop(agent);
        gate.clear();
        tokio::time::sleep(std::time::Duration::from_millis(700)).await;
        while input_rx.try_recv().is_ok() {}
        for _ in 0..5 {
            let _ = dc.send_text(r#"{"type":"mouse_move","x":0.1,"y":0.5}"#).await;
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        while let Ok(e) = input_rx.try_recv() {
            assert!(!matches!(e, InputEvent::MouseMove { .. }), "{e:?}");
        }
    }

    /// A viewer that comes back takes its own place: nobody left.
    #[tokio::test]
    async fn closing_a_connection_to_replace_it_is_not_somebody_leaving() {
        let (_viewer, agent, _dc, _input, _heard) = followed_session("control").await;
        agent.close().await.unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        assert!(!agent.gate.is_active());
        assert!(!agent.gate.left_on_purpose());
    }

    #[tokio::test]
    async fn a_viewer_that_hangs_up_is_gone_at_once() {
        let (viewer, agent, _dc, _input, _heard) = followed_session("control").await;
        let mut visitor = agent.gate.visitor();
        viewer.close().await.unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(3), visitor.wait_for(|v| v.is_none()))
            .await
            .expect("still shown as connected after hanging up")
            .unwrap();
        assert!(agent.gate.left_on_purpose());
    }

    #[tokio::test]
    async fn the_viewer_hears_when_control_is_taken_back_and_given() {
        let (_viewer, agent, _dc, _input, mut heard) = followed_session("control").await;
        agent.gate.set_paused(true);
        assert_eq!(next(&mut heard).await["input"], false);
        agent.gate.set_paused(false);
        assert_eq!(next(&mut heard).await["input"], true);
    }

    #[tokio::test]
    async fn input_is_dropped_while_control_is_taken_back() {
        let (_viewer, agent, dc, mut input_rx, _heard) = followed_session("input").await;
        let mv = |x: f32| format!(r#"{{"type":"mouse_move","x":{x:.1},"y":0.5}}"#);
        agent.gate.set_paused(true);
        dc.send_text(mv(0.1)).await.unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(400)).await;
        agent.gate.set_paused(false);
        dc.send_text(mv(0.2)).await.unwrap();
        let got = tokio::time::timeout(std::time::Duration::from_secs(5), input_rx.recv()).await.unwrap();
        assert!(matches!(got, Some(InputEvent::MouseMove { x, .. }) if (x - 0.2).abs() < 0.01), "{got:?}");
    }

    /// The file-transfer worker's replies (`ft_accept` / `ft_reject` / …) must
    /// reach the viewer on the same `filetransfer` channel, or the viewer
    /// waits forever. A service helper with no console user (always the case
    /// off Windows) refuses with the "No user is signed in" reason.
    #[tokio::test]
    async fn file_transfer_replies_reach_the_viewer() {
        let permissions = Permissions {
            input: false,
            file_transfer: true,
            terminal: false,
            clipboard: false,
            audio: false,
        };
        let (_viewer_pc, _agent_pc, dc_viewer, _input_rx) = open_viewer_channel(
            permissions,
            crate::mode::SessionMode::Terminal,
            crate::HostMode::ServiceHelper,
            "filetransfer",
        )
        .await;
        let (reply_tx, mut reply_rx) = tokio::sync::mpsc::channel::<String>(4);
        dc_viewer.on_message(Box::new(move |msg| {
            let tx = reply_tx.clone();
            let text = String::from_utf8_lossy(&msg.data).to_string();
            Box::pin(async move {
                let _ = tx.send(text).await;
            })
        }));
        dc_viewer
            .send_text(r#"{"type":"ft_offer","id":"t1","name":"a.txt","size":3}"#)
            .await
            .expect("send ft_offer");

        let reply = tokio::time::timeout(std::time::Duration::from_secs(5), reply_rx.recv())
            .await
            .expect("the viewer got no reply to its ft_offer")
            .expect("reply channel closed");
        let v: serde_json::Value = serde_json::from_str(&reply).expect("reply is JSON");
        assert_eq!(v["type"], "ft_reject", "{reply}");
        assert_eq!(v["id"], "t1");
        assert_eq!(v["reason"], crate::file_transfer::NO_USER_SIGNED_IN);
    }

    /// A session that opened a `filetransfer` channel must release its
    /// file-transfer worker when it ends. Neither the channel's message
    /// handler (which owns a sender to the worker) nor the reply forwarder
    /// may keep the worker, the channel or its buffer alive.
    #[tokio::test]
    async fn ending_the_session_ends_the_file_transfer_worker() {
        let permissions =
            Permissions { input: false, file_transfer: true, terminal: false, clipboard: false, audio: false };
        let (viewer_pc, agent_pc, dc_viewer, _input_rx) = open_viewer_channel(
            permissions,
            crate::mode::SessionMode::Terminal,
            crate::HostMode::User,
            "filetransfer",
        )
        .await;
        let (reply_tx, mut reply_rx) = tokio::sync::mpsc::channel::<String>(4);
        dc_viewer.on_message(Box::new(move |msg| {
            let tx = reply_tx.clone();
            let text = String::from_utf8_lossy(&msg.data).to_string();
            Box::pin(async move {
                let _ = tx.send(text).await;
            })
        }));
        // An accepted offer leaves the worker holding a transfer buffer.
        dc_viewer
            .send_text(r#"{"type":"ft_offer","id":"t1","name":"a.txt","size":1000}"#)
            .await
            .expect("send ft_offer");
        tokio::time::timeout(std::time::Duration::from_secs(5), reply_rx.recv())
            .await
            .expect("no reply to ft_offer")
            .expect("reply channel closed");

        let worker = agent_pc.ft_in_tx.downgrade();
        // End the session the way lib.rs does: close, then drop.
        agent_pc.close().await.expect("agent close");
        drop(agent_pc);
        let _ = viewer_pc.close().await;

        let ended = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            loop {
                match worker.upgrade() {
                    None => break,
                    Some(tx) if tx.is_closed() => break,
                    Some(_) => tokio::time::sleep(std::time::Duration::from_millis(50)).await,
                }
            }
        })
        .await;
        assert!(
            ended.is_ok(),
            "the file-transfer worker is still running after the session ended"
        );
    }

    // --- Clipboard sync over a real data channel ---

    /// Waits up to `secs` for `cond`.
    async fn eventually(secs: u64, mut cond: impl FnMut() -> bool) -> bool {
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(secs);
        while tokio::time::Instant::now() < deadline {
            if cond() {
                return true;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        cond()
    }

    fn clipboard_only(clipboard: bool) -> Permissions {
        Permissions { input: false, file_transfer: false, terminal: false, clipboard, audio: false }
    }

    #[tokio::test]
    async fn clipboard_text_from_the_viewer_lands_on_the_host_clipboard() {
        let fake = crate::clipboard::testing::FakeClipboard::with_text("old");
        let (_viewer_pc, _agent_pc, dc_viewer, _input_rx) = open_viewer_channel_with_clipboard(
            clipboard_only(true),
            crate::mode::SessionMode::Terminal,
            crate::HostMode::User,
            "clipboard",
            fake.factory(),
        )
        .await;
        // Long enough to need several chunks.
        let text = "copied in the viewer ".repeat(2_000);
        for m in crate::clipboard::protocol::encode_text(1, &text) {
            dc_viewer.send_text(m).await.expect("send chunk");
        }
        assert!(
            eventually(5, || fake.writes() == vec![text.clone()]).await,
            "host clipboard writes: {:?}",
            fake.writes().iter().map(|w| w.len()).collect::<Vec<_>>()
        );
    }

    #[tokio::test]
    async fn a_host_clipboard_change_reaches_the_viewer() {
        let fake = crate::clipboard::testing::FakeClipboard::with_text("before the session");
        let (_viewer_pc, _agent_pc, dc_viewer, _input_rx) = open_viewer_channel_with_clipboard(
            clipboard_only(true),
            crate::mode::SessionMode::Terminal,
            crate::HostMode::User,
            "clipboard",
            fake.factory(),
        )
        .await;
        let (tx, mut rx) = tokio::sync::mpsc::channel::<String>(16);
        dc_viewer.on_message(Box::new(move |msg| {
            let tx = tx.clone();
            let text = String::from_utf8_lossy(&msg.data).to_string();
            Box::pin(async move {
                let _ = tx.send(text).await;
            })
        }));
        assert!(eventually(5, || fake.opened() == 1).await, "the worker never started");
        fake.set("copied on the host");

        let mut r = crate::clipboard::protocol::Reassembler::default();
        let got = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            loop {
                let m = rx.recv().await.expect("viewer channel closed");
                if let crate::clipboard::protocol::Received::Text(t) = r.push(&m) {
                    return t;
                }
            }
        })
        .await
        .expect("the host's copy never reached the viewer");
        assert_eq!(got, "copied on the host", "and the pre-session text was never sent");
    }

    #[tokio::test]
    async fn a_denied_clipboard_channel_never_touches_the_host_clipboard() {
        let fake = crate::clipboard::testing::FakeClipboard::with_text("host secret");
        let (_viewer_pc, _agent_pc, dc_viewer, _input_rx) = open_viewer_channel_with_clipboard(
            clipboard_only(false),
            crate::mode::SessionMode::Terminal,
            crate::HostMode::User,
            "clipboard",
            fake.factory(),
        )
        .await;
        let (closed_tx, closed_rx) = tokio::sync::oneshot::channel::<()>();
        let closed_tx = std::sync::Mutex::new(Some(closed_tx));
        dc_viewer.on_close(Box::new(move || {
            if let Some(tx) = closed_tx.lock().unwrap().take() {
                let _ = tx.send(());
            }
            Box::pin(async {})
        }));
        for m in crate::clipboard::protocol::encode_text(1, "from the viewer") {
            let _ = dc_viewer.send_text(m).await;
        }
        assert!(
            tokio::time::timeout(std::time::Duration::from_secs(5), closed_rx).await.is_ok(),
            "the agent did not close the denied clipboard channel"
        );
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        assert_eq!(fake.opened(), 0, "a denied session opened the host clipboard");
        assert!(fake.writes().is_empty());
    }

    #[tokio::test]
    async fn ending_the_session_stops_the_clipboard_worker() {
        let fake = crate::clipboard::testing::FakeClipboard::with_text("old");
        let (viewer_pc, agent_pc, _dc_viewer, _input_rx) = open_viewer_channel_with_clipboard(
            clipboard_only(true),
            crate::mode::SessionMode::Terminal,
            crate::HostMode::User,
            "clipboard",
            fake.factory(),
        )
        .await;
        assert!(eventually(5, || fake.opened() == 1).await, "the worker never started");
        agent_pc.close().await.expect("agent close");
        drop(agent_pc);
        let _ = viewer_pc.close().await;
        assert!(
            eventually(5, || fake.closed() == 1).await,
            "the clipboard worker is still polling after the session ended"
        );
    }

    #[tokio::test]
    async fn one_worker_per_session_however_many_clipboard_channels() {
        let fake = crate::clipboard::testing::FakeClipboard::with_text("old");
        let (viewer_pc, _agent_pc, _dc_viewer, _input_rx) = open_viewer_channel_with_clipboard(
            clipboard_only(true),
            crate::mode::SessionMode::Terminal,
            crate::HostMode::User,
            "clipboard",
            fake.factory(),
        )
        .await;
        let second = viewer_pc.create_data_channel("clipboard", None).await.unwrap();
        let (open_tx, open_rx) = tokio::sync::oneshot::channel::<()>();
        let open_tx = std::sync::Mutex::new(Some(open_tx));
        second.on_open(Box::new(move || {
            if let Some(tx) = open_tx.lock().unwrap().take() {
                let _ = tx.send(());
            }
            Box::pin(async {})
        }));
        let _ = tokio::time::timeout(std::time::Duration::from_secs(5), open_rx).await;
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        assert_eq!(fake.opened(), 1);
    }

    // --- Host audio -------------------------------------------------------

    fn audio_only(audio: bool) -> Permissions {
        Permissions { input: false, file_transfer: false, terminal: false, clipboard: false, audio }
    }

    /// A viewer's offer: video to receive, plus audio to receive when
    /// `with_audio` (what viewers with audio support send; older ones don't).
    async fn viewer_offer(with_audio: bool) -> String {
        use webrtc::rtp_transceiver::rtp_codec::RTPCodecType;
        use webrtc::rtp_transceiver::rtp_transceiver_direction::RTCRtpTransceiverDirection;
        use webrtc::rtp_transceiver::RTCRtpTransceiverInit;
        let viewer = new_viewer_peer_connection().await;
        let recvonly = || {
            Some(RTCRtpTransceiverInit {
                direction: RTCRtpTransceiverDirection::Recvonly,
                send_encodings: vec![],
            })
        };
        viewer.add_transceiver_from_kind(RTPCodecType::Video, recvonly()).await.unwrap();
        if with_audio {
            viewer.add_transceiver_from_kind(RTPCodecType::Audio, recvonly()).await.unwrap();
        }
        viewer.create_data_channel("input", None).await.unwrap();
        let offer = viewer.create_offer(None).await.unwrap();
        let _ = viewer.close().await;
        offer.sdp
    }

    /// An agent session for `permissions`/`mode` with a fake host audio
    /// device; returns it and its receiver of outbound signaling.
    async fn audio_session(
        permissions: Permissions,
        mode: crate::mode::SessionMode,
        audio: &crate::audio::testing::FakeAudio,
    ) -> (PeerConnection, Receiver<SignalingMessage>) {
        let (_frame_tx, frame_rx) =
            tokio::sync::broadcast::channel::<std::sync::Arc<crate::capture::FrameData>>(1);
        let (input_tx, _input_rx) = tokio::sync::mpsc::channel(10);
        let (qtx, _qrx) = tokio::sync::watch::channel(crate::quality::QualitySettings::default());
        let (ctx, _crx) = tokio::sync::watch::channel((0.5_f32, 0.5_f32));
        let (pty_out, _pty_out_rx) = tokio::sync::broadcast::channel::<Vec<u8>>(16);
        let (pty_in_tx, _pty_in_rx) = tokio::sync::mpsc::channel::<crate::terminal::ClientMsg>(16);
        let mut pc = PeerConnection::new(
            mode,
            frame_rx,
            input_tx,
            vec![],
            qtx,
            ctx,
            pty_out,
            pty_in_tx,
            permissions,
            crate::HostMode::User,
            Arc::new(crate::session_gate::SessionGate::default()),
            crate::clipboard::testing::FakeClipboard::default().factory(),
            audio.capture(),
        )
        .await
        .expect("agent PeerConnection should construct");
        let rx = pc.from_signaling_rx.take().unwrap();
        (pc, rx)
    }

    async fn answer_from(rx: &mut Receiver<SignalingMessage>) -> String {
        let wait = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while let Some(msg) = rx.recv().await {
                if let SignalingMessage::Answer { sdp } = msg {
                    return sdp;
                }
            }
            panic!("signaling closed before the answer");
        });
        wait.await.expect("no answer")
    }

    /// Whether the answer's audio section carries the agent's audio track.
    ///
    /// Not the direction: webrtc-rs answers a receive-only audio offer with
    /// `a=sendonly` even when it has nothing to send. A real track shows up
    /// as its stream id in the section's `a=msid` line.
    fn answer_sends_audio(sdp: &str) -> bool {
        let mut in_audio = false;
        for line in sdp.lines().map(str::trim) {
            if let Some(m) = line.strip_prefix("m=") {
                in_audio = m.starts_with("audio") && !m.starts_with("audio 0");
            } else if in_audio && line.starts_with("a=msid:peerdesk-audio ") {
                return true;
            }
        }
        false
    }

    #[tokio::test]
    async fn a_permitted_gui_session_sends_audio_and_starts_capture() {
        let fake = crate::audio::testing::FakeAudio::default();
        let (pc, mut rx) = audio_session(audio_only(true), crate::mode::SessionMode::Gui, &fake).await;
        pc.handle_offer(viewer_offer(true).await).await.unwrap();
        let answer = answer_from(&mut rx).await;
        assert!(answer_sends_audio(&answer), "no audio track in the answer:\n{answer}");
        assert!(answer.contains("opus/48000/2"), "not Opus:\n{answer}");
        fake.wait_until("capture starts", |s| s.opened == 1).await;
    }

    #[tokio::test]
    async fn a_denied_session_has_no_audio_track_and_captures_nothing() {
        let fake = crate::audio::testing::FakeAudio::default();
        let (pc, mut rx) = audio_session(audio_only(false), crate::mode::SessionMode::Gui, &fake).await;
        pc.handle_offer(viewer_offer(true).await).await.unwrap();
        let answer = answer_from(&mut rx).await;
        assert!(!answer_sends_audio(&answer), "a denied session offered audio:\n{answer}");
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        assert_eq!(fake.opened(), 0, "audio captured for a session that may not have it");
    }

    #[tokio::test]
    async fn a_terminal_session_has_no_audio_track() {
        // Narrowing in lib.rs already denies it; the peer must not rely on that.
        let fake = crate::audio::testing::FakeAudio::default();
        let (pc, mut rx) =
            audio_session(audio_only(true), crate::mode::SessionMode::Terminal, &fake).await;
        pc.handle_offer(viewer_offer(true).await).await.unwrap();
        assert!(!answer_sends_audio(&answer_from(&mut rx).await));
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        assert_eq!(fake.opened(), 0);
    }

    #[tokio::test]
    async fn an_older_viewer_that_asks_for_no_audio_gets_no_capture() {
        let fake = crate::audio::testing::FakeAudio::default();
        let (pc, mut rx) = audio_session(audio_only(true), crate::mode::SessionMode::Gui, &fake).await;
        pc.handle_offer(viewer_offer(false).await).await.unwrap();
        let answer = answer_from(&mut rx).await;
        assert!(!answer.contains("m=audio"), "audio added to an offer without it:\n{answer}");
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        assert_eq!(fake.opened(), 0, "recording for a viewer that cannot play it");
    }

    #[tokio::test]
    async fn closing_the_session_stops_the_capture() {
        let fake = crate::audio::testing::FakeAudio::default();
        let (pc, mut rx) = audio_session(audio_only(true), crate::mode::SessionMode::Gui, &fake).await;
        pc.handle_offer(viewer_offer(true).await).await.unwrap();
        let _ = answer_from(&mut rx).await;
        fake.wait_until("capture starts", |s| s.opened == 1).await;
        pc.close().await.unwrap();
        fake.wait_until("the device is released", |s| s.closed == 1).await;
    }

    #[tokio::test]
    async fn a_replaced_session_stops_the_capture() {
        // The next viewer's Offer drops the old PeerConnection: its capture
        // must not keep running beside the new session's.
        let fake = crate::audio::testing::FakeAudio::default();
        let (pc, mut rx) = audio_session(audio_only(true), crate::mode::SessionMode::Gui, &fake).await;
        pc.handle_offer(viewer_offer(true).await).await.unwrap();
        let _ = answer_from(&mut rx).await;
        fake.wait_until("capture starts", |s| s.opened == 1).await;
        drop(pc);
        fake.wait_until("the device is released", |s| s.closed == 1).await;
    }

    #[tokio::test]
    async fn a_host_without_audio_still_gets_its_session() {
        // No sound server, no playback device: the answer still goes out and
        // the session works, just without sound.
        let fake = crate::audio::testing::FakeAudio::unavailable();
        let (pc, mut rx) = audio_session(audio_only(true), crate::mode::SessionMode::Gui, &fake).await;
        pc.handle_offer(viewer_offer(true).await).await.expect("the session must not fail");
        let _ = answer_from(&mut rx).await;
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        assert_eq!(fake.opened(), 0);
    }
}
