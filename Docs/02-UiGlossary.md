# 02 UI 区域术语表

> 依据：`Docs/DecisionLog.md`（D-008、D-012、D-025、D-026、D-027、D-028）。
> 用途：统一主窗口各区域的中英文称呼，讨论需求、写文档和命名代码时以本表为准。

## 1. 主窗口布局

```
┌──────────────────────────────────────────────────────────────┐
│ ① 标题栏  Tilingo 拼格 · Pixel Autotile & Map Studio — 画布名 │
├──────────────────────────────────────────────────────────────┤
│ ② 菜单栏  文件  编辑  视图  图层  瓦片  窗口                   │
├────┬───────────────────────────────────────┬─┬───────────────┤
│    │ ⑤ 工具选项栏                           │ │ ⑦ 停靠区      │
│ ③  ├───────────────────────────────────────┤⑨│  ┌ 面板 ────┐ │
│ 工 │ ④ 文档标签栏                           │分│  ├ 面板 ────┤ │
│ 具 ├───────────────────────────────────────┤隔│  └ 面板 ────┘ │
│ 箱 │ ⑥ 画布视口（标尺 + 画布）               │条│               │
├────┴───────────────────────────────────────┴─┴───────────────┤
│ ⑧ 状态栏                                                      │
└──────────────────────────────────────────────────────────────┘
```

## 2. 区域术语

| 编号 | 中文 | 英文 | 范围与职责 | 代码位置 |
|---|---|---|---|---|
| ① | 标题栏 | Title Bar | 横跨窗口；显示软件名、副标题和当前画布名，以及系统的最小化 / 最大化 / 关闭按钮。目前用系统标题栏 | `src-tauri/tauri.conf.json`、`src-tauri/src/lib.rs` 中的 `set_main_title` |
| ② | 菜单栏 | Menu Bar | 横跨窗口；全局命令入口 | `src/ui/MenuBar.tsx` |
| ③ | 工具箱 | Toolbox / Tool Palette | 左侧纵向工具按钮，以及前景 / 背景色块 | `src/ui/ToolRail.tsx` |
| ④ | 文档标签栏 | Document Tab Bar | 切换、新建、关闭多个画布 | `src/App.tsx` 中的 `.doc-tabs` |
| ⑤ | 工具选项栏 | Tool Options Bar / Context Bar | 只作用于画布，位于中央区顶部（文档标签栏之上）；内容随当前工具变化 | `src/ui/ToolOptionsBar.tsx` |
| ⑥ | 画布视口 | Canvas Viewport | 显示并编辑画布的可视区域，包括标尺（Ruler） | `src/editor/EditorPanel.tsx`、`src/ui/Ruler.tsx` |
| ④⑤⑥ | 文档区 / 工作区 | Document Area / Workspace | 中央一栏的统称 | `src/App.tsx` 中的 `.center-area` |
| ⑦ | 停靠区 | Dock / Dock Column | 右侧容纳面板的栏位 | `src/App.tsx` 中的 `.dock-column` |
| ⑦ | 面板 | Panel | 停靠区里的功能块，如图层、Tile 集、调色板 | `src/ui/DockPanel.tsx`、`src/ui/Panels.tsx` |
| ⑦ | 浮动面板 | Floating Panel | 从停靠区拖出的面板，是独立窗口（D-025） | `src/panels/PanelWindow.tsx` |
| ⑧ | 状态栏 | Status Bar | 横跨窗口底部；显示坐标、缩放、当前图层、提示等 | `src/ui/StatusBar.tsx` |
| ⑨ | 分隔条 | Splitter | 拖动调整停靠区宽度 | `src/App.tsx` 中的 `.dock-splitter` |

## 3. 相关术语

| 中文 | 英文 | 说明 |
|---|---|---|
| 面板标题头 | Panel Header / Tab Header | 面板顶部的深色标题条，可拖动重排或拖出浮动（D-026） |
| 停靠 | Dock | 把浮动面板吸附回停靠区 |
| 脱离 | Undock / Float | 把面板拖出停靠区，变成浮动窗口 |
| 上下文菜单 | Context Menu | 右键弹出的菜单，例如 Tile 实例的右键菜单 |
| 模态对话框 | Modal Dialog | 主窗口内部的阻塞式浮层，非独立窗口，短命且内容小，如新建画布 / 新建 Tile / 确认框（D-028） |
| 独立原生窗口 | Native Window | 独立的 Tauri `WebviewWindow`，用于并行工作区或大内容，如拼接预览、Tile 独立编辑、首选项（D-028） |
| 首选项窗口 | Preferences Window | 独立原生设置窗口（`settings.html`），「编辑 → 首选项…」打开；左侧分类导航（通用 / 外观 / 画布）+ 右侧内容区，可缩放。当前设置项：撤销历史深度、画布背景色、默认新建画布尺寸（D-027 / D-028） |
| 空状态 | Empty State | 没有画布时文档区显示的引导内容 |
