# 03 拾色器设计

> 依据：当前代码实现（主要文件：`src/ui/ColorPicker.tsx`、`src/ui/Panels.tsx`、`src/ui/ToolRail.tsx`、`src/editor/EditorPanel.tsx`、`src/App.tsx`、`src/ipc/panels.ts`、`src-tauri/src/lib.rs`、`src/styles.css`）；相关决策见 `Docs/DecisionLog.md`（D-012、D-015、D-018、D-025、D-026、D-029）。
> 用途：记录现有拾色器的设计与代码边界，供后续维护对照；本文只描述已实现行为，不提出新方案。
> 日期：2026-12-27

## 1. 范围与术语

「拾色器」在代码中对应三层内容，本文全部覆盖：

| 层 | 内容 | 代码位置 |
|---|---|---|
| 颜色数据与工具 | `RGBA` 元组、HEX 解析与格式化、HSV 转换、拖动与滑杆组件 | `src/types.ts`、`src/ui/ColorPicker.tsx` |
| 颜色选择 UI | 弹出式 RGBA 拾色器、颜色面板、调色板、工具箱色块 | `src/ui/ColorPicker.tsx`、`src/ui/Panels.tsx`、`src/ui/ToolRail.tsx` |
| 取色入口 | 画布吸管工具、全屏吸管（Windows） | `src/editor/EditorPanel.tsx`、`src-tauri/src/lib.rs` |

术语与 `Docs/02-UiGlossary.md` 一致：前景色 / 背景色属于工具箱与颜色状态；颜色面板、调色板属于右侧停靠区的面板，可脱离为浮动面板；弹出式拾色器属于浮层，不是独立原生窗口。

## 2. 颜色数据与权威状态

### 2.1 数据结构与格式

- `src/types.ts`：`RGBA = [number, number, number, number]`，四个通道均为 0–255；透明度是颜色的一部分（D-015）。
- `src/ui/ColorPicker.tsx` 提供统一工具：`rgbaToHex`（`#RRGGBBAA`，大写）、`parseHexColor`（`#` 可省略，支持 `#RGB` / `#RGBA` / `#RRGGBB` / `#RRGGBBAA`，省略 alpha 时按 255）、`rgbaToCss`、`sameRgba`。
- `rgbToHsv(c, fallbackHue)` / `hsvToRgb({h,s,v})` 用于 RGB 与 HSV 互转：`h` 为 0–360，`s` / `v` 为 0–1；灰阶（`s = 0`）无法反推色相，因此 `rgbToHsv` 接受 `fallbackHue`，UI 中传入上一次色相以保持色相条位置。
- 透明色统一用 CSS 类 `.alpha-checker` 的棋盘格底衬配合 `rgbaToCss()` 显示；色块由底衬 + `.color-btn-fill` 覆盖层组成。

### 2.2 主窗口为颜色权威

- `src/App.tsx` 持有 `foreground`（默认 `[240, 220, 130, 255]`）与 `background`（默认 `[29, 43, 83, 255]`），`swapColors()` 交换两者；颜色不属于 `CanvasDocument`，不进入撤销栈与文档序列化。
- 绘制与填充取前景色：`foregroundRef` 供笔画、油漆桶使用；`EditorPanel` 的 `onPickColor={setForeground}` 把画布吸管结果写回前景色。
- 浮动面板按 D-012 / D-025 协议与主窗口保持一致：`PanelSyncPayload` 携带 `foreground` / `background` 经 `panel://sync` 下发；`PanelAction` 中 `color` 与 `palette` 面板的 `set-foreground` / `set-background`、`color` 的 `swap-colors`、两面板的 `activate-canvas-picker` 经 `panel://action` 回传主窗口（`src/ipc/panels.ts`、`src/panels/PanelWindow.tsx`）。

### 2.3 颜色入口一览

