import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './commands';
import { parsePaletteLibrary, serializePaletteLibrary, type PaletteLibrary } from '../model/palette';

/** 调色板库持久化：主窗口为权威，存于 app_config_dir()/palettes.json（D-037） */
export async function loadPaletteLibrary(): Promise<PaletteLibrary | null> {
  if (!isTauri()) return null;
  const text = await invoke<string | null>('load_palettes');
  return text ? parsePaletteLibrary(text) : null;
}

export async function savePaletteLibrary(lib: PaletteLibrary): Promise<void> {
  if (!isTauri()) return;
  await invoke<void>('save_palettes', { content: serializePaletteLibrary(lib) });
}
