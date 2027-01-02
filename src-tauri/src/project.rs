use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::Path;
use tauri::ipc::{InvokeBody, Request, Response};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

const FORMAT: &str = "tilingo-project";
const MAX_DATA: usize = 512 << 20;
const MAX_META: usize = 16 << 20;
const MAX_HEADER: usize = 64 << 10;
const MAX_ENTRIES: usize = 65532;
type Archive = ZipArchive<BufReader<File>>;
type Result<T> = std::result::Result<T, String>;

#[derive(Serialize, Deserialize)]
pub struct Manifest {
    format: String,
    version: u32,
    pub id: String,
    pub name: String,
}

#[derive(Deserialize)]
struct Block {
    path: String,
    size: usize,
}

#[derive(Deserialize)]
struct Directory {
    id: String,
    name: String,
    blocks: Vec<Block>,
}

fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn directory(json: &[u8]) -> Result<(Directory, usize)> {
    let doc: Directory = serde_json::from_slice(json).map_err(|e| format!("工程描述损坏：{e}"))?;
    if !super::valid_template_id(&doc.id) || doc.blocks.len() > MAX_ENTRIES {
        return Err("工程编号无效或条目过多".into());
    }
    let mut total = 0;
    for (i, b) in doc.blocks.iter().enumerate() {
        let folder = b.path.split('/').next().unwrap_or_default();
        let ext = match folder {
            "pixels" | "references" | "tiles" => "rgba",
            "tilemaps" => "bin",
            _ => return Err("未知工程条目".into()),
        };
        if b.path != format!("{folder}/{i}.{ext}") || b.size == 0 || b.size > MAX_DATA - total {
            return Err("工程条目无效或未压缩数据超过 512 MiB".into());
        }
        total += b.size;
    }
    Ok((doc, total))
}

fn open(path: &Path) -> Result<Archive> {
    let file = File::open(path).map_err(error)?;
    if file.metadata().map_err(error)?.len() > (MAX_DATA + 2 * MAX_META) as u64 {
        return Err("工程文件过大".into());
    }
    ZipArchive::new(BufReader::new(file)).map_err(|e| format!("无法打开 Tilingo 工程：{e}"))
}

// 即便 ZIP 目录中的尺寸不可信，也要限制实际解压量，并读到 EOF 触发 CRC 校验。
fn append(archive: &mut Archive, key: &str, limit: usize, out: &mut Vec<u8>) -> Result<()> {
    let file = archive
        .by_name(key)
        .map_err(|e| format!("无法读取 {key}：{e}"))?;
    if !file.is_file()
        || file.encrypted()
        || file.size() > limit as u64
        || !matches!(
            file.compression(),
            CompressionMethod::Stored | CompressionMethod::Deflated
        )
    {
        return Err(format!("条目格式或大小无效：{key}"));
    }
    let size = file.size() as usize;
    let before = out.len();
    file.take(size as u64 + 1)
        .read_to_end(out)
        .map_err(|e| format!("{key} 校验失败：{e}"))?;
    if out.len() - before != size {
        return Err(format!("条目长度异常：{key}"));
    }
    Ok(())
}

fn manifest(archive: &mut Archive) -> Result<Manifest> {
    let mut bytes = Vec::new();
    append(archive, "manifest.json", MAX_HEADER, &mut bytes)?;
    let info: Manifest = serde_json::from_slice(&bytes).map_err(error)?;
    if info.format != FORMAT {
        return Err("不是 Tilingo 工程".into());
    }
    if info.version != 1 {
        return Err(format!("不支持的工程版本：{}", info.version));
    }
    Ok(info)
}

// 首页只取预览和必要的尺寸，不读取画布像素块。
pub fn preview(path: &Path, dimensions: bool) -> Result<(Vec<u8>, Option<(u32, u32)>)> {
    let mut archive = open(path)?;
    manifest(&mut archive)?;
    let mut png = Vec::new();
    append(&mut archive, "thumbnail.png", 128 << 10, &mut png)?;
    let info = png::Decoder::new(std::io::Cursor::new(&png))
        .read_info()
        .map_err(error)?;
    let (w, h) = info.info().size();
    if !(1..=128).contains(&w) || !(1..=128).contains(&h) {
        return Err("预览尺寸无效".into());
    }
    let size = if dimensions {
        #[derive(Deserialize)]
        struct Size {
            width: u32,
            height: u32,
        }
        let mut bytes = Vec::new();
        append(&mut archive, "document.json", MAX_META, &mut bytes)?;
        serde_json::from_slice::<Size>(&bytes)
            .ok()
            .map(|s| (s.width, s.height))
    } else {
        None
    };
    Ok((png, size))
}

