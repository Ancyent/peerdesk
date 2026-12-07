//! Plain-Rust PCM plumbing between a capture backend and the Opus encoder:
//! channel mapping, sample-rate conversion and framing. No platform code, so
//! all of it is unit-tested on every build.

use super::{CHANNELS, FRAME_LEN, SAMPLE_RATE};

/// -3 dB: how much of a centre or surround channel goes into each side when
/// a multichannel mix is folded down to stereo.
const FOLD: f32 = std::f32::consts::FRAC_1_SQRT_2;

/// Turns what a capture device delivers (any rate, any channel count,
/// interleaved floats) into what the encoder takes: interleaved stereo `i16`
/// at [`SAMPLE_RATE`].
///
/// Stateful across calls, so a stream delivered in arbitrary chunks converts
/// exactly as if it had arrived in one piece.
pub struct Converter {
    channels: usize,
    resampler: Option<Resampler>,
}

impl Converter {
    pub fn new(input_rate: u32, input_channels: u16) -> Self {
        Self {
            channels: usize::from(input_channels.max(1)),
            resampler: (input_rate != SAMPLE_RATE && input_rate > 0)
                .then(|| Resampler::new(input_rate, SAMPLE_RATE)),
        }
    }

    /// Converts one chunk of interleaved samples in `[-1.0, 1.0]`. A trailing
    /// partial frame (fewer samples than channels) is ignored.
    pub fn convert_f32(&mut self, input: &[f32]) -> Vec<i16> {
        let stereo: Vec<[f32; 2]> = input
            .chunks_exact(self.channels)
            .map(to_stereo)
            .collect();
        let stereo = match &mut self.resampler {
            Some(r) => r.process(&stereo),
            None => stereo,
        };
        let mut out = Vec::with_capacity(stereo.len() * CHANNELS);
        for [l, r] in stereo {
            out.push(to_i16(l));
            out.push(to_i16(r));
        }
        out
    }

    /// Same as [`Converter::convert_f32`] for 16-bit input.
    pub fn convert_i16(&mut self, input: &[i16]) -> Vec<i16> {
        let as_f32: Vec<f32> = input.iter().map(|&s| f32::from(s) / 32768.0).collect();
        self.convert_f32(&as_f32)
    }
}

/// One interleaved frame of any channel count, as a stereo pair.
///
/// Mono is copied to both sides. Stereo passes through. Anything wider uses
/// the WAVE channel order (FL, FR, FC, LFE, then side/back pairs): the centre
/// and each surround pair are folded into their side at -3 dB and the LFE is
/// dropped, so dialogue in a 5.1 mix is not lost.
fn to_stereo(frame: &[f32]) -> [f32; 2] {
    match frame.len() {
        0 => [0.0, 0.0],
        1 => [frame[0], frame[0]],
        2 => [frame[0], frame[1]],
        _ => {
            let centre = frame[2] * FOLD;
            let (mut l, mut r) = (frame[0] + centre, frame[1] + centre);
            // Index 3 is the LFE; pairs from 4 on are left/right surrounds.
            for pair in frame.get(4..).unwrap_or(&[]).chunks(2) {
                l += pair[0] * FOLD;
                if let Some(right) = pair.get(1) {
                    r += right * FOLD;
                }
            }
            [l, r]
        }
    }
}

fn to_i16(s: f32) -> i16 {
    (s.clamp(-1.0, 1.0) * f32::from(i16::MAX)).round() as i16
}

/// Streaming linear-interpolation resampler for stereo frames.
///
/// Linear interpolation is not hi-fi, but it is cheap, has no latency, and
/// the usual inputs (44.1 kHz or 96 kHz device mixes) come out well within
/// what a remote-desktop audio stream at 64 kbit/s can carry.
pub struct Resampler {
    /// Input frames per output frame.
    step: f64,
    /// Position of the next output frame, in input frames, counted from the
    /// first frame the next call interpolates over: the carried-over frame
    /// when there is one, else the chunk's own first frame.
    pos: f64,
    /// The last frame of the previous chunk, which the next chunk's first
    /// output frames interpolate from.
    prev: Option<[f32; 2]>,
}

impl Resampler {
    pub fn new(from: u32, to: u32) -> Self {
        Self {
            step: f64::from(from) / f64::from(to.max(1)),
            pos: 0.0,
            prev: None,
        }
    }

