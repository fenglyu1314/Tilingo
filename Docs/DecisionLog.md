# 决策台账

| 编号 | 决策 | 状态 | 日期 | 相关文档 |
|---|---|---|---|---|
| D-001 | 桌面技术栈采用 Tauri 2 + React / TypeScript + WebGL2（Canvas2D 回退）+ Rust 后端，原型阶段即按完整方案搭建 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-002 | 绘画与拼贴分离：Tile 为特殊封装的子画布，内部图层栈与文档画布共用同一套 Canvas 抽象；Tile 图层只容纳 Tile 实例（修订见 D-009） | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-003 | 正式阶段采用 Tauri 多窗口：主窗口 + 独立预览窗口 + Tile 独立编辑窗口，经 `emit_to` / `Channel` 同步 Tile 增量 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-004 | 最小原型只验证 Tile 对象模型与引用链路，不做 4K 性能压测、chunk 级 COW、自动拼接规则、邻接图鉴、动画与 TMJ 导出 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-005 | Tile 图层一对多，可容纳多个 Tile 实例；每个实例为独立对象并拥有唯一 ID，复制后自动分配新 ID（深拷贝内部图层与像素，不共享定义） | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-006 | 画布从正式版起即包含多种图层：Tile 图层与普通像素图层共存，按图层列表排序；Tile 图层内不允许非 Tile 内容 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-007 | 主画布按 W×H 裁切显示与绘制；工具即模式，无绘制模式切换；画布同时仅允许一个激活图层，激活普通像素层时正常绘制，激活 Tile 图层时仅允许在其 Tile 实例内部绘制（写入该 Tile 子画布当前图层）；右键 Tile 实例菜单「进入独立编辑模式」打开独立编辑窗口，可查看并编辑完整实例（含越界部分） | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-008 | UI 按方案 A 专业像素绘画软件停靠式布局；顶部标签栏为画布标签（多画布切换），布局切换移入「窗口」菜单，不新增依赖。2026-12-27 修订主窗口分区：自上而下为系统标题栏（保留系统边框，标题显示「Tilingo 拼格 · Pixel Autotile & Map Studio — 当前画布名」）→ 菜单栏（横跨窗口，不再含软件名）→ 左中右三区（左工具箱 / 中文档区 / 右停靠区）→ 状态栏；工具选项栏只属于画布，移入中文档区，位于文档标签栏之上（即中央区顶部）；区域术语见 `Docs/02-UiGlossary.md` | 已确认 | 2026-12-27 | `Docs/01-MinimalPrototype.md`、`Docs/02-UiGlossary.md` |
| D-009 | 统一 Canvas 抽象：Tile 子画布与文档画布共享同一套图层栈、合成、编辑与序列化；创建 Tile 时可设置宽高，不同 Tile 允许不同宽高；Tile 图层内实例默认按创建顺序排序 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-010 | 画布为一等有限对象：默认无画布，新建时设置像素宽高与网格辅助线；多画布各自独立（不共享 Tile 库），保存与导出均按画布进行，导出按 W×H 裁切；Tile 实例允许超出画布边界 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-011 | 主画布新增选择/移动工具（V，PS 风格）：可点选并整体平移 Tile 实例；按住 Ctrl 临时切换到选择/移动工具，松开恢复原工具 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-012 | 右侧停靠列修复缩放裁切并支持拖拽调宽；图层、Tile 集、调色板面板可脱离为 Tauri 原生独立窗口（`WebviewWindow`），主窗口保持权威状态并经 `emit_to` 同步快照、经 `panel://action` 接收操作，可重新停靠回主窗口（脱离/停靠交互修订见 D-025） | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-013 | 修复 Windows 多窗口创建故障：所有创建窗口的 Rust 命令改为 `async`（wry#583 同步命令死锁）；面板独立入口改为 `panel-layers.html` / `panel-tiles.html` / `panel-palette.html` 静态路径，避免 `WebviewUrl::App(PathBuf)` 转义查询字符串 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-014 | 主窗口关闭即关闭整个应用：监听 `main` 窗口 `WindowEvent::Destroyed`，关闭所有子窗口并调用 `app.exit(0)`，避免 Tauri 默认的「最后一个窗口关闭才退出」导致子窗口残留 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-015 | 画笔工具定位为 PS 铅笔：不做混合模式与画笔不透明度；新增笔刷大小设置（1–64px 硬边模板）；颜色透明度由前景色 RGBA 的 alpha 表示，每笔直接覆盖目标像素 RGBA（含 alpha），不做 alpha 混合；图层之间仍按 source-over 合成 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-016 | 笔刷形状默认提供圆形 / 方形 / 线三种（语义参考 Aseprite：圆形为硬边圆、方形为 size×size 方块、线为长度 size 厚度 1px 且默认 0° 的水平线，角度与自定义笔刷预留扩展）；形状选择进入主画布、独立编辑窗口与跨窗口笔画协议 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-017 | 笔刷统一由像素 mask 定义（圆形亦为像素造型），落笔与悬停预览共用同一 mask；悬停时逐格显示将被写入的像素，便于用户明确确认覆盖范围，并为后续自定义笔刷提供统一 mask 接口 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-018 | 新建画布与新建 Tile 统一为「新建画布」语义，对话框均可设置背景颜色（RGBA，填充至首个像素图层）；两者默认背景色不同（画布默认白色 `#FFFFFF`，Tile 默认蓝灰 `#8090A8`），避免与画布底色接近或新 Tile 与画布同色而难以辨认 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-019 | 参考图图层定位：本质是分辨率倍率 N× 的普通像素层；导入、剪贴板粘贴或由其他绘画层拷贝粘贴后自动进入自由变换，按 Enter 即按目标层分辨率一次性栅格化；该层仅允许选择/移动与自由变换修改内容，画笔/橡皮/拾色器不可用（抓手与视图缩放作为导航保留） | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-020 | 参考图分辨率倍率：只允许画布宽高的整数倍，范围 1–8（普通像素层为 1，参考图图层为 2–8），默认 2 倍；整数倍保证画布像素与参考层 N×N 像素精确对齐 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-021 | 跨分辨率拷贝粘贴按画布视觉尺寸自动换算：从 1× 层粘贴至 N× 参考层自动放大 N 倍，从 N× 层粘贴回 1× 层按 1/N 下采样 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-022 | 自由变换采用 PS 语义：选中图层后 Ctrl+T 进入变换，8 手柄缩放/旋转/平移，Enter 提交时烘焙重采样、Esc 取消；普通像素层与参考图图层一致，提交后不保留变换矩阵 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-023 | 参考图图层排除 PNG 导出：导出仍按画布 W×H 裁切，仅含普通像素层与 Tile 图层 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-024 | 参考图文件导入与剪贴板读图使用 WebView 原生 API（`<input type="file">` / `ClipboardEvent`），不新增第三方依赖、不改动 capability 配置 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-025 | 右侧面板采用 PS 式模块化布局：停靠面板高度可拖动底边调整，停靠列内最后一个展开的面板填满剩余高度（不显示底边手柄、列不滚动）；拖动标题栏在停靠列内重排、拖出停靠列松手即脱离为浮动窗口（移除「脱离」按钮）；浮动窗口改为无系统边框的自绘标题栏，拖动时主窗口停靠列高亮插入位置，松手即吸附停靠（移除「停靠回主窗口」按钮）；浮动窗口关闭后可经「窗口」菜单重新显示；窗口定位与光标换算在 Rust 命令中完成，不新增依赖、不改 capability | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-026 | 面板布局持久化：停靠顺序、停靠列宽、各面板高度与折叠状态、浮动窗口列表及其位置尺寸，以 JSON 存于 `app_config_dir()/layout.json`（Windows 为 `%APPDATA%/com.tilingo.studio/`），由 Rust 命令读写（复用 `serde_json`，不新增依赖）；启动时恢复，文件缺失、损坏或版本不符时回退默认布局；「窗口」菜单提供「复位布局」。面板标题栏采用 PS 式标签头（深色标题条 + 拖动握把 + 标签式标题 + 面板间深色分隔缝） | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-027 | 画布视口（文档区域以外）采用纯色背景，默认深灰 `#333333`；「编辑 → 首选项…」打开独立设置窗口，改动即时生效并持久化。应用设置存于 `app_config_dir()/settings.json`（JSON，含 `version` 与 `canvasBackground`、`undoDepth`、`defaultCanvasWidth`、`defaultCanvasHeight`），由 Rust 命令 `load_settings` / `save_settings` 读写（复用 `serde_json`，与 `layout.json` 一致），主窗口为权威，经 `emit_to` 与首选项窗口同步（`settings://ready` / `settings://sync` / `settings://update`）；不新增第三方依赖，仅将 `settings` 窗口标签加入 capability 以开放事件收发 | 已确认 | 2026-12-27 | `Docs/01-MinimalPrototype.md`、`Docs/02-UiGlossary.md` |
| D-028 | 窗口形态判定准则（三种）：① 内部模态对话框 —— 阻塞、短命、小内容、上下文相关（新建画布 / 新建 Tile / 新建参考图、确认框）；② 停靠 / 浮动面板 —— 常驻、随上下文、需同屏对照（图层 / Tile 集 / 调色板，可脱离为原生窗口，见 D-025）；③ 独立原生窗口 —— 并行工作区、大内容或多分类、长生命周期、可独占空间或放第二屏（拼接预览、Tile 独立编辑、首选项）。首选项按 ③ 重做：760×520 可缩放，左侧分类导航（通用 / 外观 / 画布）+ 右侧内容区，颜色类设置用色块按钮（`ColorButton`）点击弹出拾色器（弹出层在窗口内翻转定位）；新增设置项撤销历史深度、默认新建画布尺寸 | 已确认 | 2026-12-27 | `Docs/02-UiGlossary.md` |
| D-029 | 主题系统：UI 外观色收敛为语义 token（`src/theme/`，约 40 个），采用「预设主题 + 用户覆盖」两层结构；内置暗色/浅色预设，首选项新增「主题」页开放 12 个视觉主色自定义并支持「保存为预设」（切换预设即清空覆盖，用户预设可删）；主题随应用设置存于 `settings.json`（`version` 升 2，读 v1 自动把 `canvasBackground` 迁移为 `canvas-bg` 覆盖），主窗口为权威，经 `theme://changed` 广播到全部窗口实时切换；画布背景色自本决策起并入主题 token `canvas-bg` | 已确认 | 2026-12-27 | `Docs/01-MinimalPrototype.md` |