| 入口 | 行为 | 代码位置 |
|---|---|---|
| 工具箱前景 / 背景色块 | `ColorButton` 覆盖整个色块，点击弹出拾色器；`placement="right"`；旁边有交换按钮与前景 alpha 百分比 | `src/ui/ToolRail.tsx` |
| 新建画布 / 新建 Tile 对话框 | 背景颜色字段用 `ColorButton` 与 `rgbaToHex` 文本（D-018） | `src/ui/Dialogs.tsx`、`src/App.tsx` |
| 首选项「主题」「网格」页 | 主题主色覆盖、网格线颜色用 `ColorButton`，结果写为 HEX 字符串 | `src/settings/SettingsWindow.tsx` |
| Tile 独立编辑工具条 | `ColorButton` 设置该窗口局部前景色 | `src/editor/TileEditorWindow.tsx` |
| 调色板面板 | 32 色预设色板（左键前景 / 右键背景）+「拾色器」按钮 | `src/ui/Panels.tsx` 的 `PalettePanel` |
| 颜色面板 | SV 方块、色相条、透明度滑条与 HEX 编辑当前目标色 | `src/ui/Panels.tsx` 的 `ColorPanel` |

## 3. 弹出式 RGBA 拾色器

### 3.1 `ColorButton`（触发与生命周期）

- 打开时记录 `oldColor`（新旧对比基准）与 `draft`（草稿色），通过 `createPortal` 把 `.color-popover` 挂到 `document.body`，固定定位。
- `useLayoutEffect` 按 `placement`（`bottom` / `right`）计算位置，超出窗口边界时翻转 / 回夹到窗口内（留 4px 边距），首次定位前用 `visibility: hidden` 避免闪跳。
- 关闭条件：外部 `pointerdown`（捕获阶段）、Esc、取消按钮；确认按钮才调用 `onChange(draft)`，即草稿不会即时写回权威状态。
- 全屏吸管期间 `onPickingChange` 维护 `pickingRef`：此时忽略外部点击与 Esc 关闭，避免取色过程被打断。
- `disabled` 时自动关闭弹层；自定义触发内容（`children`）用于调色板里的「拾色器」按钮。

### 3.2 `RgbaPicker`（编辑界面）

从上到下：新旧颜色对比（左原色 / 右当前色 + 还原按钮）、SV 方块、色相条、RGB / HSV 模式切换、滑杆与数值、吸管按钮行、HEX 行。

- SV 方块以 `hsl(h, 100%, 50%)` 为底，叠白 → 透明与黑 → 透明两层渐变；缩略点位于 `(s, 1-v)`；色相条为红 → 黄 → 绿 → 青 → 蓝 → 品红 → 红的 7 色标渐变。
- `dragHandlers` 用 `setPointerCapture` + `getBoundingClientRect` 输出元素内归一化坐标（0–1），供弹出式拾色器与颜色面板的 SV 方块、色相条复用。
- `SliderRow` 是弹出式拾色器 RGB / HSV 滑杆与颜色面板透明度滑条共用的滑杆行：渐变轨道 + `input[type=range]` + 数值输入；输入时用本地 `draft` 文本，失焦或 `rangeHint` 变化时回落到显示值，数值提交经 `commitNumber` 做范围裁剪。滑杆取值范围：RGB / A 为 0–255，H 为 0–360°，S / V 为 0–100%。
- 组件内 `hsv` 状态与 `value` 双向同步：外部颜色变化时重算 HSV（保留上次色相），内部改动经 `emit` / `emitHsv` / `emitRgba` 更新草稿并同步 HSV；`hexFocused` 保证正在编辑 HEX 时不被外部值覆盖。
- HEX 行标签为 `HEX`，输入框显示完整 `#RRGGBBAA`（`rgbaToHex` 结果）；`parseHexColor` 成功即更新草稿，`hexFocused` 期间不被同步值覆盖。

### 3.3 吸管按钮

- 「画布吸管」（仅在传入 `onCanvasPick` 时显示）：关闭弹层并切换到画布吸管工具。
- 「全屏吸管」：调用 `invoke('pick_screen_color')`，取色期间 `document.body` 加 `.eyedropper-active`，并在捕获阶段拦截 `pointerdown` / `mousedown` / `click` / `keydown`，防止点击画布落笔或 Esc 误触发其他快捷键；返回颜色直接写入草稿。

## 4. 颜色面板与调色板

### 4.1 `ColorPanel`（PS 式颜色面板）