    pub fn process(&mut self, input: &[[f32; 2]]) -> Vec<[f32; 2]> {
        // The frames interpolated over: the carried-over one, then this chunk.
        let prev = self.prev;
        let carried = usize::from(prev.is_some());
        let at = |i: usize| -> [f32; 2] {
            if i < carried {
                prev.unwrap_or_default()
            } else {
                input[i - carried]
            }
        };
        let len = carried + input.len();
        let mut out = Vec::with_capacity((input.len() as f64 / self.step) as usize + 2);
        let mut pos = self.pos;
        // Interpolating needs the frame after `pos`; an output that lands
        // exactly on the last frame is produced next call, from the carry.
        while pos + 1.0 < len as f64 {
            let i = pos.floor() as usize;
            let frac = (pos - i as f64) as f32;
            let (a, b) = (at(i), at(i + 1));
            out.push([a[0] + (b[0] - a[0]) * frac, a[1] + (b[1] - a[1]) * frac]);
            pos += self.step;
        }
        if len > 0 {
            // The last frame becomes the next call's carried frame, its index
            // 0, so shift the position by everything before it.
            self.pos = pos - (len - 1) as f64;
            self.prev = Some(at(len - 1));
        }
        out
    }
}

/// Collects interleaved stereo samples into whole Opus frames.
#[derive(Default)]
pub struct FrameBuffer {
    pending: Vec<i16>,
}

impl FrameBuffer {
    pub fn push(&mut self, samples: &[i16]) {
        self.pending.extend_from_slice(samples);
    }

    /// The next whole frame ([`FRAME_LEN`] samples), if one is buffered.
    pub fn pop(&mut self) -> Option<Vec<i16>> {
        if self.pending.len() < FRAME_LEN {
            return None;
        }
        let rest = self.pending.split_off(FRAME_LEN);
        Some(std::mem::replace(&mut self.pending, rest))
    }

    /// Drops a partial frame, e.g. when capture goes quiet: stale audio must
    /// not be glued in front of whatever plays next.
    pub fn clear(&mut self) {
        self.pending.clear();
    }

    pub fn len(&self) -> usize {
        self.pending.len()
    }

    pub fn is_empty(&self) -> bool {
        self.pending.is_empty()
    }
}

/// Little-endian `s16` bytes (what `parec` and `pw-record` write) to samples.
/// An odd trailing byte is carried to the next call.
#[derive(Default)]
pub struct S16leDecoder {
    carry: Option<u8>,
}

