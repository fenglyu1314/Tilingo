import { invoke } from '@tauri-apps/api/core';
import { base64ToBytes, bytesToBase64 } from './events';
import {
  createBuiltinTemplates, templateAtlas, templateFromMeta, templateMeta,
  type LegacyTemplateLibraryFile, type TemplateFileMeta, type TileTemplate,
} from '../tiles/templates/model';
import { decodeImageFile, rgbaToPngBase64 } from '../ui/tiles/common';

// 非桌面开发预览只缓存当前浏览器的二进制快照。
const FALLBACK_KEY = 'tilingo-preview-v1';

export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export async function saveDocument(path: string, content: Uint8Array): Promise<void> {
  if (isTauri()) {
    await invoke<void>('save_document', content, { headers: { 'x-tilingo-path': encodeURIComponent(path) } });
    // 文件已安全替换，通知失败不能将保存点回退为未保存。
    await invoke<void>('document_saved', { path }).catch(error => console.warn('工程保存通知失败', error));
  } else {
    localStorage.setItem(FALLBACK_KEY, bytesToBase64(new Uint8ClampedArray(content.buffer, content.byteOffset, content.byteLength)));
  }
}

export async function chooseFile(kind: 'save' | 'open' | 'png', name = '') {
  if (!isTauri()) return kind === 'open' ? 'browser.tilingo' : name;
  const safeName = name.replace(/[<>:"/\\|?*]/g, '_');
  return invoke<string | null>('choose_file', { kind, name: safeName });
}

export async function savePng(path: string, rgba: Uint8ClampedArray, width: number, height: number): Promise<string | null> {
  const target = await chooseFile('png', path.split(/[\\/]/).pop());
  if (!target) return null;
  const data = rgbaToPngBase64(rgba, width, height);
  if (!data) throw new Error('图片编码失败，请检查导出尺寸');
  if (isTauri()) {
    await invoke('save_png', { path: target, bytes: Array.from(base64ToBytes(data)) });
    return target;
  }
  const a = document.createElement('a');
  a.href = 'data:image/png;base64,' + data;
  a.download = path.split(/[\\/]/).pop() || 'canvas.png';
  a.click();
  return target;
}

export function projectPathKey(path: string): string {
  return path.replaceAll('/', '\\').toLowerCase();
}

export function droppedProjects(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  return paths.filter(path => {
    const key = projectPathKey(path);
    if (!key.endsWith('.tilingo') || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function loadDocument(path: string): Promise<Uint8Array> {
  if (isTauri()) {
    return new Uint8Array(await invoke<ArrayBuffer>('load_document', { path }));
  }
  const content = localStorage.getItem(FALLBACK_KEY);
  if (!content) throw new Error('浏览器中尚无已保存的文档');
  return new Uint8Array(base64ToBytes(content));
}

/** 把 RGBA 像素写入 Windows 系统剪贴板（CF_DIB + 本应用标记），使外部复制可覆盖内部剪贴板 */
export async function writeClipboardPixels(rgba: Uint8ClampedArray, width: number, height: number, marker: string): Promise<void> {
  if (isTauri()) return;
  await invoke<void>('write_clipboard_pixels', { rgbaBase64: bytesToBase64(rgba), width, height, marker });
}

/** 读取系统剪贴板中的本应用标记；为空表示剪贴板已被外部内容覆盖 */
export async function readClipboardMarker(): Promise<string> {
  if (!isTauri()) return '';
  return await invoke<string>('read_clipboard_marker');
}

/** 打开/聚焦模板管理独立窗口 */
export async function openTemplatesWindow(): Promise<void> {
  if (!isTauri()) return;
  await invoke<void>('open_templates_window');
}

/** 模板窗口确认没有待保存的修改后才调用，避免再次触发系统关闭请求。 */
export async function closeTemplatesWindow(closeMain = false): Promise<void> {
  if (!isTauri()) return;
  await invoke<void>('close_templates_window', { closeMain });
}

// ---- 模板文件对 `<id>.json` + `<id>.png`（D-065） ----

function validId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id);
}

async function decodePngBytes(bytes: Uint8Array) {
  return await decodeImageFile(new Blob([bytes.slice().buffer], { type: 'image/png' }));
}

async function readPair(json: string, png: Uint8Array, builtin: boolean): Promise<TileTemplate> {
  const meta = JSON.parse(json) as TemplateFileMeta;
  if (!validId(meta?.id)) throw new Error(`模板 id 不合法：${String(meta?.id)}`);
  const image = await decodePngBytes(png);
  return { ...templateFromMeta(meta, meta.id, image.rgba, image.width, image.height), builtin };
}

async function listBuiltinTemplates(): Promise<string[]> {
  return await invoke<string[]>('list_builtin_templates');
}

async function listUserTemplates(): Promise<string[]> {
  return await invoke<string[]>('list_user_templates');
}

export async function saveUserTemplateModel(t: TileTemplate): Promise<void> {
  if (!isTauri()) return;
  const columns = Math.min(4, t.tiles.length);
  const atlas = templateAtlas(t, columns);
  const png = base64ToBytes(rgbaToPngBase64(atlas.rgba, atlas.width, atlas.height));
  await invoke<void>('save_user_template', {
    id: t.id,
    json: JSON.stringify(templateMeta(t, columns)),
    png: Array.from(png),
  });
}

export async function deleteUserTemplateModel(id: string): Promise<void> {
  if (!isTauri()) return;
  await invoke<void>('delete_user_template', { id });
}

export async function saveTemplateOrder(ids: string[]): Promise<void> {
  if (!isTauri()) return;
  await invoke<void>('save_template_library_order', { order: ids });
}

/** 旧版 templates.json（v1）迁移为 v2 文件对并备份原文件；失败时不备份，保留原文件供重试。 */
async function migrateLegacyTemplates(builtinIds: Set<string>): Promise<void> {
  const text = await invoke<string | null>('load_templates');
  if (text === null) return;
  const file = JSON.parse(text) as LegacyTemplateLibraryFile;
  if (file?.version !== 1 || !Array.isArray(file.templates)) throw new Error('旧模板库格式不支持');
  const ids: string[] = [];
  for (const t of file.templates) {
    if (!validId(t?.id)) throw new Error(`旧模板 id 不合法：${String(t?.id)}`);
    if (builtinIds.has(t.id)) continue;
    const model: TileTemplate = {
      id: t.id, name: t.name, mode: t.mode, width: t.width, height: t.height, slots: t.slots,
      tiles: t.tiles.map((tile) => ({ name: tile.name, corners: tile.corners, rgba: base64ToBytes(tile.rgbaBase64) })),
      builtin: false,
    };
    await saveUserTemplateModel(model);
    ids.push(t.id);
  }
  await saveTemplateOrder(ids);
  await invoke<void>('archive_templates_v1');
}

/** 读取内置（$RESOURCE/templates）与用户（app_config_dir/templates）全部模板。 */
export async function loadTemplateLibraryModels(): Promise<TileTemplate[]> {
  if (!isTauri()) return createBuiltinTemplates();
  const builtinJson = await listBuiltinTemplates();
  const builtinIds = new Set(builtinJson.map((text) => (JSON.parse(text) as TemplateFileMeta).id));
  await migrateLegacyTemplates(builtinIds);
  const userJson = await listUserTemplates();
  const builtins = await Promise.all(builtinJson.map(async (json) => {
    const id = (JSON.parse(json) as TemplateFileMeta).id;
    return await readPair(json, new Uint8Array(await invoke<number[]>('load_builtin_template_png', { id })), true);
  }));
  const users = await Promise.all(userJson.map(async (json) => {
    const id = (JSON.parse(json) as TemplateFileMeta).id;
    return await readPair(json, new Uint8Array(await invoke<number[]>('load_user_template_png', { id })), false);
  }));
  return [...builtins, ...users];
}
