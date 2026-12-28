# 01 最小原型方案（单窗口）

> 依据：`Docs/Old/设计纪要.md`、`Docs/DecisionLog.md`（D-001 ~ D-008）
> 日期：2026-12-26
> 适用范围：M0 最小原型；不替代 `Docs/Old/设计纪要.md` 中的 M1 完整范围
> 2026-12-29 注：`Docs/Old/设计纪要.md` 为早期文件，仅作备份，不再作为依据，本文对它的引用只作历史记录。本文 Tile 相关内容（Tile 图层 / Tile 实例 / 拼接预览 / 隔离编辑）描述的是现行实现，已决定按 `Docs/05-TileSystem.md` 重构（D-042 ~ D-054），实现落地后再更新正文；冲突时以 05 与决策台账为准。

## 1. 目标与边界

### 1.1 原型要验证的三件事

1. **Tile 对象模型**：以 Tile 为绘画原子（独立图层栈、整体移动、防误改）能否支撑顺手的像素绘画。
2. **引用链路**：Tile 拥有稳定 ID，拼接预览按 ID 引用；修改 Tile 内部像素后，预览中所有引用该 Tile 的格子同步更新。
3. **完整技术栈**：Tauri 2 桌面壳、React / TypeScript UI、WebGL2 主渲染器（Canvas2D 回退）、Rust 后端持久化能够端到端跑通。

### 1.2 明确排除

4K 画布、256×256 chunk 与 chunk 级 copy-on-write 撤销、性能压测、自动拼接规则引擎、邻接图鉴、等距与 4.8.8 几何、动画时间轴与洋葱片、TMJ/TMX 与 PNG 导出、多窗口与窗口拆分、Rust 后台并行编解码。

`Docs/Old/设计纪要.md` 第 7 节原定「先做 4K 性能地基」，随 Tile 对象模型调整为先做本原型；性能地基在原型验证通过后再按新数据模型重定。

## 2. 对象模型（核心）

```text
Document
└─ TileLayer（特殊容器层，一对多容纳 Tile 实例，不直接存像素）
   ├─ Tile 实例（唯一 ID，智能对象式嵌套文档）
   │  └─ Layer[]（完整图层栈）
   │     └─ RGBA 像素（原型固定 32×32）
   └─ Tile 实例（唯一 ID；复制后深拷贝并分配新 ID）
      └─ Layer[]（完整图层栈）
```

- **Tile 实例**：一等独立对象，拥有唯一 ID、在 Tile 层中的位置、内部完整图层栈与像素；是绘画模块与拼接预览之间唯一的共享单位。Tile 层一对多，每个实例彼此独立；**不引入「共享定义 + 多实例引用」二元结构**，复制实例会深拷贝内部图层与像素并自动分配新 ID，修改副本不影响原件（D-005）。预览格阵按实例 ID 引用，编辑某实例内部像素时，所有引用该 ID 的格子同步更新。
- **TileLayer**：只容纳 Tile 实例的特殊图层，不直接存储自由像素；「每个 Tile 自带独立图层」是 Tile 对象的基础能力，无需用户手动逐块建层。原型阶段主文档仅含 Tile 层；正式版本允许 Tile 层与普通像素图层共存（D-006）。
- **TileRef**：预览格阵中保存的 Tile 实例引用（ID 与可选变换），不复制像素。
- **Chunk**（纪要 4.1）：256×256 像素的内部存储分块，对拼贴不可见、无语义；原型不实现。

**原型几何约定**：正交视角；Tile 尺寸固定 32×32；预览格阵格尺寸 = Tile 尺寸，固定 16×16 格；新 Tile 为透明。

### 2.1 未决项 `[待定]`

以下事项尚未拍板，原型按下表默认实现，以免阻塞开发；拍板后在本文档与 `Docs/DecisionLog.md` 同步修订：

