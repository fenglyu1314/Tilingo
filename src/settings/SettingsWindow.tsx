import { useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from '../ipc/commands';
import { emitSettingsReady, emitSettingsUpdate, emitShortcutsUpdate, type SettingsSyncPayload, type ShortcutsPayload } from '../ipc/events';
import {
  commandBindingFromEvent, DEFAULT_SHORTCUTS, findConflicts, formatBinding, getAction, holdBindingFromEvent,
  isModifierName, resolveShortcuts, SHORTCUT_ACTIONS, type ShortcutId, type ShortcutMap,
} from '../ipc/shortcuts';
import { CHECKER_SIZES, DEFAULT_SETTINGS, MAX_AUTO_SAVE_SECONDS, type AppSettings, type CheckerSize } from '../ipc/settings';
import { ColorButton, parseHexColor, rgbaToHex } from '../ui/ColorPicker';
import { Icon } from '../ui/icons';
import { BUILTIN_PRESETS, type ThemePreset } from '../theme/presets';
import { findPreset } from '../theme/store';
import { PRIMARY_TOKEN_META, type ThemeToken, type ThemeTokens } from '../theme/tokens';
import type { RGBA } from '../types';

type SettingsCategory = 'general' | 'theme' | 'grid' | 'canvas' | 'shortcuts';

const CATEGORIES: { id: SettingsCategory; label: string }[] = [
  { id: 'general', label: '通用' },
  { id: 'theme', label: '主题' },
  { id: 'grid', label: '网格' },
  { id: 'canvas', label: '画布' },
  { id: 'shortcuts', label: '快捷键' },
];

/** 快捷键分组（按动作表顺序） */
const SHORTCUT_GROUPS = [...new Set(SHORTCUT_ACTIONS.map((a) => a.group))];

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

/** 默认主题预设的 token（首选项各项与默认配置对比的基准） */
const DEFAULT_THEME_TOKENS = BUILTIN_PRESETS.find((p) => p.id === DEFAULT_SETTINGS.themeId)!.tokens;

/** 颜色按 RGBA 归一化比较，避免 #RRGGBBAA 与 rgba() 写法差异误判为已修改 */
const sameColor = (a: string, b: string): boolean => {
  const ca = cssColorToRgba(a);
  const cb = cssColorToRgba(b);
  return !!ca && !!cb && ca.every((v, i) => v === cb[i]);
};

/** 设置项相对默认配置有改动时显示的重置图标 */
function ResetButton({ changed, label, onReset }: { changed: boolean; label: string; onReset: () => void }) {
  if (!changed) return null;
  return (
    <button
      type="button"
      className="icon-btn settings-reset-btn"
      title={`重置为默认：${label}`}
      aria-label={`重置${label}为默认值`}
      onClick={onReset}
    >
      <Icon name="reset" size={14} />
    </button>
  );
}

const newPresetId = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `preset-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export function SettingsWindow() {
  const [intervalDraft, setIntervalDraft] = useState<string | null>(null);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [category, setCategory] = useState<SettingsCategory>('general');
  const [naming, setNaming] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [shortcuts, setShortcuts] = useState<ShortcutMap>(DEFAULT_SHORTCUTS);
  const [recording, setRecording] = useState<ShortcutId | null>(null);
  const [shortcutNotice, setShortcutNotice] = useState('');

  useEffect(() => {
    if (!isTauri()) return;
    let live = true;
    const listeners = [
      listen<SettingsSyncPayload>('settings://sync', event => {
        if (live) setSettings(event.payload.settings);
      }),
      listen<ShortcutsPayload>('shortcuts://sync', event => {
        if (live) setShortcuts(resolveShortcuts(event.payload.shortcuts));
      }),
    ];
    void Promise.all(listeners).then(() => { if (live) void emitSettingsReady(); });
    return () => {
      live = false;
      listeners.forEach(listener => { void listener.then(stop => stop()); });
    };
  }, []);

  // ---- 快捷键页（D-033）----
  const updateShortcuts = (next: ShortcutMap) => {
    setShortcuts(next);
    void emitShortcutsUpdate(next);
  };

  /** 设置绑定；同一冲突范围内已占用该键的动作改为未设置 */
  const assignShortcut = (id: ShortcutId, binding: string | null) => {
    const next: ShortcutMap = { ...shortcuts, [id]: binding };
    const conflicts = binding ? findConflicts(shortcuts, id, binding) : [];
    for (const c of conflicts) next[c] = null;
    updateShortcuts(next);
    setShortcutNotice(conflicts.length
      ? `「${binding}」原属于「${conflicts.map((c) => getAction(c).label).join('、')}」，已改为未设置`
      : '');
  };

  // 录制按键：命令键需按下主键（可带修饰键）；按住键取单个物理键；拖动修饰键只接受 Ctrl / Alt / Shift
  useEffect(() => {
    if (!recording) return;
    const kind = getAction(recording).kind;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      let binding: string | null = null;
      if (kind === 'command') binding = commandBindingFromEvent(e);
      else {
        const name = holdBindingFromEvent(e);
        if (kind === 'modifier' && name && !isModifierName(name)) {
          setShortcutNotice('拖动修饰键只能是 Ctrl / Alt / Shift');
          return;
        }
        binding = name;
      }
      if (!binding) return;
      assignShortcut(recording, binding);
      setRecording(null);
    };
    const onKeyUp = (e: KeyboardEvent) => { if (e.key === 'Alt') e.preventDefault(); };
    const onBlur = () => setRecording(null);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', onBlur);
    };
  });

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

  /** 把单个主题色重置为默认配置的值：默认预设下清除覆盖，其他预设下写入默认色 */
  const resetToken = (token: ThemeToken) => {
    const overrides = { ...settings.themeOverrides };
    if (settings.themeId === DEFAULT_SETTINGS.themeId) delete overrides[token];
    else overrides[token] = DEFAULT_THEME_TOKENS[token];
    update({ themeOverrides: overrides });
  };

  const resetPreset = () => update({ themeId: DEFAULT_SETTINGS.themeId, themeOverrides: {} });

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
              <ResetButton
                changed={settings.undoDepth !== DEFAULT_SETTINGS.undoDepth}
                label="撤销历史深度"
                onReset={() => update({ undoDepth: DEFAULT_SETTINGS.undoDepth })}
              />
            </div>
          )}
          {category === 'general' && (
            <div className="settings-field">
              <div className="settings-label">
                <label htmlFor="auto-save-seconds">自动保存间隔</label>
                <span className="hint">每张画布保留最新恢复副本，不覆盖原文件。默认 60 秒。</span>
                {intervalDraft !== null && (!Number.isInteger(Number(intervalDraft)) ||
                  Number(intervalDraft) < 1 || Number(intervalDraft) > MAX_AUTO_SAVE_SECONDS) &&
                  <span className="modal-error" role="alert">请输入 1 至 86400 的整数秒数</span>}
              </div>
              <input id="auto-save-seconds" type="number" min={1} max={MAX_AUTO_SAVE_SECONDS} step={1}
                title="请输入 1 至 86400 的整数秒数"
                value={intervalDraft ?? settings.autoSaveSeconds}
                onChange={e => {
                  const input = e.currentTarget;
                  setIntervalDraft(input.value);
                  if (input.validity.valid && input.value) update({ autoSaveSeconds: input.valueAsNumber });
                }}
                onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                onBlur={() => setIntervalDraft(null)} />
              <span className="hint">秒</span>
              <ResetButton changed={settings.autoSaveSeconds !== DEFAULT_SETTINGS.autoSaveSeconds}
                label="自动保存间隔" onReset={() => {
                  setIntervalDraft(null);
                  update({ autoSaveSeconds: DEFAULT_SETTINGS.autoSaveSeconds });
                }} />
            </div>
          )}
          {category === 'theme' && (
            <>
              <div className="settings-field">
                <div className="settings-label"><span>主题预设</span></div>
                <ResetButton
                  changed={settings.themeId !== DEFAULT_SETTINGS.themeId}
                  label="主题预设"
                  onReset={resetPreset}
                />
              </div>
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
                        <ResetButton
                          changed={!sameColor(effectiveTokens[m.token], DEFAULT_THEME_TOKENS[m.token])}
                          label={m.label}
                          onReset={() => resetToken(m.token)}
                        />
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
                  <ResetButton
                    changed={!sameColor(settings.gridColor, DEFAULT_SETTINGS.gridColor)}
                    label="网格线颜色"
                    onReset={() => update({ gridColor: DEFAULT_SETTINGS.gridColor })}
                  />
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
              <ResetButton
                changed={settings.gridSize !== DEFAULT_SETTINGS.gridSize}
                label="网格尺寸"
                onReset={() => update({ gridSize: DEFAULT_SETTINGS.gridSize })}
              />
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
              <ResetButton
                changed={settings.defaultCanvasWidth !== DEFAULT_SETTINGS.defaultCanvasWidth}
                label="默认画布宽度"
                onReset={() => update({ defaultCanvasWidth: DEFAULT_SETTINGS.defaultCanvasWidth })}
              />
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
              <ResetButton
                changed={settings.defaultCanvasHeight !== DEFAULT_SETTINGS.defaultCanvasHeight}
                label="默认画布高度"
                onReset={() => update({ defaultCanvasHeight: DEFAULT_SETTINGS.defaultCanvasHeight })}
              />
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
                <ResetButton
                  changed={settings.checkerSize !== DEFAULT_SETTINGS.checkerSize}
                  label="棋盘格背景尺寸"
                  onReset={() => update({ checkerSize: DEFAULT_SETTINGS.checkerSize })}
                />
              </div>
            </>
          )}
          {category === 'shortcuts' && (
            <>
              <div className="settings-shortcut-intro hint">
                点击快捷键后按下新按键（再次点击取消录制）；拖动修饰键只能是 Ctrl / Alt / Shift；同一范围内冲突时，原动作改为未设置。
              </div>
              {SHORTCUT_GROUPS.map((group) => (
                <div key={group} className="settings-theme-group">
                  <div className="settings-theme-group-title">{group}</div>
                  {SHORTCUT_ACTIONS.filter((a) => a.group === group).map((a) => {
                    const id = a.id as ShortcutId;
                    const value = shortcuts[id];
                    return (
                      <div key={a.id} className="settings-field settings-shortcut-row">
                        <div className="settings-label"><span>{a.label}</span></div>
                        <button
                          type="button"
                          className={`settings-shortcut-key mono ${recording === id ? 'recording' : ''} ${value ? '' : 'unset'}`}
                          onClick={() => { setShortcutNotice(''); setRecording(recording === id ? null : id); }}
                          title="点击后按下新按键"
                        >
                          {recording === id ? '请按下按键…' : formatBinding(value)}
                        </button>
                        <ResetButton
                          changed={value !== a.defaultBinding}
                          label={`${a.label}快捷键（${a.defaultBinding}）`}
                          onReset={() => assignShortcut(id, a.defaultBinding)}
                        />
                        <button type="button" onClick={() => assignShortcut(id, null)} disabled={!value} title="清除快捷键">清除</button>
                      </div>
                    );
                  })}
                </div>
              ))}
              <div className="settings-theme-actions">
                <button type="button" onClick={() => { updateShortcuts(DEFAULT_SHORTCUTS); setShortcutNotice('已恢复全部默认快捷键'); }}>全部恢复默认</button>
                {shortcutNotice && <span className="hint">{shortcutNotice}</span>}
              </div>
            </>
          )}
          <div className="settings-hint">改动即时生效并自动保存。</div>
        </div>
      </div>
    </div>
  );
}