- 顶部为重叠式前景 / 背景色块（`.color-panel-swatch-pair`），点击切换当前编辑目标 `target`；右侧显示目标 HEX，另有交换按钮与画布吸管按钮。
- 主体为 SV 方块 + 色相条 + 透明度滑条（A）：SV 方块复用 `.rgba-sv`，以 `hsl(h, 100%, 50%)` 为底叠白 / 黑渐变，拖动映射为 `s = fx`、`v = 1 - fy`，缩略点位于 `(s, 1-v)`；色相条复用 `.rgba-bar.rgba-hue`，拖动映射为 `h = fx × 360`（上限 359.999）；两者都用 `dragHandlers` 与 `emitHsv`。
- A 滑条复用 `SliderRow` 的 `alpha` 模式（棋盘格底 + `rgba(r,g,b,0)` → `rgba(r,g,b,1)` 渐变），范围 0–255，改动只替换 RGBA 的 alpha 通道；`rgbToHsv` / `hsvToRgb` 负责与 RGBA 的双向换算。HSV 在代码里类型名为 `Hsv`，`v` 即 PS 文案中的 B。
- HEX 行由 `#` 前缀标签与输入框组成（输入框省略 `#`），显示 `#RRGGBBAA`，输入即解析并更新当前目标色。
- 目标切换与颜色变化时，以 `rgbToHsv(value, prev.h)` 重算 HSV（灰阶保留上次色相）并刷新 HEX（正在编辑 HEX 时除外）。

### 4.2 `PalettePanel`（调色板）

`PALETTE` 为 32 个 `#RRGGBBAA` 预设色（4 行 × 8 列），8 列网格；左键设前景、右键设背景，选中态以 `sameRgba(foreground, color)` 判定；下方「拾色器」按钮是带色块预览的 `ColorButton`，可进入画布吸管。

## 5. 画布吸管

- 工具 `picker`（快捷键 `I`，`EditorTool` 之一）在可绘制时可用；`ColorButton`、调色板、颜色面板的 `onCanvasPick` 都指向 `handleSelectTool('picker')`，浮动面板经 `activate-canvas-picker` 动作回传。
- `pickCanvasColor(wx, wy, hit)`（`src/editor/EditorPanel.tsx`）按画布世界坐标读取**当前激活图层**的真实 RGBA（含 alpha）：普通像素图层用 `readPixel(layer, px, py)`；命中 Tile 时先由 `strokeTargetAt` 定位目标，再换算 Tile 内局部坐标读取 Tile 内部图层。
- 点击（`handlePointerDown`）仅在画布范围内且 `picked[3] > 0` 时调用 `onPickColor`，即完全透明像素不取色；取色不进入绘制分支、不产生撤销记录。
- 悬停预览（`handlePointerMove`）：仅在 `picker` 工具、可绘制、无变换、无空格临时工具与无拖动时生效；预览经 `createPortal` 挂到 `body`，76×76 棋盘格底 + 颜色填充 + 中心十字 + HEX 文本，位置为 `(clientX - 88, clientY - 88)`（光标左上方）；颜色相同且光标位移小于 2px 时复用上一状态，避免重复渲染；指针离开、工具 / 可绘制状态 / 变换变化时清空。

## 6. 全屏吸管（Windows）

### 6.1 调用链

`src/ui/ColorPicker.tsx` 的 `pickScreenColor()` → Tauri 命令 `pick_screen_color`（`src-tauri/src/lib.rs`）→ `tauri::async_runtime::spawn_blocking(screen_picker::wait_and_pick)`；非 Windows 平台该命令返回 `None`。结果类型为 `[u8; 4] | null`，前端直接作为 RGBA 使用。

### 6.2 Rust 实现（`screen_picker` 模块，纯 Win32 API，不新增依赖）