| 事项 | 原型默认实现 | 备注 |
|---|---|---|
| Tile 内部图层能力范围 | 架构按完整图层栈设计；原型实现增删、显隐、调序、不透明度，混合模式仅 normal | 混合模式、图层组、蒙版字段预留 |
| 删除仍被引用的 Tile | 禁止删除并提示 | 另一选项是置空引用，待定 |
| 动画归属（Tile 内部帧序列 vs 外层按帧组织 Tile 实例） | 不涉及，仅预留扩展位 | M3 前必须定案 |

## 3. 技术架构

### 3.1 进程与数据权威

- Tauri 2 采用「一个 Core 进程 + 一个或多个 WebView 进程」，Core 路由全部 IPC，并适合管理全局状态（依据：https://v2.tauri.app/concept/process-model/ ）。
- 原型为单 WebView：文档权威驻留前端内存，不经 IPC 逐帧传输像素（延续纪要 4.6）；Rust 侧负责持久化读写与窗口管理。
- **多窗口扩展预留**：窗口创建与 Tile 变更广播封装为独立协议层。后续拆出独立预览窗口时，经 `emit_to` / `Channel` 传递 Tile 级增量（32×32 RGBA 约 4 KB），而非整画布数据。依据：Tauri 2 事件负载为 JSON 字符串、不适合较大消息（https://tauri.app/zh-cn/develop/calling-frontend ）；WebView 之间无共享状态，需经 Rust `tauri::State` 手动接线（https://github.com/tauri-apps/tauri/pull/11782 ）；单窗口内嵌多 WebView 仍需 `unstable` Cargo feature（Tauri JS API `webview` 文档），故窗口拆分后置。

### 3.2 前端模块划分

| 模块 | 职责 |
|---|---|
| `document/` | Document、TileLayer、Tile、Layer 状态与稳定 ID 生成；撤销/重做栈（原型为 Tile 小快照） |
| `editor/` | 对象模式（选中/整体拖动 Tile）、像素模式（Tile 内部落笔）、图层面板、铅笔/橡皮/取色器 |
| `renderer/` | WebGL2 主合成器与 Canvas2D 回退；Tile 图集纹理、格阵绘制、脏 Tile 局部上传 |
| `preview/` | 拼接预览面板；格阵 → TileRef 数组，订阅 Tile 像素变更 |
| `ipc/` | Tauri 命令封装与事件协议（预留多窗口广播） |

### 3.3 渲染策略

- 所有 Tile 的内部图层按栈序合成后烘焙进 Tile 图集纹理；Tile 像素变化时只重烘焙该 Tile 并局部更新纹理。
- 预览格阵按 TileRef 引用图集对应区域绘制，因此修改一个 Tile 的内部像素会同步反映到所有引用格。
- WebGL2 主路径采用 `gl.NEAREST`，禁用线性过滤（纪要 4.2）；WebGL2 不可用时回退 Canvas2D，功能一致，性能差异 `[待验证]`（`L0-203`）。

### 3.4 IPC 与持久化协议（草案）

- 命令：`save_document(path)`、`load_document(path)`；原型序列化为 JSON + 图层像素数组（base64），不走逐帧 IPC。
- 事件（预留多窗口）：`tile://pixels-changed { tileId, layerId, rect }`、`tile://meta-changed { tileId, op }`、`grid://cell-changed { index, tileId | null }`。事件名仅含字母数字及 `- / : _`（Tauri 约束）。
- PNG / TMJ 导出与图集压缩由 Rust 承担，原型仅保留接口。

### 3.5 拟引入依赖（按 `L0-402` 报批，尚未安装）

版本 `[待定]`，以落地时的依赖清单与锁文件为准（`L0-204`）。

