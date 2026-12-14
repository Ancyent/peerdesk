//! AV1 through libaom, set up the way browsers do for a shared screen. On text
//! and windows it gives a nearly perfect picture at a fraction of what H.264
//! needs; on a moving picture it costs more processor time (see `choice`).

use super::i420::I420;
use anyhow::{bail, Result};
use libaom_sys::*;

/// libaom's real-time speed: 5 is the slowest, 12 the fastest.
const SPEED: i32 = 10;
/// Constant quantizer range, as WebRTC uses it.
const MIN_QUANTIZER: u32 = 2;
const MAX_QUANTIZER: u32 = 56;
/// What a whole picture may take, in percent of an average frame.
const MAX_INTRA_PCT: i32 = 300;

pub struct Av1Encoder {
    /// Boxed: libaom keeps pointers into it.
    ctx: Box<aom_codec_ctx_t>,
    /// Reused for every frame: a 1080p I420 buffer is 3 MB.
    yuv: I420,
    width: u32,
    height: u32,
    frame: i64,
}

// SAFETY: libaom has no thread affinity; a context may be used from any
// thread, one at a time, and `&mut self` guards every use.
unsafe impl Send for Av1Encoder {}

fn check(what: &str, code: aom_codec_err_t) -> Result<()> {
    if code != AOM_CODEC_OK {
        bail!("AV1: {what} failed with code {code}");
    }
    Ok(())
}

/// Encoder threads for this machine: the rest of it is for the person at it.
fn threads() -> u32 {
    let cores = std::thread::available_parallelism().map_or(1, |n| n.get());
    (cores / 4).clamp(1, 4) as u32
}

impl Av1Encoder {
    pub fn new(width: u32, height: u32, fps: u32, bitrate_bps: u32) -> Result<Self> {
        anyhow::ensure!(
            width >= 16 && height >= 16 && width.is_multiple_of(2) && height.is_multiple_of(2),
            "AV1 needs even dimensions of at least 16, got {width}x{height}"
        );
        let threads = threads();
        // SAFETY: every pointer handed over lives through the call, and the
        // configuration is filled in by libaom before any field is read.
        unsafe {
            let iface = aom_codec_av1_cx();
            let mut cfg = std::mem::MaybeUninit::<aom_codec_enc_cfg_t>::zeroed();
            check("the default configuration", aom_codec_enc_config_default(iface, cfg.as_mut_ptr(), AOM_USAGE_REALTIME as _))?;
            let mut cfg = cfg.assume_init();
            cfg.g_w = width;
            cfg.g_h = height;
            cfg.g_threads = threads;
            cfg.g_timebase.num = 1;
            cfg.g_timebase.den = fps.max(1) as _;
            cfg.g_lag_in_frames = 0;
            cfg.g_error_resilient = 0;
            cfg.g_pass = AOM_RC_ONE_PASS;
            // Whole pictures only when asked for.
            cfg.kf_mode = AOM_KF_DISABLED;
            cfg.rc_end_usage = AOM_CBR;
            cfg.rc_target_bitrate = (bitrate_bps / 1000).max(1);
            cfg.rc_min_quantizer = MIN_QUANTIZER;
            cfg.rc_max_quantizer = MAX_QUANTIZER;
            cfg.rc_undershoot_pct = 50;
            cfg.rc_overshoot_pct = 50;
            cfg.rc_buf_initial_sz = 600;
            cfg.rc_buf_optimal_sz = 600;
            cfg.rc_buf_sz = 1000;

            let mut ctx: Box<aom_codec_ctx_t> = Box::new(std::mem::zeroed());
            check("starting the encoder", aom_codec_enc_init_ver(&mut *ctx, iface, &cfg, 0, AOM_ENCODER_ABI_VERSION as _))?;
            // From here on dropping it frees the encoder.
            let mut this = Self { ctx, yuv: I420::new(width as usize, height as usize), width, height, frame: 0 };
            let tile_columns = if threads >= 4 && width >= 1024 { 2 } else { i32::from(threads >= 2 && width >= 512) };
            for (control, value) in [
                (AOME_SET_CPUUSED, SPEED),
                (AOME_SET_MAX_INTRA_BITRATE_PCT, MAX_INTRA_PCT),
                (AV1E_SET_TUNE_CONTENT, AOM_CONTENT_SCREEN as i32),
                (AV1E_SET_ENABLE_PALETTE, 1),
                (AV1E_SET_AQ_MODE, 3),
                (AV1E_SET_ROW_MT, 1),
                (AV1E_SET_TILE_COLUMNS, tile_columns),
                (AV1E_SET_ENABLE_CDEF, 1),
                // Tools that cost time and give a screen nothing.
                (AV1E_SET_ENABLE_TPL_MODEL, 0),
                (AV1E_SET_DELTAQ_MODE, 0),
                (AV1E_SET_ENABLE_ORDER_HINT, 0),
                (AV1E_SET_ENABLE_OBMC, 0),
                (AV1E_SET_ENABLE_WARPED_MOTION, 0),
                (AV1E_SET_ENABLE_GLOBAL_MOTION, 0),
                (AV1E_SET_ENABLE_REF_FRAME_MVS, 0),
                // What `I420` converts to; unsaid, a browser guesses by size.
                (AV1E_SET_MATRIX_COEFFICIENTS, AOM_CICP_MC_BT_601 as i32),
                (AV1E_SET_COLOR_RANGE, AOM_CR_STUDIO_RANGE as i32),
            ] {
                check(&format!("setting {control}"), aom_codec_control(&mut *this.ctx, control as _, value))?;
            }
            this.frame = 0;
            Ok(this)
        }
    }

