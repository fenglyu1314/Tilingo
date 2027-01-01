#[cfg(windows)]
mod native {
    use std::ffi::c_void;
    type Handle = *mut c_void;

    // OPENFILENAMEW，保留尾部的保留字段以匹配 Windows SDK 布局。
    #[repr(C)]
    struct OpenFileName {
        size: u32,
        owner: Handle,
        instance: Handle,
        filter: *const u16,
        custom: *mut u16,
        custom_len: u32,
        index: u32,
        file: *mut u16,
        capacity: u32,
        title_buf: *mut u16,
        title_len: u32,
        dir: *const u16,
        title: *const u16,
        flags: u32,
        offset: u16,
        extension: u16,
        default_ext: *const u16,
        data: isize,
        hook: Handle,
        template: *const u16,
        reserved: Handle,
        reserved_num: u32,
        flags_ex: u32,
    }

    #[link(name = "comdlg32")]
    extern "system" {
        fn GetSaveFileNameW(info: *mut OpenFileName) -> i32;
        fn GetOpenFileNameW(info: *mut OpenFileName) -> i32;
        fn CommDlgExtendedError() -> u32;
    }

    pub fn choose(owner: Handle, kind: &str, name: &str) -> Result<Option<String>, String> {
        let (label, ext) = match kind {
            "png" => ("PNG 图片\0*.png\0\0", "png\0"),
            "save" | "open" => ("Tilingo 工程\0*.tilingo\0\0", "tilingo\0"),
            _ => return Err("未知文件类型".into()),
        };
        let filter: Vec<u16> = label.encode_utf16().collect();
        let ext: Vec<u16> = ext.encode_utf16().collect();
        let mut buffer = vec![0u16; 32768];
        let initial: Vec<u16> = name.encode_utf16().collect();
        if initial.len() >= buffer.len() || initial.contains(&0) {
            return Err("文件名无效".into());
        }
        buffer[..initial.len()].copy_from_slice(&initial);
        // 所有可选指针为空。缓冲区、过滤器和扩展名在同步调用结束前均有效。
        let mut info: OpenFileName = unsafe { std::mem::zeroed() };
        info.size = std::mem::size_of::<OpenFileName>() as u32;
        info.owner = owner;
        info.filter = filter.as_ptr();
        info.index = 1;
        info.file = buffer.as_mut_ptr();
        info.capacity = buffer.len() as u32;
        info.default_ext = ext.as_ptr();
        // EXPLORER | NOCHANGEDIR | PATHMUSTEXIST | HIDEREADONLY | FILEMUSTEXIST / OVERWRITEPROMPT
        info.flags = 0x80000 | 8 | 0x800 | 4 | if kind == "open" { 0x1000 } else { 2 };
        let ok = unsafe {
            if kind == "open" {
                GetOpenFileNameW(&mut info)
            } else {
                GetSaveFileNameW(&mut info)
            }
        };
        if ok == 0 {
            let code = unsafe { CommDlgExtendedError() };
            return if code == 0 {
                Ok(None)
            } else {
                Err(format!("文件选择失败 ({code:#x})"))
            };
        }
        let end = buffer.iter().position(|v| *v == 0).ok_or("无效路径")?;
        String::from_utf16(&buffer[..end])
            .map(Some)
            .map_err(|e| e.to_string())
    }
}

#[tauri::command]
pub async fn choose_file(
    window: tauri::Window,
    kind: String,
    name: String,
) -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        let owner = window.hwnd().map_err(|e| e.to_string())?.0 as usize;
        tauri::async_runtime::spawn_blocking(move || native::choose(owner as _, &kind, &name))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    Err("当前平台尚未支持文件选择".into())
}

#[tauri::command]
pub async fn finish_exit(window: tauri::Window) -> Result<(), String> {
    if window.label() != "main" {
        return Err("仅主窗口可退出".into());
    }
    window.destroy().map_err(|e| e.to_string())
}
