mod file_dialog;
mod recovery;
use std::collections::HashSet;
use std::fs;
use std::path::Path;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri::path::BaseDirectory;
use tauri::webview::PageLoadEvent;

/// 禁用 WebView2 默认右键菜单（返回 / 刷新 / 另存为 / 打印等）；应用自绘右键菜单不受影响。
/// 依据：Tauri 官方答疑建议拦截 `contextmenu` 事件（https://github.com/tauri-apps/tauri/discussions/11808）；
/// 本地 tauri 2.13.1 未暴露 wry 0.58.2 的 `with_default_context_menus`，故在页面加载完成后注入。
const DISABLE_DEFAULT_CONTEXT_MENU: &str =
    "document.addEventListener('contextmenu', (e) => e.preventDefault(), true);";

#[tauri::command]
fn save_document(path: String, content: String) -> Result<(), String> {
    let target = Path::new(&path);
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
        }
    }
    replace_file(target, content.as_bytes())
}

fn replace_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let mut name = path.as_os_str().to_owned();
    name.push(format!(".{}.tmp", std::process::id()));
    let tmp = Path::new(&name);
    let mut file = fs::OpenOptions::new().create_new(true).write(true).open(tmp)
        .map_err(|e| format!("无法创建临时文件: {e}"))?;
    let result = file.write_all(bytes).and_then(|_| file.sync_all());
    drop(file);
    result.and_then(|_| fs::rename(tmp, path)).map_err(|e| {
        let _ = fs::remove_file(tmp);
        format!("保存失败: {e}")
    })
}

#[tauri::command]
fn save_png(path: String, bytes: Vec<u8>) -> Result<(), String> {
    if !bytes.starts_with(PNG_SIG) || !path.to_ascii_lowercase().ends_with(".png") {
        return Err("PNG 编码或扩展名错误".into());
    }
    replace_file(Path::new(&path), &bytes)
}

#[tauri::command]
fn load_document(path: String) -> Result<String, String> {
    fs::read_to_string(Path::new(&path)).map_err(|e| format!("读取文件失败: {e}"))
}

#[tauri::command]
fn document_saved(app: AppHandle, path: String) -> Result<(), String> {
    app.emit("document://saved", path)
        .map_err(|e| format!("发送事件失败: {e}"))
}

