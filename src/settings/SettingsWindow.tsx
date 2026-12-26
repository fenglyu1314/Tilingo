import { useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from '../ipc/commands';
import { emitSettingsReady, emitSettingsUpdate, type SettingsSyncPayload } from '../ipc/events';
import { CHECKER_SIZES, DEFAULT_SETTINGS, type AppSettings, type CheckerSize } from '../ipc/settings';
import { ColorButton, parseHexColor, rgbaToHex } from '../ui/ColorPicker';
import { BUILTIN_PRESETS, type ThemePreset } from '../theme/presets';
import { findPreset } from '../theme/store';
import { PRIMARY_TOKEN_META, type ThemeToken, type ThemeTokens } from '../theme/tokens';
import type { RGBA } from '../types';

type SettingsCategory = 'general' | 'theme' | 'grid' | 'canvas';

const CATEGORIES: { id: SettingsCategory; label: string }[] = [
  { id: 'general', label: '通用' },
  { id: 'theme', label: '主题' },
  { id: 'grid', label: '网格' },
  { id: 'canvas', label: '画布' },
];

const clampInt = (v: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(v)));

/** CSS 颜色字符串（#hex 或 rgba()）→ RGBA */
function cssColorToRgba(str: string): RGBA | null {
  const hex = parseHexColor(str);
  if (hex) return hex;
  const m = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)/.exec(str);
  if (m) {
    const c = (n: string) => Math.min(255, Math.max(0, Math.round(Number(n))));
    return [c(m[1]), c(m[2]), c(m[3]), m[4] !== undefined ? c(String(Number(m[4]) * 255)) : 255];
  }
  return null;
}

