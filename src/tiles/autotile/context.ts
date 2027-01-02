import type { Backdrop } from '../../core/session';
import { blendLayer } from '../../core/surface';
import type { Id } from '../../core/types';
import { createGeometry, type SampleKey } from '../geometry';
import { tileImageCache } from '../tileset/cache';
import { tileIndexMap, type Tileset } from '../tileset/model';
import { EMPTY_TERRAIN, type TerrainId } from './model';
import { compileRuleset, resolveCell } from './resolve';

/**
 * 作画上下文（§7.7）：为正在编辑的 tile 构造它在典型邻域中的 3×3 拼接预览，作为编辑会话的只读底图。
 * 中心格即被编辑 tile（编辑器实时绘制），外围 8 格按规则表解算：
 * - 双网格：以该 tile 的四角地形向外延伸构造 4×4 逻辑格；
 * - edge / blob：中心为本格地形，相连方向为同地形，其余为空格；
 * - 未参与规则的 tile：3×3 平铺自身，用于检查无缝衔接。
 * 仅正交 Tileset 提供（等距 tile 的菱形拼接预览延后）。
 */
export function buildTileBackdrop(tileset: Tileset, tileId: Id): Backdrop | null {
  if (tileset.geometry !== 'ortho') return null;
  const tw = tileset.tileWidth;
  const th = tileset.tileHeight;
  const index = tileIndexMap(tileset);
  const self = index.get(tileId);
  if (self === undefined) return null;
  const rule = tileset.ruleset.rules.find((r) => r.tiles.some((t) => t.tileId === tileId));
  const picks: number[] = new Array(9).fill(self);
  if (rule) {
    const compiled = compileRuleset(tileset.ruleset, index);
    const geo = createGeometry('ortho', tw, th, 3, 3);
    const offset = (k: SampleKey) => geo.sampleOffset(k);
    if (tileset.ruleset.mode === 'dual-corner') {
      const corner = (k: SampleKey): TerrainId => {
        const p = rule.match[k];
        return p && typeof p === 'object' ? p.terrain : tileset.ruleset.baseTerrain;
      };
      const c = [[corner('TL'), corner('TR')], [corner('BL'), corner('BR')]];
      // 逻辑格 (x, y)，x/y ∈ [0, 4)：中心显示格 (1,1) 的四角为逻辑格 (0..1, 0..1)，向外按最近角延伸
      const cells = new Int16Array(16);
      for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
        cells[y * 4 + x] = c[Math.min(1, Math.max(0, y - 1))][Math.min(1, Math.max(0, x - 1))];
      }
      const grid = { width: 4, height: 4, cells };
      for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) {
        if (i === 1 && j === 1) continue;
        // 显示格 (i, j) 在 4×4 逻辑格中对应显示格 (i+1, j+1)
        picks[j * 3 + i] = resolveCell(compiled, grid, i + 1, j + 1, offset)[0];
      }
    } else if (rule.terrain !== undefined) {
      const t = rule.terrain;
      const cells = new Int16Array(9).fill(EMPTY_TERRAIN);
      cells[4] = t;
      const at: Record<string, number> = { N: 1, NE: 2, E: 5, SE: 8, S: 7, SW: 6, W: 3, NW: 0 };
      for (const [k, i] of Object.entries(at)) cells[i] = rule.match[k as SampleKey]?.terrain ?? EMPTY_TERRAIN;
      const grid = { width: 3, height: 3, cells };
      for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) {
        if (i === 1 && j === 1) continue;
        picks[j * 3 + i] = resolveCell(compiled, grid, i, j, offset)[0];
      }
    }
  }
  const width = tw * 3;
  const height = th * 3;
  const rgba = new Uint8ClampedArray(width * height * 4);
  picks.forEach((idx, k) => {
    const tile = idx >= 0 ? tileset.tiles[idx] : undefined;
    if (!tile || k === 4) return;
    const img = tileImageCache.get(tile);
    blendLayer(rgba, width, height, img.rgba, img.width, img.height, 1, (k % 3) * tw, Math.floor(k / 3) * th);
  });
  return { rgba, width, height, offsetX: -tw, offsetY: -th };
}
