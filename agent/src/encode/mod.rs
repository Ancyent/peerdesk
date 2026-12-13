#[cfg(feature = "gui-capture")]
use anyhow::Result;
#[cfg(feature = "gui-capture")]
use openh264::{
    encoder::{Encoder, EncoderConfig},
    formats::YUVSource,
    OpenH264API,
};

pub mod i420;
#[cfg(feature = "gui-capture")]
use i420::I420;

#[cfg(feature = "gui-capture")]
impl YUVSource for I420 {
    fn dimensions(&self) -> (usize, usize) {
        I420::dimensions(self)
    }
    fn strides(&self) -> (usize, usize, usize) {
        let (w, _) = I420::dimensions(self);
        (w, w / 2, w / 2)
    }
    fn y(&self) -> &[u8] {
        I420::y(self)
    }
    fn u(&self) -> &[u8] {
        I420::u(self)
    }
    fn v(&self) -> &[u8] {
        I420::v(self)
    }
}

#[cfg(feature = "gui-capture")]
pub struct H264Encoder {
    encoder: Encoder,
    /// Reused for every frame: a 1080p I420 buffer is 3 MB.
    yuv: I420,
    width: u32,
    height: u32,
    frame_count: u32,
}

#[cfg(feature = "gui-capture")]
impl H264Encoder {
    pub fn new(width: u32, height: u32, fps: u32, bitrate_bps: u32) -> Result<Self> {
        anyhow::ensure!(
            width.is_multiple_of(2) && height.is_multiple_of(2),
            "H.264 requires even dimensions, got {}x{}",
            width,
            height
        );
        let api = OpenH264API::from_source();
        let config = EncoderConfig::new()
            .max_frame_rate(fps as f32)
            .set_bitrate_bps(bitrate_bps)
            .enable_skip_frame(true)
            .debug(false);
        let encoder = Encoder::with_api_config(api, config)?;
        Ok(Self { encoder, yuv: I420::new(width as usize, height as usize), width, height, frame_count: 0 })
    }

    /// Make the next frame a complete picture.
    pub fn request_keyframe(&mut self) {
        self.frame_count = 0;
    }

    pub fn encode_rgba(&mut self, rgba: &[u8]) -> Result<Vec<u8>> {
        let expected = (self.width as usize)
            .checked_mul(self.height as usize)
            .and_then(|n| n.checked_mul(4))
            .ok_or_else(|| anyhow::anyhow!("frame dimensions overflow"))?;
        anyhow::ensure!(
            rgba.len() == expected,
            "rgba buffer length {} != expected {}",
            rgba.len(),
            expected
        );
        // Force IDR keyframe every 60 frames so browsers can start decoding quickly
        if self.frame_count.is_multiple_of(60) {
            self.encoder.force_intra_frame();
        }
        self.frame_count += 1;
        self.yuv.fill_from_rgba(rgba);
        let bitstream = self.encoder.encode(&self.yuv)?;
        Ok(bitstream.to_vec())
    }
}

/// Headless build: no openh264. The type exists so the GUI-only video path in
/// `webrtc_peer` compiles, but any attempt to actually encode errors out — it is
/// never reached because the headless agent adds no video track.
#[cfg(not(feature = "gui-capture"))]
pub struct H264Encoder;

#[cfg(not(feature = "gui-capture"))]
impl H264Encoder {
    pub fn new(_width: u32, _height: u32, _fps: u32, _bitrate_bps: u32) -> anyhow::Result<Self> {
        anyhow::bail!("H.264 encoder unavailable in headless build")
    }

    pub fn request_keyframe(&mut self) {}

    pub fn encode_rgba(&mut self, _rgba: &[u8]) -> anyhow::Result<Vec<u8>> {
        anyhow::bail!("H.264 encoder unavailable in headless build")
    }
}

#[cfg(all(test, feature = "gui-capture"))]
mod tests {
    use super::*;

