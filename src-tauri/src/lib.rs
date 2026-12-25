use std::fs;
use std::path::Path;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

#[tauri::command]
fn save_document(path: String, content: String) -> Result<(), String> {
    let target = Path::new(&path);
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
        }
    }
    fs::write(target, content).map_err(|e| format!("保存文件失败: {e}"))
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

#[tauri::command]
async fn open_tile_editor_window(app: AppHandle, tile_name: String) -> Result<(), String> {
    let title = format!("Tilingo - 独立编辑：{tile_name}");
    if let Some(window) = app.get_webview_window("tile-editor") {
        window.set_title(&title).map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())?;
        return Ok(());
    }
    WebviewWindowBuilder::new(&app, "tile-editor", WebviewUrl::App("tile-editor.html".into()))
        .title(title)
        .inner_size(640.0, 560.0)
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
async fn open_panel_window(app: AppHandle, panel: String, title: String) -> Result<(), String> {
    // WebviewUrl::App 接收路径部分（PathBuf），查询字符串会被转义，故使用独立静态入口。
    let html = match panel.as_str() {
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
    WebviewWindowBuilder::new(&app, label, WebviewUrl::App(html.into()))
        .title(title)
        .inner_size(300.0, 520.0)
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn close_panel_window(app: AppHandle, panel: String) -> Result<(), String> {
    let label = format!("panel-{panel}");
    if let Some(window) = app.get_webview_window(&label) {
        window.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .on_window_event(|window, event| {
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
            save_document,
            load_document,
            document_saved,
            open_preview_window,
            open_tile_editor_window,
            open_panel_window,
            close_panel_window
        ])
        .run(tauri::generate_context!())
        .expect("Tilingo 应用启动失败");
}
