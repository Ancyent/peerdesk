//! The session's picture on its way out, in whichever format it is encoded.
//!
//! The library's own track is made for one format, and replacing it in the
//! middle of a session starts the packet numbers and times over at random: the
//! viewer takes what follows for old packets and the picture freezes. This one
//! stays for the whole session and numbers everything in one line. The answer
//! names every format both sides know, so the viewer plays whichever arrives.

use crate::encode::choice::Way;
use std::sync::{Arc, Mutex};
use std::time::Instant;
use webrtc::{
    error::{Error, Result},
    rtp::{self, packetizer::Payloader},
    rtp_transceiver::rtp_codec::{RTCRtpCodecParameters, RTPCodecType},
    track::track_local::{TrackLocal, TrackLocalContext, TrackLocalWriter},
};

/// As the library's own tracks.
const MTU: usize = 1200;
const RTP_HEADER: usize = 12;
/// RTP video time runs at this rate in every format.
const CLOCK_RATE: f64 = 90_000.0;

pub struct VideoTrack {
    /// How the picture is encoded now.
    way: Mutex<Way>,
    /// Where it goes, once the offer has been answered.
    out: tokio::sync::Mutex<Option<Out>>,
}

struct Out {
    stream: Arc<dyn TrackLocalWriter + Send + Sync>,
    ssrc: u32,
    codecs: Vec<RTCRtpCodecParameters>,
    /// The format being sent: its name, its number in this session and how it
    /// is cut into packets.
    format: Option<(&'static str, u8, Box<dyn Payloader + Send + Sync>)>,
    sequence: u16,
    first_timestamp: u32,
    started: Instant,
}

/// What both sides agreed to call this format, if they both know it.
fn agreed(codecs: &[RTCRtpCodecParameters], way: Way) -> Option<&RTCRtpCodecParameters> {
    codecs.iter().find(|c| c.capability.mime_type.eq_ignore_ascii_case(way.mime()))
}

impl VideoTrack {
    pub fn new(way: Way) -> Self {
        Self { way: Mutex::new(way), out: tokio::sync::Mutex::new(None) }
    }

    pub fn way(&self) -> Way {
        *self.way.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn set_way(&self, way: Way) {
        *self.way.lock().unwrap_or_else(|e| e.into_inner()) = way;
    }

    /// Sends one encoded frame. Before the offer is answered it goes nowhere:
    /// the viewer asks for a complete picture once it is there.
    pub async fn send(&self, way: Way, frame: Vec<u8>) -> Result<()> {
        let mut out = self.out.lock().await;
        let Some(out) = out.as_mut() else { return Ok(()) };
        if out.format.as_ref().is_none_or(|(mime, ..)| *mime != way.mime()) {
            let codec = agreed(&out.codecs, way).ok_or(Error::ErrUnsupportedCodec)?;
            out.format = Some((way.mime(), codec.payload_type, codec.capability.payloader_for_codec()?));
        }
        let Some((_, payload_type, payloader)) = out.format.as_mut() else { return Ok(()) };
        let timestamp = out.first_timestamp.wrapping_add((out.started.elapsed().as_secs_f64() * CLOCK_RATE) as u64 as u32);
        let parts = payloader.payload(MTU - RTP_HEADER, &frame.into())?;
        let last = parts.len().saturating_sub(1);
        for (i, payload) in parts.into_iter().enumerate() {
            let header = rtp::header::Header {
                version: 2,
                marker: i == last,
                payload_type: *payload_type,
                sequence_number: out.sequence,
                timestamp,
                ssrc: out.ssrc,
                ..Default::default()
            };
            out.sequence = out.sequence.wrapping_add(1);
            out.stream.write_rtp(&rtp::packet::Packet { header, payload }).await?;
        }
        Ok(())
    }
}

#[async_trait::async_trait]
impl TrackLocal for VideoTrack {
    async fn bind(&self, t: &TrackLocalContext) -> Result<RTCRtpCodecParameters> {
        let codec = agreed(t.codec_parameters(), self.way()).ok_or(Error::ErrUnsupportedCodec)?.clone();
        *self.out.lock().await = Some(Out {
            stream: t.write_stream().ok_or(Error::ErrRTPSenderTrackNil)?,
            ssrc: t.ssrc(),
            codecs: t.codec_parameters().to_vec(),
            format: None,
            sequence: rand::random(),
            first_timestamp: rand::random(),
            started: Instant::now(),
        });
        Ok(codec)
    }