// 全屏吸管（冻结屏幕）：进入时一次性抓取整个虚拟桌面到内存位图，全屏置顶遮罩接管输入，
// 放大镜从该位图取样（不再每帧读屏），退出时销毁遮罩并释放位图。
// 依据：GetDC(NULL) 全屏 DC、BitBlt/StretchBlt 抓屏与放大、GetPixel 返回 COLORREF(0x00BBGGRR)、
// UpdateLayeredWindow 提交置顶放大镜内容、GetCursorPos 返回屏幕物理坐标。
#[cfg(target_os = "windows")]
mod screen_picker {
    use std::cell::Cell;
    use std::ffi::c_void;
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    type HANDLE = *mut c_void;
    type HDC = HANDLE;
    type HWND = HANDLE;
    type HGDIOBJ = HANDLE;
    type HINSTANCE = HANDLE;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct POINT { x: i32, y: i32 }
    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct SIZE { cx: i32, cy: i32 }
    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct RECT { left: i32, top: i32, right: i32, bottom: i32 }
    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct MSG {
        hwnd: HWND,
        message: u32,
        w_param: usize,
        l_param: isize,
        time: u32,
        pt: POINT,
    }
    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct PAINTSTRUCT {
        hdc: HDC,
        f_erase: i32,
        rc_paint: RECT,
        f_restore: i32,
        f_inc_update: i32,
        reserved: [u8; 32],
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct WNDCLASSW {
        style: u32,
        lpfn_wnd_proc: usize,
        cb_cls_extra: i32,
        cb_wnd_extra: i32,
        h_instance: HINSTANCE,
        h_icon: HGDIOBJ,
        h_cursor: HGDIOBJ,
        hbr_background: HGDIOBJ,
        lpsz_menu_name: *const u16,
        lpsz_class_name: *const u16,
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct BITMAPINFOHEADER {
        bi_size: u32,
        bi_width: i32,
        bi_height: i32,
        bi_planes: u16,
        bi_bit_count: u16,
        bi_compression: u32,
        bi_size_image: u32,
        bi_x_pels_per_meter: i32,
        bi_y_pels_per_meter: i32,
        bi_clr_used: u32,
        bi_clr_important: u32,
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct BITMAPINFO {
        bmi_header: BITMAPINFOHEADER,
        bmi_colors: [u32; 1],
    }
    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct MONITORINFO {
        cb_size: u32,
        rc_monitor: RECT,
        rc_work: RECT,
        dw_flags: u32,
    }

    /// 已按下、等待抬起才生效的操作
    #[derive(Clone, Copy, PartialEq)]
    enum Pending {
        None,
        Pick(Option<[u8; 4]>),
        Cancel,
    }

    /// 放大预览布局（物理像素，按系统 DPI 缩放）
    #[derive(Clone, Copy, Default)]
    struct Layout {
        zoom: i32,
        mag: i32,
        border: i32,
        pad: i32,
        swatch: i32,
        hint_h: i32,
        info_top: i32,
        win_w: i32,
        win_h: i32,
        gap: i32,
        text_x: i32,
        row_rgb: i32,
        row_xy: i32,
        hex_font: i32,
        mono_font: i32,
        hint_font: i32,
    }

    #[link(name = "user32")]
    extern "system" {
        fn GetDC(hWnd: HWND) -> HDC;
        fn ReleaseDC(hWnd: HWND, hDC: HDC) -> i32;
        fn SetCapture(hWnd: HWND) -> HWND;
        fn ReleaseCapture() -> i32;
        fn GetCursorPos(lpPoint: *mut POINT) -> i32;
        fn GetAsyncKeyState(vKey: i32) -> i16;
        fn GetSystemMetrics(nIndex: i32) -> i32;
        fn GetModuleHandleW(lpModuleName: *const u16) -> HINSTANCE;
        fn LoadCursorW(hInstance: HINSTANCE, lpCursorName: *const u16) -> HGDIOBJ;
        fn RegisterClassW(lpWndClass: *const WNDCLASSW) -> u16;
        fn CreateWindowExW(dwExStyle: u32, lpClassName: *const u16, lpWindowName: *const u16,
            dwStyle: u32, x: i32, y: i32, nWidth: i32, nHeight: i32,
            hwndParent: HWND, hMenu: isize, hInstance: HINSTANCE, lpParam: *mut c_void) -> HWND;
        fn DestroyWindow(hWnd: HWND) -> i32;
        fn DefWindowProcW(hWnd: HWND, msg: u32, wParam: usize, lParam: isize) -> isize;
        fn GetMessageW(lpMsg: *mut MSG, hWnd: HWND, wMsgFilterMin: u32, wMsgFilterMax: u32) -> i32;
        fn DispatchMessageW(lpMsg: *const MSG) -> isize;
        fn SetTimer(hWnd: HWND, nIDEvent: usize, uElapse: u32, lpTimerFunc: *mut c_void) -> usize;
        fn KillTimer(hWnd: HWND, nIDEvent: usize) -> i32;
        fn UpdateLayeredWindow(hWnd: HWND, hdcDst: HDC, pptDst: *const POINT, psize: *const SIZE,
            hdcSrc: HDC, pptSrc: *const POINT, crKey: u32, pblend: *const c_void, dwFlags: u32) -> i32;
        fn ShowWindow(hWnd: HWND, nCmdShow: i32) -> i32;
        fn SetWindowPos(hWnd: HWND, hWndInsertAfter: HWND, x: i32, y: i32, cx: i32, cy: i32, uFlags: u32) -> i32;
        fn SetForegroundWindow(hWnd: HWND) -> i32;
        fn FillRect(hDC: HDC, lprc: *const RECT, hbr: HGDIOBJ) -> i32;
        fn MonitorFromPoint(pt: POINT, dwFlags: u32) -> HANDLE;
        fn GetMonitorInfoW(hMonitor: HANDLE, lpmi: *mut MONITORINFO) -> i32;
        fn GetDpiForSystem() -> u32;
        fn GetStockObject(i: i32) -> HGDIOBJ;
        fn BeginPaint(hWnd: HWND, lpPaint: *mut PAINTSTRUCT) -> HDC;
        fn EndPaint(hWnd: HWND, lpPaint: *const PAINTSTRUCT) -> i32;
        fn PostQuitMessage(nExitCode: i32);
        fn CreateCompatibleDC(hdc: HDC) -> HDC;
        fn DeleteDC(hdc: HDC) -> i32;
        fn SelectObject(hdc: HDC, h: HGDIOBJ) -> HGDIOBJ;
        fn DeleteObject(h: HGDIOBJ) -> i32;
        fn SetBkMode(hdc: HDC, mode: i32) -> i32;
        fn SetTextColor(hdc: HDC, color: u32) -> u32;
        fn TextOutW(hdc: HDC, x: i32, y: i32, lpString: *const u16, cString: i32) -> i32;
        fn CreatePen(style: i32, width: i32, color: u32) -> HGDIOBJ;
        fn CreateSolidBrush(color: u32) -> HGDIOBJ;
        fn Rectangle(hdc: HDC, left: i32, top: i32, right: i32, bottom: i32) -> i32;
    }
    #[link(name = "gdi32")]
    extern "system" {
        fn GetPixel(hdc: HDC, x: i32, y: i32) -> u32;
        fn CreateDIBSection(hdc: HDC, pbmi: *const BITMAPINFO, usage: u32, ppvBits: *mut *mut c_void,
            hSection: HANDLE, offset: u32) -> HGDIOBJ;
        fn BitBlt(hdcDest: HDC, xDest: i32, yDest: i32, wDest: i32, hDest: i32,
            hdcSrc: HDC, xSrc: i32, ySrc: i32, rop: u32) -> i32;
        fn StretchBlt(hdcDest: HDC, xDest: i32, yDest: i32, wDest: i32, hDest: i32,
            hdcSrc: HDC, xSrc: i32, ySrc: i32, wSrc: i32, hSrc: i32, rop: u32) -> i32;
        fn PatBlt(hdc: HDC, x: i32, y: i32, w: i32, h: i32, dwRop: u32) -> i32;
        fn SetStretchBltMode(hdc: HDC, mode: i32) -> i32;
        fn SetTextAlign(hdc: HDC, align: u32) -> u32;
        fn GdiFlush() -> i32;
        fn CreateFontW(cHeight: i32, cWidth: i32, cEscapement: i32, cOrientation: i32, cWeight: i32,
            bItalic: u32, bUnderline: u32, bStrikeOut: u32, iCharSet: u32, iOutPrecision: u32,
            iClipPrecision: u32, iQuality: u32, iPitchAndFamily: u32, pszFaceName: *const u16) -> HGDIOBJ;
    }

    const VK_ESCAPE: usize = 0x1B;
    const VK_ESCAPE_KEY: i32 = 0x1B;
    const CLR_INVALID: u32 = 0xFFFF_FFFF;
    const WS_POPUP: u32 = 0x8000_0000;
    const WS_VISIBLE: u32 = 0x1000_0000;
    const WS_EX_LAYERED: u32 = 0x0008_0000;
    const WS_EX_TOPMOST: u32 = 0x0000_0008;
    const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
    const WS_EX_NOACTIVATE: u32 = 0x0800_0000;
    const WS_EX_TRANSPARENT: u32 = 0x0000_0020;
    const ULW_OPAQUE: u32 = 0x0000_0004;
    const SWP_NOSIZE: u32 = 0x0001;
    const SWP_NOMOVE: u32 = 0x0002;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const MONITOR_DEFAULTTONEAREST: u32 = 2;
    const COLORONCOLOR: i32 = 3;
    const TA_LEFT: u32 = 0;
    const TA_CENTER: u32 = 6;
    const CLEARTYPE_QUALITY: u32 = 5;
    const WM_MOUSEMOVE: u32 = 0x0200;
    const SW_SHOW: i32 = 5;
    const DIB_RGB_COLORS: u32 = 0;
    const BLACKNESS: u32 = 0x0000_0042;
    const WM_DESTROY: u32 = 0x0002;
    const WM_PAINT: u32 = 0x000F;
    const WM_LBUTTONDOWN: u32 = 0x0201;
    const WM_RBUTTONDOWN: u32 = 0x0204;
    const WM_KEYDOWN: u32 = 0x0100;
    const WM_KEYUP: u32 = 0x0101;
    const WM_CHAR: u32 = 0x0102;
    const WM_SYSKEYDOWN: u32 = 0x0104;
    const WM_SYSKEYUP: u32 = 0x0105;
    const WM_SYSCHAR: u32 = 0x0106;
    const WM_CONTEXTMENU: u32 = 0x007B;
    const WM_LBUTTONUP: u32 = 0x0202;
    const WM_LBUTTONDBLCLK: u32 = 0x0203;
    const WM_RBUTTONUP: u32 = 0x0205;
    const WM_RBUTTONDBLCLK: u32 = 0x0206;
    const WM_MBUTTONDOWN: u32 = 0x0207;
    const WM_MBUTTONUP: u32 = 0x0208;
    const WM_MOUSEWHEEL: u32 = 0x020A;
    const WM_XBUTTONDOWN: u32 = 0x020B;
    const WM_XBUTTONUP: u32 = 0x020C;
    const WM_MOUSEHWHEEL: u32 = 0x020E;
    const WM_ERASEBKGND: u32 = 0x0014;
    const WM_TIMER: u32 = 0x0113;
    const SRCCOPY: u32 = 0x00CC_0020;
    const IDC_CROSS: usize = 32515;
    const NULL_BRUSH: i32 = 5;
    const SM_XVIRTUALSCREEN: i32 = 76;
    const SM_YVIRTUALSCREEN: i32 = 77;
    const SM_CXVIRTUALSCREEN: i32 = 78;
    const SM_CYVIRTUALSCREEN: i32 = 79;
    /// 放大区边长（源像素数）必须为奇数，保证正中心恰好是光标所在的单个像素
    const SRC_PIXELS: i32 = 17;
    // 配色（COLORREF 为 0x00BBGGRR）
    const C_PANEL: u32 = 0x0027_1F1C;     // #1C1F27
    const C_FRAME: u32 = 0x0072_625A;     // #5A6272
    const C_SEPARATOR: u32 = 0x003D_3430; // #30343D
    const C_OFFSCREEN: u32 = 0x0016_1210; // #101216
    const C_TEXT: u32 = 0x00EC_E6E3;      // #E3E6EC
    const C_MUTED: u32 = 0x00AC_988E;     // #8E98AC

    thread_local! {
        static SENDER: Cell<Option<mpsc::Sender<Option<[u8; 4]>>>> = const { Cell::new(None) };
        static SNAPSHOT_DC: Cell<HDC> = const { Cell::new(std::ptr::null_mut()) };
        static MAG_DC: Cell<HDC> = const { Cell::new(std::ptr::null_mut()) };
        static MAG_BITS: Cell<*mut u32> = const { Cell::new(std::ptr::null_mut()) };
        static LAYOUT: Cell<Layout> = const { Cell::new(Layout {
            zoom: 0, mag: 0, border: 0, pad: 0, swatch: 0, hint_h: 0, info_top: 0, win_w: 0, win_h: 0,
            gap: 0, text_x: 0, row_rgb: 0, row_xy: 0, hex_font: 0, mono_font: 0, hint_font: 0,
        }) };
        static FONTS: Cell<[HGDIOBJ; 3]> = const { Cell::new([std::ptr::null_mut(); 3]) };
        static LAST_PT: Cell<(i32, i32)> = const { Cell::new((i32::MIN, i32::MIN)) };
        static OVERLAY: Cell<HWND> = const { Cell::new(std::ptr::null_mut()) };
        static MAGNIFIER: Cell<HWND> = const { Cell::new(std::ptr::null_mut()) };
        static V_LEFT: Cell<i32> = const { Cell::new(0) };
        static V_TOP: Cell<i32> = const { Cell::new(0) };
        static V_W: Cell<i32> = const { Cell::new(0) };
        static V_H: Cell<i32> = const { Cell::new(0) };
        static TIMER_START: Cell<Option<Instant>> = const { Cell::new(None) };
        static MAG_SHOWN: Cell<bool> = const { Cell::new(false) };
        static PENDING: Cell<Pending> = const { Cell::new(Pending::None) };
        static ESC_DOWN: Cell<bool> = const { Cell::new(false) };
    }

    fn finish(result: Option<[u8; 4]>) {
        if let Some(tx) = SENDER.with(|s| s.take()) {
            let _ = tx.send(result);
        }
    }

    fn colorref_to_rgba(color: u32) -> Option<[u8; 4]> {
        if color == CLR_INVALID { None } else {
            Some([(color & 0xFF) as u8, ((color >> 8) & 0xFF) as u8, ((color >> 16) & 0xFF) as u8, 255])
        }
    }

    /// 结束吸色：先发送结果，再销毁放大镜与全屏遮罩（遮罩 WM_DESTROY 会退出消息循环）
    unsafe fn close(result: Option<[u8; 4]>) {
        finish(result);
        let mag = MAGNIFIER.with(|c| c.get());
        if !mag.is_null() {
            MAGNIFIER.with(|c| c.set(std::ptr::null_mut()));
            DestroyWindow(mag);
        }
        let overlay = OVERLAY.with(|c| c.get());
        if !overlay.is_null() {
            OVERLAY.with(|c| c.set(std::ptr::null_mut()));
            DestroyWindow(overlay);
        }
    }

    /// 按系统 DPI 计算放大预览布局；放大区宽度与下方信息区宽度一致
    fn make_layout(dpi: u32) -> Layout {
        let s = dpi.max(96) as f32 / 96.0;
        let px = |v: f32| (v * s).round() as i32;
        let zoom = px(12.0).max(8);
        let mag = SRC_PIXELS * zoom;
        let border = px(1.0).max(1);
        let pad = px(10.0);
        let swatch = px(48.0);
        let hint_h = px(22.0);
        let info_top = border + mag + 1;
        let win_w = mag + border * 2;
        let win_h = info_top + pad + swatch + pad + 1 + hint_h + border;
        Layout {
            zoom, mag, border, pad, swatch, hint_h, info_top, win_w, win_h,
            gap: px(16.0),
            text_x: border + pad + swatch + pad,
            row_rgb: px(22.0),
            row_xy: px(36.0),
            hex_font: px(18.0),
            mono_font: px(13.0),
            hint_font: px(12.0),
        }
    }

    unsafe fn fill(dc: HDC, left: i32, top: i32, right: i32, bottom: i32, color: u32) {
        let brush = CreateSolidBrush(color);
        let rc = RECT { left, top, right, bottom };
        FillRect(dc, &rc, brush);
        DeleteObject(brush);
    }

    /// 只描边不填充（选入 NULL_BRUSH，避免 Rectangle 用默认白刷填满）
    unsafe fn frame(dc: HDC, left: i32, top: i32, right: i32, bottom: i32, color: u32) {
        let pen = CreatePen(0, 1, color);
        let old_pen = SelectObject(dc, pen);
        let old_brush = SelectObject(dc, GetStockObject(NULL_BRUSH));
        Rectangle(dc, left, top, right, bottom);
        SelectObject(dc, old_brush);
        SelectObject(dc, old_pen);
        DeleteObject(pen);
    }

    unsafe fn text(dc: HDC, x: i32, y: i32, font: HGDIOBJ, color: u32, s: &str) {
        let wide: Vec<u16> = s.encode_utf16().collect();
        let old = SelectObject(dc, font);
        SetTextColor(dc, color);
        TextOutW(dc, x, y, wide.as_ptr(), wide.len() as i32);
        SelectObject(dc, old);
    }

    /// 像素网格：直接改写 DIB，按底色明暗自适应加深/提亮，任意背景下都清晰且保留像素色相
    unsafe fn blend_grid(bits: *mut u32, l: &Layout) {
        if bits.is_null() { return; }
        let stride = l.win_w as usize;
        let idx = |x: i32, y: i32| (l.win_h - 1 - y) as usize * stride + x as usize; // DIB 自下而上
        let adjust = |p: u32| -> u32 {
            let (r, g, b) = ((p >> 16) & 0xFF, (p >> 8) & 0xFF, p & 0xFF);
            let lum = (r * 299 + g * 587 + b * 114) / 1000;
            let f = |c: u32| if lum > 110 { c * 62 / 100 } else { c * 62 / 100 + 72 };
            (f(r) << 16) | (f(g) << 8) | f(b)
        };
        let (x0, y0) = (l.border, l.border);
        for i in 1..SRC_PIXELS {
            let x = x0 + i * l.zoom;
            for y in y0..y0 + l.mag {
                let k = idx(x, y);
                *bits.add(k) = adjust(*bits.add(k));
            }
        }
        for i in 1..SRC_PIXELS {
            let y = y0 + i * l.zoom;
            for x in x0..x0 + l.mag {
                if (x - x0) % l.zoom == 0 { continue; } // 交点已在竖线处理
                let k = idx(x, y);
                *bits.add(k) = adjust(*bits.add(k));
            }
        }
    }

    /// 从冻结位图绘制放大预览：奇数像素网格 + 中心像素高亮 + 色块 / HEX / RGB / 坐标 + 操作提示
    unsafe fn render_magnifier(pt: POINT) {
        let mag = MAGNIFIER.with(|c| c.get());
        let snap = SNAPSHOT_DC.with(|c| c.get());
        let dc = MAG_DC.with(|c| c.get());
        if mag.is_null() || snap.is_null() || dc.is_null() { return; }
        let l = LAYOUT.with(|c| c.get());
        let [hex_font, mono_font, hint_font] = FONTS.with(|c| c.get());
        let (v_left, v_top) = (V_LEFT.with(|c| c.get()), V_TOP.with(|c| c.get()));
        let (v_w, v_h) = (V_W.with(|c| c.get()), V_H.with(|c| c.get()));
        let (sx, sy) = (pt.x - v_left, pt.y - v_top);
        let half = SRC_PIXELS / 2;

        // 背景与外框
        fill(dc, 0, 0, l.win_w, l.win_h, C_PANEL);
        let (mx, my) = (l.border, l.border);
        fill(dc, mx, my, mx + l.mag, my + l.mag, C_OFFSCREEN);

        // 放大区：只拷贝与虚拟桌面相交的部分，越界处保持深色，中心像素始终对齐光标
        let (left, top) = (sx - half, sy - half);
        let (ix0, iy0) = (left.max(0), top.max(0));
        let (ix1, iy1) = ((left + SRC_PIXELS).min(v_w), (top + SRC_PIXELS).min(v_h));
        if ix1 > ix0 && iy1 > iy0 {
            SetStretchBltMode(dc, COLORONCOLOR);
            StretchBlt(dc, mx + (ix0 - left) * l.zoom, my + (iy0 - top) * l.zoom,
                (ix1 - ix0) * l.zoom, (iy1 - iy0) * l.zoom, snap, ix0, iy0, ix1 - ix0, iy1 - iy0, SRCCOPY);
        }
        GdiFlush();
        blend_grid(MAG_BITS.with(|c| c.get()), &l);

        // 中心像素：2px 白框 + 1px 黑框，任意底色下都醒目
        let cx = mx + half * l.zoom;
        let cy = my + half * l.zoom;
        frame(dc, cx - 2, cy - 2, cx + l.zoom + 3, cy + l.zoom + 3, 0x0000_0000);
        frame(dc, cx - 1, cy - 1, cx + l.zoom + 2, cy + l.zoom + 2, 0x00FF_FFFF);
        frame(dc, cx, cy, cx + l.zoom + 1, cy + l.zoom + 1, 0x00FF_FFFF);

        frame(dc, 0, 0, l.win_w, l.win_h, C_FRAME);
        fill(dc, l.border, l.info_top - 1, l.win_w - l.border, l.info_top, C_SEPARATOR);

        // 信息区：色块 + HEX / RGB / 坐标
        let center = if sx >= 0 && sy >= 0 && sx < v_w && sy < v_h {
            colorref_to_rgba(GetPixel(snap, sx, sy))
        } else { None };
        let (sw_x, sw_y) = (l.border + l.pad, l.info_top + l.pad);
        match center {
            Some([r, g, b, _]) => fill(dc, sw_x, sw_y, sw_x + l.swatch, sw_y + l.swatch,
                ((b as u32) << 16) | ((g as u32) << 8) | r as u32),
            None => fill(dc, sw_x, sw_y, sw_x + l.swatch, sw_y + l.swatch, C_OFFSCREEN),
        }
        frame(dc, sw_x, sw_y, sw_x + l.swatch, sw_y + l.swatch, C_FRAME);

        SetBkMode(dc, 1); // TRANSPARENT
        SetTextAlign(dc, TA_LEFT);
        let (hex, rgb) = match center {
            Some([r, g, b, _]) => (format!("#{r:02X}{g:02X}{b:02X}"), format!("RGB {r:>3} {g:>3} {b:>3}")),
            None => ("屏幕外".to_string(), "RGB   -   -   -".to_string()),
        };
        text(dc, l.text_x, sw_y - 1, hex_font, C_TEXT, &hex);
        text(dc, l.text_x, sw_y + l.row_rgb, mono_font, C_TEXT, &rgb);
        text(dc, l.text_x, sw_y + l.row_xy, mono_font, C_MUTED, &format!("X {:<5} Y {}", pt.x, pt.y));

        // 操作提示
        let hint_top = sw_y + l.swatch + l.pad;
        fill(dc, l.border, hint_top, l.win_w - l.border, hint_top + 1, C_SEPARATOR);
        SetTextAlign(dc, TA_CENTER);
        text(dc, l.win_w / 2, hint_top + 1 + (l.hint_h - l.hint_font) / 2 - 1, hint_font, C_MUTED,
            "左键取色 · 右键 / Esc 取消");
        SetTextAlign(dc, TA_LEFT);

        // 定位：默认在光标左上方；超出所在显示器时翻转到另一侧
        let mut mi = MONITORINFO { cb_size: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
        let mon = MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST);
        let rc = if !mon.is_null() && GetMonitorInfoW(mon, &mut mi) != 0 { mi.rc_monitor } else {
            RECT { left: v_left, top: v_top, right: v_left + v_w, bottom: v_top + v_h }
        };
        let mut x = pt.x - l.gap - l.win_w;
        let mut y = pt.y - l.gap - l.win_h;
        if x < rc.left { x = pt.x + l.gap; }
        if y < rc.top { y = pt.y + l.gap; }
        x = x.min(rc.right - l.win_w).max(rc.left);
        y = y.min(rc.bottom - l.win_h).max(rc.top);

        let dst = POINT { x, y };
        let size = SIZE { cx: l.win_w, cy: l.win_h };
        let src = POINT { x: 0, y: 0 };
        UpdateLayeredWindow(mag, std::ptr::null_mut(), &dst, &size, dc, &src, 0, std::ptr::null(), ULW_OPAQUE);
        if !MAG_SHOWN.with(|s| s.get()) {
            ShowWindow(mag, SW_SHOW);
            SetWindowPos(mag, (-1isize) as HWND, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
            MAG_SHOWN.with(|s| s.set(true));
        }
    }

    /// 光标移动时才重绘，静止时不占用 CPU
    unsafe fn refresh() {
        let mut pt = POINT::default();
        if GetCursorPos(&mut pt) == 0 { return; }
        if LAST_PT.with(|c| c.get()) == (pt.x, pt.y) { return; }
        LAST_PT.with(|c| c.set((pt.x, pt.y)));
        render_magnifier(pt);
    }

    extern "system" fn magnifier_proc(hwnd: HWND, msg: u32, w_param: usize, l_param: isize) -> isize {
        match msg {
            WM_DESTROY => 0,
            _ => unsafe { DefWindowProcW(hwnd, msg, w_param, l_param) },
        }
    }

    extern "system" fn overlay_proc(hwnd: HWND, msg: u32, w_param: usize, l_param: isize) -> isize {
        match msg {
            WM_PAINT => unsafe {
                let mut ps = PAINTSTRUCT::default();
                let hdc = BeginPaint(hwnd, &mut ps);
                if !hdc.is_null() {
                    let snap = SNAPSHOT_DC.with(|c| c.get());
                    let w = V_W.with(|c| c.get());
                    let h = V_H.with(|c| c.get());
                    if BitBlt(hdc, 0, 0, w, h, snap, 0, 0, SRCCOPY) == 0 {
                        PatBlt(hdc, 0, 0, w, h, BLACKNESS);
                    }
                    EndPaint(hwnd, &ps);
                }
                0
            },
            WM_ERASEBKGND => 1,
            // 按下只记录意图并捕获鼠标；抬起时才结束，保证整个点击（含抬起）都被遮罩吞掉，
            // 不会把 WM_xBUTTONUP 漏给下方软件（右键菜单通常在抬起时弹出）
            WM_LBUTTONDOWN => unsafe {
                // 忽略进入瞬间的残留点击
                if TIMER_START.with(|t| t.get().unwrap_or_else(Instant::now).elapsed()) < Duration::from_millis(80) {
                    return 0;
                }
                let x = (l_param as i16) as i32;
                let y = ((l_param >> 16) as i16) as i32;
                let snap = SNAPSHOT_DC.with(|c| c.get());
                let color = if snap.is_null() { None } else { colorref_to_rgba(GetPixel(snap, x, y)) };
                SetCapture(hwnd);
                PENDING.set(Pending::Pick(color));
                0
            },
            WM_LBUTTONUP => unsafe {
                if let Pending::Pick(color) = PENDING.get() {
                    ReleaseCapture();
                    close(color);
                }
                0
            },
            WM_RBUTTONDOWN => unsafe {
                SetCapture(hwnd);
                PENDING.set(Pending::Cancel);
                0
            },
            WM_RBUTTONUP => unsafe {
                if PENDING.get() == Pending::Cancel {
                    ReleaseCapture();
                    close(None);
                }
                0
            },
            // 吞掉其余鼠标按键与滚轮，不传给任何窗口
            WM_CONTEXTMENU | WM_MBUTTONDOWN | WM_MBUTTONUP | WM_XBUTTONDOWN | WM_XBUTTONUP
            | WM_MOUSEWHEEL | WM_MOUSEHWHEEL | WM_LBUTTONDBLCLK | WM_RBUTTONDBLCLK => 0,
            // Esc 同样等松开后再退出，避免 WM_KEYUP 落到其他窗口
            WM_KEYDOWN if w_param == VK_ESCAPE => {
                ESC_DOWN.set(true);
                0
            },
            WM_KEYUP if w_param == VK_ESCAPE => unsafe {
                if ESC_DOWN.get() { close(None); }
                0
            },
            WM_KEYDOWN | WM_KEYUP | WM_SYSKEYDOWN | WM_SYSKEYUP | WM_CHAR | WM_SYSCHAR => 0,
            WM_MOUSEMOVE => unsafe {
                refresh();
                0
            },
            WM_TIMER => unsafe {
                // 无时间限制；兜底轮询 Esc（遮罩未获得键盘焦点时也能取消），同样在松开时退出
                let elapsed = TIMER_START.with(|t| t.get().unwrap_or_else(Instant::now).elapsed());
                let esc_pressed = (GetAsyncKeyState(VK_ESCAPE_KEY) as u16 & 0x8000) != 0;
                if elapsed > Duration::from_millis(80) && esc_pressed {
                    ESC_DOWN.set(true);
                } else if ESC_DOWN.get() && !esc_pressed {
                    KillTimer(hwnd, w_param);
                    close(None);
                    return 0;
                }
                refresh();
                0
            },
            WM_DESTROY => unsafe {
                PostQuitMessage(0);
                0
            },
            _ => unsafe { DefWindowProcW(hwnd, msg, w_param, l_param) },
        }
    }

    fn dib_info(width: i32, height: i32) -> BITMAPINFO {
        BITMAPINFO {
            bmi_header: BITMAPINFOHEADER {
                bi_size: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                bi_width: width,
                bi_height: height,
                bi_planes: 1,
                bi_bit_count: 32,
                bi_compression: 0, // BI_RGB
                bi_size_image: 0,
                bi_x_pels_per_meter: 0,
                bi_y_pels_per_meter: 0,
                bi_clr_used: 0,
                bi_clr_important: 0,
            },
            bmi_colors: [0],
        }
    }

    pub fn wait_and_pick() -> Result<Option<[u8; 4]>, String> {
        unsafe {
            let v_left = GetSystemMetrics(SM_XVIRTUALSCREEN);
            let v_top = GetSystemMetrics(SM_YVIRTUALSCREEN);
            let v_w = GetSystemMetrics(SM_CXVIRTUALSCREEN);
            let v_h = GetSystemMetrics(SM_CYVIRTUALSCREEN);
            if v_w <= 0 || v_h <= 0 { return Err("获取虚拟桌面尺寸失败".into()); }
            let screen = GetDC(std::ptr::null_mut());
            if screen.is_null() { return Err("获取屏幕 DC 失败".into()); }
            let snap_dc = CreateCompatibleDC(screen);
            let snap_info = dib_info(v_w, v_h);
            let snap_bitmap = CreateDIBSection(snap_dc, &snap_info, DIB_RGB_COLORS, std::ptr::null_mut(), std::ptr::null_mut(), 0);
            if snap_dc.is_null() || snap_bitmap.is_null() {
                ReleaseDC(std::ptr::null_mut(), screen);
                if !snap_dc.is_null() { DeleteDC(snap_dc); }
                if !snap_bitmap.is_null() { DeleteObject(snap_bitmap); }
                return Err("创建冻结屏幕位图失败".into());
            }
            let snap_old = SelectObject(snap_dc, snap_bitmap);
            // 一次性冻结整个虚拟桌面；之后放大镜只从该位图取样
            if BitBlt(snap_dc, 0, 0, v_w, v_h, screen, v_left, v_top, SRCCOPY) == 0 {
                PatBlt(snap_dc, 0, 0, v_w, v_h, BLACKNESS);
            }
            ReleaseDC(std::ptr::null_mut(), screen);

            let layout = make_layout(GetDpiForSystem());
            let mag_dc = CreateCompatibleDC(snap_dc);
            let mag_info = dib_info(layout.win_w, layout.win_h);
            let mut mag_bits: *mut c_void = std::ptr::null_mut();
            let mag_bitmap = CreateDIBSection(mag_dc, &mag_info, DIB_RGB_COLORS, &mut mag_bits, std::ptr::null_mut(), 0);
            if mag_dc.is_null() || mag_bitmap.is_null() {
                SelectObject(snap_dc, snap_old);
                DeleteObject(snap_bitmap);
                DeleteDC(snap_dc);
                if !mag_dc.is_null() { DeleteDC(mag_dc); }
                if !mag_bitmap.is_null() { DeleteObject(mag_bitmap); }
                return Err("创建放大镜画布失败".into());
            }
            let mag_old = SelectObject(mag_dc, mag_bitmap);
            PatBlt(mag_dc, 0, 0, layout.win_w, layout.win_h, BLACKNESS);

            let font = |h: i32, weight: i32, face: &str| {
                let name: Vec<u16> = face.encode_utf16().chain(std::iter::once(0)).collect();
                CreateFontW(-h, 0, 0, 0, weight, 0, 0, 0, 1, 0, 0, CLEARTYPE_QUALITY, 0, name.as_ptr())
            };
            let fonts = [
                font(layout.hex_font, 700, "Consolas"),
                font(layout.mono_font, 400, "Consolas"),
                font(layout.hint_font, 400, "Microsoft YaHei UI"),
            ];

            V_LEFT.set(v_left); V_TOP.set(v_top); V_W.set(v_w); V_H.set(v_h);
            SNAPSHOT_DC.set(snap_dc); MAG_DC.set(mag_dc); MAG_BITS.set(mag_bits as *mut u32);
            LAYOUT.set(layout); FONTS.set(fonts); LAST_PT.set((i32::MIN, i32::MIN));
            TIMER_START.set(Some(Instant::now())); MAG_SHOWN.set(false);
            PENDING.set(Pending::None); ESC_DOWN.set(false);
            let (tx, rx) = mpsc::channel();
            SENDER.set(Some(tx));

            let overlay_class: Vec<u16> = "TilingoEyedropperFreezeV1\0".encode_utf16().collect();
            let mag_class: Vec<u16> = "TilingoEyedropperMagV1\0".encode_utf16().collect();
            let instance = GetModuleHandleW(std::ptr::null());
            let cross = LoadCursorW(std::ptr::null_mut(), IDC_CROSS as *const u16);
            let null_brush = GetStockObject(NULL_BRUSH);
            let ov_class = WNDCLASSW {
                style: 0, lpfn_wnd_proc: overlay_proc as *const () as usize,
                cb_cls_extra: 0, cb_wnd_extra: 0, h_instance: instance,
                h_icon: std::ptr::null_mut(), h_cursor: cross, hbr_background: null_brush,
                lpsz_menu_name: std::ptr::null(), lpsz_class_name: overlay_class.as_ptr(),
            };
            let mg_class = WNDCLASSW {
                style: 0, lpfn_wnd_proc: magnifier_proc as *const () as usize,
                cb_cls_extra: 0, cb_wnd_extra: 0, h_instance: instance,
                h_icon: std::ptr::null_mut(), h_cursor: cross, hbr_background: null_brush,
                lpsz_menu_name: std::ptr::null(), lpsz_class_name: mag_class.as_ptr(),
            };
            RegisterClassW(&ov_class);
            RegisterClassW(&mg_class);

            let overlay = CreateWindowExW(
                WS_EX_TOPMOST | WS_EX_TOOLWINDOW, overlay_class.as_ptr(), overlay_class.as_ptr(),
                WS_POPUP | WS_VISIBLE, v_left, v_top, v_w, v_h,
                std::ptr::null_mut(), 0, instance, std::ptr::null_mut(),
            );
            let release_fonts = || for f in fonts { if !f.is_null() { DeleteObject(f); } };
            if overlay.is_null() {
                SelectObject(snap_dc, snap_old); DeleteObject(snap_bitmap); DeleteDC(snap_dc);
                SelectObject(mag_dc, mag_old); DeleteObject(mag_bitmap); DeleteDC(mag_dc);
                release_fonts();
                SENDER.set(None); SNAPSHOT_DC.set(std::ptr::null_mut()); MAG_DC.set(std::ptr::null_mut());
                MAG_BITS.set(std::ptr::null_mut()); FONTS.set([std::ptr::null_mut(); 3]);
                return Err("创建全屏冻结遮罩失败".into());
            }
            OVERLAY.set(overlay);
            // WS_EX_TRANSPARENT：放大预览不拦截鼠标，点击始终落到冻结遮罩上
            let magnifier = CreateWindowExW(
                WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT,
                mag_class.as_ptr(), mag_class.as_ptr(), WS_POPUP,
                0, 0, layout.win_w, layout.win_h, std::ptr::null_mut(), 0, instance, std::ptr::null_mut(),
            );
            MAGNIFIER.set(magnifier);
            SetForegroundWindow(overlay);
            refresh();
            SetTimer(overlay, 1, 16, std::ptr::null_mut());

            let mut msg = MSG::default();
            while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                DispatchMessageW(&msg);
            }

            OVERLAY.set(std::ptr::null_mut());
            MAGNIFIER.set(std::ptr::null_mut());
            SNAPSHOT_DC.set(std::ptr::null_mut());
            MAG_DC.set(std::ptr::null_mut());
            MAG_BITS.set(std::ptr::null_mut());
            FONTS.set([std::ptr::null_mut(); 3]);
            release_fonts();
            SelectObject(snap_dc, snap_old);
            DeleteObject(snap_bitmap);
            DeleteDC(snap_dc);
            SelectObject(mag_dc, mag_old);
            DeleteObject(mag_bitmap);
            DeleteDC(mag_dc);
            rx.recv().map_err(|e| format!("取色结果丢失: {e}"))
        }
    }
}

#[tauri::command]
async fn pick_screen_color() -> Result<Option<[u8; 4]>, String> {
    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(screen_picker::wait_and_pick)
            .await
            .map_err(|e| format!("取色线程失败: {e}"))?
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(None)
    }
}

// Windows 上在同步命令内创建窗口会死锁（wry#583），因此三个创建窗口命令必须为 async。
#[tauri::command]
async fn open_preview_window(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("preview") {
        window.set_focus().map_err(|e| e.to_string())?;
        return Ok(());
    }
    WebviewWindowBuilder::new(&app, "preview", WebviewUrl::App("preview.html".into()))
        .title("Tilingo - 拼接预览")
        .inner_size(720.0, 620.0)
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// 主窗口标题栏（Title Bar）文本：软件名 · 副标题 — 当前画布名
#[tauri::command]
async fn set_main_title(app: AppHandle, doc_name: Option<String>) -> Result<(), String> {
    let base = "Tilingo 拼格 · Pixel Autotile & Map Studio";
    let title = match doc_name {
        Some(name) if !name.is_empty() => format!("{base} — {name}"),
        _ => base.to_string(),
    };
    if let Some(window) = app.get_webview_window("main") {
        window.set_title(&title).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn open_settings_window(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("settings") {
        window.set_focus().map_err(|e| e.to_string())?;
        return Ok(());
    }
    WebviewWindowBuilder::new(&app, "settings", WebviewUrl::App("settings.html".into()))
        .title("Tilingo - 首选项")
        .inner_size(760.0, 520.0)
        .min_inner_size(560.0, 400.0)
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// 模板管理独立窗口：创建与管理模板库（模板自带槽位与邻接位数据）
#[tauri::command]
async fn open_templates_window(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("templates") {
        window.unminimize().map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())?;
        return Ok(());
    }
    WebviewWindowBuilder::new(&app, "templates", WebviewUrl::App("templates.html".into()))
        .title("Tilingo - 模板管理")
        .inner_size(1000.0, 680.0)
        .min_inner_size(560.0, 420.0)
        // Windows 下需让 WebView2 原生处理 HTML5 文件拖放。
        .disable_drag_drop_handler()
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// 仅在模板前端确认可关闭后销毁，避免再次触发 CloseRequested。
#[tauri::command]
async fn close_templates_window(app: AppHandle, close_main: bool) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("templates") {
        window.destroy().map_err(|e| e.to_string())?;
    }
    if let Some(main) = app.get_webview_window("main") {
        if close_main {
            return main.close().map_err(|e| e.to_string());
        }
        main.unminimize().map_err(|e| e.to_string())?;
        main.set_focus().map_err(|e| e.to_string())?;
    }
    Ok(())
}

// 浮动面板：无系统边框、自绘标题栏（D-025）。grab_x / grab_y 为光标在面板内的逻辑像素偏移，
// 给定时窗口按当前光标（桌面物理坐标）定位，使拖出位置与松手位置一致。
#[tauri::command]
async fn open_panel_window(
    app: AppHandle,
    panel: String,
    title: String,
    width: Option<f64>,
    height: Option<f64>,
    grab_x: Option<f64>,
    grab_y: Option<f64>,
    // 恢复布局时使用的窗口左上角（桌面物理坐标，D-026）；不在任何显示器上时忽略
    x: Option<i32>,
    y: Option<i32>,
) -> Result<(), String> {
    // WebviewUrl::App 接收路径部分（PathBuf），查询字符串会被转义，故使用独立静态入口。
    let html = match panel.as_str() {
        "color" => "panel-color.html",
        "layers" => "panel-layers.html",
        "tiles" => "panel-tiles.html",
        "palette" => "panel-palette.html",
        _ => return Err(format!("未知面板: {panel}")),
    };
    let label = format!("panel-{panel}");
    if let Some(window) = app.get_webview_window(&label) {
        window.set_focus().map_err(|e| e.to_string())?;
        return Ok(());
    }
    let window = WebviewWindowBuilder::new(&app, label, WebviewUrl::App(html.into()))
        .title(title)
        .decorations(false)
        .inner_size(width.unwrap_or(300.0), height.unwrap_or(520.0))
        .min_inner_size(200.0, 120.0)
        .visible(false)
        .build()
        .map_err(|e| e.to_string())?;
    if let (Some(gx), Some(gy)) = (grab_x, grab_y) {
        let cursor = app.cursor_position().map_err(|e| e.to_string())?;
        let scale = app
            .monitor_from_point(cursor.x, cursor.y)
            .ok()
            .flatten()
            .map(|m| m.scale_factor())
            .unwrap_or(1.0);
        window
            .set_position(PhysicalPosition::new(
                (cursor.x - gx * scale).round() as i32,
                (cursor.y - gy * scale).round() as i32,
            ))
            .map_err(|e| e.to_string())?;
    } else if let (Some(px), Some(py)) = (x, y) {
        let on_screen = app
            .monitor_from_point(px as f64 + 40.0, py as f64 + 14.0)
            .ok()
            .flatten()
            .is_some();
        if on_screen {
            window
                .set_position(PhysicalPosition::new(px, py))
                .map_err(|e| e.to_string())?;
        }
    }
    window.show().map_err(|e| e.to_string())?;
    window.set_focus().map_err(|e| e.to_string())?;
    emit_panel_geometry(&app, &panel);
    Ok(())
}

const LAYOUT_FILE: &str = "layout.json";
const SETTINGS_FILE: &str = "settings.json";
const SHORTCUTS_FILE: &str = "shortcuts.json";
const PALETTES_FILE: &str = "palettes.json";
const TEMPLATES_FILE: &str = "templates.json";

/// 读取面板布局（D-026）。文件不存在时返回 None，由前端使用默认布局。
#[tauri::command]
fn load_layout(app: AppHandle) -> Result<Option<String>, String> {
    let path = app.path().app_config_dir().map_err(|e| e.to_string())?.join(LAYOUT_FILE);
    match fs::read_to_string(&path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("读取布局失败: {e}")),
    }
}

/// 写入面板布局：先校验为合法 JSON，再写临时文件后替换，避免写到一半损坏原文件。
#[tauri::command]
fn save_layout(app: AppHandle, content: String) -> Result<(), String> {
    serde_json::from_str::<serde_json::Value>(&content).map_err(|e| format!("布局不是合法 JSON: {e}"))?;
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| format!("创建配置目录失败: {e}"))?;
    let tmp = dir.join("layout.json.tmp");
    fs::write(&tmp, content).map_err(|e| format!("写入布局失败: {e}"))?;
    fs::rename(&tmp, dir.join(LAYOUT_FILE)).map_err(|e| format!("替换布局文件失败: {e}"))
}

/// 读取应用设置（D-027）。文件不存在时返回 None，由前端使用默认设置。
#[tauri::command]
fn load_settings(app: AppHandle) -> Result<Option<String>, String> {
    let path = app.path().app_config_dir().map_err(|e| e.to_string())?.join(SETTINGS_FILE);
    match fs::read_to_string(&path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("读取设置失败: {e}")),
    }
}

/// 写入应用设置：先校验为合法 JSON，再写临时文件后替换（与 layout.json 一致）。
#[tauri::command]
fn save_settings(app: AppHandle, content: String) -> Result<(), String> {
    serde_json::from_str::<serde_json::Value>(&content).map_err(|e| format!("设置不是合法 JSON: {e}"))?;
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| format!("创建配置目录失败: {e}"))?;
    let tmp = dir.join("settings.json.tmp");
    fs::write(&tmp, content).map_err(|e| format!("写入设置失败: {e}"))?;
    fs::rename(&tmp, dir.join(SETTINGS_FILE)).map_err(|e| format!("替换设置文件失败: {e}"))
}

/// 读取快捷键配置（D-033）。文件不存在时返回 None，由前端使用默认快捷键。
#[tauri::command]
fn load_shortcuts(app: AppHandle) -> Result<Option<String>, String> {
    let path = app.path().app_config_dir().map_err(|e| e.to_string())?.join(SHORTCUTS_FILE);
    match fs::read_to_string(&path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("读取快捷键配置失败: {e}")),
    }
}