| 依赖 | 用途 | 替代方案 | 许可证 | 包体影响 |
|---|---|---|---|---|
| `tauri` 2 + `@tauri-apps/api` | 桌面壳、窗口、IPC | Electron / Avalonia | MIT / Apache-2.0（按锁定版本核对） | 壳约 10 MB 级，系统 WebView 动态链接 |
| `react` / `react-dom` / `typescript` / `vite` | UI 与构建 | Vue / Svelte | MIT | 前端 bundle 数百 KB 级 |
| `serde` / `serde_json` | Rust 侧文档序列化 | 手写解析 | MIT / Apache-2.0 | 小幅静态链接增量 |
| WebGL2 / Canvas2D 原生 API | 渲染 | PixiJS / Three.js（更重） | 浏览器内置 | 零额外依赖 |

`image` / `oxipng` 等 PNG 编解码依赖在导出阶段单独报批，原型不引入。

## 4. 功能清单

### 4.1 绘画模块（单画布原地编辑，D-007）

界面按方案 A 重构为专业停靠式布局（D-008，2026-12-27 修订分区，术语见 `Docs/02-UiGlossary.md`）：最上方为系统标题栏，标题显示「Tilingo 拼格 · Pixel Autotile & Map Studio — 当前画布名」，由 Rust 命令 `set_main_title` 设置（不改 capability）；第二行为横跨窗口的菜单栏（文件/编辑/视图/图层/瓦片/窗口/帮助）；其下为左中右三区：左侧细长工具箱与前景/背景双色块；中央文档区自上而下为工具选项栏（只作用于画布，不再横跨窗口）、文档标签栏（画布标签）、像素标尺与棋盘格透明底画布视口；右侧停靠面板依次容纳图层栈、Tile 集缩略图网格、调色板与可折叠拼接预览；最底部为横跨窗口的分区状态栏。视觉采用深灰中性色与紧凑 1px 边框，不新增依赖。

- Tile 实例管理：Tile 层一对多，支持创建、复制、删除、重命名；每个实例唯一 ID，复制时深拷贝内部图层与像素并自动分配新 ID；固定 32×32 透明初始。
- 单画布原地编辑：点击 Tile 选中并可整体拖动；双击 Tile 进入该 Tile 的编辑模式，直接在画布原位落笔，不跳转独立界面；Esc 或点击画布空白退出编辑模式。
- 画布视图：滚轮以指针为中心缩放，支持抓手工具与空格+拖动平移，可重置视图；缩放时像素保持 `NEAREST`，放大到一定倍率显示 Tile 内部像素网格。
- 工具集（原型仅四种）：抓手（H）、画笔（B，单色 1px）、拾色器（I）、橡皮（E）。
- Tile 内部图层栈：新增、删除、显隐、调序、不透明度；混合模式先仅 normal。
- 撤销 / 重做：覆盖像素笔画与 Tile 对象操作；原型用 Tile 小快照，不做 chunk 级 COW。

### 4.2 拼接预览模块

- 同窗口独立面板；支持滚轮以指针为中心缩放、抓手工具/空格+拖动/中键拖动平移、重置视图。
- 正交 16×16 格阵；从 Tile 列表选择 Tile，点击格子写入 TileRef（Shift+左键或右键清除）。
- 订阅 Tile 像素变更，实时刷新所有引用该 Tile 的格子。
- 删除仍被引用的 Tile 按 2.1 默认行为处理。

### 4.3 持久化

- 保存 / 加载自有格式，重启后恢复 Tile、内部图层与格阵引用；不接入 TMJ。

## 5. 数据结构草案

```ts
type TileId = string;   // 每个 Tile 实例唯一；复制时重新生成
type LayerId = string;

interface PixelLayer {
  id: LayerId;
  name: string;
  visible: boolean;
  opacity: number;              // 0..1
  width: number;                // 32
  height: number;               // 32
  rgba: Uint8ClampedArray;      // 32 * 32 * 4
}

interface Tile {
  id: TileId;
  name: string;
  x: number;                    // 在 Tile 层中的位置（像素坐标）
  y: number;
  layers: PixelLayer[];         // 栈序：底 → 顶
}

interface TileLayer {
  tiles: Tile[];                // 一对多，实例彼此独立
}

interface TileRef {
  tileId: TileId | null;        // 引用 Tile 实例 ID，不复制像素
}

interface Document {
  tileLayer: TileLayer;         // 原型阶段仅 Tile 层（D-006）
  gridWidth: number;            // 16
  gridHeight: number;           // 16
  grid: TileRef[];              // length = gridWidth * gridHeight
}
```