- 进入时用 `GetDC(NULL)` + `BitBlt` 一次性冻结整个虚拟桌面（`SM_*VIRTUALSCREEN`）到内存位图；之后只从该位图取样，不逐帧读屏。
- 创建全屏 `WS_EX_TOPMOST | WS_EX_TOOLWINDOW` 遮罩（`WM_PAINT` 重绘冻结快照，吞掉其余鼠标按键、双击、滚轮、键盘与上下文菜单消息）与 `WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE` 放大预览窗；放大窗不拦截鼠标，点击始终落到遮罩。
- 放大区为 17×17 源像素（奇数保证正中心是光标所在像素），缩放系数随系统 DPI（`dpi` 下限 96，`zoom = round(12 × dpi/96)`，下限 8px）；`StretchBlt` 只拷贝与虚拟桌面相交部分，越界处保持深色；`blend_grid` 按亮度叠加像素网格线；中心像素加黑 / 白双层框；信息区绘制色块、HEX、RGB、坐标与操作提示；`UpdateLayeredWindow` 提交内容（DIB 自下而上，写入时换算 y）。
- `SetTimer(..., 16)` 轮询光标与 Esc（`GetAsyncKeyState` 兜底，遮罩未获焦点也能取消）；`refresh()` 在光标未移动时直接返回。取色无时间限制。
- 交互：左键按下记录颜色并忽略进入后 80ms 内的残留点击，抬起时才 `close(color)`；右键抬起或 Esc 松开 `close(None)` 取消。按下记录、抬起结束的写法保证整个点击（含 `WM_*BUTTONUP`）都被遮罩吞掉，不会漏给下层窗口。
- `colorref_to_rgba` 把 `GetPixel` 的 COLORREF（`0x00BBGGRR`）转为 `[r, g, b, 255]`；`CLR_INVALID` 返回 `None`。屏幕取色恒为不透明，因此不会引入新的 alpha 语义。`close()` 先经 `mpsc` 发送结果，再销毁两个窗口并释放位图、DC、字体。

## 7. UI 布局

### 7.1 在主窗口中的位置

编号沿用 `Docs/02-UiGlossary.md`：

```
┌──────────────────────────────────────────────────────────┐
│ ② 菜单栏 / ⑤ 工具选项栏                                    │
├────┬────────────────────────────────┬─┬────────────────┤
│ ③  │ ④⑥ 文档区                       │⑨│ ⑦ 停靠区       │
│ 工 │                                │分│ ┌ 颜色 ─────┐ │
│ 具 │                                │隔│ ├ Tile 集 ──┤ │
│ 箱 │                                │条│ ├ 调色板 ──┤ │
│    │                                │ │ └ 图层 ────┘ │
│ 前 │                                │ │   （填充）    │
│ 背 │                                │ │               │
│ 色 │                                │ │               │
├────┴────────────────────────────────┴─┴────────────────┤
│ ⑧ 状态栏                                                 │
└──────────────────────────────────────────────────────────┘
```

- 左侧工具箱 `.tool-rail` 宽 44px；`.dock-column` 为 `flex: 0 0 var(--dock-width)`（默认 300px，分隔条可拖到 220–560px），列内 `flex-direction: column; gap: 3px`，面板间以深色缝分隔。
- 默认停靠顺序为颜色 → Tile 集 → 调色板 → 图层（`DEFAULT_DOCK_ORDER`）；最后一个展开的面板（图层）`flex: 1 1 0` 填满剩余高度，其余面板按内容自适应或使用持久化高度。
- 面板标题头 `.dock-header` 高 26px（深色标题条 + 握把 + 标签式标题 + 折叠箭头 + 操作区），底边 `.dock-resize-handle` 高 5px 用于拖动调高（面板最小 72px）；`sized` 面板的 `.dock-body` 为 `flex: 1; min-height: 0; overflow: auto`。
- 颜色面板与调色板可折叠、在列内拖动重排、拖出成为浮动面板（D-025 / D-026）；浮动时自绘标题栏 `.float-titlebar` 高 28px，内容区 `.panel-window-body` 为 `flex` 纵向布局。

### 7.2 工具箱前景 / 背景色块

`.color-swatches` 是 34×48 的相对定位容器，位于工具箱底部（`.rail-spacer` 之下）：两个 22×22 色块绝对定位，前景 `left: 0; top: 0; z-index: 2`，背景 `right: 0; bottom: 0`，均带 1px 边框与阴影形成重叠效果；交换按钮 `.swap-btn` 16×16 位于 `right: -2px; top: -4px` 且 `z-index: 3`；前景 alpha 百分比以 9px 文本贴在容器底部居中。`ColorButton` 用 `.color-btn-cover` 绝对覆盖整个色块，弹层 `placement="right"` 从色块右侧展开。

