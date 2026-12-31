import { RecoveryCopy } from './recovery';
import type { CanvasDocument, Id, PixelLayer } from '../types';
import { getTileById } from './document';

type Change =
  | { kind: 'document'; value: CanvasDocument }
  | { kind: 'maps'; value: CanvasDocument['tilemaps'] }
  | { kind: 'pixels'; layerId: Id; tileId?: Id; spans: { start: number; bytes: Uint8ClampedArray }[] };

type Entry = { revision: number; change: Change };

// 合并相隔不到 4 像素的区间，避免抖色纹理产生逐像素对象。
function differences(before: Uint8ClampedArray, after: Uint8ClampedArray) {
  if (before.length !== after.length) throw new Error('像素层尺寸变化需使用结构快照');
  const spans = [];
  let start = -1, end = 0;
  for (let i = 0; i < after.length; i += 4) {
    if (before[i] === after[i] && before[i+1] === after[i+1] &&
        before[i+2] === after[i+2] && before[i+3] === after[i+3]) continue;
    if (start >= 0 && i - end >= 16) {
      spans.push({ start, bytes: before.slice(start, end) });
      start = -1;
    }
    if (start < 0) start = i;
    end = i + 4;
  }
  if (start >= 0) spans.push({ start, bytes: before.slice(start, end) });
  return spans;
}

export class DocumentSession {
  private past: Entry[] = [];
  private future: Entry[] = [];
  private sequence = 0;
  private saved = -1;
  private current = 0;
  activeLayer: Id | null = null;
  path: string | null = null;
  saving = false;
  readonly recovery = new RecoveryCopy();

  constructor(readonly id: Id, private limit = 100) {}

  get revision() { return this.current; }
  get dirty() { return this.saved !== this.current; }
  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }

  markSaved(path: string, revision: number) {
    this.path = path;
    this.saved = revision;
  }

  setLimit(limit: number) {
    this.limit = Math.max(1, Math.floor(limit));
    for (const stack of [this.past, this.future]) {
      if (stack.length > this.limit) stack.splice(0, stack.length - this.limit);
    }
  }

  private record(change: Change) {
    this.past.push({ change, revision: this.current });
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
    this.current = ++this.sequence;
  }

  // 结构操作提交的是已与下一状态分离的旧文档。
  push(value: CanvasDocument) {
    if (value.id !== this.id) throw new Error('撤销操作属于另一张画布');
    this.record({ kind: 'document', value });
  }

  pushMaps(value: CanvasDocument['tilemaps']) {
    this.record({ kind: 'maps', value });
  }

  pushPixels(layer: PixelLayer, before: Uint8ClampedArray, tileId?: Id) {
    const spans = differences(before, layer.rgba);
    if (!spans.length) return false;
    this.record({ kind: 'pixels', layerId: layer.id, tileId, spans });
    return true;
  }

  // 交换旧值和当前值，同一份区间数据可双向回放。
  private travel(doc: CanvasDocument, from: Entry[], to: Entry[]) {
    const entry = from.at(-1);
    if (!entry || doc.id !== this.id) return null;
    const change = entry.change;
    let result: CanvasDocument;
    if (change.kind === 'document') {
      result = change.value;
      change.value = doc;
    } else if (change.kind === 'maps') {
      result = { ...doc, tilemaps: change.value };
      change.value = doc.tilemaps;
    } else {
      const layers = change.tileId ? getTileById(doc, change.tileId)?.layers : doc.layers;
      const layer = layers?.find(l => l.id === change.layerId);
      if (!layer || layer.type !== 'pixel') throw new Error('撤销目标图层不存在');
      for (const { start, bytes } of change.spans) {
        for (let i = 0; i < bytes.length; i++) {
          const old = layer.rgba[start + i];
          layer.rgba[start + i] = bytes[i];
          bytes[i] = old;
        }
      }
      result = { ...doc, layers: [...doc.layers] };
    }
    from.pop();
    to.push({ change, revision: this.current });
    this.current = entry.revision;
    return result;
  }

  undo(doc: CanvasDocument) { return this.travel(doc, this.past, this.future); }
  redo(doc: CanvasDocument) { return this.travel(doc, this.future, this.past); }
}

export class DocumentSessions {
  private sessions = new Map<Id, DocumentSession>();
  private limit = 100;
  get(id: Id) {
    let session = this.sessions.get(id);
    if (!session) {
      session = new DocumentSession(id, this.limit);
      this.sessions.set(id, session);
    }
    return session;
  }
  close(id: Id) { this.sessions.delete(id); }
  setLimit(limit: number) {
    this.limit = limit;
    for (const session of this.sessions.values()) session.setLimit(limit);
  }
}
