//! The Opus encoder behind the session audio track.
//!
//! `unsafe-libopus` is libopus 1.3.1 transpiled to Rust: the same codec as
//! the C library, with no C toolchain, cmake or system libopus needed on any
//! target the agent is built for. Its API is the C one, hence the `unsafe`.

use super::{Encoder, CHANNELS, FRAME_LEN, FRAME_SAMPLES, SAMPLE_RATE};
use unsafe_libopus as unsafe_opus;

/// Stereo at 64 kbit/s: comfortably transparent for system sounds, speech and
/// casual music, and small next to the video stream.
pub const BITRATE: i32 = 64_000;

/// Encoder effort, 0-10. The transpiled codec has no SIMD, so the default 10
/// is noticeably heavier than in C; 5 costs a fraction of it and is still
/// clean at this bitrate.
const COMPLEXITY: i32 = 5;

/// The largest packet libopus recommends providing room for.
const MAX_PACKET: usize = 4000;

pub struct OpusEncoder {
    st: *mut unsafe_opus::OpusEncoder,
    buf: Vec<u8>,
}

impl OpusEncoder {
    pub fn new() -> Result<Self, String> {
        let mut err = 0i32;
        // SAFETY: plain C-style constructor; `err` outlives the call.
        let st = unsafe {
            unsafe_opus::opus_encoder_create(
                SAMPLE_RATE as i32,
                CHANNELS as i32,
                unsafe_opus::OPUS_APPLICATION_AUDIO,
                &mut err,
            )
        };
        if st.is_null() || err != unsafe_opus::OPUS_OK {
            if !st.is_null() {
                // SAFETY: `st` came from opus_encoder_create and is not used again.
                unsafe { unsafe_opus::opus_encoder_destroy(st) };
            }
            return Err(format!("opus encoder init failed ({err})"));
        }
        let enc = Self { st, buf: vec![0; MAX_PACKET] };
        // SAFETY: `st` is a live encoder; each request takes one i32.
        unsafe {
            unsafe_opus::opus_encoder_ctl!(enc.st, unsafe_opus::OPUS_SET_BITRATE_REQUEST, BITRATE);
            unsafe_opus::opus_encoder_ctl!(enc.st, unsafe_opus::OPUS_SET_COMPLEXITY_REQUEST, COMPLEXITY);
            // Browsers ask for in-band FEC (`useinbandfec=1`); it only costs
            // anything when the speech (SILK) layer is in use.
            unsafe_opus::opus_encoder_ctl!(enc.st, unsafe_opus::OPUS_SET_INBAND_FEC_REQUEST, 1);
            unsafe_opus::opus_encoder_ctl!(enc.st, unsafe_opus::OPUS_SET_PACKET_LOSS_PERC_REQUEST, 5);
        }
        Ok(enc)
    }
}

impl Encoder for OpusEncoder {
    fn encode(&mut self, frame: &[i16]) -> Result<Vec<u8>, String> {
        if frame.len() != FRAME_LEN {
            return Err(format!("expected {FRAME_LEN} samples, got {}", frame.len()));
        }
        // SAFETY: `frame` holds exactly FRAME_SAMPLES interleaved stereo
        // frames, and `buf` has the room passed as its length.
        let n = unsafe {
            unsafe_opus::opus_encode(
                self.st,
                frame.as_ptr(),
                FRAME_SAMPLES as i32,
                self.buf.as_mut_ptr(),
                self.buf.len() as i32,
            )
        };
        if n < 0 {
            return Err(format!("opus encode failed ({n})"));
        }
        Ok(self.buf[..n as usize].to_vec())
    }
}

impl Drop for OpusEncoder {
    fn drop(&mut self) {
        // SAFETY: `st` came from opus_encoder_create and is destroyed once.
        unsafe { unsafe_opus::opus_encoder_destroy(self.st) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// libopus' own decoder, standing in for the browser's.
    struct Decoder(*mut unsafe_opus::OpusDecoder);

    impl Decoder {
        fn new() -> Self {
            let mut err = 0i32;
            let dec = unsafe { unsafe_opus::opus_decoder_create(SAMPLE_RATE as i32, CHANNELS as i32, &mut err) };
            assert!(!dec.is_null() && err == unsafe_opus::OPUS_OK);
            Self(dec)
        }

        fn decode(&mut self, packet: &[u8]) -> Vec<i16> {
            let mut pcm = vec![0i16; FRAME_LEN];
            let n = unsafe {
                unsafe_opus::opus_decode(
                    self.0,
                    packet.as_ptr(),
                    packet.len() as i32,
                    pcm.as_mut_ptr(),
                    FRAME_SAMPLES as i32,
                    0,
                )
            };
            assert_eq!(n, FRAME_SAMPLES as i32, "decoder rejected the packet");
            pcm
        }
    }

    impl Drop for Decoder {
        fn drop(&mut self) {
            unsafe { unsafe_opus::opus_decoder_destroy(self.0) };
        }
    }

    fn tone_frame(start: usize) -> Vec<i16> {
        (start..start + FRAME_SAMPLES)
            .flat_map(|i| {
                let s = ((2.0 * std::f64::consts::PI * 440.0 * i as f64 / 48_000.0).sin() * 12_000.0) as i16;
                [s, s]
            })
            .collect()
    }

    #[test]
    fn encodes_a_frame_into_a_packet_a_decoder_accepts() {
        let mut enc = OpusEncoder::new().unwrap();
        let mut dec = Decoder::new();
        let mut last = Vec::new();
        // A few frames, so the decoder output is past the codec's start-up.
        for k in 0..10 {
            let packet = enc.encode(&tone_frame(k * FRAME_SAMPLES)).unwrap();
            assert!(!packet.is_empty() && packet.len() < MAX_PACKET);
            last = dec.decode(&packet);
        }
        let peak = last.iter().map(|s| i32::from(*s).abs()).max().unwrap();
        assert!(peak > 4_000, "a 440 Hz tone decoded to near silence (peak {peak})");
    }

    #[test]
    fn silence_is_cheap() {
        let mut enc = OpusEncoder::new().unwrap();
        let mut size = 0;
        for _ in 0..10 {
            size = enc.encode(&vec![0; FRAME_LEN]).unwrap().len();
        }
        assert!(size < 20, "a silent frame took {size} bytes");
    }

    #[test]
    fn a_wrong_sized_frame_is_refused_not_read_past() {
        let mut enc = OpusEncoder::new().unwrap();
        assert!(enc.encode(&[0; 10]).is_err());
    }
}