### 7.3 颜色面板

```
┌ 颜色 ──────────────────────────────┐ ← 26px 标签头
│ [前/背重叠色块] #RRGGBBAA  ⇄  吸管 │
│ ┌────── SV 方块 108px ──────────┐ │
│ │                              │ │
│ └──────────────────────────────┘ │
│ ▬▬▬▬▬▬ 色相条 12px ▬▬▬▬▬▬      │
│ A  ▬▬▬▬▬▬▬▬▬▬▬▬▬▬  [ 255 ]      │
│ #  [ F0DC82FF ]                    │
└────────────────────────────────────┘
```

- `.color-panel-body` 为 `flex column; gap: 6px; padding: 8px`；当面板被设定高度或填充时 `flex: 1; min-height: 0`。
- 色块对 `.color-panel-swatch-pair` 为 38×32 相对定位容器，内含两个 22×22 的 `.color-target`（前景左上 / 背景右下），选中目标用 2px `--accent` 描边并置顶；右侧 HEX 文本占剩余宽度，末尾是交换与吸管两个 22×22 `.icon-btn`。
- SV 方块复用 `.rgba-sv`（108px 高、缩略点 10×10），色相条复用 `.rgba-bar.rgba-hue`（12px 高、滑块 6px 宽且上下各溢出 3px）；面板被拖高（`.dock-panel.sized`）时 `.color-panel-sv` 以 `flex: 1; min-height: 96px` 吸收剩余高度。
- 透明度滑条所在 `.color-panel-sliders.rgba-sliders` 内是单行 `.rgba-channel-row` 栅格（12px 标签 / `1fr` 轨道 / 48px 数值输入，列间距 5px），轨道叠 `.alpha-checker` 且高 12px、数值输入高 20px 右对齐、滑块 6×18；HEX 行有上边框。

### 7.4 调色板

`.palette-grid` 为 8 列网格（32 个色板 = 4 行 × 8 列），`gap: 2px; padding: 8px`；每个 `.palette-swatch` 高 20px，选中态为 2px `--accent` 描边 + 1px 偏移；下方 `.palette-picker`（`padding: 0 8px 8px`）内是占满宽度的「拾色器」触发按钮，右侧内嵌 18×14 的色块预览。

### 7.5 弹出式 RGBA 拾色器

```
┌ .color-popover (248px, fixed) ─────┐
│ [原色|当前色]              ↺      │ ← 76×24
│ ┌──────── SV 方块 108px ────────┐ │
│ │                              │ │
│ └──────────────────────────────┘ │
│ ▬▬▬▬▬▬ 色相条 12px ▬▬▬▬▬▬     │
│ [  RGB  ] [  HSV  ]             │
│ R ▬▬▬▬▬▬▬▬ [ 240 ]            │
│ G / B / A 各一行                 │
│ [ 画布吸管 ] [ 全屏吸管 ]        │
│ HEX [ #F0DC82FF ]               │
│ ─────────────────────────────── │
│                    取消   确认   │
└──────────────────────────────────┘
```

- `.color-popover` 固定宽 248px、`padding: 8px`、`max-height: calc(100vh - 16px)`、`overflow-y: auto`、`z-index: 300`，经 `createPortal` 挂到 `document.body`。
- 定位以触发按钮的 `getBoundingClientRect()` 为基准：`placement="bottom"` 取 `(btn.left, btn.bottom + 4)`，`placement="right"` 取 `(btn.right + 6, btn.top)`；右侧或底部溢出时回夹 / 翻转到窗口内并保留 4px 边距，首次布局完成前 `visibility: hidden`。
- 内部 `.rgba-picker` 为 `flex column; gap: 6px`；对比色块 76×24 由两个等分半块组成，SV 方块 108px 高、缩略点 10×10，色相条 12px 高（滑块 6px 宽且上下各溢出 3px）；滑杆行同 7.3 的栅格；HEX 行有上边框；弹层底部的取消 / 确认行由 `.color-popover-actions` 单独提供，不属于 `.rgba-picker`。

### 7.6 浮层层级与画布吸管预览

