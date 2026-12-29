import type { SampleKey } from '../../tiles/geometry';
import type { Id, TerrainSetDef, TileTerrainConfig } from '../../types';
import { modeKeys } from '../../tiles/autotile/godot';

export interface TerrainEditableTile {
  id: Id;
  name: string;
  terrain?: TileTerrainConfig;
}

export interface TileTerrainEditorProps {
  tile: TerrainEditableTile | null;
  terrainSets: TerrainSetDef[];
  onChange: (tileId: Id, config: TileTerrainConfig) => void;
  onManageTerrainSets: () => void;
}

const MODE_LABELS: Record<TerrainSetDef['mode'], string> = {
  'dual-corner': '4 角 / 双网格 tile16',
  blob: 'blob47（8 邻位）',
  edge: '4 边（16）',
};

const GRID_3X3: (SampleKey | null)[] = ['NW', 'N', 'NE', 'W', null, 'E', 'SW', 'S', 'SE'];
const GRID_4CORNER: (SampleKey | null)[] = ['TL', null, 'TR', null, null, null, 'BL', null, 'BR'];

function optionLabel(value: number | undefined, set: TerrainSetDef | undefined): string {
  if (value === undefined) return '任意';
  if (value === -1) return '空白';
  return set?.terrains.find((t) => t.id === value)?.name ?? `地形 ${value}`;
}

/** 逐 tile 邻接位编辑（D-056）：每方向 Godot 单值地形 id 或 -1 空白；地形集由独立对话框管理 */
export function TileTerrainEditor(props: TileTerrainEditorProps) {
  const { tile, terrainSets, onChange, onManageTerrainSets } = props;
  const cfg = tile?.terrain;
  const set = terrainSets.find((s) => s.id === cfg?.terrainSetId);
  const keys = set ? modeKeys(set.mode) : [];
  const cycle = set ? [undefined, ...set.terrains.map((t) => t.id), -1] : [];

  function update(patch: Partial<TileTerrainConfig>) {
    if (!tile || !cfg) return;
    onChange(tile.id, { ...cfg, ...patch });
  }

  function cycleBit(key: SampleKey) {
    if (!cfg || !set) return;
    const cur = cfg.peeringBits[key];
    const idx = cycle.indexOf(cur);
    const next = cycle[(idx + 1) % cycle.length];
    const bits = { ...cfg.peeringBits };
    if (next === undefined) delete bits[key]; else bits[key] = next;
    update({ peeringBits: bits });
  }

  return (
    <div className="tile-terrain-editor">
      <div className="studio-side-head">
        <strong>地形配置</strong>
        <button type="button" className="small-btn" onClick={onManageTerrainSets}>地形集…</button>
      </div>
      {!tile && <div className="panel-hint">先选中一个 Tile 以设置其地形与邻接位</div>}
      {tile && !cfg && (
        <div className="panel-hint">该 Tile 尚未归属地形集，请新建地形集后再按模板创建 Tile</div>
      )}
      {tile && cfg && set && (
        <>
          <label className="mini-field">地形集
            <select value={cfg.terrainSetId} onChange={(e) => {
              const nextSet = terrainSets.find((s) => s.id === e.target.value);
              if (nextSet) onChange(tile.id, { ...cfg, terrainSetId: nextSet.id, terrain: nextSet.baseTerrain, peeringBits: {} });
            }}>
              {terrainSets.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <div className="terrain-row">
            <label className="mini-field">本格地形
              <select value={cfg.terrain} onChange={(e) => update({ terrain: Number(e.target.value) })}>
                {set.terrains.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </label>
            <label className="mini-field">概率<input type="number" min={0.01} max={100} step={0.1} value={cfg.probability} onChange={(e) => update({ probability: Math.max(0.01, Number(e.target.value) || 1) })} /></label>
          </div>
          <div className="panel-hint">邻接位（{MODE_LABELS[set.mode]}）：点击循环 任意 → {set.terrains.map((t) => t.name).join(' → ')} → 空白</div>
          <div className="terracing-matrix">
            {(set.mode === 'dual-corner' ? GRID_4CORNER : GRID_3X3).map((key, i) => {
              if (!key || !keys.includes(key)) return <span key={i} className="terracing-cell empty" />;
              const v = cfg.peeringBits[key];
              const color = v === undefined || v === -1 ? undefined : set.terrains.find((t) => t.id === v)?.color;
              return (
                <button key={key} type="button" className="terracing-cell" onClick={() => cycleBit(key)}
                  title={`${key}：${optionLabel(v, set)}（点击切换）`}
                  style={color ? { backgroundColor: `rgba(${color[0]},${color[1]},${color[2]},0.7)` } : undefined}>
                  {v === undefined ? '·' : v === -1 ? '×' : set.terrains.find((t) => t.id === v)?.name.slice(0, 2) ?? v}
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