## 6. 验收标准与验证方式

1. 在同一个 Tile 层建 2–3 个 Tile 实例，双击进入各自编辑模式画不同像素，互不干扰。
2. 单击选中并整体拖动某个 Tile 实例位置，不误改其内部像素。
3. 绘画画布与拼接预览均支持滚轮缩放、抓手/空格平移与重置视图，缩放后点击拾取位置准确。
4. 复制一个 Tile 实例后得到新 ID；修改副本不影响原件，两者可分别移动与引用。
5. 预览面板放置若干格引用不同 Tile；修改任一实例内部像素，所有引用格同步更新。
6. 删除仍被引用的 Tile 有明确行为（见 2.1）。
7. 保存后重启应用可恢复文档。
8. WebGL2 与 Canvas2D 回退路径都能完成上述操作。

验证方式：类型检查、lint、构建与手动功能走查；具体命令在脚手架建立后沉淀到 convention（`L0-701`）。性能压测不在原型范围，相关指标 `[待验证]`（`L0-203`）。

## 7. 与既有文档的关系

- 对 `Docs/Old/设计纪要.md` 的修正：4.5「自动拼接笔刷……把像素写入 RGBA 层」在 Tile 对象模型下不适用；4.7 的 4K 性能预算需按 Tile 对象模型重定；第 7 节的最小验证顺序调整为本原型。
- 图层模型演进：原型仅含 Tile 层（D-006）；正式版本允许 Tile 层与普通像素图层共存，届时须定层序与导出归属。
- 后续演进顺序：Tile 对象模型验证 → 拆出独立预览窗口与窗口拆分 → 自动拼接规则与邻接图鉴 → TMJ/TMX 导出 → 性能预算实测与优化。
- 决策状态仅在 `Docs/DecisionLog.md` 维护（`L0-601`）。

## 8. 正式阶段修订（D-009 / D-010）

原型已验收通过，正式开发以本节与 `Docs/DecisionLog.md` 为准；第 1–7 节作为原型阶段记录保留。

### 8.1 统一 Canvas 抽象

Tile 实例是「带实例封装的子画布」，与文档画布共享同一套图层栈、合成、编辑与序列化逻辑，不存在两套图层系统：

```text
CanvasBase（width, height, gridSize, PixelLayer[] 图层栈）
├─ DocumentCanvas：W×H 文档画布，图层栈可含 TileLayer 与 PixelLayer
│  └─ TileLayer（只容纳 Tile 实例，默认按创建顺序排序）
│     └─ TileInstance = CanvasBase + { id, name, x, y, parentCanvasId }
│        └─ 自己的 PixelLayer[]（与文档画布同一套图层栈）
└─ 独立编辑窗口：直接以某个 TileInstance 子画布为当前 Canvas 打开
```

- 创建 Tile 时可设置宽高；不同 Tile 允许不同宽高（为等距与 4.8.8 异构地块预留）。
- 画布图层栈按图层列表顺序（底 → 顶）合成；Tile 图层内实例默认按创建顺序合成。
- 合成算法递归适用：合成文档画布时，Tile 实例先合成自身子画布，再按 `(x, y)` 贴入并按 `W×H` 裁切。

### 8.2 画布、窗口与交互

