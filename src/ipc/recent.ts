import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './commands';
import { bytesToBase64 } from './events';

export interface Recent {
  id: string;
  path: string;
  width: number;
  height: number;
  pinned: boolean;
  lastUsed: number;
}
type Action = { kind: 'list' | 'clear' } | { kind: 'pin' | 'remove'; id: string }
  | { kind: 'use'; path: string; width: number; height: number; relocate?: string };

export const filename = (path: string) => path.split(/[\\/]/).pop() || path;
export const pinnedFirst = (a: Recent, b: Recent) => Number(b.pinned) - Number(a.pinned);

export function useRecent(notify: (message: string) => void, ready: boolean) {
  const [rows, setRows] = useState<Recent[]>([]);
  const queue = useRef(Promise.resolve());
  const notice = useRef(notify);
  notice.current = notify;
  const change = useCallback((action: Action) => {
    if (!isTauri()) return Promise.resolve();
    // 拖入多个工程时按实际顺序提交，不让较早的响应覆盖后来的操作。
    queue.current = queue.current.then(async () => {
      const entries = await invoke<Recent[]>('recent_files', { action });
      setRows(entries);
      if (action.kind === 'use' && entries.length) {
        void invoke('check_recent', { id: entries[0].id, force: true }).catch(() => {});
      }
    }).catch(error => notice.current('最近文件更新失败 · ' + String(error)));
    return queue.current;
  }, []);
  useEffect(() => { if (ready) void change({ kind: 'list' }); }, [ready, change]);
  return { rows, change };
}

interface Preview {
  url?: string;
  state?: 'missing' | 'invalid' | 'current' | 'updated';
  size?: [number, number];
}

async function cached(id: string) {
  const png = await invoke<ArrayBuffer>('recent_image', { id });
  const url = 'data:image/png;base64,' + bytesToBase64(new Uint8ClampedArray(png));
  const image = new Image();
  image.src = url;
  await image.decode();
  return url;
}

export function usePreviews(rows: Recent[]) {
  const [images, setImages] = useState<Record<string, Preview>>({});
  // 固定/取消固定只改变排列，不必重新加载所有图片。
  const revision = rows.map(r => r.id + ':' + r.lastUsed).join(',');
  useEffect(() => {
    let cancelled = false;
    const publish = (id: string, value: Preview) => {
      if (!cancelled) setImages(old => ({ ...old, [id]: { ...old[id], ...value } }));
    };
    setImages(old => Object.fromEntries(rows.filter(r => old[r.id]).map(r => [r.id, old[r.id]])));
    // 先读本地预览，再并发校验源文件，限制同时访问磁盘的任务数。
    async function batch(work: (id: string) => Promise<void>) {
      let next = 0;
      await Promise.all(Array.from({ length: 4 }, async () => {
        while (!cancelled && next < rows.length) await work(rows[next++].id);
      }));
    }
    const missingCache = new Set<string>();
    let checking = false;
    async function checkSources() {
      if (checking || cancelled) return;
      checking = true;
      await batch(async id => {
        const force = missingCache.has(id);
        try {
          const result = await invoke<Preview>('check_recent', { id, force });
          if (result.state === 'updated' || (force && result.state === 'current')) {
            result.url = await cached(id);
            missingCache.delete(id);
          }
          publish(id, result);
        } catch { publish(id, { state: 'invalid' }); }
      });
      checking = false;
    }
    void batch(async id => {
      const url = await cached(id).catch(() => undefined);
      if (url) publish(id, { url });
      else missingCache.add(id);
    }).then(() => {
      if (!cancelled) {
        window.addEventListener('focus', checkSources);
        void checkSources();
      }
    });
    return () => { cancelled = true; window.removeEventListener('focus', checkSources); };
  }, [revision]);
  return images;
}