/// 写入快捷键配置：先校验为合法 JSON，再写临时文件后替换（与 settings.json 一致）。
#[tauri::command]
fn save_shortcuts(app: AppHandle, content: String) -> Result<(), String> {
    serde_json::from_str::<serde_json::Value>(&content).map_err(|e| format!("快捷键配置不是合法 JSON: {e}"))?;
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| format!("创建配置目录失败: {e}"))?;
    let tmp = dir.join("shortcuts.json.tmp");
    fs::write(&tmp, content).map_err(|e| format!("写入快捷键配置失败: {e}"))?;
    fs::rename(&tmp, dir.join(SHORTCUTS_FILE)).map_err(|e| format!("替换快捷键配置文件失败: {e}"))
}

/// 读取调色板库（D-037）。文件不存在时返回 None，由前端使用默认色板。
#[tauri::command]
fn load_palettes(app: AppHandle) -> Result<Option<String>, String> {
    let path = app.path().app_config_dir().map_err(|e| e.to_string())?.join(PALETTES_FILE);
    match fs::read_to_string(&path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("读取调色板库失败: {e}")),
    }
}

/// 写入调色板库：先校验 JSON，再写临时文件后替换（与 settings.json 一致）。
#[tauri::command]
fn save_palettes(app: AppHandle, content: String) -> Result<(), String> {
    serde_json::from_str::<serde_json::Value>(&content).map_err(|e| format!("调色板库不是合法 JSON: {e}"))?;
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| format!("创建配置目录失败: {e}"))?;
    let tmp = dir.join("palettes.json.tmp");
    fs::write(&tmp, content).map_err(|e| format!("写入调色板库失败: {e}"))?;
    fs::rename(&tmp, dir.join(PALETTES_FILE)).map_err(|e| format!("替换调色板库文件失败: {e}"))
}

