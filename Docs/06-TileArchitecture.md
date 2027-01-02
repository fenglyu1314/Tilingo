# 06 单画布 + 智能对象 Tile 改造方案

> D-072 修订（与下文冲突时以此为准）　视角按画布设置，已有 Tile 或地图后锁定。旧画布默认矩形正交。独立拼接预览的自动层存逻辑地形，手动层按格引用任意 Tile，按层叠加。空白 -1 常驻且可设为默认，新画布默认空白。擦除写空白，越界按边界地形采样。旧双网格中心不参与计算。停用自动拼接保留配置。

### D-072 操作与兼容

- 新建画布可选矩形正交（32×32）或菱形等距（64×32）。创建第一张 Tile 或地图前，可在「瓦片 → 地形设置」调整尺寸、视角和拼接模式。普通像素网格仍由首选项控制。
- 空白单张默认用于手动层。属性可启用自动拼接，直接涂规则也会启用。旧工程未写 enabled 时沿用原有配置。旧规则缺少有效位时需手动补齐。
- 自动层创建时记录填充地形作为边界。原有未保存边界的图层使用画布默认地形。擦除始终写入空白。手动层每格放置一个 Tile 引用。
- 拼接测试只统计选定地形对的标准样本中心。检查当前层按有效位置去重，补画时主窗口复核组合并创建带规则的透明 Tile。

> 状态：**已落地**（决策 `D-055`～`D-058`，地形集单值化修订见 `D-063`，状态只在 `Docs/DecisionLog.md` 维护；原 `Docs/05-TileSystem.md` 的 `D-042`～`D-054` 中双文档与预览窗口退役相关条目由本方案修订；实施结果见 §5.1，未验证项见 §6）。
> 依据：`Docs/DecisionLog.md`（D-002～D-054）、`Docs/05-TileSystem.md`、Godot 4 官方文档（`https://docs.godotengine.org/zh-cn/4.5/tutorials/2d/using_tilesets.html`、`https://docs.godotengine.org/zh-cn/latest/classes/class_tiledata.html`、`https://docs.godotengine.org/zh-cn/latest/classes/class_tileset.html`）、现行代码（工作区未提交重构与 HEAD 基线）。
> 定位：绘画是软件核心，Tilemap 是附加功能，用于解决传统绘画软件无法观察自动地块拼贴效果的问题；主要服务 Godot 项目（含自研双网格系统）。

## 1. 方案结论

放弃「绘画文档 / Tile 文档」双文档、双工作区架构（现行工作区 `D-042`～`D-054` 的方向），回到**单一画布文档**：

- 画布上建 Tile 图层即可放置多个 **tile 实例**，每个 tile 是类似 PS 智能对象的**子画布封装**（携带分层像素栈与一套地形配置）。
- **一 tile 一归属**：每张 tile 只设置一套地形配置；需要不同配置时复制该 tile 再修改。
- 右侧停靠区提供「Tile 集」块，创建、复制、管理当前画布的 tile，并编辑每张 tile 的地形配置与邻接位。
- **独立 tilemap 窗口**引用画布上的 tile 对象，只读其合成后的 RGBA 做自动/手动拼贴预览；tileset 归属当前画布，不跨画布共享。

与 Godot 的差别只在入口：Godot 是「图集 → 切分 tile → 配地形集」，本软件每个 tile 本身就是独立子画布，**没有切图步骤**；每个画布只有一套地形集（`CanvasDocument.terrainSet`，D-063），新建画布自动生成，画布内全部 tile 归属该地形集。

## 2. 概念模型

### 2.1 单一画布文档

```
CanvasDocument
├─ 像素图层（PixelLayer，绘画核心）
└─ Tile 图层（TileLayer）
   └─ tile 实例 × N（智能对象：子画布 + 一套地形配置 + 摆放位置）
```

- 一文档一撤销栈；绘画文档不再拆分出独立 `TileDocument`。
- Tile 图层内可放多个 tile 实例；画布与 tilemap 系统引用同一份 tile 对象。
- 编辑单张 tile：经 `src/core/session.ts` 的 `EditSession` 借用 `src/paint/EditorPanel.tsx`，尺寸可锁定为该地形集的统一 tile 尺寸；写回同一文档撤销栈。

