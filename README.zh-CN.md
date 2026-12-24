<p align="center">
  <img src="resources/icon.png" width="84" alt="Remote Workspace Organizer 图标" />
</p>

<h1 align="center">Remote Workspace Organizer</h1>

<p align="center">
  <strong>告别在几十个扁平远程目录里反复翻找。</strong><br />
  专为 <strong>VS Code</strong> 与 <strong>Cursor</strong> 打造的层次化 <strong>Remote Workspaces</strong> 侧边栏——支持置顶、别名备注、全局模糊搜索，以及一键清理失效远程目录。
</p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=ink19.remote-workspace-organizer">
    <img src="https://img.shields.io/visual-studio-marketplace/v/ink19.remote-workspace-organizer?style=flat-square&label=VS%20Code%20Marketplace&color=0078D4" alt="VS Code Marketplace" />
  </a>
  <a href="https://open-vsx.org/extension/ink19/remote-workspace-organizer">
    <img src="https://img.shields.io/open-vsx/v/ink19/remote-workspace-organizer?style=flat-square&label=Open%20VSX%20(Cursor)&color=a60ee5" alt="Open VSX" />
  </a>
  <a href="https://github.com/ink19/remote-workspace-organizer/blob/main/LICENSE">
    <img src="https://img.shields.io/github/license/ink19/remote-workspace-organizer?style=flat-square&color=2ea44f" alt="MIT License" />
  </a>
</p>

<p align="center">
  <a href="https://github.com/ink19/remote-workspace-organizer/blob/main/README.md">English</a> · <strong>简体中文</strong>
</p>

<br />

![使用前后对比：原生 Remote Explorer 与 Remote Workspace Organizer](media/before-after.png)

## 为什么需要它？

当你高频使用 Git worktree、微服务仓库，或者同时维护多台远程服务器与容器时，编辑器原生的 Remote Explorer 很快就会变成一堵包含 40+ 个扁平路径的“目录墙”——里面还夹杂着几周前早已删除的旧分支目录。

**Remote Workspace Organizer** 零配置自动将你的远程历史记录整理成清晰的树形结构，原生覆盖 **Remote - SSH**、**WSL**、**Dev Containers**、**Remote Tunnels** 与 **GitHub Codespaces**，支持置顶常用项目、设置易读别名、全局快捷键模糊直达，以及一键扫描并清理失效历史记录。

---

## 效果演示

### 1. 紧凑目录树、置顶与一键切换分组模式

默认将远程路径组织为真实的嵌套文件系统树，并自动应用 VS Code 风格的 **Compact Folders（紧凑目录）**（自动合并单子目录链路，并展开冗余的公共家目录前缀）。悬停任意工作区即可直接打开或 **置顶（Pin）** 到顶部，也能设置短别名、归类到自定义分组，或一键切换分组视图（**目录树** / **父目录平铺分组** / **按日期或前缀** / **纯平铺列表**）。

![紧凑目录树、置顶与分组模式切换演示](media/demo-tree-grouping.gif)

### 2. 跨远程类型全局模糊速开（`Cmd+Alt+R` / `Ctrl+Alt+R`）

在任意编辑器界面按下 `Cmd+Alt+R`（macOS）或 `Ctrl+Alt+R`（Windows/Linux），即可同时按目录名、自定义别名、完整路径、自定义分组、远程类型（`SSH` / `WSL` / `Container` / `Tunnel` / `Codespaces`）或主机名进行模糊检索，并支持行内按钮直接执行 **在新窗口打开**、**置顶/取消置顶** 或 **从历史移除**。

![全局模糊速开演示](media/demo-quick-open.gif)

### 3. 一键清理失效远程目录（复用当前连接，无需额外 SSH 登录）

点击侧边栏标题栏（或任意主机/目标节点行内）的垃圾桶图标，即可自动扫描远程磁盘上已不存在的目录：当前窗口已连接到对应目标时直接复用**实时远程连接**（支持 SSH、WSL、Dev Containers、Tunnels 与 Codespaces，零额外 SSH 鉴权弹窗），未连接目标则自动降级为单次批量 SSH / WSL 检测。失效目录会被标出 `⚠ missing`，置顶项默认受保护，确认清理后立即与 Cursor 原生 `SSH TARGETS` 和编辑器最近打开历史同步——**绝不触碰远程磁盘上的任何文件**。

![一键清理失效远程目录演示](media/demo-clean-invalid.gif)

---

## 支持的远程类型

| 远程类型 | URI 协议 / 集成方式 | 说明 |
| --- | --- | --- |
| **Remote - SSH** | `ssh-remote+*` | 与 Cursor 原生 `anysphere.remote-ssh`（`SSH TARGETS`）1:1 同步，同时完整兼容 VS Code `Remote - SSH` |
| **WSL** | `wsl+*` | 支持实时连接检测与 Windows 下批量 `wsl.exe` 失效目录检测 |
| **Dev / Attached / K8s 容器** | `dev-container+*`、`attached-container+*`、`k8s-container+*` | 按容器目标自动分组管理 |
| **Remote Tunnels** | `tunnel+*` | 支持通过实时远程连接检测与清理失效目录 |
| **GitHub Codespaces** | `codespaces+*` | 支持通过实时远程连接检测与清理失效目录 |

