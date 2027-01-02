//! 原生启动窗口与屏幕取色器共享的 Win32/GDI 声明。
use std::ffi::c_void;

pub(crate) type HANDLE = *mut c_void;
pub(crate) type HDC = HANDLE;
pub(crate) type HWND = HANDLE;
pub(crate) type HGDIOBJ = HANDLE;
pub(crate) type HINSTANCE = HANDLE;

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct POINT {
    pub(crate) x: i32,
    pub(crate) y: i32,
}
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct SIZE {
    pub(crate) cx: i32,
    pub(crate) cy: i32,
}
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct RECT {
    pub(crate) left: i32,
    pub(crate) top: i32,
    pub(crate) right: i32,
    pub(crate) bottom: i32,
}
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct MSG {
    pub(crate) hwnd: HWND,
    pub(crate) message: u32,
    pub(crate) w_param: usize,
    pub(crate) l_param: isize,
    pub(crate) time: u32,
    pub(crate) pt: POINT,
    pub(crate) private: u32,
}
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct PAINTSTRUCT {
    pub(crate) hdc: HDC,
    pub(crate) f_erase: i32,
    pub(crate) rc_paint: RECT,
    pub(crate) f_restore: i32,
    pub(crate) f_inc_update: i32,
    pub(crate) reserved: [u8; 32],
}
#[repr(C)]
#[derive(Clone, Copy)]
pub(crate) struct WNDCLASSW {
    pub(crate) style: u32,
    pub(crate) lpfn_wnd_proc: usize,
    pub(crate) cb_cls_extra: i32,
    pub(crate) cb_wnd_extra: i32,
    pub(crate) h_instance: HINSTANCE,
    pub(crate) h_icon: HGDIOBJ,
    pub(crate) h_cursor: HGDIOBJ,
    pub(crate) hbr_background: HGDIOBJ,
    pub(crate) lpsz_menu_name: *const u16,
    pub(crate) lpsz_class_name: *const u16,
}
#[repr(C)]
#[derive(Clone, Copy)]
pub(crate) struct BITMAPINFOHEADER {
    pub(crate) bi_size: u32,
    pub(crate) bi_width: i32,
    pub(crate) bi_height: i32,
    pub(crate) bi_planes: u16,
    pub(crate) bi_bit_count: u16,
    pub(crate) bi_compression: u32,
    pub(crate) bi_size_image: u32,
    pub(crate) bi_x_pels_per_meter: i32,
    pub(crate) bi_y_pels_per_meter: i32,
    pub(crate) bi_clr_used: u32,
    pub(crate) bi_clr_important: u32,
}
#[repr(C)]
#[derive(Clone, Copy)]
pub(crate) struct BITMAPINFO {
    pub(crate) bmi_header: BITMAPINFOHEADER,
    pub(crate) bmi_colors: [u32; 1],
}
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct MONITORINFO {
    pub(crate) cb_size: u32,
    pub(crate) rc_monitor: RECT,
    pub(crate) rc_work: RECT,
    pub(crate) dw_flags: u32,
}

