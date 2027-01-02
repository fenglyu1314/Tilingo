use crate::{project, replace_file};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{ipc::Response, AppHandle, Manager};

type Result<T> = std::result::Result<T, String>;
static HISTORY: Mutex<()> = Mutex::new(());
const LIMIT: usize = 30;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    id: String,
    path: String,
    width: u32,
    height: u32,
    pinned: bool,
    last_used: u64,
    stamp: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Action {
    List,
    Use {
        path: String,
        width: u32,
        height: u32,
        relocate: Option<String>,
    },
    Pin {
        id: String,
    },
    Remove {
        id: String,
    },
    Clear,
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn key(path: &str) -> String {
    path.replace('/', "\\").to_lowercase()
}
fn cache(dir: &Path, id: &str) -> PathBuf {
    dir.join("cache/thumbnails").join(format!("{id}.png"))
}
fn read(dir: &Path) -> Result<Vec<Entry>> {
    let data = match fs::read(dir.join("recent.json")) {
        Ok(data) => data,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(err(e)),
    };
    let mut entries: Vec<Entry> = serde_json::from_slice(&data).map_err(err)?;
    entries.retain(|e| {
        e.id.parse::<u128>().is_ok() && e.path.to_ascii_lowercase().ends_with(".tilingo")
    });
    Ok(entries)
}
fn write(dir: &Path, entries: &[Entry]) -> Result<()> {
    fs::create_dir_all(dir).map_err(err)?;
    replace_file(
        &dir.join("recent.json"),
        &serde_json::to_vec(entries).map_err(err)?,
    )
}
fn update(dir: &Path, action: Action) -> Result<Vec<Entry>> {
    let _guard = HISTORY.lock().map_err(err)?;
    let mut rows = read(dir)?;
    let old: Vec<_> = rows.iter().map(|r| r.id.clone()).collect();
    match action {
        Action::List => return Ok(rows),
        Action::Clear => rows.clear(),
        Action::Remove { id } => rows.retain(|r| r.id != id),
        Action::Pin { id } => {
            if let Some(row) = rows.iter_mut().find(|r| r.id == id) {
                row.pinned = !row.pinned;
            }
        }
        Action::Use {
            path,
            width,
            height,
            relocate,
        } => {
            let normalized = key(&path);
            if !normalized.ends_with(".tilingo") || !Path::new(&path).is_absolute() {
                return Err("工程路径无效".into());
            }
            let now = SystemTime::now().duration_since(UNIX_EPOCH).map_err(err)?;
            let mut item = Entry {
                id: now.as_nanos().to_string(),
                path,
                width,
                height,
                pinned: false,
                last_used: now.as_millis() as u64,
                stamp: None,
            };
            rows.retain(|r| {
                let same = key(&r.path) == normalized;
                if same {
                    item.id = r.id.clone();
                }
                if same || relocate.as_ref() == Some(&r.id) {
                    item.pinned |= r.pinned;
                    false
                } else {
                    true
                }
            });
            rows.insert(0, item);
        }
    }
    let mut count = 0;
    rows.retain(|r| {
        r.pinned || {
            count += 1;
            count <= LIMIT
        }
    });
    write(dir, &rows)?;
    for id in old {
        if !rows.iter().any(|r| r.id == id) {
            let _ = fs::remove_file(cache(dir, &id));
        }
    }
    Ok(rows)
}

async fn background<T: Send + 'static>(
    app: AppHandle,
    f: impl FnOnce(&Path) -> Result<T> + Send + 'static,
) -> Result<T> {
    let dir = app.path().app_config_dir().map_err(err)?;
    tauri::async_runtime::spawn_blocking(move || f(&dir))
        .await
        .map_err(err)?
}

#[tauri::command]
pub async fn recent_files(app: AppHandle, action: Action) -> Result<Vec<Entry>> {
    background(app, move |dir| update(dir, action)).await
}

fn find(dir: &Path, id: &str) -> Result<Entry> {
    read(dir)?
        .into_iter()
        .find(|r| r.id == id)
        .ok_or("记录已移除".into())
}

#[tauri::command]
pub async fn recent_image(app: AppHandle, id: String) -> Result<Response> {
    background(app, move |dir| {
        if id.parse::<u128>().is_err() {
            return Err("无效缓存编号".into());
        }
        let path = cache(dir, &id);
        if fs::metadata(&path).map_err(err)?.len() > 128 << 10 {
            return Err("预览过大".into());
        }
        Ok(Response::new(fs::read(path).map_err(err)?))
    })
    .await
}