### 2.2 tile 实例（智能对象）

```
Tile
├─ 子画布 Surface（分层像素栈，含参考图图层规则）
├─ terrainSetId   // 所属地形集（一 tile 一归属）
├─ terrain        // 本格地形 id（Godot TileData.terrain）
├─ peeringBits    // 各有效方向的邻接位：单值地形 id 或 -1（空白）
└─ probability    // 变体概率（多张 tile 匹配同一邻域时随机选择）
```

- 像素内容对 tilemap 侧不可见：tilemap 只读取 `compositeSurface(tile.surface)` 的 W×H RGBA（排除参考图图层），与 `D-023` / `D-031` 一致。
- 复用 `src/tiles/tileset/cache.ts` 的合成缓存与 `src/core/events.ts` 的 `SurfaceChange` 事件：tile 子画布原位改动时发脏区事件，缓存增量重合成并更新贴图集，tilemap 窗口刷新预览。
- 方向单一：tilemap 与规则解算从不写回 tile 源像素。

### 2.3 地形集与邻接位（Godot 单值口径）

地形集为画布级单一属性 `CanvasDocument.terrainSet`（D-063），画布内全部 tile 归属该地形集，配置包含 `mode` 与地形列表（草/泥/水等，各带 id、名称、标识色）；不提供多地形集的新建与选择。每个邻接位只填一个地形 id 或 `-1`（空白），**不做「每方向多地形集合」**（依据 Godot `TileData.set_terrain_peering_bit` 与 `https://docs.godotengine.org/zh-cn/4.5/tutorials/2d/using_tilesets.html` 的「地形邻接值」说明）。

模式以 Godot 三种 `TerrainMode` 为 UI 口径，与现有 `src/tiles/autotile/model.ts:22` 的 `AutotileMode` 映射如下（语义接近但**不硬套**，实施时按 Godot 文档对齐位映射与归约规则）：

| Godot `TerrainMode` | 邻域 | 现有 `AutotileMode` 参考 | 说明 |
|---|---|---|---|
| `MATCH_CORNERS_AND_SIDES`（3×3） | 8 邻位 | `blob` / `BLOB_BIT` | 4 边 + 4 角均参与；3×3 minimal 归约出 47 组 |
| `MATCH_CORNERS`（2×2） | 4 角 | `dual-corner` / `DUAL_BIT` | 双网格 4 角 tile16 与 4 角匹配语义相近，但双网格限 2 地形、逻辑格为显示格顶点，需与自研 Godot 插件核对 |
| `MATCH_SIDES`（3×3 minimal） | 4 边 + 受约束角 | `edge` / `EDGE_BIT` | 现有 `edge` 为纯 4 边，比 Godot `MATCH_SIDES` 更简 |

现有 `src/tiles/autotile/model.ts:30` 的 `Predicate = 'same' | 'other' | 'any' | { terrain: TerrainId }` 与 `EMPTY_TERRAIN = -1`（`:12`）可表达 Godot 单值邻接位；`RuleTile.weight`（`:32`）对应 `TileData.probability`。实施方式为**由各 tile 的邻接位编译出规则表**，复用 `src/tiles/autotile/resolve.ts` 的邻域采样、匹配与增量重算，不另起一套解算器。

### 2.4 tilemap 系统与双层

- 独立窗口内的 tilemap 系统消费当前画布的单一地形集与若干 Tilemap；**tileset 归属当前画布**，不跨画布共享。
- 每个 Tilemap 可有若干层，按层区分模式（对应 `src/tiles/tilemap/model.ts:36` 的 `AutoTilemapLayer | ManualTilemapLayer`）：
  - **自动地块层**：统一 tile/格尺寸，刷地形；按绑定地形集与各 tile 邻接位解算显示哪张 tile。自动 tile 尺寸应统一（建议画布级统一一个尺寸 `[待定]`）。
  - **手动层**：直接刷单张 tile；尺寸可与自动层不同，用于道具类物件（如地面树木），按锚点对齐并支持翻转/旋转（`src/tiles/tilemap/model.ts:168` 的 `ManualCell` 已有 flip/rot，需补跨格尺寸与锚点）。