pub fn inspect(path: &Path) -> Result<Manifest> {
    manifest(&mut open(path)?)
}

pub fn read(path: &Path, expected: Option<&str>) -> Result<Vec<u8>> {
    let mut archive = open(path)?;
    let info = manifest(&mut archive)?;
    let mut frame = vec![0; 12];
    append(&mut archive, "document.json", MAX_META, &mut frame)?;
    let (doc, total) = directory(&frame[12..])?;
    if doc.id != info.id || doc.name != info.name || expected.is_some_and(|id| id != doc.id) {
        return Err("工程清单与画布不一致".into());
    }
    if archive.len() != doc.blocks.len() + 3 || archive.index_for_name("thumbnail.png").is_none() {
        return Err("工程目录不完整".into());
    }
    let len = (frame.len() - 12) as u32;
    frame[..4].copy_from_slice(&len.to_le_bytes());
    frame.try_reserve_exact(total + 1).map_err(error)?;
    for b in doc.blocks {
        let end = frame.len() + b.size;
        append(&mut archive, &b.path, b.size, &mut frame)?;
        if frame.len() != end {
            return Err(format!("数据长度不符：{}", b.path));
        }
    }
    Ok(frame)
}

fn thumbnail(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>> {
    let mut png = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().map_err(error)?;
        writer.write_image_data(rgba).map_err(error)?;
        writer.finish().map_err(error)?;
    }
    Ok(png)
}

type Writer<'a> = ZipWriter<BufWriter<&'a mut File>>;
fn put(zip: &mut Writer<'_>, name: &str, bytes: &[u8]) -> Result<()> {
    let options = if name == "thumbnail.png" {
        SimpleFileOptions::default().compression_method(CompressionMethod::Stored)
    } else {
        SimpleFileOptions::default()
            .compression_method(CompressionMethod::Deflated)
            .compression_level(Some(1))
    };
    zip.start_file(name, options).map_err(error)?;
    zip.write_all(bytes).map_err(error)
}

// 只对恢复副本中的大条目尝试复用。逐字节比较并校验旧条目，失败则重新压缩。
fn unchanged(old: &mut Archive, block: &Block, bytes: &[u8]) -> bool {
    let Ok(mut file) = old.by_name(&block.path) else {
        return false;
    };
    if file.size() != block.size as u64
        || file.compression() != CompressionMethod::Deflated
        || !file.is_file()
        || file.compressed_size() > block.size as u64 + 65536
    {
        return false;
    }
    let mut buf = [0; 16384];
    for part in bytes.chunks(buf.len()) {
        if file.read_exact(&mut buf[..part.len()]).is_err() || &buf[..part.len()] != part {
            return false;
        }
    }
    matches!(file.read(&mut buf), Ok(0))
}