impl S16leDecoder {
    pub fn decode(&mut self, bytes: &[u8]) -> Vec<i16> {
        let mut out = Vec::with_capacity(bytes.len() / 2 + 1);
        let mut rest = bytes;
        if let Some(lo) = self.carry.take() {
            match rest.split_first() {
                Some((&hi, tail)) => {
                    out.push(i16::from_le_bytes([lo, hi]));
                    rest = tail;
                }
                None => {
                    self.carry = Some(lo);
                    return out;
                }
            }
        }
        let mut pairs = rest.chunks_exact(2);
        for p in &mut pairs {
            out.push(i16::from_le_bytes([p[0], p[1]]));
        }
        self.carry = pairs.remainder().first().copied();
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stereo_at_48k_passes_through_unchanged() {
        let mut c = Converter::new(48_000, 2);
        let out = c.convert_f32(&[0.5, -0.5, 0.0, 1.0]);
        assert_eq!(out, vec![16384, -16384, 0, 32767]);
    }

    #[test]
    fn i16_input_round_trips_at_48k_stereo() {
        let mut c = Converter::new(48_000, 2);
        let samples = [0i16, 1000, -1000, 32767, -32768, 12345];
        let out = c.convert_i16(&samples);
        for (a, b) in samples.iter().zip(out.iter()) {
            assert!((i32::from(*a) - i32::from(*b)).abs() <= 1, "{a} came back as {b}");
        }
    }

    #[test]
    fn mono_is_copied_to_both_sides() {
        let mut c = Converter::new(48_000, 1);
        assert_eq!(c.convert_f32(&[0.5, -0.25]), vec![16384, 16384, -8192, -8192]);
    }

    #[test]
    fn a_surround_mix_keeps_its_centre_and_drops_the_lfe() {
        // 5.1: FL FR FC LFE BL BR. Only the centre carries sound: it must
        // reach both sides (dialogue), and the LFE must reach neither.
        let mut c = Converter::new(48_000, 6);
        let centre_only = c.convert_f32(&[0.0, 0.0, 0.5, 0.0, 0.0, 0.0]);
        assert_eq!(centre_only[0], centre_only[1]);
        assert!(centre_only[0] > 10_000, "centre lost: {centre_only:?}");
        let lfe_only = c.convert_f32(&[0.0, 0.0, 0.0, 0.9, 0.0, 0.0]);
        assert_eq!(lfe_only, vec![0, 0]);
        // A back-left sound stays on the left.
        let back_left = c.convert_f32(&[0.0, 0.0, 0.0, 0.0, 0.5, 0.0]);
        assert!(back_left[0] > 0 && back_left[1] == 0, "{back_left:?}");
    }

    #[test]
    fn loud_mixes_clip_instead_of_wrapping() {
        let mut c = Converter::new(48_000, 6);
        let out = c.convert_f32(&[1.0, -1.0, 1.0, 0.0, 1.0, -1.0]);
        assert_eq!(out[0], i16::MAX);
        assert!(out[1] < 0, "a negative peak wrapped to positive: {out:?}");
    }

    #[test]
    fn a_partial_trailing_frame_is_ignored() {
        let mut c = Converter::new(48_000, 2);
        assert_eq!(c.convert_f32(&[0.5, 0.5, 0.5]).len(), 2);
    }

    /// Feeds `seconds` of a `rate` stream through a converter in chunks of
    /// `chunk` frames; returns the stereo output.
    fn resample(rate: u32, chunk: usize, seconds: f64) -> Vec<i16> {
        let frames = (f64::from(rate) * seconds) as usize;
        let tone: Vec<f32> = (0..frames)
            .flat_map(|i| {
                let s = (2.0 * std::f64::consts::PI * 440.0 * i as f64 / f64::from(rate)).sin() as f32 * 0.5;
                [s, s]
            })
            .collect();
        let mut c = Converter::new(rate, 2);
        tone.chunks(chunk * 2).flat_map(|ch| c.convert_f32(ch)).collect()
    }

    #[test]
    fn resampling_keeps_the_duration() {
        for rate in [44_100, 96_000, 16_000] {
            let out = resample(rate, 441, 1.0);
            let frames = out.len() / 2;
            assert!(
                (frames as i64 - 48_000).abs() <= 2,
                "{rate} Hz: one second became {frames} frames"
            );
        }
    }

    #[test]
    fn resampling_in_chunks_matches_resampling_at_once() {
        // The state carried between chunks must make chunk boundaries
        // invisible: same samples, however the device slices the stream.
        let whole = resample(44_100, 44_100, 0.5);
        let sliced = resample(44_100, 37, 0.5);
        assert_eq!(whole.len(), sliced.len());
        let worst = whole
            .iter()
            .zip(sliced.iter())
            .map(|(a, b)| (i32::from(*a) - i32::from(*b)).abs())
            .max()
            .unwrap();
        assert!(worst <= 1, "chunking changed the signal by up to {worst}");
    }

    #[test]
    fn resampling_does_not_distort_a_tone() {
        // A 440 Hz tone at 44.1 kHz, resampled to 48 kHz, is still a 440 Hz
        // tone of the same level: compare against the ideal 48 kHz samples.
        let out = resample(44_100, 512, 0.25);
        let worst = out
            .chunks_exact(2)
            .enumerate()
            .skip(1)
            .map(|(i, f)| {
                let ideal = (2.0 * std::f64::consts::PI * 440.0 * i as f64 / 48_000.0).sin() * 0.5 * 32767.0;
                (f64::from(f[0]) - ideal).abs()
            })
            .fold(0.0, f64::max);
        assert!(worst < 300.0, "resampled tone off by up to {worst}");
    }

    #[test]
    fn frames_are_cut_at_exactly_frame_len() {
        let mut b = FrameBuffer::default();
        b.push(&vec![1; FRAME_LEN - 1]);
        assert!(b.pop().is_none());
        b.push(&[2, 3]);
        let f = b.pop().unwrap();
        assert_eq!(f.len(), FRAME_LEN);
        assert_eq!(f[FRAME_LEN - 1], 2);
        assert_eq!(b.len(), 1);
        b.clear();
        assert!(b.is_empty());
    }

    #[test]
    fn s16le_bytes_decode_across_odd_chunk_boundaries() {
        let samples = [1i16, -2, 300, -32768, 32767];
        let bytes: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
        let mut d = S16leDecoder::default();
        let mut out = d.decode(&bytes[..3]);
        out.extend(d.decode(&bytes[3..4]));
        out.extend(d.decode(&[]));
        out.extend(d.decode(&bytes[4..]));
        assert_eq!(out, samples);
    }
}