const PNG_SIG: &[u8] = b"\x89PNG\r\n\x1a\n";

/// 模板 id 直接用作文件名，限制为安全字符，避免路径穿越。
fn valid_template_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// 扫描目录中的 `<id>.json` + `<id>.png` 配对，返回按文件名排序的 id。
fn template_pairs(dir: &Path) -> Result<Vec<String>, String> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("读取模板目录失败: {e}")),
    };
    let mut ids = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|e| format!("读取模板项失败: {e}"))?;
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
        if stem == "library" || !valid_template_id(stem) || !dir.join(format!("{stem}.png")).is_file() {
            continue;
        }
        ids.push(stem.to_string());
    }
    ids.sort();
    Ok(ids)
}

/// 用户模板顺序：library.json 的 order 优先，目录中未列入的配对按文件名补在末尾。
fn user_template_ids(dir: &Path) -> Result<Vec<String>, String> {
    let found = template_pairs(dir)?;
    let order_path = dir.join("library.json");
    let mut order: Vec<String> = match fs::read_to_string(&order_path) {
        Ok(text) => {
            let value: serde_json::Value = serde_json::from_str(&text)
                .map_err(|e| format!("模板顺序文件不是合法 JSON: {e}"))?;
            if value.get("version").and_then(|v| v.as_u64()) != Some(2) {
                return Err("模板顺序文件版本不受支持".into());
            }
            value.get("order").and_then(|v| v.as_array())
                .ok_or_else(|| "模板顺序文件缺少 order 字段".to_string())?
                .iter()
                .filter_map(|v| v.as_str().filter(|s| valid_template_id(s)).map(str::to_string))
                .collect()
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(e) => return Err(format!("读取模板顺序文件失败: {e}")),
    };
    let found_set: HashSet<String> = found.iter().cloned().collect();
    order.retain(|id| found_set.contains(id));
    let ordered: HashSet<String> = order.iter().cloned().collect();
    for id in found {
        if !ordered.contains(&id) {
            order.push(id);
        }
    }
    Ok(order)
}

fn template_json(dir: &Path, id: &str) -> Result<String, String> {
    if !valid_template_id(id) {
        return Err("模板 id 不合法".into());
    }
    let path = dir.join(format!("{id}.json"));
    let text = fs::read_to_string(&path).map_err(|e| format!("读取模板元数据失败: {e}"))?;
    serde_json::from_str::<serde_json::Value>(&text).map_err(|e| format!("模板元数据不是合法 JSON: {e}"))?;
    Ok(text)
}

fn template_png(dir: &Path, id: &str) -> Result<Vec<u8>, String> {
    if !valid_template_id(id) {
        return Err("模板 id 不合法".into());
    }
    let bytes = fs::read(dir.join(format!("{id}.png"))).map_err(|e| format!("读取模板图集失败: {e}"))?;
    if !bytes.starts_with(PNG_SIG) {
        return Err("模板图集不是合法 PNG".into());
    }
    Ok(bytes)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, bytes).map_err(|e| format!("写入模板失败: {e}"))?;
    fs::rename(&tmp, path).map_err(|e| format!("替换模板文件失败: {e}"))
}

