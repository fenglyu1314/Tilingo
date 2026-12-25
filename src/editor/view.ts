import type { ViewTransform } from '../types';

export const MIN_SCALE = 0.25;
export const MAX_SCALE = 24;

export function zoomAt(view: ViewTransform, factor: number, sx: number, sy: number): ViewTransform {
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, view.scale * factor));
  const k = scale / view.scale;
  return {
    scale,
    offsetX: sx - (sx - view.offsetX) * k,
    offsetY: sy - (sy - view.offsetY) * k,
  };
}

export function screenToWorld(view: ViewTransform, sx: number, sy: number): { x: number; y: number } {
  return { x: (sx - view.offsetX) / view.scale, y: (sy - view.offsetY) / view.scale };
}

export function fitView(contentSize: number, width: number, height: number, padding = 24): ViewTransform {
  const scale = Math.min((width - padding * 2) / contentSize, (height - padding * 2) / contentSize);
  return {
    scale,
    offsetX: (width - contentSize * scale) / 2,
    offsetY: (height - contentSize * scale) / 2,
  };
}