#[derive(Serialize)]
pub struct Check {
    state: &'static str,
    size: Option<(u32, u32)>,
}
fn check(dir: &Path, id: &str, force: bool) -> Result<Check> {
    let entry = find(dir, id)?;
    let path = Path::new(&entry.path);
    // 文件可能位于离线网络磁盘；不要在持锁时访问工程。
    let meta = match fs::metadata(path) {
        Ok(m) if m.is_file() => m,
        _ => {
            return Ok(Check {
                state: "missing",
                size: None,
            })
        }
    };
    let modified = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok());
    let stamp = format!("{}:{}", meta.len(), modified.unwrap_or_default().as_nanos());
    let file = cache(dir, id);
    if !force && modified.is_some() && entry.stamp.as_ref() == Some(&stamp) && file.is_file() {
        return Ok(Check {
            state: "current",
            size: Some((entry.width, entry.height)),
        });
    }
    let (png, size) = project::preview(path, entry.stamp.is_some())?;
    let _guard = HISTORY.lock().map_err(err)?;
    let mut rows = read(dir)?;
    let Some(row) = rows
        .iter_mut()
        .find(|r| r.id == id && r.last_used == entry.last_used && r.stamp == entry.stamp)
    else {
        return Ok(Check {
            state: "current",
            size: None,
        });
    };
    fs::create_dir_all(dir.join("cache/thumbnails")).map_err(err)?;
    replace_file(&file, &png)?;
    row.stamp = Some(stamp);
    if let Some((w, h)) = size {
        row.width = w;
        row.height = h;
    }
    write(dir, &rows)?;
    Ok(Check {
        state: "updated",
        size,
    })
}

#[tauri::command]
pub async fn check_recent(app: AppHandle, id: String, force: bool) -> Result<Check> {
    background(app, move |dir| check(dir, &id, force)).await
}

#[tauri::command]
pub async fn reveal_recent(app: AppHandle, id: String) -> Result<()> {
    background(app, move |dir| {
        let path = fs::canonicalize(find(dir, &id)?.path).map_err(err)?;
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let name = path.to_string_lossy();
            let name = name.strip_prefix(r"\\?\").unwrap_or(&name);
            let name = name
                .strip_prefix("UNC\\")
                .map(|p| format!("\\\\{p}"))
                .unwrap_or_else(|| name.into());
            std::process::Command::new("explorer.exe")
                .raw_arg(format!("/select,\"{name}\""))
                .spawn()
                .map_err(err)?;
        }
        #[cfg(not(windows))]
        {
            let _ = path;
            return Err("当前平台暂不支持定位".into());
        }
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    fn dir() -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "tilingo-home-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&path).unwrap();
        path
    }
    fn used(path: &Path, relocate: Option<String>) -> Action {
        Action::Use {
            path: path.to_string_lossy().to_string(),
            width: 8,
            height: 8,
            relocate,
        }
    }
    #[test]
    fn history_deduplicates_and_preserves_pins() {
        let dir = dir();
        let first = dir.join("Forest.tilingo");
        let id = update(&dir, used(&first, None)).unwrap()[0].id.clone();
        update(&dir, Action::Pin { id: id.clone() }).unwrap();
        let rows = update(&dir, used(&dir.join("forest.TILINGO"), None)).unwrap();
        assert_eq!(rows.len(), 1);
        assert!(rows[0].pinned);
        assert_eq!(key("C:/Tiles/Test.tilingo"), key(r"c:\tiles\test.tilingo"));
        for i in 0..32 {
            update(&dir, used(&dir.join(format!("{i}.tilingo")), None)).unwrap();
        }
        let rows = read(&dir).unwrap();
        assert_eq!(rows.len(), 31);
        assert_eq!(rows.last().unwrap().id, id);
        assert!(rows[0].path.ends_with("31.tilingo"));
        assert!(update(&dir, used(&dir.join("oops.png"), None)).is_err());
        assert_eq!(read(&dir).unwrap().len(), 31);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn cache_tracks_changes_offline_and_relocation() {
        let dir = dir();
        let source = dir.join("图 + #.tilingo");
        let frame = project::test_frame("预览", &[84; 256]);
        project::write(&source, None, &frame).unwrap();
        let id = update(&dir, used(&source, None)).unwrap()[0].id.clone();
        update(&dir, Action::Pin { id: id.clone() }).unwrap();
        assert_eq!(check(&dir, &id, false).unwrap().state, "updated");
        let png = fs::read(cache(&dir, &id)).unwrap();
        assert!(png.starts_with(crate::PNG_SIG));
        assert_eq!(check(&dir, &id, false).unwrap().state, "current");
        project::write(
            &source,
            None,
            &project::test_frame("修改后的画布", &[0; 400]),
        )
        .unwrap();
        assert_eq!(check(&dir, &id, false).unwrap().state, "updated");
        let dest = dir.join("重命名.tilingo");
        fs::rename(&source, &dest).unwrap();
        assert_eq!(check(&dir, &id, false).unwrap().state, "missing");
        assert_eq!(fs::read(cache(&dir, &id)).unwrap(), png);
        let rows = update(&dir, used(&dest, Some(id.clone()))).unwrap();
        assert_eq!(rows.len(), 1);
        assert!(rows[0].pinned);
        assert!(!cache(&dir, &id).exists());
        check(&dir, &rows[0].id, false).unwrap();
        update(&dir, Action::Clear).unwrap();
        assert!(!cache(&dir, &rows[0].id).exists());
        assert!(dest.exists());
        assert!(read(&dir).unwrap().is_empty());
        fs::remove_dir_all(dir).unwrap();
    }
}
