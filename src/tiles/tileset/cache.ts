import { onSurfaceChanged } from '../../core/events';
import { compositeSurface } from '../../core/surface';
import type { Id, PixelLayer, Surface } from '../../core/types';
import type { Tile } from './model';

/** tile 合成结果：放置侧（Tilemap / 规则解算 / 邻接图鉴 / 缩略图）只读这份 W×H RGBA（D-045） */
export interface TileImage {
  tileId: Id;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  /** 每次重算递增，供贴图集判定局部上传 */
  version: number;
}

interface Entry {
  surface: Surface;
  layers: PixelLayer[];
  image: TileImage;
  dirty: boolean;
}

/**
 * tile 合成缓存：订阅 core 的 Surface 变更事件（绘画引擎原位改动像素时发出），失效后按需重算；
 * Surface 对象被替换（撤销 / 提交）时按引用变化重算。图层结构对放置侧不可见。
 */
class TileImageCache {
  private entries = new Map<Id, Entry>();
  private versionSeq = 0;

  constructor() {
    onSurfaceChanged((change) => {
      const e = this.entries.get(change.surfaceId);
      if (e) e.dirty = true;
    });
  }

  get(tile: Tile): TileImage {
    const e = this.entries.get(tile.id);
    if (e && !e.dirty && e.surface === tile.surface && e.layers === tile.surface.layers) return e.image;
    const rgba = compositeSurface(tile.surface);
    // 引用变化但像素未变时保留版本号，避免撤销 / 落定快照触发无谓的贴图上传
    const same = e && !e.dirty && e.image.width === tile.surface.width && e.image.height === tile.surface.height && equalBytes(e.image.rgba, rgba);
    const image: TileImage = same && e
      ? { ...e.image, rgba }
      : { tileId: tile.id, width: tile.surface.width, height: tile.surface.height, rgba, version: ++this.versionSeq };
    this.entries.set(tile.id, { surface: tile.surface, layers: tile.surface.layers, image, dirty: false });
    return image;
  }

  /** 丢弃不再存在的 tile */
  prune(alive: Set<Id>): void {
    for (const id of this.entries.keys()) if (!alive.has(id)) this.entries.delete(id);
  }
}

function equalBytes(a: Uint8ClampedArray, b: Uint8ClampedArray): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export const tileImageCache = new TileImageCache();
