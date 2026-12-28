# Tilingo（拼格）

Pixel Autotile & Map Studio —— 以像素绘画为主、带自动地块辅助功能的桌面软件。

## 技术栈

- 桌面框架：Tauri 2
- 前端：React / TypeScript
- 渲染：WebGL2（Canvas2D 回退）
- 后端：Rust

## 首次部署（Windows / PowerShell）

前置依赖：

- **Node.js / npm**：安装后确认 `node -v`、`npm -v`（本机实测 v24.15.0 / 11.12.1）。
- **Rust**：通过 [rustup](https://rustup.rs/) 安装 stable，工具链选 `x86_64-pc-windows-msvc`；`src-tauri/Cargo.lock` 为 version 4，需较新版本（本机实测 rustc / cargo 1.101.0）。安装后重开 PowerShell，确认 `cargo --version`。
- **Visual Studio 2022 Build Tools**：勾选「使用 C++ 的桌面开发」及 Windows SDK，Rust 链接需要 MSVC 的 `link.exe`（本机实测 MSVC 14.38 / 14.44，Windows SDK 10.0.19041 / 22621）。
- **WebView2 Runtime**：Tauri 2 使用系统 WebView2（本机实测 159.0.4402.78）。
- **Git + Git LFS**：`src-tauri/icons/` 下的二进制资源走 LFS（见 `.gitattributes`），克隆后需拉取 LFS 对象，否则图标可能是文本指针导致构建失败。

安装步骤：

```powershell
git clone <仓库地址>
cd Tilingo
git lfs pull
npm ci
```

`npm ci` 按 `package-lock.json` 还原前端依赖，不改动锁文件。首次执行 Tauri 命令时会联网下载并编译 Rust crates，耗时较长。

## 开发与构建

| 命令 | 用途 |
|---|---|
| `npm run tauri dev` | 启动 Tauri 开发模式（自动起 Vite 并加载 Rust 后端） |
| `npm run dev` | 仅启动前端 Vite 开发服务器（`http://localhost:1420`） |
| `npm run typecheck` | TypeScript 类型检查 |
| `npm run build` | 类型检查并构建前端到 `dist` |
| `npm run tauri build` | 完整构建，产出 `src-tauri/target/release/tilingo.exe` |

`src-tauri/tauri.conf.json` 中配置 `beforeDevCommand: npm run dev`、`beforeBuildCommand: npm run build`、`frontendDist: ../dist`。按 `AGENTS.md` L0-704，代码改动完成后须执行 `npm run tauri build` 生成 `src-tauri/target/release/tilingo.exe` 供验证，仅跑前端构建不算完成。
