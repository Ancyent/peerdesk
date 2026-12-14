#[cfg(feature = "gui-capture")]
use anyhow::Result;
#[cfg(feature = "gui-capture")]
use openh264::{
    encoder::{Encoder, EncoderConfig, UsageType},
    formats::YUVSource,
    OpenH264API,
};

#[cfg(feature = "av1")]
pub mod av1;
pub mod choice;
pub mod i420;
use choice::Way;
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
}

#[cfg(feature = "gui-capture")]
impl H264Encoder {
    /// `screen`: tuned for text and windows. Better by far on those, and about
    /// three times slower.
    pub fn new(width: u32, height: u32, fps: u32, bitrate_bps: u32, screen: bool) -> Result<Self> {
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
            .usage_type(if screen { UsageType::ScreenContentRealTime } else { UsageType::CameraVideoRealTime })
            .debug(false);
        let encoder = Encoder::with_api_config(api, config)?;
        Ok(Self { encoder, yuv: I420::new(width as usize, height as usize), width, height })
    }

    /// Encodes one frame; empty when the encoder dropped it to keep the rate.
    pub fn encode_rgba(&mut self, rgba: &[u8], keyframe: bool) -> Result<Vec<u8>> {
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
        if keyframe {
            self.encoder.force_intra_frame();
        }
        self.yuv.fill_from_rgba(rgba);
        let bitstream = self.encoder.encode(&self.yuv)?;
        Ok(bitstream.to_vec())
    }
}

/// Seconds between complete pictures nobody asked for. The viewer asks when it
/// has none to build on; this only covers a request that never arrives. Each
/// one costs as much as many ordinary frames, and the picture blurs for it.
#[cfg(feature = "gui-capture")]
const KEYFRAME_EVERY_S: u32 = 10;

/// A session's encoder, whichever way it works.
#[cfg(feature = "gui-capture")]
pub struct VideoEncoder {
    inner: Inner,
    frame_count: u32,
    keyframe_every: u32,
}

#[cfg(feature = "gui-capture")]
enum Inner {
    H264(Box<H264Encoder>),
    #[cfg(feature = "av1")]
    Av1(av1::Av1Encoder),
}

#[cfg(feature = "gui-capture")]
impl VideoEncoder {
    pub fn new(way: Way, width: u32, height: u32, fps: u32, bitrate_bps: u32) -> Result<Self> {
        let inner = match way {
            #[cfg(feature = "av1")]
            Way::Av1 => Inner::Av1(av1::Av1Encoder::new(width, height, fps, bitrate_bps)?),
            #[cfg(not(feature = "av1"))]
            Way::Av1 => anyhow::bail!("this build has no AV1"),
            Way::H264Screen | Way::H264Fast => {
                Inner::H264(Box::new(H264Encoder::new(width, height, fps, bitrate_bps, way == Way::H264Screen)?))
            }
        };
        Ok(Self { inner, frame_count: 0, keyframe_every: fps.max(1) * KEYFRAME_EVERY_S })
    }

    /// Make the next frame a complete picture.
    pub fn request_keyframe(&mut self) {
        self.frame_count = 0;
    }

    pub fn encode_rgba(&mut self, rgba: &[u8]) -> Result<Vec<u8>> {
        let keyframe = self.frame_count.is_multiple_of(self.keyframe_every);
        self.frame_count += 1;
        match &mut self.inner {
            Inner::H264(e) => e.encode_rgba(rgba, keyframe),
            #[cfg(feature = "av1")]
            Inner::Av1(e) => e.encode_rgba(rgba, keyframe),
        }
    }
}

/// Headless build: no encoders. The type exists so the GUI-only video path in
/// `webrtc_peer` compiles, but any attempt to actually encode errors out — it is
/// never reached because the headless agent adds no video track.
#[cfg(not(feature = "gui-capture"))]
pub struct VideoEncoder;