    #[test]
    fn encodes_frame_to_h264_bytes() {
        let width = 320u32;
        let height = 240u32;
        let rgba = vec![0u8; (width * height * 4) as usize];
        let mut encoder = H264Encoder::new(width, height, 30, 800_000).expect("encoder init");
        let nals = encoder.encode_rgba(&rgba).expect("encode");
        assert!(!nals.is_empty(), "expected H.264 NAL units");
    }

    #[test]
    fn a_requested_keyframe_is_the_next_frame() {
        // NAL type 5 (IDR) after an Annex B start code.
        let is_key = |nals: &[u8]| nals.windows(4).any(|w| w[..3] == [0, 0, 1] && w[3] & 0x1f == 5);
        let rgba = vec![90u8; 320 * 240 * 4];
        let mut encoder = H264Encoder::new(320, 240, 30, 800_000).expect("encoder init");
        assert!(is_key(&encoder.encode_rgba(&rgba).unwrap()));
        assert!(!is_key(&encoder.encode_rgba(&rgba).unwrap()));
        encoder.request_keyframe();
        assert!(is_key(&encoder.encode_rgba(&rgba).unwrap()));
        assert!(!is_key(&encoder.encode_rgba(&rgba).unwrap()));
    }

    /// The new conversion matches openh264's own one, sample for sample
    /// within rounding, on a frame with every kind of colour change.
    #[test]
    fn i420_matches_openh264_conversion() {
        use openh264::formats::{RgbaSliceU8, YUVBuffer};
        let (w, h) = (64usize, 32usize);
        let rgba: Vec<u8> = (0..w * h * 4).map(|i| (i * 37 % 256) as u8).collect();
        let theirs = YUVBuffer::from_rgb_source(RgbaSliceU8::new(&rgba, (w, h)));
        let mut ours = I420::new(w, h);
        ours.fill_from_rgba(&rgba);
        for (name, a, b) in [("y", ours.y(), theirs.y()), ("u", ours.u(), theirs.u()), ("v", ours.v(), theirs.v())] {
            let worst = a.iter().zip(b).map(|(x, y)| x.abs_diff(*y)).max().unwrap();
            assert!(worst <= 2, "{name} plane differs by up to {worst}");
        }
    }

    /// Not a gate, numbers to read: `cargo test --release -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn time_conversion_old_vs_new_1080p() {
        use openh264::formats::{RgbaSliceU8, YUVBuffer};
        let (w, h) = (1920usize, 1080usize);
        let rgba: Vec<u8> = (0..w * h * 4).map(|i| (i * 7 % 251) as u8).collect();
        let t = std::time::Instant::now();
        for _ in 0..5 {
            let _ = std::hint::black_box(YUVBuffer::from_rgb_source(RgbaSliceU8::new(&rgba, (w, h))));
        }
        let old = t.elapsed().as_secs_f64() * 1000.0 / 5.0;
        let mut ours = I420::new(w, h);
        let t = std::time::Instant::now();
        for _ in 0..5 {
            ours.fill_from_rgba(&rgba);
            std::hint::black_box(ours.y());
        }
        let new = t.elapsed().as_secs_f64() * 1000.0 / 5.0;
        let mut enc = H264Encoder::new(w as u32, h as u32, 30, 2_000_000).unwrap();
        let t = std::time::Instant::now();
        for _ in 0..10 {
            std::hint::black_box(enc.encode_rgba(&rgba).unwrap());
        }
        let total = t.elapsed().as_secs_f64() * 1000.0 / 10.0;
        eprintln!("1080p: openh264 conversion {old:.1} ms, ours {new:.1} ms, convert+encode {total:.1} ms");
    }

    #[test]
    fn rejects_odd_dimensions() {
        let err = H264Encoder::new(321, 240, 30, 800_000);
        assert!(err.is_err(), "expected error for odd width");
    }

    #[test]
    fn rejects_wrong_buffer_size() {
        let mut encoder = H264Encoder::new(320, 240, 30, 800_000).unwrap();
        let wrong_buf = vec![0u8; 100]; // way too small
        let err = encoder.encode_rgba(&wrong_buf);
        assert!(err.is_err(), "expected error for wrong buffer size");
    }
}
