export class History<T> {
  private past: T[] = [];
  private future: T[] = [];
  private limit: number;

  constructor(limit = 100) {
    this.limit = limit;
  }

  /** 调整撤销历史上限（首选项）；立即裁掉超出部分 */
  setLimit(limit: number): void {
    this.limit = Math.max(1, Math.floor(limit));
    while (this.past.length > this.limit) this.past.shift();
  }

  /** 在修改文档前调用，保存当前状态作为撤销点 */
  push(before: T): void {
    this.past.push(before);
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
  }

  undo(current: T): T | null {
    const previous = this.past.pop();
    if (previous === undefined) return null;
    this.future.push(current);
    return previous;
  }

  redo(current: T): T | null {
    const next = this.future.pop();
    if (next === undefined) return null;
    this.past.push(current);
    return next;
  }

  clear(): void {
    this.past = [];
    this.future = [];
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }
}