CSS `z-index` 从低到高：模态 / 右键菜单背景 100 → 右键菜单 101 → 面板拖动幽灵 200 → 拾色器弹层 300 → 画布吸管预览 400。弹层与预览都挂在 `body`，避免被停靠面板或画布视口的 `overflow: hidden` 裁切。

画布吸管预览 `.canvas-picker-preview` 为 76×76 固定定位、`pointer-events: none`，位于 `(clientX - 88, clientY - 88)`（光标左上方）；内部是棋盘格底 + 颜色填充 + 9×9 中心十字 + 底部 HEX 文本条。全屏吸管启动后由 Rust 原生置顶窗口覆盖整个虚拟桌面，不在上述 CSS 层级内；此时页面加 `.eyedropper-active` 强制十字光标。

### 7.7 全屏吸管放大镜（Rust 自绘布局）

`screen_picker::make_layout(dpi)` 以 `s = max(dpi, 96) / 96` 换算全部尺寸：`zoom = round(12s)`（下限 8）、`mag = 17 × zoom`、`border = max(round(s), 1)`、`pad = round(10s)`、`swatch = round(48s)`、`hint_h = round(22s)`、`info_top = border + mag + 1`、`win_w = mag + 2border`、`win_h = info_top + pad + swatch + pad + 1 + hint_h + border`、`gap = round(16s)`、`text_x = border + pad + swatch + pad`；三档字号为 `round(18s)` / `round(13s)` / `round(12s)`。

窗口自上而下：1px 边框 → 17×17 放大网格区 → 1px 分隔线 → 信息区（左侧 48s 色块，右侧从 `text_x` 起依次为 HEX、RGB、光标坐标三行）→ 1px 分隔线 → 提示区（居中「左键取色 · 右键 / Esc 取消」）。默认定位在光标左上方 `(pt.x - gap - win_w, pt.y - gap - win_h)`；超出所在显示器时翻转到另一侧，最后夹在显示器矩形内，由 `UpdateLayeredWindow` 提交。

## 8. 样式与实现约束

`src/styles.css` 中与拾色器相关的类：`.alpha-checker`（透明棋盘格）、`.color-btn` / `.color-btn-fill` / `.color-btn-cover`、`.picker-trigger-*`、`.color-popover*`（`z-index: 300`）、`.rgba-*`（对比、SV、色相条、滑杆、HEX、模式切换、吸管按钮）、`.canvas-picker-preview*`（`z-index: 400`）、`.eyedropper-active`（强制十字光标）、`.palette-*`（预设色板）与 `.color-panel-*`（颜色面板，含 `.color-panel-sv`）。

拾色器弹层与画布吸管预览都用 `createPortal` 挂到 `document.body`，避免被停靠面板 / 画布视口的 `overflow: hidden` 裁切。颜色面板、调色板遵循 D-025 / D-026 的面板布局与持久化；主题色由 `src/theme/` 的语义 token 管理（D-029），拾色器只产出 RGBA / HEX，不直接改主题 token。

当前实现不含：CMYK / Lab 等其它颜色模型、色域警告与非 Web 安全色提示、颜色历史或自定义色板持久化、非 Windows 的全屏吸管。以上属代码事实而非方案取舍；是否需要补做 `[待定]`，性能与跨窗口同步开销无实测数据 `[待验证]`。

## 9. 代码索引

| 主题 | 文件 |
|---|---|
| RGBA 类型 | `src/types.ts` |
| 颜色工具、HSV 转换、拖动、滑杆、弹出式拾色器、全屏吸管前端入口 | `src/ui/ColorPicker.tsx` |
| 颜色面板、调色板、图层 / Tile 集面板 | `src/ui/Panels.tsx` |
| 工具箱色块与交换 | `src/ui/ToolRail.tsx` |
| 画布吸管工具与悬停预览 | `src/editor/EditorPanel.tsx` |
| 颜色权威状态、菜单 / 工具 / 面板动作接线 | `src/App.tsx` |
| 面板同步协议与动作类型 | `src/ipc/panels.ts`、`src/panels/PanelWindow.tsx` |
| 全屏吸管 Rust 命令与 Win32 实现 | `src-tauri/src/lib.rs`（`pick_screen_color`、`screen_picker`） |
| 样式 | `src/styles.css` |