const newPresetId = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `preset-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export function SettingsWindow() {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [category, setCategory] = useState<SettingsCategory>('general');
  const [naming, setNaming] = useState(false);
  const [presetName, setPresetName] = useState('');

  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | null = null;
    void listen<SettingsSyncPayload>('settings://sync', (event) => {
      setSettings(event.payload.settings);
    }).then((fn) => { unlisten = fn; });
    void emitSettingsReady();
    return () => unlisten?.();
  }, []);

  const update = (patch: Partial<AppSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      void emitSettingsUpdate(next);
      return next;
    });
  };

  // ---- 主题页 ----
  const preset = findPreset(settings.themeId, settings.customThemes);
  const effectiveTokens: ThemeTokens = { ...preset.tokens, ...settings.themeOverrides };
  const allPresets = [...BUILTIN_PRESETS, ...settings.customThemes];

  const selectPreset = (id: string) => update({ themeId: id, themeOverrides: {} });

  const deletePreset = (id: string) => {
    const customThemes = settings.customThemes.filter((p) => p.id !== id);
    const patch: Partial<AppSettings> = { customThemes };
    if (settings.themeId === id) { patch.themeId = 'dark'; patch.themeOverrides = {}; }
    update(patch);
  };

  const savePreset = () => {
    const name = presetName.trim();
    if (!name) return;
    const custom: ThemePreset = {
      id: newPresetId(),
      name,
      builtin: false,
      scheme: preset.scheme,
      tokens: effectiveTokens,
    };
    update({ customThemes: [...settings.customThemes, custom], themeId: custom.id, themeOverrides: {} });
    setNaming(false);
    setPresetName('');
  };

  const setOverride = (token: ThemeToken, rgba: RGBA) => {
    update({ themeOverrides: { ...settings.themeOverrides, [token]: rgbaToHex(rgba) } });
  };

  const tokenRgba = (token: ThemeToken): RGBA => cssColorToRgba(effectiveTokens[token]) ?? [0, 0, 0, 255];
  const hasOverrides = Object.keys(settings.themeOverrides).length > 0;

  return (
    <div className="standalone-window settings-window">
      <div className="standalone-toolbar">
        <strong>首选项</strong>
      </div>
      <div className="settings-layout">
        <nav className="settings-nav">
          {CATEGORIES.map((c) => (
            <button
              key={c.id}
              type="button"
              className={category === c.id ? 'active' : ''}
              onClick={() => setCategory(c.id)}
            >
              {c.label}
            </button>
          ))}
        </nav>
        <div className="settings-content">
          {category === 'general' && (
            <div className="settings-field">
              <div className="settings-label">
                <span>撤销历史深度</span>
                <span className="hint">保留的撤销步数上限（10–1000）</span>
              </div>
              <input
                type="number"
                min={10}
                max={1000}
                value={settings.undoDepth}
                onChange={(e) => update({ undoDepth: clampInt(Number(e.target.value) || 100, 10, 1000) })}
              />
              <span className="hint">步</span>
            </div>
          )}
          {category === 'theme' && (
            <>
              <div className="settings-theme-presets">
                {allPresets.map((p) => (
                  <div key={p.id} className={`settings-theme-preset ${p.id === settings.themeId ? 'active' : ''}`}>
                    <button type="button" className="settings-theme-preset-main" onClick={() => selectPreset(p.id)}>
                      <span className="settings-theme-preset-swatch" style={{ background: p.tokens.bg }} />
                      <span className="settings-theme-preset-name">{p.name}</span>
                    </button>
                    {!p.builtin && (
                      <button type="button" className="settings-theme-preset-del" title="删除预设" onClick={() => deletePreset(p.id)}>×</button>
                    )}
                  </div>
                ))}
              </div>
              {(['界面', '画布'] as const).map((group) => (
                <div key={group} className="settings-theme-group">
                  <div className="settings-theme-group-title">{group}</div>
                  {PRIMARY_TOKEN_META.filter((m) => m.group === group).map((m) => (
                    <div key={m.token} className="settings-field">
                      <div className="settings-label"><span>{m.label}</span></div>
                      <div className="modal-color-controls">
                        <ColorButton value={tokenRgba(m.token)} onChange={(c) => setOverride(m.token, c)} title={m.label} />
                        <span className="mono">{rgbaToHex(tokenRgba(m.token))}</span>
                      </div>
                    </div>
                  ))}
                </div>
              ))}
              <div className="settings-theme-actions">
                {naming ? (
                  <>
                    <input
                      type="text" autoFocus placeholder="预设名称" value={presetName}
                      onChange={(e) => setPresetName(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') savePreset(); else if (e.key === 'Escape') setNaming(false); }}
                    />
                    <button type="button" className="primary" onClick={savePreset} disabled={!presetName.trim()}>保存</button>
                    <button type="button" onClick={() => setNaming(false)}>取消</button>
                  </>
                ) : (
                  <>
                    <button type="button" onClick={() => setNaming(true)}>保存为预设</button>
                    <button type="button" onClick={() => update({ themeOverrides: {} })} disabled={!hasOverrides}>恢复默认</button>
                  </>
                )}
              </div>
            </>
          )}
          {category === 'grid' && (
            <>
              <div className="settings-field">
                <div className="settings-label">
                  <span>网格线颜色</span>
                  <span className="hint">独立于主题预设，切换主题不会改变</span>
                </div>
                <div className="modal-color-controls">
                  <ColorButton
                    value={cssColorToRgba(settings.gridColor) ?? [0, 0, 0, 255]}
                    onChange={(c) => update({ gridColor: rgbaToHex(c) })}
                    title="网格线颜色"
                  />
                  <span className="mono">{settings.gridColor}</span>
                </div>
              </div>
              <div className="settings-field">
                <div className="settings-label">
                  <span>网格尺寸</span>
                  <span className="hint">画布与 Tile 的网格辅助线间距（0 关闭，0–512）</span>
                </div>
                <input
                  type="number"
                  min={0}
                  max={512}
                  value={settings.gridSize}
                  onChange={(e) => update({ gridSize: clampInt(Number(e.target.value) || 0, 0, 512) })}
                />
                <span className="hint">px</span>
              </div>
            </>
          )}
          {category === 'canvas' && (
            <>
              <div className="settings-field">
                <div className="settings-label">
                  <span>默认画布宽度</span>
                  <span className="hint">新建画布对话框的预填值（1–8192）</span>
                </div>
                <input
                  type="number"
                  min={1}
                  max={8192}
                  value={settings.defaultCanvasWidth}
                  onChange={(e) => update({ defaultCanvasWidth: clampInt(Number(e.target.value) || 512, 1, 8192) })}
                />
                <span className="hint">px</span>
              </div>
              <div className="settings-field">
                <div className="settings-label">
                  <span>默认画布高度</span>
                  <span className="hint">新建画布对话框的预填值（1–8192）</span>
                </div>
                <input
                  type="number"
                  min={1}
                  max={8192}
                  value={settings.defaultCanvasHeight}
                  onChange={(e) => update({ defaultCanvasHeight: clampInt(Number(e.target.value) || 512, 1, 8192) })}
                />
                <span className="hint">px</span>
              </div>
              <div className="settings-field">
                <div className="settings-label">
                  <span>棋盘格背景尺寸</span>
                  <span className="hint">透明底与视口棋盘格的单格边长</span>
                </div>
                <select
                  value={settings.checkerSize}
                  onChange={(e) => update({ checkerSize: Number(e.target.value) as CheckerSize })}
                >
                  {CHECKER_SIZES.map((size) => (
                    <option key={size} value={size}>{size} × {size} px</option>
                  ))}
                </select>
              </div>
            </>
          )}
          <div className="settings-hint">改动即时生效并自动保存。</div>
        </div>
      </div>
    </div>
  );
}
