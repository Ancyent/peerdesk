//! RGBA to I420 (YUV 4:2:0) conversion for the H.264 encoder.
//!
//! openh264's own `YUVBuffer::from_rgb_source` walks the image column by
//! column and computes every sample with `f32::mul_add`. Column order defeats
//! the CPU cache, and on targets built without FMA (the default for x86_64
//! Windows) `mul_add` is a software routine. A 1080p frame took on the order of
//! 100 ms to convert, which alone held the stream near 10 fps.
//!
//! This one walks rows in order with integer BT.601 limited-range math, the
//! same coefficients openh264 uses, and writes into a buffer reused between
//! frames.

/// One I420 frame: the Y plane, then U and V at half width and half height.
pub struct I420 {
    width: usize,
    height: usize,
    data: Vec<u8>,
}

impl I420 {
    pub fn new(width: usize, height: usize) -> Self {
        Self { width, height, data: vec![0; width * height * 3 / 2] }
    }

    pub fn dimensions(&self) -> (usize, usize) {
        (self.width, self.height)
    }

    pub fn y(&self) -> &[u8] {
        &self.data[..self.width * self.height]
    }

    pub fn u(&self) -> &[u8] {
        let y = self.width * self.height;
        &self.data[y..y + y / 4]
    }

    pub fn v(&self) -> &[u8] {
        let y = self.width * self.height;
        &self.data[y + y / 4..]
    }

    /// Converts `rgba` (width × height × 4 bytes, rows top to bottom) into
    /// this frame. Width and height must be even, as H.264 needs anyway.
    pub fn fill_from_rgba(&mut self, rgba: &[u8]) {
        let (w, h) = (self.width, self.height);
        debug_assert!(w % 2 == 0 && h % 2 == 0);
        debug_assert_eq!(rgba.len(), w * h * 4);
        let (y_plane, uv) = self.data.split_at_mut(w * h);
        let (u_plane, v_plane) = uv.split_at_mut(w * h / 4);
        let cw = w / 2;

        for cy in 0..h / 2 {
            let top = &rgba[(2 * cy) * w * 4..(2 * cy + 1) * w * 4];
            let bottom = &rgba[(2 * cy + 1) * w * 4..(2 * cy + 2) * w * 4];
            let (y_top, y_bottom) = y_plane[(2 * cy) * w..(2 * cy + 2) * w].split_at_mut(w);
            let u_row = &mut u_plane[cy * cw..(cy + 1) * cw];
            let v_row = &mut v_plane[cy * cw..(cy + 1) * cw];

            for cx in 0..cw {
                let i = cx * 8;
                let p = [&top[i..i + 4], &top[i + 4..i + 8], &bottom[i..i + 4], &bottom[i + 4..i + 8]];
                y_top[2 * cx] = luma(p[0]);
                y_top[2 * cx + 1] = luma(p[1]);
                y_bottom[2 * cx] = luma(p[2]);
                y_bottom[2 * cx + 1] = luma(p[3]);

                // Chroma from the average of the 2x2 block.
                let r = (p.iter().map(|q| q[0] as i32).sum::<i32>() + 2) >> 2;
                let g = (p.iter().map(|q| q[1] as i32).sum::<i32>() + 2) >> 2;
                let b = (p.iter().map(|q| q[2] as i32).sum::<i32>() + 2) >> 2;
                u_row[cx] = (((-38 * r - 74 * g + 112 * b + 128) >> 8) + 128) as u8;
                v_row[cx] = (((112 * r - 94 * g - 18 * b + 128) >> 8) + 128) as u8;
            }
        }
    }
}

#[inline(always)]
fn luma(p: &[u8]) -> u8 {
    let (r, g, b) = (p[0] as i32, p[1] as i32, p[2] as i32);
    (((66 * r + 129 * g + 25 * b + 128) >> 8) + 16) as u8
}

#[cfg(test)]
mod tests {
    use super::*;

    fn solid(w: usize, h: usize, rgb: [u8; 3]) -> Vec<u8> {
        (0..w * h).flat_map(|_| [rgb[0], rgb[1], rgb[2], 255]).collect()
    }

    #[test]
    fn black_white_and_primaries_land_on_the_bt601_values() {
        let cases: [([u8; 3], (u8, u8, u8)); 5] = [
            ([0, 0, 0], (16, 128, 128)),
            ([255, 255, 255], (235, 128, 128)),
            ([255, 0, 0], (82, 90, 240)),
            ([0, 255, 0], (145, 54, 34)),
            ([0, 0, 255], (41, 240, 110)),
        ];
        for (rgb, (y, u, v)) in cases {
            let mut f = I420::new(4, 2);
            f.fill_from_rgba(&solid(4, 2, rgb));
            assert!(f.y().iter().all(|&s| s.abs_diff(y) <= 1), "{rgb:?}: y {:?}", f.y());
            assert!(f.u().iter().all(|&s| s.abs_diff(u) <= 1), "{rgb:?}: u {:?}", f.u());
            assert!(f.v().iter().all(|&s| s.abs_diff(v) <= 1), "{rgb:?}: v {:?}", f.v());
        }
    }

    #[test]
    fn planes_have_i420_sizes() {
        let f = I420::new(6, 4);
        assert_eq!((f.y().len(), f.u().len(), f.v().len()), (24, 6, 6));
    }

    #[test]
    fn each_pixel_keeps_its_own_luma_and_chroma_averages_its_block() {
        // 2x2: top row black, bottom row white.
        let mut rgba = solid(2, 1, [0, 0, 0]);
        rgba.extend(solid(2, 1, [255, 255, 255]));
        let mut f = I420::new(2, 2);
        f.fill_from_rgba(&rgba);
        assert_eq!(f.y(), &[16, 16, 235, 235]);
        assert_eq!((f.u()[0], f.v()[0]), (128, 128));
    }

    /// Not a gate, a number to read: `cargo test --release -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn time_a_1080p_frame() {
        let (w, h) = (1920, 1080);
        let rgba: Vec<u8> = (0..w * h * 4).map(|i| (i * 7 % 251) as u8).collect();
        let mut f = I420::new(w, h);
        let t = std::time::Instant::now();
        for _ in 0..20 {
            f.fill_from_rgba(&rgba);
        }
        eprintln!("rgba->i420 1080p: {:.2} ms/frame", t.elapsed().as_secs_f64() * 1000.0 / 20.0);
    }
}