- 默认无画布：启动为空状态，新建画布时设置像素宽高与网格辅助线（如 32×32）。
- 多画布标签：顶部标签栏为画布标签，可创建/切换/关闭画布；各画布独立，不共享 Tile 库；保存与导出均按单个画布进行，导出按 `W×H` 裁切。
- 主画布按 `W×H` 裁切显示与绘制；Tile 实例允许超出边界，越界部分仅在独立编辑窗口可见。
- 工具即模式，不设绘制模式切换；画布同时仅一个激活图层：激活普通像素层时正常绘制，激活 Tile 图层时仅画笔落在 Tile 实例内部才可绘制（写入该 Tile 子画布当前图层）。
- 右键 Tile 实例 →「进入独立编辑模式」打开独立编辑窗口，可查看并编辑越界部分。
- 选择/移动工具（V，PS 风格）：点选 Tile 实例并整体平移；按住 Ctrl 临时切换到该工具，松开恢复原工具（D-011）。
- 预览功能独立于画布，从当前画布读取 Tile 数据，自行配置格阵与渲染；预览窗口与独立编辑窗口均为 Tauri `WebviewWindow`，通过 `emit_to` / `Channel` 同步 Tile 级增量。
- 右侧停靠列固定右对齐且宽度可拖拽调整；图层、Tile 集、调色板可脱离为 Tauri 原生独立窗口，主窗口保持权威状态并经 `panel://sync` 推送快照、经 `panel://action` 接收操作，支持重新停靠（D-012；交互修订见 D-025）。
- PS 式模块化面板（D-025）：停靠面板拖动底边调整高度，最后一个展开的面板填满停靠列剩余高度（调整上方面板时由其吸收差值，至少保留最小高度）；拖动标题栏在停靠列内显示插入线并重排，拖出停靠列松手即在光标处生成浮动窗口。浮动窗口无系统边框（`decorations(false)`），自绘标题栏拖动经 Rust 命令按 `AppHandle::cursor_position()`（桌面物理坐标，`tauri-2.13.1/src/app.rs`）定位窗口，并换算为主窗口客户区坐标经 `panel://drag` 通知主窗口；主窗口停靠列高亮插入位置，松手即吸附停靠。无边框窗口的 Windows 边缘缩放由 `tauri-runtime-wry-2.14.0/src/lib.rs` 的 `undecorated_resizing` 提供；浮动窗口关闭（`panel://closed`）后经「窗口」菜单重新显示。混合 DPI 多显示器下的拖动表现 `[待验证]`。
- 布局持久化（D-026）：主窗口把 `{ version: 1, dockWidth, dockOrder, collapsed, heights, floating[] }` 防抖写入 `app_config_dir()/layout.json`（`tauri-2.13.1/src/path/desktop.rs` 的 `app_config_dir` = `config_dir/${identifier}`）。浮动窗口的 `Moved` / `Resized` 事件由 Rust 换算为逻辑坐标，经 `panel://geometry` 通知主窗口记录；恢复时若保存的位置不在任何显示器上，则不设置位置，交给系统默认摆放。读取失败或校验不过时使用默认布局；「窗口 → 复位布局」关闭浮动窗口并恢复默认。
- 应用设置与首选项（D-027 / D-028）：文档区域以外为纯色背景，默认深灰 `#333333`；「编辑 → 首选项…」打开独立原生设置窗口（`settings.html`，760×520 可缩放，左侧分类导航 + 右侧内容区），改动即时生效并持久化到 `app_config_dir()/settings.json`（JSON，含 `version` 与 `canvasBackground`、`undoDepth`、`defaultCanvasWidth`、`defaultCanvasHeight`），由 Rust 命令 `load_settings` / `save_settings` 读写。主窗口为权威，经 `emit_to` 同步（`settings://ready` / `settings://sync` / `settings://update`）。
- Windows 多窗口约束（D-013）：创建窗口的 Rust 命令必须为 `async`（wry#583 同步命令死锁，依据 https://docs.rs/tauri/latest/tauri/window/struct.WindowBuilder.html ）；面板使用独立静态 HTML 入口（不依赖查询字符串），因 `WebviewUrl::App` 参数为 `PathBuf`（依据 https://docs.rs/tauri/2/tauri/enum.WebviewUrl.html ）。
- 应用退出语义（D-014）：主窗口关闭即关闭整个应用，`main` 窗口 `WindowEvent::Destroyed` 时遍历关闭所有子窗口并 `app.exit(0)`；依据 https://github.com/orgs/tauri-apps/discussions/8503 。
- 铅笔语义（D-015）：画笔即 PS 铅笔，不做混合模式与画笔不透明度；支持 1–64px 笔刷大小（硬边模板）；颜色透明度由前景色 RGBA 的 alpha 表示，每笔直接覆盖目标像素 RGBA（含 alpha），不做 alpha 混合；图层之间仍按 source-over 合成。
- 笔刷形状（D-016）：默认圆形 / 方形 / 线三种，语义参考 Aseprite 官方文档（https://aseprite.com/docs/brushes/ ）：圆形为硬边圆，方形为 size×size 方块，线为长度 size、厚度 1px 的线形模板（默认 0° 水平线）；角度与自定义笔刷预留扩展。
- 像素笔刷 mask（D-017）：所有笔刷（含圆形）由像素 mask 定义，落笔与悬停预览共用同一 mask；悬停逐格显示将写入的像素，为自定义笔刷预留统一接口。
- 新建画布背景色（D-018；D-036 / D-041 修订）：新建画布与新建 Tile 本质相同，均支持设置背景颜色（RGBA，填充至首个像素图层），默认背景色分别为透明 `[0,0,0,0]` 与蓝灰 `#8090A8`，避免与编辑器底色接近并确保新 Tile 在画布上清晰可辨；两者对话框均提供常用尺寸预设与透明 / 黑 / 白 / 自定义背景快捷选项（D-036 / D-041，见 `Docs/04-NewCanvasDialog.md`）。

