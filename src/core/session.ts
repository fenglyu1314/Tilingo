import type { DirtyRect, EditSurface } from './types';

/**
 * 编辑会话契约（D-049）：编辑器（paint）只看到「一个 Surface + 一个撤销宿主 + 一张可选只读背景」，
 * 不知道被编辑的是绘画文档还是 tile 源；宿主（绘画文档 / Tile 文档）实现 HistoryHost 负责撤销与落盘。
 */
export interface HistoryHost {
  /** 原位修改前记录撤销点（如笔画开始、拖动开始） */
  record(before: EditSurface): void;
  /** 提交新的 Surface 快照；before 缺省时以当前 Surface 为撤销点 */
  commit(next: EditSurface, before?: EditSurface): void;
  /** 静默替换 Surface（不记撤销），如剪切为悬浮像素时 */
  replace(next: EditSurface): void;
  /** 原位修改进行中通知：触发重绘与 Surface 变更事件，不记撤销 */
  touch(dirty?: DirtyRect): void;
  /** 原位修改结束：把当前 Surface 落定为新快照（不记撤销） */
  settle(): void;
}

/** 只读环境底图：Surface 本地像素坐标下的位置（可为负，表示在 Surface 外围），编辑器按坐标画成淡化背景 */
export interface Backdrop {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
}

export interface EditSession {
  /** 会话标识：选区、变换、悬浮像素按它归属 */
  key: string;
  surface: EditSurface;
  /** 尺寸锁定：tile 源为 true（尺寸恒等于所属 Tileset 的 tileSize） */
  sizeLocked: boolean;
  history: HistoryHost;
  backdrop?: Backdrop | null;
  /** 顶部返回条显示的名字；为空表示不显示返回条（绘画文档） */
  title: string;
  exitLabel?: string;
  onExit?: () => void;
}