- 同一张 tile 既可参与自动解算，也可在手动层单独放置（与 Godot 地形属性语义一致）。

## 3. 架构与依赖方向

```
            ┌──────────────── ui / App.tsx（装配、停靠面板、独立窗口与 IPC 同步）
            │
   ┌────────┴────────┐
 paint              tiles                 互不直接 import
   │                 │
   └────────┬────────┘
          core（Surface / 合成 / 序列化 / 变更事件 / EditSession 契约）
            │
        renderer（共享 Atlas 与最近邻渲染）
```

- `src/core/`、`src/paint/` 保持分层；`tiles` 侧只依赖 `core` 与 `renderer`。
- 只读像素桥：画布 tile 合成 RGBA → `Atlas` → tilemap 渲染；无反向写入。

## 4. UI 形态与窗口同步

- **画布右侧停靠「Tile 集」块**：接入既有停靠/浮动面板体系（HEAD 的 `src/ui/Panels.tsx`、`DockPanel.tsx`、`PanelWindow.tsx`），列出当前画布全部 tile；支持新建、复制、双击进入编辑会话，以及选中 tile 后编辑 `terrain` 与 3×3/4 角邻接位（为每个方向刷草/泥/水或 `-1` 空白）与变体概率；单一地形集的设置入口保留，但不提供新建与选择。
- **独立 tilemap 窗口**：恢复 HEAD 的 `preview.html` / `src/preview/` 窗口框架与 `src/ipc/events.ts` 的 `emitTo`、`open_preview_window` 通道；窗口内渲染换用 `src/ui/tiles/TilemapView.tsx` + `Atlas` + `TileRenderer` 的自动拼接实现。
- **同步方向**：主窗口为权威，持有画布文档（含 tile 子画布、地形配置与 tilemap 格数据）；tile 像素与配置变更经事件推送到 tilemap 窗口，窗口内的地形/放置操作回传主窗口落盘后广播，避免双写冲突。跨窗口延迟与内存开销 `[待验证]`（`L0-203`，需实测后给出条件与数据）。

## 5. 与现行代码和决策的关系

### 5.1 代码处置（不全部 revert，定向返工）

| 处置 | 模块 |
|---|---|
| 保留 | `src/core/`、`src/paint/`、`src/renderer/`、`src/tiles/autotile/`（引擎）、`src/tiles/geometry/`、`src/tiles/tilemap/model.ts`、`src/ui/tiles/TilemapView.tsx` |
| 改造 | `src/tiles/tileset/model.ts`（`Tile` 增加地形集/地形/邻接位/概率，取消独立 `Tileset` 容器）、`src/tiles/autotile/resolve.ts` 与 `presets.ts`（改由 tile 邻接位编译规则、对齐 Godot `TerrainMode`）、`src/tiles/document/model.ts`（取消独立 `TileDocument`）、`src/App.tsx`（回退单文档装配）、`src/ui/tiles/TilesetView.tsx`（改造成停靠面板） |
| 恢复 | HEAD 的 `preview.html`、`src/preview/` 独立窗口框架、`src/ui/Panels.tsx` 的 tile 集停靠面板与 `src/ipc/events.ts` 跨窗口通道 |
| 新增 | 逐 tile 邻接位编辑 UI；主窗口 ↔ tilemap 窗口同步协议 |

### 5.2 受影响的既有决策

主要影响 `D-005`（独立实例深拷贝 → 智能对象 + 引用）、`D-042`～`D-054` 中与双文档/双工作区、Tileset 统一持有、Tile 文档持久化与撤销、自动拼接模式口径、预览窗口退役相关的条目，以及 `D-002`/`D-003`/`D-006`/`D-009`/`D-010`/`D-011`/`D-023`/`D-030`/`D-031`/`D-032`/`D-034`/`D-035`/`D-041` 的修订说明。决策状态只在 `Docs/DecisionLog.md` 维护，本文档不修改状态。

