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
| D-008 | UI 按方案 A 专业像素绘画软件停靠式布局；顶部标签栏为画布标签（多画布切换），布局切换移入「窗口」菜单，不新增依赖 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-009 | 统一 Canvas 抽象：Tile 子画布与文档画布共享同一套图层栈、合成、编辑与序列化；创建 Tile 时可设置宽高，不同 Tile 允许不同宽高；Tile 图层内实例默认按创建顺序排序 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-010 | 画布为一等有限对象：默认无画布，新建时设置像素宽高与网格辅助线；多画布各自独立（不共享 Tile 库），保存与导出均按画布进行，导出按 W×H 裁切；Tile 实例允许超出画布边界 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-011 | 主画布新增选择/移动工具（V，PS 风格）：可点选并整体平移 Tile 实例；按住 Ctrl 临时切换到选择/移动工具，松开恢复原工具 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-012 | 右侧停靠列修复缩放裁切并支持拖拽调宽；图层、Tile 集、调色板面板可脱离为 Tauri 原生独立窗口（`WebviewWindow`），主窗口保持权威状态并经 `emit_to` 同步快照、经 `panel://action` 接收操作，可重新停靠回主窗口 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-013 | 修复 Windows 多窗口创建故障：所有创建窗口的 Rust 命令改为 `async`（wry#583 同步命令死锁）；面板独立入口改为 `panel-layers.html` / `panel-tiles.html` / `panel-palette.html` 静态路径，避免 `WebviewUrl::App(PathBuf)` 转义查询字符串 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-014 | 主窗口关闭即关闭整个应用：监听 `main` 窗口 `WindowEvent::Destroyed`，关闭所有子窗口并调用 `app.exit(0)`，避免 Tauri 默认的「最后一个窗口关闭才退出」导致子窗口残留 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-015 | 画笔工具定位为 PS 铅笔：不做混合模式与画笔不透明度；新增笔刷大小设置（1–64px 硬边模板）；颜色透明度由前景色 RGBA 的 alpha 表示，每笔直接覆盖目标像素 RGBA（含 alpha），不做 alpha 混合；图层之间仍按 source-over 合成 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-016 | 笔刷形状默认提供圆形 / 方形 / 线三种（语义参考 Aseprite：圆形为硬边圆、方形为 size×size 方块、线为长度 size 厚度 1px 且默认 0° 的水平线，角度与自定义笔刷预留扩展）；形状选择进入主画布、独立编辑窗口与跨窗口笔画协议 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-017 | 笔刷统一由像素 mask 定义（圆形亦为像素造型），落笔与悬停预览共用同一 mask；悬停时逐格显示将被写入的像素，便于用户明确确认覆盖范围，并为后续自定义笔刷提供统一 mask 接口 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-018 | 新建画布与新建 Tile 统一为「新建画布」语义，对话框均可设置背景颜色（RGBA，填充至首个像素图层）；两者默认背景色不同（画布默认白色 `#FFFFFF`，Tile 默认蓝灰 `#8090A8`），避免与画布底色接近或新 Tile 与画布同色而难以辨认 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