## 核心特性

- **零配置分层目录树与智能分组**：
  - **Directory Tree（默认）**：嵌套目录树 + 紧凑目录合并；既是父目录又是已打开工作区的节点会保持可展开，并通过悬停图标直接打开。
  - 支持一键切换 **Directory Tree（目录树）**、**Flat Parent Directory Groups（父目录分组）**、**By Date / Prefix（按日期 `2026-12` / 前缀 `feat-*`、`fix-*` 分组）** 以及 **Flat List（平铺列表）**，也支持通过 `remoteOrganizer.customRules` 配置自定义正则分组规则。
- **置顶、自定义分组与别名备注**：
  - 将高频工作区置顶到最上方 **Pinned** 分区。
  - 创建自定义分组并自由归类工作区。
  - 为冗长的 worktree / 分支名添加简短易懂的别名或备注。
  - 自动高亮 **当前窗口正在打开** 的远程工作区（`● current`）。
- **全局模糊速开与侧边栏实时过滤**：
  - 全局 `Cmd+Alt+R` / `Ctrl+Alt+R` 模糊速开，附带新窗口打开、置顶和删除快捷按钮。
  - 侧边栏工具栏过滤按钮支持多关键词实时筛选。
- **一键清理失效目录与智能清理向导**：
  - 扫描后支持 **`Clean All (N)`** 一键清理或 **`Review List...`** 逐项复核（也可将 `remoteOrganizer.confirmBeforeCleanInvalid` 设为 `false` 开启零弹窗秒清模式）。
  - **Smart Cleanup（`...` 菜单）**：按日期清理过期 worktree（超过 7 / 14 / 30 / 60 天的 `YYYYMMDD-*` 目录）、仅保留最近 N 条记录，或手动多选批量清理。
  - 清理结果立即同步至 Cursor 原生 `SSH TARGETS`（`opensshremotes.explorer.deleteFolderHistoryItem`）与 VS Code / Cursor 最近打开历史（`vscode.removeFromRecentlyOpened`）。

## 快捷键

| 功能 | macOS | Windows / Linux |
| --- | --- | --- |
| 快速打开远程工作区 | `Cmd+Alt+R` | `Ctrl+Alt+R` |

## 插件设置

| 设置项 | 默认值 | 说明 |
| --- | --- | --- |
| `remoteOrganizer.groupMode` | `"tree"` | 分组模式：`"tree"`（目录树）、`"path"`（父目录分组）、`"prefix"`（日期/前缀）、`"flat"`（平铺） |
| `remoteOrganizer.sortMode` | `"recent"` | 排序方式：`"recent"`（最近打开）、`"dateDesc"`（日期前缀倒序）、`"nameAsc"`（名称 A-Z） |
| `remoteOrganizer.groupByHost` | `"auto"` | 是否展示主机/目标层级：`"auto"`（多目标时自动显示）、`"always"`、`"never"` |
| `remoteOrganizer.clickAction` | `"none"` | 单击工作区行为：`"none"`（仅选中，使用悬停按钮打开）、`"newWindow"`、`"currentWindow"` |
| `remoteOrganizer.defaultOpenInNewWindow` | `false` | 在 Quick Open（`Cmd+Alt+R`）按回车时是否默认在新窗口打开 |
| `remoteOrganizer.showPinnedInGroups` | `false` | 置顶项是否同时保留在原有分组中显示 |
| `remoteOrganizer.includeRecentOnlySsh` | `false` | 在 Cursor 中是否也包含仅存在于 `File > Open Recent` 的 SSH 记录 |
| `remoteOrganizer.customRules` | `[]` | 自定义正则分组规则：`[{ "name", "pattern", "icon" }]` |
| `remoteOrganizer.stateDbPath` | `""` | 可选，手动指定 `globalStorage/state.vscdb` 路径（留空则自动探测） |
| `remoteOrganizer.sshConnectTimeoutSeconds` | `8` | 检测 SSH 失效目录时的连接超时时间（秒） |
| `remoteOrganizer.confirmBeforeCleanInvalid` | `true` | 清理失效目录前是否显示一键确认提示（设为 `false` 则跳过确认直接清理） |

## 运行环境要求

- 通过系统内置 `python3`（标准库 `sqlite3`）或 `sqlite3` CLI 只读访问本地 `state.vscdb`——零原生 Node addon 依赖，随 VS Code 与 Cursor 版本升级无缝兼容。
- 以 UI 扩展（`extensionKind: ["ui"]`）运行，即使当前窗口已连接到远程主机，本地历史记录、置顶与自定义分组依然保持统一。

## 开源协议

MIT
