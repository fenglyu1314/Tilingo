import { invoke } from '@tauri-apps/api/core';
import { bytesToBase64 } from './events';

const FALLBACK_KEY = 'tilingo-prototype-document';

export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export async function saveDocument(path: string, content: string): Promise<void> {
  if (isTauri()) {
    await invoke<void>('save_document', { path, content });
    await invoke<void>('document_saved', { path });
  } else {
    localStorage.setItem(FALLBACK_KEY, content);
  }
}

export async function loadDocument(path: string): Promise<string> {
  if (isTauri()) {
    return await invoke<string>('load_document', { path });
  }
  const content = localStorage.getItem(FALLBACK_KEY);
  if (!content) throw new Error('浏览器中尚无已保存的文档');
  return content;
}

/** 把 RGBA 像素写入 Windows 系统剪贴板（CF_DIB + 本应用标记），使外部复制可覆盖内部剪贴板 */
export async function writeClipboardPixels(rgba: Uint8ClampedArray, width: number, height: number, marker: string): Promise<void> {
  if (!isTauri()) return;
  await invoke<void>('write_clipboard_pixels', { rgbaBase64: bytesToBase64(rgba), width, height, marker });
}

/** 读取系统剪贴板中的本应用标记；为空表示剪贴板已被外部内容覆盖 */
export async function readClipboardMarker(): Promise<string> {
  if (!isTauri()) return '';
  return await invoke<string>('read_clipboard_marker');
}

/** 读取 tile16 模板 PNG（应用配置目录 tile16-template.png；不存在时返回 null） */
export async function loadTile16Template(): Promise<Uint8Array | null> {
  if (!isTauri()) return null;
  const bytes = await invoke<number[] | null>('load_tile16_template');
  return bytes ? new Uint8Array(bytes) : null;
}

/** 写入 tile16 模板 PNG，替换后新建模板即使用新图片 */
export async function saveTile16Template(bytes: Uint8Array): Promise<void> {
  if (!isTauri()) return;
  await invoke<void>('save_tile16_template', { bytes: Array.from(bytes) });
}

/** 读取模板库 JSON（应用配置目录 templates.json；不存在时返回 null） */
export async function loadTemplateLibrary(): Promise<string | null> {
  if (!isTauri()) return null;
  return await invoke<string | null>('load_templates');
}

/** 写入模板库 JSON */
export async function saveTemplateLibrary(content: string): Promise<void> {
  if (!isTauri()) return;
  await invoke<void>('save_templates', { content });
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
