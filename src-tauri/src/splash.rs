use super::{Startup, STEPS};
use crate::win32::*;
use std::{
    cell::RefCell,
    mem::size_of,
    ptr::{null, null_mut},
    sync::mpsc::{Receiver, RecvTimeoutError},
    time::{Duration, Instant},
};

#[link(name = "user32")]
extern "system" {
    fn LoadImageW(
        instance: HINSTANCE,
        name: *const u16,
        kind: u32,
        cx: i32,
        cy: i32,
        flags: u32,
    ) -> HANDLE;
    fn DrawIconEx(
        dc: HDC,
        x: i32,
        y: i32,
        icon: HANDLE,
        cx: i32,
        cy: i32,
        frame: u32,
        brush: HGDIOBJ,
        flags: u32,
    ) -> i32;
    fn DestroyIcon(icon: HANDLE) -> i32;
    fn PeekMessageW(msg: *mut MSG, window: HWND, min: u32, max: u32, remove: u32) -> i32;
    fn SetThreadDpiAwarenessContext(ctx: isize) -> isize;
    fn GetDpiForWindow(window: HWND) -> u32;
    fn InvalidateRect(window: HWND, rect: *const RECT, erase: i32) -> i32;
    fn UpdateWindow(window: HWND) -> i32;
    fn MessageBoxW(hwnd: HWND, text: *const u16, title: *const u16, flags: u32) -> i32;
}
#[link(name = "gdi32")]
extern "system" {
    fn RectVisible(dc: HDC, rect: *const RECT) -> i32;
    fn StretchDIBits(
        dc: HDC,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        sx: i32,
        sy: i32,
        sw: i32,
        sh: i32,
        bits: *const u8,
        info: *const BITMAPINFO,
        usage: u32,
        rop: u32,
    ) -> i32;
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}
pub(super) fn alert(message: &str) {
    unsafe {
        MessageBoxW(
            null_mut(),
            wide(message).as_ptr(),
            wide("Tilingo 拼格").as_ptr(),
            0x10,
        );
    }
}

const WIDTH: i32 = 640;
const HEIGHT: i32 = 380;
const SIDE: i32 = 248;
const ART_W: i32 = 576;
const ART_H: i32 = 384;
const WM_PAINT: u32 = 15;
const WS_POPUP: u32 = 0x80000000;
const WS_EX_TOOLWINDOW: u32 = 0x80;

fn illustration() -> Option<Vec<u8>> {
    let mut reader = png::Decoder::new(std::io::Cursor::new(
        &include_bytes!("../resources/Studio.png")[..],
    ))
    .read_info()
    .ok()?;
    if reader.info().size() != (ART_W as u32, ART_H as u32) {
        return None;
    }
    let mut data = vec![0; reader.output_buffer_size()?];
    let info = reader.next_frame(&mut data).ok()?;
    if info.color_type != png::ColorType::Rgb || info.bit_depth != png::BitDepth::Eight {
        return None;
    }
    for p in data.chunks_exact_mut(3) {
        p.swap(0, 2);
    }
    Some(data)
}

struct View {
    scale: f64,
    art: Option<Vec<u8>>,
    completed: usize,
    status: String,
}
thread_local! {
    static VIEW: RefCell<View> = RefCell::new(View {
        scale:1., art:None, completed:0, status:"正在初始化图形环境…".into(),
    });
}

impl View {
    fn px(&self, v: i32) -> i32 {
        (v as f64 * self.scale).round() as i32
    }
    unsafe fn draw(&self, dc: HDC) {
        let p = |v| self.px(v);
        let rect = |x, y, w, h, c| fill(dc, p(x), p(y), p(x + w), p(y + h), c);
        rect(0, 0, WIDTH, HEIGHT, 0x1e1816);
        if let Some(data) = &self.art {
            let info = BITMAPINFO {
                bmi_header: BITMAPINFOHEADER {
                    bi_size: size_of::<BITMAPINFOHEADER>() as u32,
                    bi_width: ART_W,
                    bi_height: -ART_H,
                    bi_planes: 1,
                    bi_bit_count: 24,
                    ..std::mem::zeroed()
                },
                bmi_colors: [0],
            };
            // 按完整高度裁切，保留右侧工作室与瀑布。24 位源图每行已按 DWORD 对齐。
            let crop = (WIDTH - SIDE) * ART_H / HEIGHT;
            SetStretchBltMode(dc, 3);
            StretchDIBits(
                dc,
                p(SIDE),
                0,
                p(WIDTH) - p(SIDE),
                p(HEIGHT),
                ART_W - crop - 24,
                0,
                crop,
                ART_H,
                data.as_ptr(),
                &info,
                0,
                0x00CC0020,
            );
        }
        let gold = 0x50b9f3;
        let muted = 0xad998e;
        // 与任务栏和资源管理器共用 Tauri 打包的应用图标，仅在标识区域重绘时加载。
        let bounds = RECT {
            left: p(28),
            top: p(24),
            right: p(76),
            bottom: p(72),
        };
        if RectVisible(dc, &bounds) != 0 {
            let size = p(48);
            let resource = tauri::utils::platform::WINDOWS_APP_ICON_RESOURCE_ID;
            let icon = LoadImageW(
                GetModuleHandleW(null()),
                resource as usize as *const u16,
                1,
                size,
                size,
                0,
            );
            if !icon.is_null() {
                DrawIconEx(
                    dc,
                    bounds.left,
                    bounds.top,
                    icon,
                    size,
                    size,
                    0,
                    null_mut(),
                    3,
                );
                DestroyIcon(icon);
            }
        }
        SetBkMode(dc, 1);
        let label = |x, y, h, weight, color, s: &str, face: &str| {
            let font = CreateFontW(
                -p(h),
                0,
                0,
                0,
                weight,
                0,
                0,
                0,
                1,
                0,
                0,
                5,
                0,
                wide(face).as_ptr(),
            );
            text(dc, p(x), p(y), font, color, s);
            DeleteObject(font);
        };
        label(25, 83, 46, 700, 0xf7f4f2, "Tilingo", "Segoe UI");
        label(28, 149, 17, 600, gold, "拼格", "Microsoft YaHei UI");
        label(
            28,
            181,
            14,
            400,
            0xd3c3b8,
            "Pixel Art & Tile Studio",
            "Segoe UI",
        );
        label(
            28,
            267,
            13,
            400,
            0xece6e3,
            &self.status,
            "Microsoft YaHei UI",
        );
        for i in 0..STEPS {
            rect(
                28 + i as i32 * 24,
                301,
                21,
                4,
                if i < self.completed { gold } else { 0x443831 },
            );
        }
        label(
            28,
            336,
            12,
            400,
            muted,
            concat!("Version ", env!("CARGO_PKG_VERSION")),
            "Segoe UI",
        );
        label(158, 336, 12, 400, muted, "© Tilingo", "Segoe UI");
    }
}

