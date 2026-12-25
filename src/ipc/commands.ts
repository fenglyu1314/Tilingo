import { invoke } from '@tauri-apps/api/core';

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
