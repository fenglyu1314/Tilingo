import type { CanvasDocument } from '../types';
import { serializeDocument } from './serialize';

export interface RecoveryCandidate {
  id: string;
  name: string;
  modified: number;
}

export const DEFAULT_AUTO_SAVE_SECONDS = 60;
export const MAX_AUTO_SAVE_SECONDS = 86400;

export function autoSaveSecondsOrDefault(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_AUTO_SAVE_SECONDS
    ? value : DEFAULT_AUTO_SAVE_SECONDS;
}

export function scheduleRecovery(seconds: number, tick: () => void, clock: Pick<Window, 'setInterval' | 'clearInterval'> = window) {
  const timer = clock.setInterval(tick, autoSaveSecondsOrDefault(seconds) * 1000);
  return () => clock.clearInterval(timer);
}

// 每份副本独立排队，清理必须晚于已发出的写入，避免退出后又出现旧副本。
export class RecoveryCopy {
  private revision: number | null = null;
  savedAt: number | null = null;
  private pending: Promise<void> | null = null;

  restored(revision: number) {
    this.revision = revision;
  }

  async update(doc: CanvasDocument, revision: number, write: (content: Uint8Array) => Promise<void>) {
    if (this.pending || this.revision === revision) return false;
    const data = serializeDocument(doc);
    const operation = write(data).then(() => {
      this.revision = revision;
      this.savedAt = Date.now();
    });
    this.pending = operation;
    try {
      await operation;
      return true;
    } finally {
      if (this.pending === operation) this.pending = null;
    }
  }

  async discard(remove: () => Promise<void>) {
    if (this.revision === null && !this.pending) return;
    const operation = (this.pending ?? Promise.resolve()).catch(() => {}).then(async () => {
      if (this.revision === null) return;
      await remove();
      this.revision = null;
      this.savedAt = null;
    });
    this.pending = operation;
    try {
      await operation;
    } finally {
      if (this.pending === operation) this.pending = null;
    }
  }
}
