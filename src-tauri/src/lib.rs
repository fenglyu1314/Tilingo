use std::fs;
use std::path::Path;
use tauri::Emitter;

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
fn document_saved(app: tauri::AppHandle, path: String) -> Result<(), String> {
    app.emit("document://saved", path)
        .map_err(|e| format!("发送事件失败: {e}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            save_document,
            load_document,
            document_saved
        ])
        .run(tauri::generate_context!())
        .expect("Tilingo 应用启动失败");
}