fn builtin_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    app.path().resolve("templates", BaseDirectory::Resource).map_err(|e| e.to_string())
}

fn user_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(app.path().app_config_dir().map_err(|e| e.to_string())?.join("templates"))
}

/// 读取旧版 templates.json（v1）用于首次启动迁移；文件不存在返回 None。
#[tauri::command]
fn load_templates(app: AppHandle) -> Result<Option<String>, String> {
    let path = app.path().app_config_dir().map_err(|e| e.to_string())?.join(TEMPLATES_FILE);
    match fs::read_to_string(&path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("读取模板库失败: {e}")),
    }
}

/// v1 迁移完成后备份旧 templates.json，避免下次重复迁移。
#[tauri::command]
fn archive_templates_v1(app: AppHandle) -> Result<(), String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    let src = dir.join(TEMPLATES_FILE);
    match fs::rename(&src, dir.join("templates.json.bak")) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("备份旧模板库失败: {e}")),
    }
}

/// 列出内置模板元数据 JSON 字符串（$RESOURCE/templates/，只读）。
#[tauri::command]
fn list_builtin_templates(app: AppHandle) -> Result<Vec<String>, String> {
    template_pairs(&builtin_dir(&app)?)?
        .iter()
        .map(|id| template_json(&builtin_dir(&app)?, id))
        .collect()
}

