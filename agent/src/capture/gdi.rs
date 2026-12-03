//! GDI screen capture (`BitBlt` from the screen DC).
//!
//! Windows Graphics Capture refuses a LocalSystem process even on the user's
//! Default desktop (`0x8007000E` on both the recorder and the screenshot), so
//! the service helper captures with GDI. The Task 0 spike proved `BitBlt`
//! from SYSTEM in the console session works on Default and Winlogon.

/// In place BGRA -> RGBA, alpha forced opaque (GDI leaves it 0).
pub fn bgra_to_rgba(buf: &mut [u8]) {
    for px in buf.chunks_exact_mut(4) {
        px.swap(0, 2);
        px[3] = 255;
    }
}

/// Capture the virtual-screen rectangle `(x, y, w, h)` as RGBA.
#[cfg(windows)]
pub fn capture_rect(x: i32, y: i32, w: u32, h: u32) -> anyhow::Result<super::FrameData> {
    use windows_sys::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GdiFlush, GetDC, ReleaseDC,
        SelectObject, BITMAPINFO, BITMAPINFOHEADER, CAPTUREBLT, DIB_RGB_COLORS, SRCCOPY,
    };

    if w == 0 || h == 0 {
        anyhow::bail!("empty capture rectangle {w}x{h}");
    }
    unsafe {
        // Re-acquired every frame: the spike showed a DC taken before a
        // desktop switch goes stale.
        let screen = GetDC(std::ptr::null_mut());
        if screen.is_null() {
            anyhow::bail!("GetDC(screen) failed");
        }
        let mem = CreateCompatibleDC(screen);
        if mem.is_null() {
            ReleaseDC(std::ptr::null_mut(), screen);
            anyhow::bail!("CreateCompatibleDC failed");
        }
        let mut info: BITMAPINFO = std::mem::zeroed();
        info.bmiHeader = BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w as i32,
            biHeight: -(h as i32), // top-down
            biPlanes: 1,
            biBitCount: 32,
            biCompression: 0, // BI_RGB
            ..std::mem::zeroed()
        };
        let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
        let bmp = CreateDIBSection(mem, &info, DIB_RGB_COLORS, &mut bits, std::ptr::null_mut(), 0);
        if bmp.is_null() || bits.is_null() {
            DeleteDC(mem);
            ReleaseDC(std::ptr::null_mut(), screen);
            anyhow::bail!("CreateDIBSection {w}x{h} failed");
        }
        let old = SelectObject(mem, bmp);
        let ok = BitBlt(mem, 0, 0, w as i32, h as i32, screen, x, y, SRCCOPY | CAPTUREBLT);
        let len = (w as usize) * (h as usize) * 4;
        let result = if ok != 0 {
            // GDI may batch the BitBlt; flush before reading the DIB bits.
            GdiFlush();
            let mut data = std::slice::from_raw_parts(bits as *const u8, len).to_vec();
            bgra_to_rgba(&mut data);
            Ok(super::FrameData { width: w, height: h, data })
        } else {
            Err(anyhow::anyhow!("BitBlt failed"))
        };
        SelectObject(mem, old);
        DeleteObject(bmp);
        DeleteDC(mem);
        ReleaseDC(std::ptr::null_mut(), screen);
        result
    }
}

#[cfg(test)]
mod tests {
    use super::bgra_to_rgba;

    #[test]
    fn swaps_red_and_blue_and_makes_opaque() {
        let mut px = vec![1, 2, 3, 0, 10, 20, 30, 7];
        bgra_to_rgba(&mut px);
        assert_eq!(px, vec![3, 2, 1, 255, 30, 20, 10, 255]);
    }

    #[test]
    fn bgra_to_rgba_swaps_channels() {
        // GDI leaves alpha 0, so the alpha byte is forced opaque (not kept).
        let mut px = vec![1, 2, 3, 4];
        bgra_to_rgba(&mut px);
        assert_eq!(px, vec![3, 2, 1, 255]);
    }
}