    /// Encodes one frame; empty when the encoder dropped it to keep the rate.
    pub fn encode_rgba(&mut self, rgba: &[u8], keyframe: bool) -> Result<Vec<u8>> {
        let expected = self.width as usize * self.height as usize * 4;
        anyhow::ensure!(rgba.len() == expected, "rgba buffer length {} != expected {expected}", rgba.len());
        self.yuv.fill_from_rgba(rgba);
        let (w, _) = self.yuv.dimensions();
        let mut out = Vec::new();
        // SAFETY: the image only borrows the planes of `self.yuv`, which
        // outlive the call; libaom copies what it keeps and does not write to
        // its input. The packets are read before the next call on the context.
        unsafe {
            let mut img = std::mem::MaybeUninit::<aom_image_t>::zeroed();
            let wrapped = aom_img_wrap(img.as_mut_ptr(), AOM_IMG_FMT_I420, self.width, self.height, 1, self.yuv.y().as_ptr().cast_mut());
            anyhow::ensure!(!wrapped.is_null(), "AV1: the picture could not be described");
            let mut img = img.assume_init();
            img.planes = [self.yuv.y().as_ptr().cast_mut(), self.yuv.u().as_ptr().cast_mut(), self.yuv.v().as_ptr().cast_mut()];
            img.stride = [w as _, (w / 2) as _, (w / 2) as _];
            let flags = if keyframe { AOM_EFLAG_FORCE_KF } else { 0 };
            check("encoding", aom_codec_encode(&mut *self.ctx, &img, self.frame, 1, flags as _))?;
            self.frame += 1;
            let mut iter: aom_codec_iter_t = std::ptr::null();
            loop {
                let packet = aom_codec_get_cx_data(&mut *self.ctx, &mut iter);
                if packet.is_null() {
                    break;
                }
                if (*packet).kind == AOM_CODEC_CX_FRAME_PKT {
                    let frame = &(*packet).data.frame;
                    out.extend_from_slice(std::slice::from_raw_parts(frame.buf.cast::<u8>(), frame.sz));
                }
            }
        }
        Ok(out)
    }
}

impl Drop for Av1Encoder {
    fn drop(&mut self) {
        // SAFETY: only built after a successful init, and destroyed once.
        unsafe {
            aom_codec_destroy(&mut *self.ctx);
        }
    }
}
