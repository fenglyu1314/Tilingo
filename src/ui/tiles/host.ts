import type { Id } from '../../core/types';
import type { TileDocument } from '../../tiles/document/model';

/**
 * Tile 文档宿主（由 App 装配）：Tile Studio 的所有修改都经它进入该文档的撤销栈（D-050）。
 * 原位修改（地形画刷笔画）走 checkpoint → touch → settle：checkpoint 记撤销点并返回可原位修改的新文档。
 */
export interface TileDocHost {
  doc: TileDocument;
  commit(next: TileDocument, status?: string): void;
  checkpoint(fn: (doc: TileDocument) => TileDocument): TileDocument;
  touch(): void;
  /** 落定原位修改：笔迹已直接写在文档的格缓冲上（checkpoint 时已深拷贝撤销快照），只刷新引用，不记撤销点 */
  settle(): void;
  status(text: string): void;
  createMissing(mapId: Id, layerId: Id, x: number, y: number): void;
  editTile(tilesetId: Id, tileId: Id, neighbors?: (Id | null)[]): void;
  exportTilemap(mapId: Id, format: 'png' | 'tiled'): void;
  exportTilesetSheet(tilesetId: Id): void;
}