extern "system" fn proc(hwnd: HWND, msg: u32, w: usize, l: isize) -> isize {
    unsafe {
        if msg == WM_PAINT {
            let mut paint = PAINTSTRUCT::default();
            let dc = BeginPaint(hwnd, &mut paint);
            VIEW.with(|view| view.borrow().draw(dc));
            EndPaint(hwnd, &paint);
            return 0;
        }
        DefWindowProcW(hwnd, msg, w, l)
    }
}

unsafe fn create() -> HWND {
    SetThreadDpiAwarenessContext(-4);
    let instance = GetModuleHandleW(null());
    let name = wide("TilingoStartup");
    let class = WNDCLASSW {
        lpfn_wnd_proc: proc as *const () as usize,
        h_instance: instance,
        h_cursor: LoadCursorW(null_mut(), 32512usize as *const u16),
        lpsz_class_name: name.as_ptr(),
        ..std::mem::zeroed()
    };
    if RegisterClassW(&class) == 0 {
        return null_mut();
    }
    let mut point = POINT::default();
    GetCursorPos(&mut point);
    let mut monitor = MONITORINFO {
        cb_size: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    if GetMonitorInfoW(MonitorFromPoint(point, 2), &mut monitor) == 0 {
        return null_mut();
    }
    let r = monitor.rc_work;
    let hwnd = CreateWindowExW(
        WS_EX_TOOLWINDOW,
        name.as_ptr(),
        wide("Tilingo 拼格").as_ptr(),
        WS_POPUP,
        r.left,
        r.top,
        1,
        1,
        null_mut(),
        0,
        instance,
        null_mut(),
    );
    if hwnd.is_null() {
        return hwnd;
    }
    let scale = (GetDpiForWindow(hwnd).max(96) as f64 / 96.)
        .min((r.right - r.left) as f64 / WIDTH as f64)
        .min((r.bottom - r.top) as f64 / HEIGHT as f64);
    let (width, height) = VIEW.with(|view| {
        let mut view = view.borrow_mut();
        view.scale = scale;
        view.art = illustration();
        (view.px(WIDTH), view.px(HEIGHT))
    });
    SetWindowPos(
        hwnd,
        null_mut(),
        r.left + (r.right - r.left - width) / 2,
        r.top + (r.bottom - r.top - height) / 2,
        width,
        height,
        0x10,
    );
    ShowWindow(hwnd, 4);
    UpdateWindow(hwnd);
    hwnd
}

pub(super) fn run(rx: Receiver<(usize, String)>, guard: Startup) {
    let mut last = Instant::now();
    // 窗口和 GDI 对象只在创建它们的线程访问。创建失败时仍保留超时保护。
    unsafe {
        let hwnd = create();
        let mut msg = MSG::default();
        loop {
            while PeekMessageW(&mut msg, null_mut(), 0, 0, 1) != 0 {
                DispatchMessageW(&msg);
            }
            match rx.recv_timeout(Duration::from_millis(25)) {
                Ok((step, status)) => {
                    last = Instant::now();
                    let area = VIEW.with(|view| {
                        let mut view = view.borrow_mut();
                        view.completed = step;
                        view.status = status;
                        RECT {
                            left: 0,
                            top: view.px(260),
                            right: view.px(SIDE),
                            bottom: view.px(317),
                        }
                    });
                    if !hwnd.is_null() {
                        InvalidateRect(hwnd, &area, 0);
                        UpdateWindow(hwnd);
                    }
                }
                Err(RecvTimeoutError::Disconnected) => break,
                Err(RecvTimeoutError::Timeout) => {
                    if last.elapsed() > Duration::from_secs(45) && guard.finish() {
                        if !hwnd.is_null() {
                            DestroyWindow(hwnd);
                        }
                        super::fail("启动长时间未完成，请重新打开 Tilingo。若问题持续，请检查 WebView2 运行环境。");
                    }
                }
            }
        }
        if !hwnd.is_null() {
            DestroyWindow(hwnd);
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn splash_asset_matches_dib() {
        assert_eq!(super::illustration().unwrap().len(), 576 * 384 * 3);
    }
}