#[tauri::command]
fn load_builtin_template_png(app: AppHandle, id: String) -> Result<Vec<u8>, String> {
    template_png(&builtin_dir(&app)?, &id)
}

/// 按 library.json 顺序列出用户模板元数据 JSON 字符串。
#[tauri::command]
fn list_user_templates(app: AppHandle) -> Result<Vec<String>, String> {
    let dir = user_dir(&app)?;
    user_template_ids(&dir)?
        .iter()
        .map(|id| template_json(&dir, id))
        .collect()
}

#[tauri::command]
fn load_user_template_png(app: AppHandle, id: String) -> Result<Vec<u8>, String> {
    template_png(&user_dir(&app)?, &id)
}

/// 先写 PNG 再写 JSON（JSON 作为提交标记），两者各自临时文件后替换。
#[tauri::command]
fn save_user_template(app: AppHandle, id: String, json: String, png: Vec<u8>) -> Result<(), String> {
    if !valid_template_id(&id) {
        return Err("模板 id 不合法".into());
    }
    let value: serde_json::Value = serde_json::from_str(&json)
        .map_err(|e| format!("模板元数据不是合法 JSON: {e}"))?;
    if value.get("id").and_then(|v| v.as_str()) != Some(id.as_str()) {
        return Err("模板 id 与文件名不一致".into());
    }
    if !png.starts_with(PNG_SIG) {
        return Err("模板图集不是合法 PNG".into());
    }
    let dir = user_dir(&app)?;
    fs::create_dir_all(&dir).map_err(|e| format!("创建模板目录失败: {e}"))?;
    write_atomic(&dir.join(format!("{id}.png")), &png)?;
    write_atomic(&dir.join(format!("{id}.json")), json.as_bytes())
}

