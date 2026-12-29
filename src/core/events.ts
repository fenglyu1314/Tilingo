import type { DirtyRect, Id } from './types';

/** Surface 变更事件：编辑方原位改动像素后发出，订阅方（如 tiles 合成缓存）据此失效重算（D-045） */
export interface SurfaceChange {
  surfaceId: Id;
  dirty?: DirtyRect;
}

type Listener = (change: SurfaceChange) => void;

const listeners = new Set<Listener>();

export function onSurfaceChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function emitSurfaceChanged(change: SurfaceChange): void {
  for (const l of [...listeners]) l(change);
}