#[link(name = "user32")]
extern "system" {
    pub(crate) fn GetDC(hWnd: HWND) -> HDC;
    pub(crate) fn ReleaseDC(hWnd: HWND, hDC: HDC) -> i32;
    pub(crate) fn SetCapture(hWnd: HWND) -> HWND;
    pub(crate) fn ReleaseCapture() -> i32;
    pub(crate) fn GetCursorPos(lpPoint: *mut POINT) -> i32;
    pub(crate) fn GetAsyncKeyState(vKey: i32) -> i16;
    pub(crate) fn GetSystemMetrics(nIndex: i32) -> i32;
    pub(crate) fn GetModuleHandleW(lpModuleName: *const u16) -> HINSTANCE;
    pub(crate) fn LoadCursorW(hInstance: HINSTANCE, lpCursorName: *const u16) -> HGDIOBJ;
    pub(crate) fn RegisterClassW(lpWndClass: *const WNDCLASSW) -> u16;
    pub(crate) fn CreateWindowExW(
        dwExStyle: u32,
        lpClassName: *const u16,
        lpWindowName: *const u16,
        dwStyle: u32,
        x: i32,
        y: i32,
        nWidth: i32,
        nHeight: i32,
        hwndParent: HWND,
        hMenu: isize,
        hInstance: HINSTANCE,
        lpParam: *mut c_void,
    ) -> HWND;
    pub(crate) fn DestroyWindow(hWnd: HWND) -> i32;
    pub(crate) fn DefWindowProcW(hWnd: HWND, msg: u32, wParam: usize, lParam: isize) -> isize;
    pub(crate) fn GetMessageW(
        lpMsg: *mut MSG,
        hWnd: HWND,
        wMsgFilterMin: u32,
        wMsgFilterMax: u32,
    ) -> i32;
    pub(crate) fn DispatchMessageW(lpMsg: *const MSG) -> isize;
    pub(crate) fn SetTimer(
        hWnd: HWND,
        nIDEvent: usize,
        uElapse: u32,
        lpTimerFunc: *mut c_void,
    ) -> usize;
    pub(crate) fn KillTimer(hWnd: HWND, nIDEvent: usize) -> i32;
    pub(crate) fn UpdateLayeredWindow(
        hWnd: HWND,
        hdcDst: HDC,
        pptDst: *const POINT,
        psize: *const SIZE,
        hdcSrc: HDC,
        pptSrc: *const POINT,
        crKey: u32,
        pblend: *const c_void,
        dwFlags: u32,
    ) -> i32;
    pub(crate) fn ShowWindow(hWnd: HWND, nCmdShow: i32) -> i32;
    pub(crate) fn SetWindowPos(
        hWnd: HWND,
        hWndInsertAfter: HWND,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        uFlags: u32,
    ) -> i32;
    pub(crate) fn SetForegroundWindow(hWnd: HWND) -> i32;
    pub(crate) fn FillRect(hDC: HDC, lprc: *const RECT, hbr: HGDIOBJ) -> i32;
    pub(crate) fn MonitorFromPoint(pt: POINT, dwFlags: u32) -> HANDLE;
    pub(crate) fn GetMonitorInfoW(hMonitor: HANDLE, lpmi: *mut MONITORINFO) -> i32;
    pub(crate) fn GetDpiForSystem() -> u32;
    pub(crate) fn GetStockObject(i: i32) -> HGDIOBJ;
    pub(crate) fn BeginPaint(hWnd: HWND, lpPaint: *mut PAINTSTRUCT) -> HDC;
    pub(crate) fn EndPaint(hWnd: HWND, lpPaint: *const PAINTSTRUCT) -> i32;
    pub(crate) fn PostQuitMessage(nExitCode: i32);
    pub(crate) fn CreateCompatibleDC(hdc: HDC) -> HDC;
    pub(crate) fn DeleteDC(hdc: HDC) -> i32;
    pub(crate) fn SelectObject(hdc: HDC, h: HGDIOBJ) -> HGDIOBJ;
    pub(crate) fn DeleteObject(h: HGDIOBJ) -> i32;
    pub(crate) fn SetBkMode(hdc: HDC, mode: i32) -> i32;
    pub(crate) fn SetTextColor(hdc: HDC, color: u32) -> u32;
    pub(crate) fn TextOutW(hdc: HDC, x: i32, y: i32, lpString: *const u16, cString: i32) -> i32;
    pub(crate) fn CreatePen(style: i32, width: i32, color: u32) -> HGDIOBJ;
    pub(crate) fn CreateSolidBrush(color: u32) -> HGDIOBJ;
    pub(crate) fn Rectangle(hdc: HDC, left: i32, top: i32, right: i32, bottom: i32) -> i32;
}
#[link(name = "gdi32")]
extern "system" {
    pub(crate) fn GetPixel(hdc: HDC, x: i32, y: i32) -> u32;
    pub(crate) fn CreateDIBSection(
        hdc: HDC,
        pbmi: *const BITMAPINFO,
        usage: u32,
        ppvBits: *mut *mut c_void,
        hSection: HANDLE,
        offset: u32,
    ) -> HGDIOBJ;
    pub(crate) fn BitBlt(
        hdcDest: HDC,
        xDest: i32,
        yDest: i32,
        wDest: i32,
        hDest: i32,
        hdcSrc: HDC,
        xSrc: i32,
        ySrc: i32,
        rop: u32,
    ) -> i32;
    pub(crate) fn StretchBlt(
        hdcDest: HDC,
        xDest: i32,
        yDest: i32,
        wDest: i32,
        hDest: i32,
        hdcSrc: HDC,
        xSrc: i32,
        ySrc: i32,
        wSrc: i32,
        hSrc: i32,
        rop: u32,
    ) -> i32;
    pub(crate) fn PatBlt(hdc: HDC, x: i32, y: i32, w: i32, h: i32, dwRop: u32) -> i32;
    pub(crate) fn SetStretchBltMode(hdc: HDC, mode: i32) -> i32;
    pub(crate) fn SetTextAlign(hdc: HDC, align: u32) -> u32;
    pub(crate) fn GdiFlush() -> i32;
    pub(crate) fn CreateFontW(
        cHeight: i32,
        cWidth: i32,
        cEscapement: i32,
        cOrientation: i32,
        cWeight: i32,
        bItalic: u32,
        bUnderline: u32,
        bStrikeOut: u32,
        iCharSet: u32,
        iOutPrecision: u32,
        iClipPrecision: u32,
        iQuality: u32,
        iPitchAndFamily: u32,
        pszFaceName: *const u16,
    ) -> HGDIOBJ;
}

pub(crate) unsafe fn fill(dc: HDC, left: i32, top: i32, right: i32, bottom: i32, color: u32) {
    let brush = CreateSolidBrush(color);
    let rc = RECT {
        left,
        top,
        right,
        bottom,
    };
    FillRect(dc, &rc, brush);
    DeleteObject(brush);
}

pub(crate) unsafe fn text(dc: HDC, x: i32, y: i32, font: HGDIOBJ, color: u32, s: &str) {
    let wide: Vec<u16> = s.encode_utf16().collect();
    let old = SelectObject(dc, font);
    SetTextColor(dc, color);
    TextOutW(dc, x, y, wide.as_ptr(), wide.len() as i32);
    SelectObject(dc, old);
}
