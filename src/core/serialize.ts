import type { EditSurface, Id, LayerRole, PixelLayer, Surface } from './types';

export function bytesToBase64(bytes: Uint8Array | Uint8ClampedArray): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8ClampedArray {
  const binary = atob(base64);
  const bytes = new Uint8ClampedArray(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export interface SerializedPixelLayer {
  id: Id;
  name: string;
  type: 'pixel';
  role?: LayerRole;
  resolutionScale?: number;
  visible: boolean;
  opacity: number;
  width: number;
  height: number;
  rgba: string;
}

export interface SerializedSurface {
  width: number;
  height: number;
  gridSize: number;
  showGrid: boolean;
  layers: SerializedPixelLayer[];
}

export function encodePixelLayer(layer: PixelLayer): SerializedPixelLayer {
  return {
    id: layer.id, name: layer.name, type: 'pixel',
    role: layer.role, resolutionScale: layer.resolutionScale,
    visible: layer.visible, opacity: layer.opacity, width: layer.width, height: layer.height,
    rgba: bytesToBase64(layer.rgba),
  };
}

export function decodePixelLayer(data: SerializedPixelLayer): PixelLayer {
  const rgba = base64ToBytes(data.rgba);
  if (rgba.length !== data.width * data.height * 4) throw new Error(`图层像素长度异常: ${data.name}`);
  const scale = Math.max(1, Math.min(8, Math.round(data.resolutionScale ?? 1)));
  return {
    id: data.id, name: data.name, type: 'pixel',
    role: data.role === 'reference' && scale > 1 ? 'reference' : 'pixel',
    resolutionScale: scale,
    visible: data.visible, opacity: data.opacity, width: data.width, height: data.height, rgba,
  };
}

export function encodeSurface(s: Surface): SerializedSurface {
  return { width: s.width, height: s.height, gridSize: s.gridSize, showGrid: s.showGrid, layers: s.layers.map(encodePixelLayer) };
}

export function decodeSurface(data: SerializedSurface): Surface {
  return {
    width: data.width, height: data.height, gridSize: data.gridSize ?? 32, showGrid: data.showGrid ?? true,
    layers: data.layers.filter((l) => l && l.type === 'pixel').map(decodePixelLayer),
  };
}

export function decodeEditSurface(id: Id, name: string, data: SerializedSurface): EditSurface {
  return { id, name, ...decodeSurface(data) };
}
