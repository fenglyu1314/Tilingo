# 决策台账

| 编号 | 决策 | 状态 | 日期 | 相关文档 |
|---|---|---|---|---|
| D-001 | 桌面技术栈采用 Tauri 2 + React / TypeScript + WebGL2（Canvas2D 回退）+ Rust 后端，原型阶段即按完整方案搭建 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-002 | 绘画与拼贴分离：Tile 为智能对象式独立对象，内部拥有完整图层栈；外部特殊 Tile 层只容纳 Tile 对象 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-003 | 最小原型采用单窗口双面板形态（绘画面板 + 拼接预览面板），多窗口与窗口拆分后置，但预留窗口/事件协议 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-004 | 最小原型只验证 Tile 对象模型与引用链路，不做 4K 性能压测、chunk 级 COW、自动拼接规则、邻接图鉴、动画与 TMJ 导出 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-005 | Tile 层一对多，可容纳多个 Tile 实例；每个实例为独立对象并拥有唯一 ID，复制后自动分配新 ID（深拷贝内部图层与像素，不共享定义） | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-006 | 原型阶段主文档仅含 Tile 层；正式版本允许 Tile 层与普通像素图层共存 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
| D-007 | 绘画模块改为单画布原地编辑：单击选中/拖动 Tile，双击进入该 Tile 编辑模式并直接落笔；绘画与拼接预览均支持缩放平移；原型工具限定为抓手、画笔、拾色器、橡皮；界面参考常见绘画软件三栏布局 | 已确认 | 2026-12-26 | `Docs/01-MinimalPrototype.md` |