## 6. 待定与待验证

- `[待验证]` 自研 Godot 双网格系统的「4 角逻辑格 = 显示格顶点、显示格 `(W+1)×(H+1)`」是否与 `src/tiles/autotile/resolve.ts:150` 的 `displaySize` 及 `Docs/05-TileSystem.md` §7.3 / `D-054` 一致。
- `[待定]` 自动地块尺寸统一范围：画布级一个尺寸，还是每个自动层各自统一。
- `[待定]` 手动层道具 tile 的跨格尺寸、锚点与翻转/旋转细则。
- `[待验证]` 独立 tilemap 窗口与画布主窗口的同步延迟、内存与像素刷新开销（测试条件与数据待实测补充）。
- `[待定]` 实施里程碑与分工顺序。

## 7. 画布会话与历史（D-066）

切换标签保留每张画布的撤销栈、重做栈、活动图层和保存位置。关闭后释放会话。画笔、直线和填充按一次操作记录目标图层内发生变化的像素区间，空笔画不清除重做。地图修改只记录地图状态，图层等结构变化保留独立快照。保存点按历史版本识别，撤销回保存点时移除修改标记。会话不写入画布文件。

## 8. 自动保存与恢复（D-067）

默认每 60 秒检查所有打开的画布，首选项的通用页可调整间隔。对有未保存修改且版本变化的画布，在应用配置目录的 `recovery/` 内更新一份画布格式副本。正在进行的编辑待提交后保存。自动保存不移动手动保存点。手动保存到当前版本或正常关闭画布后清理对应副本。启动时可恢复异常退出留下的副本，也可留待下次处理。恢复后作为未保存画布打开，保存时重新选择路径。

## 9. 工程存储（D-068）

桌面工程和恢复副本均为单个 `.tilingo` ZIP 文件。根目录 `manifest.json` 记录格式标识 `tilingo-project`、版本 1、画布 ID 和名称。恢复列表只读取清单。根目录 `document.json` 记录画布、图层、Tile、地形、地图和有序二进制条目表。保存路径由会话管理。旧 JSON 工程及旧恢复文件不再读取，也不自动删除。

- 普通层、参考层和 Tile 子层分别使用 `pixels/`、`references/`、`tiles/` 下的 RGBA8 条目，行优先，保留全透明像素的颜色。
- `tilemaps/` 下的自动图层按小端有符号 16 位存储。手动图层使用小端无符号 32 位，0 表示空格。高 28 位为从 1 开始的图层内 Tile ID 索引，低两位表示旋转，位 2 和位 3 表示水平和垂直翻转。
- 元数据和二进制条目使用 Deflate，`thumbnail.png` 使用 Store。缩略图不含参考层。缩略图只供预览，不参与像素还原。
- 二进制快照按版本保存。Rust 在后台处理 ZIP，按条目限量读取到内存，无需解压目录。写入同目录独占临时文件，完成 ZIP 和同步后替换目标。自动恢复仍按 D-067 独立排队。
- V1 限制为最多 65,532 个数据条目，未压缩二进制总量不超过 512 MiB，工程描述不超过 16 MiB。缩略图最长边为 128 像素。更新恢复副本时，对至少 64 KiB 的同名数据条目逐字节比对，校验通过且相同则复用压缩内容。
## 起始页与最近工程（D-071）

- 起始页和文件菜单共享历史。新建未保存、导出、自动恢复和失败的操作不记录。另存为保留原路径。重新定位须先成功打开新路径。
- 应用配置目录的 `recent.json` 保存路径、尺寸、使用时间与固定状态。`cache/thumbnails/` 保存可重建的 PNG。先读缓存，再按文件大小和修改时间后台校验。读取预览不加载像素块，也不等待预览完成才显示工作区。
- 文件不可用时保留上次预览。移除和清空只清理历史及相应缓存，不删除工程。