#[tauri::command]
fn delete_user_template(app: AppHandle, id: String) -> Result<(), String> {
    if !valid_template_id(&id) {
        return Err("模板 id 不合法".into());
    }
    let dir = user_dir(&app)?;
    for ext in ["json", "png"] {
        match fs::remove_file(dir.join(format!("{id}.{ext}"))) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("删除模板文件失败: {e}")),
        }
    }
    Ok(())
}

#[tauri::command]
fn save_template_library_order(app: AppHandle, order: Vec<String>) -> Result<(), String> {
    if order.iter().any(|id| !valid_template_id(id)) {
        return Err("模板 id 不合法".into());
    }
    let dir = user_dir(&app)?;
    fs::create_dir_all(&dir).map_err(|e| format!("创建模板目录失败: {e}"))?;
    let content = serde_json::json!({ "version": 2, "order": order }).to_string();
    write_atomic(&dir.join("library.json"), content.as_bytes())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PanelGeometryPayload {
    panel: String,
    /// 窗口左上角，桌面物理坐标
    x: i32,
    y: i32,
    /// 客户区尺寸，逻辑像素
    width: f64,
    height: f64,
}

fn emit_panel_geometry<R: tauri::Runtime>(app: &AppHandle<R>, panel: &str) {
    let Some(window) = app.get_webview_window(&format!("panel-{panel}")) else {
        return;
    };
    let (Ok(pos), Ok(size), Ok(scale)) = (window.outer_position(), window.inner_size(), window.scale_factor()) else {
        return;
    };
    let _ = app.emit_to(
        "main",
        "panel://geometry",
        PanelGeometryPayload {
            panel: panel.to_string(),
            x: pos.x,
            y: pos.y,
            width: size.width as f64 / scale,
            height: size.height as f64 / scale,
        },
    );
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PanelDragPayload {
    panel: String,
    phase: &'static str,
    client_x: f64,
    client_y: f64,
}

/// 开始拖动浮动面板：返回光标相对窗口左上角的物理像素偏移。
#[tauri::command]
fn panel_drag_begin(app: AppHandle, panel: String) -> Result<(f64, f64), String> {
    let window = app
        .get_webview_window(&format!("panel-{panel}"))
        .ok_or_else(|| format!("面板窗口不存在: {panel}"))?;
    let cursor = app.cursor_position().map_err(|e| e.to_string())?;
    let pos = window.outer_position().map_err(|e| e.to_string())?;
    Ok((cursor.x - pos.x as f64, cursor.y - pos.y as f64))
}

/// 拖动浮动面板：按光标移动窗口，并把光标换算为主窗口客户区逻辑坐标经 `panel://drag` 通知主窗口。
#[tauri::command]
fn panel_drag_move(app: AppHandle, panel: String, offset_x: f64, offset_y: f64, drop: bool) -> Result<(), String> {
    let cursor = app.cursor_position().map_err(|e| e.to_string())?;
    if !drop {
        if let Some(window) = app.get_webview_window(&format!("panel-{panel}")) {
            window
                .set_position(PhysicalPosition::new(
                    (cursor.x - offset_x).round() as i32,
                    (cursor.y - offset_y).round() as i32,
                ))
                .map_err(|e| e.to_string())?;
        }
    }
    let main = app.get_webview_window("main").ok_or("主窗口不存在")?;
    let inner = main.inner_position().map_err(|e| e.to_string())?;
    let scale = main.scale_factor().map_err(|e| e.to_string())?;
    let payload = PanelDragPayload {
        panel,
        phase: if drop { "drop" } else { "move" },
        client_x: (cursor.x - inner.x as f64) / scale,
        client_y: (cursor.y - inner.y as f64) / scale,
    };
    app.emit_to("main", "panel://drag", payload).map_err(|e| e.to_string())
}

#[tauri::command]
fn close_panel_window(app: AppHandle, panel: String) -> Result<(), String> {
    let label = format!("panel-{panel}");
    if let Some(window) = app.get_webview_window(&label) {
        window.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

// 系统剪贴板（Win32 原生 API，不新增依赖）：写入 CF_DIB 供其他程序读取，并附自定义格式标记，
// 使回到应用后能判断系统剪贴板是否仍保留本应用的复制内容；外部复制会自动清空标记。
#[cfg(target_os = "windows")]
mod system_clipboard {
    use std::ffi::c_void;
    use std::ptr;
    use std::thread;
    use std::time::Duration;

    type HANDLE = *mut c_void;
    const CF_DIB: u32 = 8;
    const GMEM_MOVEABLE: u32 = 0x0002;
    const MARKER_FORMAT: &str = "TilingoClipboardMarker";

    #[repr(C)]
    struct BITMAPINFOHEADER {
        bi_size: u32,
        bi_width: i32,
        bi_height: i32,
        bi_planes: u16,
        bi_bit_count: u16,
        bi_compression: u32,
        bi_size_image: u32,
        bi_x_pels_per_meter: i32,
        bi_y_pels_per_meter: i32,
        bi_clr_used: u32,
        bi_clr_important: u32,
    }

    #[link(name = "user32")]
    extern "system" {
        fn OpenClipboard(hWnd: HANDLE) -> i32;
        fn CloseClipboard() -> i32;
        fn EmptyClipboard() -> i32;
        fn SetClipboardData(uFormat: u32, hData: HANDLE) -> HANDLE;
        fn GetClipboardData(uFormat: u32) -> HANDLE;
        fn RegisterClipboardFormatW(lpszFormat: *const u16) -> u32;
        fn IsClipboardFormatAvailable(uFormat: u32) -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalAlloc(uFlags: u32, dwBytes: usize) -> HANDLE;
        fn GlobalLock(hMem: HANDLE) -> *mut c_void;
        fn GlobalUnlock(hMem: HANDLE) -> i32;
        fn GlobalFree(hMem: HANDLE) -> HANDLE;
        fn GlobalSize(hMem: HANDLE) -> usize;
    }

    fn marker_format() -> u32 {
        let name: Vec<u16> = MARKER_FORMAT.encode_utf16().chain(Some(0)).collect();
        unsafe { RegisterClipboardFormatW(name.as_ptr()) }
    }

    fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
        const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = Vec::with_capacity(input.len() / 4 * 3);
        let mut acc: u32 = 0;
        let mut bits = 0;
        for &b in input.as_bytes() {
            if b == b'=' { break; }
            let v = TABLE.iter().position(|&c| c == b).ok_or("无效的 base64 数据")? as u32;
            acc = (acc << 6) | v;
            bits += 6;
            if bits >= 8 {
                bits -= 8;
                out.push((acc >> bits) as u8);
            }
        }
        Ok(out)
    }

    fn open_retry(hwnd: HANDLE) -> Result<(), String> {
        for _ in 0..10 {
            if unsafe { OpenClipboard(hwnd) } != 0 { return Ok(()); }
            thread::sleep(Duration::from_millis(15));
        }
        Err("无法打开系统剪贴板".into())
    }

    /// 把 RGBA 像素以 32bpp CF_DIB（自下而上 BGRA）写入系统剪贴板，并写入自定义标记
    pub fn write_pixels(hwnd: HANDLE, rgba_base64: &str, width: u32, height: u32, marker: &str) -> Result<(), String> {
        let rgba = decode_base64(rgba_base64)?;
        if width == 0 || height == 0 || rgba.len() != (width as usize) * (height as usize) * 4 {
            return Err("像素缓冲尺寸无效".into());
        }
        let header = BITMAPINFOHEADER {
            bi_size: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            bi_width: width as i32,
            bi_height: height as i32, // 正值表示自下而上，兼容所有 DIB 读取方
            bi_planes: 1,
            bi_bit_count: 32,
            bi_compression: 0, // BI_RGB
            bi_size_image: 0,
            bi_x_pels_per_meter: 0,
            bi_y_pels_per_meter: 0,
            bi_clr_used: 0,
            bi_clr_important: 0,
        };
        let mut dib = Vec::with_capacity(header.bi_size as usize + rgba.len());
        unsafe {
            let p = &header as *const BITMAPINFOHEADER as *const u8;
            dib.extend_from_slice(std::slice::from_raw_parts(p, header.bi_size as usize));
        }
        for y in (0..height as usize).rev() {
            for x in 0..width as usize {
                let si = (y * width as usize + x) * 4;
                dib.extend_from_slice(&[rgba[si + 2], rgba[si + 1], rgba[si], rgba[si + 3]]);
            }
        }
        let marker_utf16: Vec<u16> = marker.encode_utf16().chain(Some(0)).collect();
        let marker_bytes: Vec<u8> = marker_utf16.iter().flat_map(|c| c.to_le_bytes()).collect();

        unsafe {
            open_retry(hwnd)?;
            if EmptyClipboard() == 0 { CloseClipboard(); return Err("无法清空系统剪贴板".into()); }
            let fmt = marker_format();
            let dib_mem = GlobalAlloc(GMEM_MOVEABLE, dib.len());
            let marker_mem = GlobalAlloc(GMEM_MOVEABLE, marker_bytes.len());
            if dib_mem.is_null() || marker_mem.is_null() {
                if !dib_mem.is_null() { GlobalFree(dib_mem); }
                if !marker_mem.is_null() { GlobalFree(marker_mem); }
                CloseClipboard();
                return Err("无法分配系统剪贴板内存".into());
            }
            let dib_ptr = GlobalLock(dib_mem) as *mut u8;
            ptr::copy_nonoverlapping(dib.as_ptr(), dib_ptr, dib.len());
            GlobalUnlock(dib_mem);
            let marker_ptr = GlobalLock(marker_mem) as *mut u8;
            ptr::copy_nonoverlapping(marker_bytes.as_ptr(), marker_ptr, marker_bytes.len());
            GlobalUnlock(marker_mem);
            if SetClipboardData(CF_DIB, dib_mem).is_null() { GlobalFree(dib_mem); CloseClipboard(); return Err("无法写入 CF_DIB".into()); }
            if SetClipboardData(fmt, marker_mem).is_null() { GlobalFree(marker_mem); CloseClipboard(); return Err("无法写入剪贴板标记".into()); }
            CloseClipboard();
        }
        Ok(())
    }

    /// 读取本应用标记；系统剪贴板被外部程序覆盖时标记消失，返回空串
    pub fn read_marker(hwnd: HANDLE) -> Result<String, String> {
        unsafe {
            open_retry(hwnd)?;
            let fmt = marker_format();
            if fmt == 0 || IsClipboardFormatAvailable(fmt) == 0 { CloseClipboard(); return Ok(String::new()); }
            let h = GetClipboardData(fmt);
            if h.is_null() { CloseClipboard(); return Ok(String::new()); }
            let len = GlobalSize(h) / 2;
            let p = GlobalLock(h) as *const u16;
            let text = if p.is_null() || len == 0 {
                String::new()
            } else {
                String::from_utf16_lossy(std::slice::from_raw_parts(p, len))
                    .trim_end_matches('\0')
                    .to_string()
            };
            GlobalUnlock(h);
            CloseClipboard();
            Ok(text)
        }
    }
}

#[tauri::command]
fn write_clipboard_pixels(window: tauri::Window, rgba_base64: String, width: u32, height: u32, marker: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as *mut std::ffi::c_void;
        system_clipboard::write_pixels(hwnd, &rgba_base64, width, height, &marker)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, rgba_base64, width, height, marker);
        Err("系统剪贴板写入仅支持 Windows".into())
    }
}

#[tauri::command]
fn read_clipboard_marker(window: tauri::Window) -> Result<String, String> {
    #[cfg(target_os = "windows")]
    {
        let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as *mut std::ffi::c_void;
        system_clipboard::read_marker(hwnd)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = window;
        Ok(String::new())
    }
}

/// Windows 下 Alt 物理键权威状态：后台线程每 10ms 读 GetAsyncKeyState(VK_MENU)，状态变化时通知主窗口。
/// 依据：WebView2 将 Alt 作为系统键 / 加速键处理，DOM 的 Alt keydown 可能延迟、keyup 可能丢失；
/// GetAsyncKeyState 读取物理按键状态，不受 WebView2 消息处理影响，且无需全局钩子 DLL（MSDN 要求
/// SetWindowsHookEx 在 dwThreadId=0 时 lpfn 必须位于 DLL 中）。
#[cfg(target_os = "windows")]
mod alt_key_hook {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::OnceLock;
    use std::time::Duration;
    use tauri::{AppHandle, Emitter};

    const VK_MENU: i32 = 0x12;
    const POLL_INTERVAL: Duration = Duration::from_millis(10);

    extern "system" {
        fn GetAsyncKeyState(v_key: i32) -> i16;
    }

    static RUNNING: AtomicBool = AtomicBool::new(false);
    static ALT_HELD: AtomicBool = AtomicBool::new(false);
    static APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();

    pub fn is_alt_held() -> bool {
        ALT_HELD.load(Ordering::Acquire)
    }

    pub fn install(app: AppHandle) {
        if RUNNING.swap(true, Ordering::AcqRel) {
            return;
        }
        let _ = APP_HANDLE.set(app);
        std::thread::spawn(|| {
            while RUNNING.load(Ordering::Acquire) {
                let down = unsafe { (GetAsyncKeyState(VK_MENU) as u16) & 0x8000 != 0 };
                if ALT_HELD.swap(down, Ordering::AcqRel) != down {
                    if let Some(app) = APP_HANDLE.get() {
                        let _ = app.emit_to("main", "alt://state", down);
                    }
                }
                std::thread::sleep(POLL_INTERVAL);
            }
        });
    }

    pub fn uninstall() {
        RUNNING.store(false, Ordering::Release);
    }
}

#[tauri::command]
fn alt_key_held() -> bool {
    #[cfg(target_os = "windows")]
    {
        alt_key_hook::is_alt_held()
    }
    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(recovery::Recovery::default())
        .setup(|app| {
            #[cfg(target_os = "windows")]
            alt_key_hook::install(app.handle().clone());
            Ok(())
        })
        // 所有窗口（含运行时创建的浮动面板 / 预览 / 独立编辑 / 设置窗口）加载完成后注入拦截脚本
        .on_page_load(|webview, payload| {
            if matches!(payload.event(), PageLoadEvent::Finished) {
                let _ = webview.eval(DISABLE_DEFAULT_CONTEXT_MENU);
            }
        })
        .on_window_event(|window, event| {
            // 主窗口销毁会退出整个应用，先让模板窗口检查草稿和正在进行的保存。
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    if let Some(templates) = window.app_handle().get_webview_window("templates") {
                        api.prevent_close();
                        let _ = templates.unminimize();
                        let _ = templates.set_focus();
                        let _ = window.app_handle().emit_to("templates", "templates://close-request", true);
                    } else {
                        api.prevent_close();
                        let _ = window.emit("canvas://exit", ());
                    }
                }
            }
            if window.label() == "templates" {
                match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        let _ = window.app_handle().emit_to("templates", "templates://close-request", false);
                    }
                    WindowEvent::Destroyed => {
                        let _ = window.app_handle().emit_to("main", "templates://closed", ());
                    }
                    _ => {}
                }
            }
            // 浮动面板窗口销毁时通知主窗口，由主窗口判定是已停靠还是被关闭（D-025）
            if let Some(panel) = window.label().strip_prefix("panel-") {
                match event {
                    WindowEvent::Destroyed => {
                        let _ = window.app_handle().emit_to("main", "panel://closed", panel.to_string());
                    }
                    // 浮动窗口移动或缩放后上报几何信息，供主窗口持久化布局（D-026）
                    WindowEvent::Moved(_) | WindowEvent::Resized(_) => emit_panel_geometry(window.app_handle(), panel),
                    _ => {}
                }
            }
            // 主窗口关闭即退出整个应用，所属子窗口一并关闭（Tauri 默认最后一个窗口关闭才退出）
            if window.label() == "main" && matches!(event, WindowEvent::Destroyed) {
                let app = window.app_handle();
                for (label, child) in app.webview_windows() {
                    if label != "main" {
                        let _ = child.close();
                    }
                }
                app.exit(0);
            }
        })
        .invoke_handler(tauri::generate_handler![
            recovery::recovery_list,
            recovery::recovery_read,
            recovery::recovery_write,
            recovery::recovery_release,
            save_document,
            save_png,
            file_dialog::choose_file,
            file_dialog::finish_exit,
            load_document,
            document_saved,
            pick_screen_color,
            open_preview_window,
            open_settings_window,
            open_templates_window,
            close_templates_window,
            set_main_title,
            open_panel_window,
            close_panel_window,
            panel_drag_begin,
            panel_drag_move,
            load_layout,
            save_layout,
            load_settings,
            save_settings,
            load_shortcuts,
            save_shortcuts,
            load_palettes,
            save_palettes,
            load_templates,
            archive_templates_v1,
            list_builtin_templates,
            load_builtin_template_png,
            list_user_templates,
            load_user_template_png,
            save_user_template,
            delete_user_template,
            save_template_library_order,
            write_clipboard_pixels,
            read_clipboard_marker,
            alt_key_held
        ])
        .run(tauri::generate_context!())
        .expect("Tilingo 应用启动失败");
    #[cfg(target_os = "windows")]
    alt_key_hook::uninstall();
}

#[cfg(test)]
mod document_tests {
    use super::*;

    #[test]
    fn png_roundtrip_and_invalid_write_preserves_original() {
        let dir = std::env::temp_dir().join(format!("tilingo-test-{}-{:?}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("拼格.png").to_string_lossy().into_owned();
        let png = include_bytes!("../resources/templates/builtin-tile16.png");
        save_png(path.clone(), png.to_vec()).unwrap();
        assert!(save_png(path.clone(), b"iVBORw0KGgo=".to_vec()).is_err());
        assert_eq!(fs::read(&path).unwrap(), png);
        let blank = include_bytes!("../resources/templates/builtin-blank.png");
        save_png(path.clone(), blank.to_vec()).unwrap();
        assert_eq!(fs::read(&path).unwrap(), blank);
        fs::remove_file(path).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