pub fn write(path: &Path, expected: Option<&str>, frame: &[u8]) -> Result<()> {
    if frame.len() < 12 {
        return Err("工程快照不完整".into());
    }
    let number = |i: usize| u32::from_le_bytes(frame[i..i + 4].try_into().unwrap());
    let (len, w, h) = (number(0) as usize, number(4), number(8));
    if len > MAX_META || !(1..=128).contains(&w) || !(1..=128).contains(&h) {
        return Err("工程描述或缩略图尺寸异常".into());
    }
    let start = 12 + (w * h * 4) as usize;
    let json = frame.get(start..start + len).ok_or("工程描述不完整")?;
    let (doc, total) = directory(json)?;
    if frame.len() != start + len + total || expected.is_some_and(|id| id != doc.id) {
        return Err("画布编号或数据长度不符".into());
    }
    let header = serde_json::to_vec(&Manifest {
        format: FORMAT.into(),
        version: 1,
        id: doc.id,
        name: doc.name,
    })
    .map_err(error)?;
    if header.len() > MAX_HEADER {
        return Err("工程名称过长".into());
    }
    let png = thumbnail(w, h, &frame[12..start])?;
    super::replace_with(path, |file| {
        let mut old = if expected.is_some() {
            open(path).ok()
        } else {
            None
        };
        let mut zip = ZipWriter::new(BufWriter::new(file));
        put(&mut zip, "manifest.json", &header)?;
        put(&mut zip, "document.json", json)?;
        put(&mut zip, "thumbnail.png", &png)?;
        let mut offset = start + len;
        for block in doc.blocks {
            let bytes = &frame[offset..offset + block.size];
            offset += block.size;
            if let Some(previous) = old.as_mut().filter(|_| block.size >= 65536) {
                if unchanged(previous, &block, bytes) {
                    let entry = previous.by_name(&block.path).map_err(error)?;
                    zip.raw_copy_file(entry).map_err(error)?;
                    continue;
                }
            }
            put(&mut zip, &block.path, bytes)?;
        }
        zip.finish().map_err(error)?.flush().map_err(error)
    })
}

pub fn snapshot(request: &Request<'_>, key: &str) -> Result<(String, Vec<u8>)> {
    let value = request
        .headers()
        .get(key)
        .ok_or("缺少工程目标")?
        .to_str()
        .map_err(error)?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("需要二进制工程快照".into());
    };
    Ok((value.to_owned(), bytes.clone()))
}

fn check_path(path: &Path) -> Result<()> {
    if path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("tilingo"))
    {
        Ok(())
    } else {
        Err("请选择 .tilingo 工程文件".into())
    }
}

// 与前端 encodeURIComponent 配对，仅使用 URL 查询参数解析器解码本地路径。
fn decode_path(encoded: &str) -> Result<String> {
    let url = tauri::Url::parse(&format!("tilingo:save?path={encoded}")).map_err(error)?;
    let path = url.query_pairs().next().ok_or("缺少路径")?.1.into_owned();
    check_path(Path::new(&path))?;
    Ok(path)
}

#[tauri::command]
pub async fn save_document(request: Request<'_>) -> Result<()> {
    let (encoded, bytes) = snapshot(&request, "x-tilingo-path")?;
    let path = decode_path(&encoded)?;
    tauri::async_runtime::spawn_blocking(move || {
        let target = Path::new(&path);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(error)?;
        }
        write(target, None, &bytes)
    })
    .await
    .map_err(error)?
}

#[tauri::command]
pub async fn load_document(path: String) -> Result<Response> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = Path::new(&path);
        check_path(path)?;
        read(path, None).map(Response::new)
    })
    .await
    .map_err(error)?
}

