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
