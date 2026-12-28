export interface StatusInfo {
  worldX: number | null;
  worldY: number | null;
  pixelX: number | null;
  pixelY: number | null;
  zoom: number;
  status: string;
  toolName: string;
  /** 临时切换时的原工具名 */
  baseToolName?: string;
  /** 触发临时切换的按键名 */
  tempKey?: string | null;
  tileName: string;
  layerName: string;
  tileCount: number;
  placedCount: number;
  mode: string;
}

export function StatusBar({ info }: { info: StatusInfo }) {
  const coord = info.worldX !== null && info.worldY !== null ? `${info.worldX}, ${info.worldY}` : '—, —';
  const pixel = info.pixelX !== null && info.pixelY !== null ? `${String(info.pixelX).padStart(2, '0')}, ${String(info.pixelY).padStart(2, '0')}` : '--, --';
  const toolText = info.baseToolName
    ? `${info.baseToolName} → ${info.toolName}${info.tempKey ? `（${info.tempKey} 临时）` : '（临时）'}`
    : info.toolName;
  return (
    <footer className="status-bar">
      <span className="status-cell status-message">{info.status}</span>
      <span className="status-cell">工具 {toolText}</span>
      <span className="status-cell mono">X {coord}</span>
      <span className="status-cell mono">PX {pixel}</span>
      <span className="status-cell mono">{Math.round(info.zoom * 100)}%</span>
      <span className="status-cell">Tile {info.tileName || '—'}</span>
      <span className="status-cell">图层 {info.layerName || '—'}</span>
      <span className="status-cell mono">{info.tileCount} 块 / {info.placedCount} 格</span>
      <span className="status-cell">{info.mode}</span>
    </footer>
  );
}
