use crate::project;
use serde::Serialize;
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::ipc::{Request, Response};
use tauri::{AppHandle, Manager};

#[derive(Default)]
pub struct Recovery(Mutex<HashMap<String, File>>);

#[derive(Serialize)]
pub struct Candidate {
    id: String,
    name: String,
    modified: u64,
}

fn directory(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("recovery");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn target(dir: &Path, id: &str) -> Result<PathBuf, String> {
    if !super::valid_template_id(id) {
        return Err("恢复副本编号无效".into());
    }
    Ok(dir.join(format!("{id}.tilingo")))
}

// 单独锁定旁文件，替换工程文件 时锁仍然有效，进程异常退出后可重新获取。
fn lease(path: &Path) -> Result<File, String> {
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path.with_extension("lock"))
        .map_err(|e| e.to_string())?;
    file.try_lock()
        .map_err(|e| format!("恢复副本已占用或无法锁定: {e}"))?;
    Ok(file)
}

impl Recovery {
    fn list(&self, dir: &Path) -> Result<Vec<Candidate>, String> {
        let mut found = Vec::new();
        for file in fs::read_dir(dir).map_err(|e| e.to_string())? {
            let path = file.map_err(|e| e.to_string())?.path();
            if path.extension().and_then(|s| s.to_str()) != Some("tilingo") {
                continue;
            }
            let Some(id) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            if target(dir, id).is_err() || !path.is_file() || path.is_symlink() {
                continue;
            }
            let Ok(_guard) = lease(&path) else {
                continue;
            };
            let modified = fs::metadata(&path)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_millis() as u64);
            let name = project::inspect(&path)
                .ok()
                .filter(|h| h.id == id)
                .map_or_else(|| format!("无法读取 · {id}"), |h| h.name);
            found.push(Candidate {
                id: id.to_owned(),
                name,
                modified,
            });
        }
        found.sort_by_key(|c| std::cmp::Reverse(c.modified));
        Ok(found)
    }

    fn write(&self, dir: &Path, id: String, content: &[u8]) -> Result<(), String> {
        let path = target(dir, &id)?;
        let mut locks = self.0.lock().map_err(|e| e.to_string())?;
        if !locks.contains_key(&id) {
            let lock = lease(&path)?;
            if path.exists() {
                return Err("恢复副本已存在，请先恢复".into());
            }
            locks.insert(id.clone(), lock);
        }
        project::write(&path, Some(&id), content)
    }

    fn read(&self, dir: &Path, id: String) -> Result<Vec<u8>, String> {
        let path = target(dir, &id)?;
        let mut locks = self.0.lock().map_err(|e| e.to_string())?;
        let lock = lease(&path)?;
        if path.is_symlink() {
            return Err("恢复路径无效".into());
        }
        let text = project::read(&path, Some(&id))?;
        locks.insert(id, lock);
        Ok(text)
    }

    fn release(&self, dir: &Path, id: &str, discard: bool) -> Result<(), String> {
        let path = target(dir, id)?;
        let mut locks = self.0.lock().map_err(|e| e.to_string())?;
        if discard {
            let _temporary = if locks.contains_key(id) {
                None
            } else {
                Some(lease(&path)?)
            };
            match fs::remove_file(&path) {
                Ok(()) => (),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
                Err(e) => return Err(e.to_string()),
            }
        }
        locks.remove(id);
        if discard {
            let _ = fs::remove_file(path.with_extension("lock"));
        }
        Ok(())
    }
}

#[tauri::command]
pub async fn recovery_list(app: AppHandle) -> Result<Vec<Candidate>, String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<Recovery>().list(&directory(&app)?))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn recovery_write(app: AppHandle, request: Request<'_>) -> Result<(), String> {
    let (id, data) = project::snapshot(&request, "x-tilingo-id")?;
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Recovery>().write(&directory(&app)?, id, &data)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn recovery_read(app: AppHandle, id: String) -> Result<Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Recovery>()
            .read(&directory(&app)?, id)
            .map(Response::new)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn recovery_release(app: AppHandle, id: String, discard: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Recovery>()
            .release(&directory(&app)?, &id, discard)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recovery_roundtrip() {
        let dir = std::env::temp_dir().join(format!(
            "tilingo-recovery-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&dir).unwrap();
        let a = Recovery::default();
        let b = Recovery::default();
        let id = "canvas-1";
        let text = project::test_frame("初稿", &[1, 2, 3, 0]);
        assert!(target(&dir, "../outside").is_err());
        a.write(&dir, id.into(), &text).unwrap();
        let latest = project::test_frame("定稿", &[4, 5, 6, 0]);
        a.write(&dir, id.into(), &latest).unwrap();
        assert!(a.write(&dir, id.into(), b"invalid").is_err());
        assert!(b.list(&dir).unwrap().is_empty());
        assert!(b.release(&dir, id, true).is_err());
        drop(a);
        let found = b.list(&dir).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].name, "定稿");
        let loaded = b.read(&dir, id.into()).unwrap();
        assert_eq!(&loaded[12..], &latest[16..]);
        b.release(&dir, id, false).unwrap();
        assert_eq!(b.list(&dir).unwrap().len(), 1);
        b.release(&dir, id, true).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
