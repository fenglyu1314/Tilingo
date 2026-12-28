# 04 新建画布 / 新建 Tile 窗口设计

> 依据：当前代码实现（`src/ui/Dialogs.tsx`、`src/App.tsx`、`src/styles.css`、`src/ui/ColorPicker.tsx`、`src/model/document.ts`、`src/ipc/settings.ts`）；相关决策见 `Docs/DecisionLog.md`（D-018、D-027、D-028、D-035、D-036、D-041）；术语见 `Docs/02-UiGlossary.md`、`Docs/03-ColorPicker.md`。
> 用途：记录「新建画布」与「新建 Tile」模态对话框的常用尺寸选择列表与背景颜色快捷选项设计，作为实现与后续维护依据；本文描述已确认并实施的设计。
> 日期：2026-12-28（D-041 扩展至「新建 Tile」）
> 2026-12-29 注：「新建 Tile」对话框描述的是现行实现，将随 `Docs/05-TileSystem.md` 重构拆为「新建 Tileset」（设 `tileSize`）与「Tileset 内新增 tile」（尺寸固定）（D-043、D-049），实现落地后再更新；「新建画布」部分不受影响。

## 1. 范围与定位

- 按 D-028，新建画布属于①类「内部模态对话框」：阻塞、短命、小内容、上下文相关，不改为独立原生窗口。
- 本设计先作用于「新建画布」对话框（D-036），后由 D-041 扩展到「新建 Tile（独立子画布）」，两者共用 `NewSurfaceDialog`；「新增参考图图层」仍复用原 `ModalDialog`，不扩大改动范围（L0-101）。
- 参考软件的交互范式：Aseprite 的背景单选（透明 / 白 / 黑，默认透明）与尺寸预设入口（[New Sprite](https://aseprite.app/docs/new-sprite)、[尺寸预设说明](https://spritegeek.com/docs/files/new-sprite)）；Photoshop 的「背景内容」枚举与修改预设后转自定义（[Adobe 帮助](https://helpx.adobe.com/cn/photoshop/desktop/create-open-import-images/create-images/create-documents-using-presets.html)）；Krita 与 Clip Studio Paint 的分组「预设」下拉与交换宽高按钮（[Krita 手册](https://docs.krita.org/zh_CN/reference_manual/create_new_document.html)、[CSP 帮助](https://help.clip-studio.com/zh-tw/manual_tc/210_files/新建立畫布.htm)）。

## 2. 窗口布局

对话框宽度由通用模态的 320px 增至 400px，以容纳四个背景选项与宽高行，仍居中显示：

```
┌────────────────────────────────────────────┐
│ 新建画布                                   │
│ 名称      [ 未命名画布                   ]  │
│ 常用尺寸  [ 512 × 512 · 像素方块        ▾ ] │
│ 宽度 [ 512 ] px    ⇄    高度 [ 512 ] px     │
│ 背景颜色                                   │
│ ┌───────┬───────┬───────┬────────┐         │
│ │▦ 透明 │■ 黑色 │□ 白色 │◧ 自定义│         │
│ └───────┴───────┴───────┴────────┘         │
│ 自定义色  [色块]  #RRGGBBAA  ← 仅选中时出现 │
│                          [取消] [创建画布] │
└────────────────────────────────────────────┘
```

自上而下：名称 → 常用尺寸下拉 → 宽度 / 高度（含交换按钮）→ 背景颜色单选组 →（条件显示）自定义颜色行 → 校验错误 → 取消 / 创建画布。打开时焦点仍在名称输入框；名称等文本输入框内 Enter 提交、对话框内 Esc 关闭（本对话框新增，其余模态保持原行为）。

## 3. 常用尺寸选择列表

采用分组下拉（`<select>` + `<optgroup>`），预设仅提供宽高，不覆盖首选项中的网格、默认尺寸等设置。

| 分组 | 尺寸（px） |
|---|---|
| 像素方块 | 16×16、32×32、64×64、128×128、256×256、512×512 |
| 地图 / 大画布 | 512×256、1024×512、1024×1024、2048×1024、2048×2048 |
| 屏幕比例 | 320×180、640×360、1280×720 |
| 自定义 | 当宽高不匹配任何预设时自动选中，不作为可选项 |

联动规则：

1. 选择某个预设即把宽、高填入对应输入框。
2. 手动修改宽度或高度后，若新值不匹配任何预设，下拉自动切到「自定义」，避免高亮与实际尺寸不一致（与 Photoshop / CSP 行为一致）。
3. 打开对话框时宽高沿用 `applySettings` 写入的首选项默认尺寸（D-027）；若命中预设则高亮对应项，否则显示「自定义」。
4. `⇄` 按钮交换宽、高数值，便于横竖画布互换（CSP 同款）。
5. 宽高校验不变：须为 1–8192 的整数像素，错误时显示「宽高需为 1–8192 的整数像素」。

## 4. 背景颜色快捷选项

四种互斥单选，默认选中「透明」（D-036，修订 D-018 的原白色默认）：

| 选项 | RGBA | 交互 |
|---|---|---|
| 透明 | `[0, 0, 0, 0]` | 点选即生效 |
| 黑色 | `[0, 0, 0, 255]` | 点选即生效 |
| 白色 | `[255, 255, 255, 255]` | 点选即生效 |
| 自定义 | 用户指定的 RGBA（含 alpha，初始值 `#8090A8FF`） | 选中后展开 `ColorButton` + `#RRGGBBAA` 显示，复用 `RgbaPicker` 完成取色 |

- 自定义颜色支持完整 RGBA（含 alpha），沿用项目「透明度是颜色的一部分」的数据模型（`Docs/03-ColorPicker.md` 2.1）。
- 在「透明 / 黑 / 白」之间切换不覆盖上次自定义色；重新点「自定义」恢复该颜色。
- 「透明」仅表示首个像素图层以 `[0, 0, 0, 0]` 填充，画布仍按 D-035 只含一个普通像素图层「图层 1」，视口显示棋盘格；不引入 PS / Aseprite 的不可擦除特殊「背景」图层。
- 背景色仍经 `createEmptyDocument` 的 `fillLayer` 写入首个像素图层，序列化与导出链路无需改动。

## 5. 状态与代码边界

| 内容 | 位置 |
|---|---|
| `NewCanvasDialog` 专用组件（预设列表、尺寸行、背景单选组、自定义色行） | `src/ui/Dialogs.tsx` |
| 原有 `ModalDialog` / `DialogField` / `ContextMenu` | `src/ui/Dialogs.tsx`（保持不变） |
| 对话框状态、创建提交 `handleCreateCanvas`、菜单与空状态入口 | `src/App.tsx` |
| 对话框宽度、预设下拉、宽高行、背景四选项与自定义色行样式 | `src/styles.css` |
| 颜色显示与拾色器复用 | `src/ui/ColorPicker.tsx`（不改动） |

状态设计：

- `canvasPresetKey(w, h)`：由宽高实时派生当前预设值（`custom` 或 `WxH` 字符串），按 `CANVAS_SIZE_PRESETS` 匹配，不单独维护状态；宽高变化时下拉自动同步。
- `newCanvasBgMode`：`transparent | black | white | custom`，默认 `transparent`。
- `newCanvasCustomBg`：自定义背景色 RGBA，独立于四选项状态保存。
- 提交时按 `newCanvasBgMode` 解析出实际 RGBA 传入 `createEmptyDocument`；其中自定义模式取 `newCanvasCustomBg`。

不持久化对话框内的自定义背景色或上次所选预设；首选项默认尺寸仍只由 `settings.json` 提供，不改 settings 数据结构（D-027）。

## 6. 样式与实现约束

- 全部配色使用 `src/theme/` 语义 token（D-029），背景选项的透明 / 黑 / 白色块使用 `.alpha-checker` 棋盘格底衬 + 实际颜色填充，选中态用 `--accent` 描边。
- 背景选项用原生 `<input type="radio">` 承载单选语义与键盘方向键行为，标签作为可点区域；自定义色行的 `ColorButton` 需在其弹层打开时不被模态背景遮挡（`z-index` 沿用 `Docs/03-ColorPicker.md` 7.6）。
- 不新增依赖，不改动 Rust 后端、capability 与 `settings.json` 结构。

## 7. 方案取舍记录

| 取舍点 | 结论 | 理由 |
|---|---|---|
| 常用尺寸呈现形态 | 分组下拉（推荐方案） | 预设条目较多且按用途分组，下拉最紧凑，符合 D-028 的小内容模态；可见芯片网格会让对话框增高约 90px；Aseprite 式尺寸框旁小按钮可发现性较弱 |
| 自定义背景是否限制不透明 | 允许完整 RGBA | 复用现有 `ColorButton` 与 `RGBA` 数据模型，避免为单一对话框增加独立的颜色裁剪规则 |
| 是否同步改造「新建 Tile」 | 是（D-041 修订） | D-036 时未改造；D-041 按用户要求复用同一对话框骨架，提供 Tile 尺寸预设与背景快捷选项，默认蓝灰 `#8090A8FF` 保持不变 |

## 8. 代码索引

| 主题 | 文件 |
|---|---|
| 共享对话框 `NewSurfaceDialog`、`NewCanvasDialog` / `NewTileDialog`、`CANVAS_SIZE_PRESETS` / `TILE_SIZE_PRESETS`、`NEW_CANVAS_BG_COLORS` | `src/ui/Dialogs.tsx` |
| 对话框状态与创建接线（`handleCreateCanvas` / `handleCreateTile`） | `src/App.tsx` |
| 对话框样式（`.modal-box-wide`、`.new-canvas-fields`、`.nc-*` 通用） | `src/styles.css` |
| 拾色器复用 | `src/ui/ColorPicker.tsx` |
| 背景填充与文档创建 | `src/model/document.ts` |
| 默认画布尺寸设置 | `src/ipc/settings.ts` |

## 9. 新建 Tile 对话框（D-041）

参照「新建画布」布局，共用 `NewSurfaceDialog` 与 `.modal-box-wide` / `.nc-*` 样式；差异仅在标题（「新建 Tile（独立子画布）」）、确认文案（「创建 Tile」）、尺寸预设、校验范围与默认背景。

**Tile 常用尺寸预设（`TILE_SIZE_PRESETS`）**：

| 分组 | 尺寸（px） |
|---|---|
| 常用方块 | 8×8、16×16、24×24、32×32、48×48、64×64 |
| 精灵 / 非方形 | 16×24、16×32、32×48、32×64、64×32、64×128 |
| 大图块 | 96×96、128×64、128×128、256×256 |
| 自定义 | 当宽高不匹配任何预设时自动选中，不作为可选项 |

- 联动与交互同 §3：选择预设填宽高、手改转自定义、`⇄` 交换宽高、宽高须为 1–1024 的整数像素（错误提示「Tile 宽高需为 1–1024 的整数像素」）。
- 背景颜色为透明 / 黑 / 白 / 自定义四选一，语义同 §4（透明仅以 `[0,0,0,0]` 填充 Tile 首个像素图层，经 `createTileInstance` 的 `fillLayer` 写入，不引入特殊背景层）；默认选中「自定义」，颜色为蓝灰 `#8090A8FF`（D-018 默认，与 `DEFAULT_NEW_CANVAS_CUSTOM_BG` 共用），保持新建 Tile 在画布上清晰可辨；切换至透明 / 黑 / 白再点「自定义」可恢复上次颜色。
- 状态：`newTileBgMode: NewCanvasBgMode`（默认 `custom`）、`newTileCustomBg: RGBA`（默认 `[128,144,168,255]`）；提交时按模式解析 RGBA 传入 `createTileInstance`。不持久化对话框内选择，首选项默认尺寸仍只作用于新建画布。