    async fn unbind(&self, _: &TrackLocalContext) -> Result<()> {
        *self.out.lock().await = None;
        Ok(())
    }

    fn id(&self) -> &str {
        "video"
    }

    fn stream_id(&self) -> &str {
        "peerdesk"
    }

    fn kind(&self) -> RTPCodecType {
        RTPCodecType::Video
    }

    fn as_any(&self) -> &dyn std::any::Any {
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use webrtc::rtp_transceiver::rtp_codec::RTCRtpCodecCapability;

    #[derive(Debug, Default)]
    struct Sent(Mutex<Vec<rtp::packet::Packet>>);

    #[async_trait::async_trait]
    impl TrackLocalWriter for Sent {
        async fn write_rtp(&self, p: &rtp::packet::Packet) -> Result<usize> {
            self.0.lock().unwrap().push(p.clone());
            Ok(p.payload.len())
        }
        async fn write(&self, _: &[u8]) -> Result<usize> {
            unreachable!()
        }
    }

    fn codec(mime: &str, payload_type: u8) -> RTCRtpCodecParameters {
        RTCRtpCodecParameters {
            capability: RTCRtpCodecCapability { mime_type: mime.to_owned(), ..Default::default() },
            payload_type,
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn a_change_of_format_goes_on_numbering_where_it_was() {
        let sent = Arc::new(Sent::default());
        let track = VideoTrack::new(Way::Av1);
        *track.out.lock().await = Some(Out {
            stream: Arc::clone(&sent) as _,
            ssrc: 7,
            codecs: vec![codec("video/VP8", 96), codec("video/H264", 103), codec("video/AV1", 45)],
            format: None,
            sequence: u16::MAX,
            first_timestamp: 1000,
            started: Instant::now() - std::time::Duration::from_secs(1),
        });
        // One AV1 frame OBU that says its size, then an H.264 slice too large
        // for one packet.
        track.send(Way::Av1, vec![0x32, 3, 1, 2, 3]).await.unwrap();
        let mut slice = vec![0, 0, 0, 1, 0x65];
        slice.resize(3000, 9);
        track.send(Way::H264Screen, slice).await.unwrap();

        let sent = sent.0.lock().unwrap();
        let of = |f: fn(&rtp::header::Header) -> u32| sent.iter().map(|p| f(&p.header)).collect::<Vec<_>>();
        assert_eq!(of(|h| h.payload_type.into()), [45, 103, 103, 103]);
        assert_eq!(of(|h| h.sequence_number.into()), [65535, 0, 1, 2]);
        assert_eq!(of(|h| h.marker.into()), [1, 0, 0, 1]);
        assert_eq!(of(|h| h.ssrc), [7; 4]);
        let times = of(|h| h.timestamp);
        assert!((91_000..100_000).contains(&times[0]), "a second in: {}", times[0]);
        assert!(times[1] >= times[0] && times[1] - times[0] < 9_000);
        assert!(times[1] == times[2] && times[2] == times[3], "one frame, one time");
    }

    #[tokio::test]
    async fn a_format_the_viewer_never_offered_is_an_error() {
        let track = VideoTrack::new(Way::H264Screen);
        assert!(track.send(Way::Av1, vec![0x32, 0]).await.is_ok(), "nobody there yet");
        *track.out.lock().await = Some(Out {
            stream: Arc::new(Sent::default()),
            ssrc: 7,
            codecs: vec![codec("video/H264", 103)],
            format: None,
            sequence: 0,
            first_timestamp: 0,
            started: Instant::now(),
        });
        assert!(track.send(Way::Av1, vec![0x32, 0]).await.is_err());
    }
}