### 8.3 参考图图层与自由变换（D-019 ~ D-024）

- **数据模型**：参考图图层不是新图层类别，而是 `PixelLayer` 扩展 `role: 'pixel' | 'reference'` 与整数倍率 `resolutionScale: 1..8`（普通层为 1，参考层为 2–8，默认 2）。参考层缓冲尺寸为 `doc.width × resolutionScale` 与 `doc.height × resolutionScale`，因此 1 个画布像素精确对应 N×N 个参考层像素（D-019 / D-020）。
- **导入与粘贴**：支持文件导入（多选）、剪贴板图片粘贴与从其他绘画层拷贝后粘贴；使用 WebView 原生 API，不新增依赖与 capability 权限（D-024）。所有导入/粘贴完成后自动进入自由变换态，按 Enter 一次性栅格化到目标分辨率，Esc 取消。
- **跨分辨率换算**：按画布视觉尺寸保持不变换算，1× → N× 放大 N 倍，N× → 1× 下采样 1/N（D-021）。
- **自由变换**：PS 语义，Ctrl+T 进入，8 手柄缩放、框外旋转、框内平移、Shift 约束比例/15° 旋转，Enter 提交烘焙重采样、Esc 取消；普通像素层与参考层一致，提交后不保留变换矩阵（D-022）。本期实现仿射变换，透视扭曲与变形（Warp）未包含。
- **渲染与导出**：主画布绘制参考层时按 `1/N` 缩绘并启用平滑采样，普通像素层仍禁用平滑（`NEAREST`）。PNG 导出按 W×H 裁切并跳过 `role === 'reference'` 的图层（D-023）。
- **工具门控**：参考层激活时画笔、橡皮、拾色器禁用（面板置灰、快捷键不生效），仅选择/移动与自由变换可修改内容；抓手与视图缩放作为导航保留（D-019）。
- **序列化**：`tilingo-canvas` 升至 `version: 3`，新增 `role` 与 `resolutionScale` 字段；读取 `version: 2` 时按默认值补全。