#[cfg(not(feature = "gui-capture"))]
impl VideoEncoder {
    pub fn new(_way: Way, _width: u32, _height: u32, _fps: u32, _bitrate_bps: u32) -> anyhow::Result<Self> {
        anyhow::bail!("no video encoder in a headless build")
    }

    pub fn request_keyframe(&mut self) {}

    pub fn encode_rgba(&mut self, _rgba: &[u8]) -> anyhow::Result<Vec<u8>> {
        anyhow::bail!("no video encoder in a headless build")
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
        let mut encoder = VideoEncoder::new(Way::H264Fast, width, height, 30, 800_000).expect("encoder init");
        let nals = encoder.encode_rgba(&rgba).expect("encode");
        assert!(!nals.is_empty(), "expected H.264 NAL units");
    }

    #[test]
    fn a_requested_keyframe_is_the_next_frame() {
        // NAL type 5 (IDR) after an Annex B start code.
        let is_key = |nals: &[u8]| nals.windows(4).any(|w| w[..3] == [0, 0, 1] && w[3] & 0x1f == 5);
        let rgba = vec![90u8; 320 * 240 * 4];
        let mut encoder = VideoEncoder::new(Way::H264Screen, 320, 240, 30, 800_000).expect("encoder init");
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
        let mut enc = VideoEncoder::new(Way::H264Fast, w as u32, h as u32, 30, 2_000_000).unwrap();
        let t = std::time::Instant::now();
        for _ in 0..10 {
            std::hint::black_box(enc.encode_rgba(&rgba).unwrap());
        }
        let total = t.elapsed().as_secs_f64() * 1000.0 / 10.0;
        eprintln!("1080p: openh264 conversion {old:.1} ms, ours {new:.1} ms, convert+encode {total:.1} ms");
    }

    #[test]
    fn rejects_odd_dimensions() {
        let err = VideoEncoder::new(Way::H264Screen, 321, 240, 30, 800_000);
        assert!(err.is_err(), "expected error for odd width");
    }

    #[test]
    fn rejects_wrong_buffer_size() {
        let mut encoder = VideoEncoder::new(Way::H264Screen, 320, 240, 30, 800_000).unwrap();
        let wrong_buf = vec![0u8; 100]; // way too small
        let err = encoder.encode_rgba(&wrong_buf);
        assert!(err.is_err(), "expected error for wrong buffer size");
    }

    /// The OBU types in a temporal unit: 1 is a sequence header, which only a
    /// complete picture starts with.
    #[cfg(feature = "av1")]
    fn obu_types(mut unit: &[u8]) -> Vec<u8> {
        let mut types = Vec::new();
        while let Some((&header, rest)) = unit.split_first() {
            assert!(header & 2 != 0, "every OBU says its size");
            let rest = if header & 4 != 0 { &rest[1..] } else { rest };
            let (mut size, mut n) = (0usize, 0);
            loop {
                size |= ((rest[n] & 0x7f) as usize) << (7 * n);
                n += 1;
                if rest[n - 1] & 0x80 == 0 {
                    break;
                }
            }
            types.push((header >> 3) & 15);
            unit = &rest[n + size..];
        }
        types
    }

    #[cfg(feature = "av1")]
    #[test]
    fn av1_makes_whole_pictures_only_when_asked() {
        let mut rgba = vec![90u8; 320 * 240 * 4];
        let mut encoder = VideoEncoder::new(Way::Av1, 320, 240, 30, 800_000).expect("encoder init");
        assert!(obu_types(&encoder.encode_rgba(&rgba).unwrap()).contains(&1));
        rgba[..4000].fill(20);
        let next = obu_types(&encoder.encode_rgba(&rgba).unwrap());
        assert!(!next.is_empty() && !next.contains(&1), "{next:?}");
        encoder.request_keyframe();
        assert!(obu_types(&encoder.encode_rgba(&rgba).unwrap()).contains(&1));
        assert!(encoder.encode_rgba(&[0; 100]).is_err());
        assert!(VideoEncoder::new(Way::Av1, 321, 240, 30, 800_000).is_err());
    }
}