#[cfg(test)]
pub fn test_frame(name: &str, data: &[u8]) -> Vec<u8> {
    let json = serde_json::to_vec(&serde_json::json!({
        "id":"canvas-1", "name":name, "blocks":[{"size":data.len(), "path":"pixels/0.rgba"}]
    }))
    .unwrap();
    let mut frame = (json.len() as u32).to_le_bytes().to_vec();
    frame.extend(1u32.to_le_bytes());
    frame.extend(1u32.to_le_bytes());
    frame.extend([12, 34, 56, 255]);
    frame.extend(json);
    frame.extend(data);
    frame
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_file(name: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!(
            "tilingo-{}-{}-{}.tilingo",
            name,
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ))
    }

    #[test]
    fn chinese_path_preserves_reserved_characters() {
        assert_eq!(
            decode_path("D%3A%5C%E6%A3%AE%E6%9E%97%20%2B%20%23%25%26.tilingo").unwrap(),
            r"D:\森林 + #%&.tilingo"
        );
        assert!(decode_path("D%3A%5Ctest.tilingo.json").is_err());
        assert!(decode_path("test.TILINGO").is_ok());
    }

    #[test]
    fn typescript_native_roundtrip() {
        use std::process::{Command, Stdio};
        use std::time::Instant;
        let node = |action: &str| {
            let mut cmd = Command::new("node");
            cmd.current_dir(env!("CARGO_MANIFEST_DIR"))
                .args(["../ProjectRoundtrip.cjs", action]);
            cmd
        };
        let source = node("write").stderr(Stdio::inherit()).output().unwrap();
        assert!(source.status.success());
        let path = test_file("森林 + 草地 #1");
        let start = Instant::now();
        write(&path, None, &source.stdout).unwrap();
        let save = start.elapsed();
        let start = Instant::now();
        let frame = read(&path, None).unwrap();
        let load = start.elapsed();
        let bytes = fs::metadata(&path).unwrap().len();
        fs::remove_file(path).unwrap();
        eprintln!(
            "Tilingo V1: {} frame bytes, {bytes} file bytes, save {save:?}, read {load:?}",
            source.stdout.len()
        );
        let mut verify = node("read").stdin(Stdio::piped()).spawn().unwrap();
        verify.stdin.take().unwrap().write_all(&frame).unwrap();
        assert!(verify.wait().unwrap().success());
    }

    #[test]
    fn archive_roundtrip_and_reuse() {
        let path = test_file("像素 + #");
        let data = vec![76; 512 * 512 * 4];
        let frame = test_frame("图像", &data);
        write(&path, None, &frame).unwrap();
        let mut old = open(&path).unwrap();
        let mut img = Vec::new();
        append(&mut old, "thumbnail.png", MAX_HEADER, &mut img).unwrap();
        assert!(img.starts_with(super::super::PNG_SIG));
        assert_eq!(old.len(), 4);
        let block = Block {
            path: "pixels/0.rgba".into(),
            size: data.len(),
        };
        assert!(unchanged(&mut old, &block, &data));
        drop(old);
        write(&path, Some("canvas-1"), &frame).unwrap();
        assert_eq!(&read(&path, None).unwrap()[12..], &frame[16..]);
        let mut changed = frame.clone();
        *changed.last_mut().unwrap() = 0;
        write(&path, Some("canvas-1"), &changed).unwrap();
        assert_eq!(&read(&path, None).unwrap()[12..], &changed[16..]);
        assert!(read(&path, Some("other")).is_err());
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn failed_write_keeps_previous_file() {
        let path = test_file("中断");
        let frame = test_frame("原始", &[1, 2, 3, 0]);
        write(&path, None, &frame).unwrap();
        let original = fs::read(&path).unwrap();
        assert!(write(&path, None, &frame[..frame.len() - 1]).is_err());
        assert!(crate::replace_with(&path, |file| {
            file.write_all(b"partial").unwrap();
            Err("模拟写入失败".into())
        })
        .is_err());
        assert_eq!(fs::read(&path).unwrap(), original);
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn corrupt_and_unsupported_projects_are_rejected() {
        let path = test_file("校验");
        fs::write(&path, b"{}").unwrap();
        assert!(read(&path, None).is_err());
        let frame = test_frame("损坏", &[1, 2, 3, 4]);
        write(&path, None, &frame).unwrap();
        let mut bytes = fs::read(&path).unwrap();
        let mut archive = open(&path).unwrap();
        let start = archive.by_name("pixels/0.rgba").unwrap().data_start() as usize;
        drop(archive);
        bytes[start] ^= 0xff;
        fs::write(&path, bytes).unwrap();
        assert!(read(&path, None).is_err());
        crate::replace_with(&path, |file| {
            let mut zip = ZipWriter::new(BufWriter::new(file));
            put(
                &mut zip,
                "manifest.json",
                br#"{"format":"tilingo-project","version":2,"id":"canvas-1","name":"test"}"#,
            )?;
            zip.finish().map_err(error)?.flush().map_err(error)
        })
        .unwrap();
        assert!(read(&path, None).unwrap_err().contains("版本"));
        assert!(directory(
            br#"{"id":"c","name":"n","blocks":[{"path":"pixels/0.rgba","size":536870913}]}"#
        )
        .is_err());
        assert!(
            directory(br#"{"id":"c","name":"n","blocks":[{"path":"../outside","size":1}]}"#)
                .is_err()
        );
        fs::remove_file(path).unwrap();
    }
}
