<p align="center">
  <img src="resources/icon.png" width="84" alt="Remote Workspace Organizer Icon" />
</p>

<h1 align="center">Remote Workspace Organizer</h1>

<p align="center">
  <strong>Stop scrolling through dozens of flat remote folders.</strong><br />
  A clean, hierarchical <strong>Remote Workspaces</strong> sidebar for <strong>VS Code</strong> &amp; <strong>Cursor</strong> — with Pinning, Aliases, Fuzzy Quick Open, and One-Click Stale Folder Cleanup.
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
  <strong>English</strong> · <a href="https://github.com/ink19/remote-workspace-organizer/blob/main/README.zh-CN.md">简体中文</a>
</p>

<br />

![Before and After: Native Remote Explorer vs Remote Workspace Organizer](media/before-after.png)

## Why?

When you work heavily with Git worktrees, microservices, or multiple remote hosts and containers, native Remote Explorer lists turn into a flat wall of 40+ mixed folders — including old branches that were deleted weeks ago.

**Remote Workspace Organizer** turns that flat list into a zero-config hierarchical tree across **Remote - SSH**, **WSL**, **Dev Containers**, **Remote Tunnels**, and **GitHub Codespaces** — letting you pin favorites, add readable aliases, fuzzy-open any workspace in milliseconds, and clean stale history entries in one click.

---

## See It in Action

### 1. Compact Directory Tree, Pinning & Instant Mode Switching

Organizes remote paths into a true nested filesystem tree with VS Code-style **compact folders** (merging single-child chains and unwrapping redundant home prefixes). Hover any workspace to open or **Pin** to the top, add short **Aliases**, organize into **Custom Groups**, or switch grouping modes (**Directory Tree**, **Parent Directory**, **Date / Prefix**, **Flat List**) in one click.

![Compact Directory Tree, Pinning, and Grouping Mode Demo](media/demo-tree-grouping.gif)

### 2. Fuzzy Quick Open Across All Remote Types (`Cmd+Alt+R` / `Ctrl+Alt+R`)

Press `Cmd+Alt+R` (macOS) or `Ctrl+Alt+R` (Windows/Linux) from anywhere to fuzzy-search across folder names, custom aliases, full paths, custom groups, remote types (`SSH`, `WSL`, `Container`, `Tunnel`, `Codespaces`), and target hostnames — with inline buttons for **Open in New Window**, **Pin**, and **Remove**.

![Fuzzy Quick Open Demo](media/demo-quick-open.gif)

### 3. One-Click Clean Invalid Folders (Zero Extra SSH Prompts)

Click the trash icon in the toolbar (or inline on any target node) to detect remote folders that no longer exist on disk. It automatically reuses the **live editor remote connection** when connected (zero extra SSH auth prompts!) and falls back to fast single-roundtrip batch SSH / WSL checks for disconnected targets. Stale folders are marked `⚠ missing`, pinned workspaces are protected by default, and cleanup syncs directly with Cursor's native `SSH TARGETS` and editor recent history — remote files on disk are **never** touched.

![One-Click Clean Invalid Folders Demo](media/demo-clean-invalid.gif)

---

## Supported Remote Types

| Remote Type | URI Scheme / Integration | Notes |
| --- | --- | --- |
| **Remote - SSH** | `ssh-remote+*` | Full 1:1 sync with Cursor's `anysphere.remote-ssh` (`SSH TARGETS`) + standard VS Code `Remote - SSH` |
| **WSL** | `wsl+*` | Supports live check & batch `wsl.exe` invalid folder detection |
| **Dev / Attached / K8s Containers** | `dev-container+*`, `attached-container+*`, `k8s-container+*` | Grouped cleanly by container target |
| **Remote Tunnels** | `tunnel+*` | Live remote connection cleanup supported |
| **GitHub Codespaces** | `codespaces+*` | Live remote connection cleanup supported |

## Key Features

- **Zero-Config Hierarchical Tree & Smart Grouping**:
  - **Directory Tree (Default)**: Nested filesystem tree with VS Code-style compact folders; nested parent directories that are themselves opened workspaces stay expandable and directly openable via hover icons.
  - One-click switch between **Directory Tree**, **Flat Parent Directory Groups**, **By Date / Prefix** (`2026-12`, `feat-*`, `fix-*`), and **Flat List**, plus optional custom regex rules via `remoteOrganizer.customRules`.
- **Pinning, Custom Groups & Aliases**:
  - Pin frequently used workspaces to the top **Pinned** section.
  - Create custom groups and assign workspaces to them.
  - Give long worktree/branch names a short readable alias or note.
  - Highlights the **currently open** remote workspace (`● current`).
- **Fuzzy Quick Open & Live Toolbar Filtering**:
  - Global `Cmd+Alt+R` / `Ctrl+Alt+R` Quick Open with inline actions for New Window, Pin, and Delete.
  - Toolbar filter button for live multi-keyword filtering.
- **One-Click Clean Invalid Folders & Smart Cleanup**:
  - Instant **`Clean All (N)`** or **`Review List...`** confirmation (or set `remoteOrganizer.confirmBeforeCleanInvalid` to `false` for zero-prompt cleanup).
  - **Smart Cleanup** (`...` menu): Clean old dated worktrees (`YYYYMMDD-*` older than 7/14/30/60 days), keep only the most recent N, or manual multi-select batch remove.
  - Syncs immediately with Cursor's native `SSH TARGETS` (`opensshremotes.explorer.deleteFolderHistoryItem`) and VS Code/Cursor's recent history (`vscode.removeFromRecentlyOpened`).

## Keybindings

| Action | macOS | Windows / Linux |
| --- | --- | --- |
| Quick Open Remote Workspace | `Cmd+Alt+R` | `Ctrl+Alt+R` |

## Extension Settings

| Setting | Default | Description |
| --- | --- | --- |
| `remoteOrganizer.groupMode` | `"tree"` | `"tree"`, `"path"`, `"prefix"`, or `"flat"` |
| `remoteOrganizer.sortMode` | `"recent"` | `"recent"`, `"dateDesc"`, or `"nameAsc"` |
| `remoteOrganizer.groupByHost` | `"auto"` | `"auto"`, `"always"`, or `"never"` |
| `remoteOrganizer.clickAction` | `"none"` | Single-click behavior: `"none"` (select only, use hover buttons), `"newWindow"`, or `"currentWindow"` |
| `remoteOrganizer.defaultOpenInNewWindow` | `false` | Open in a new window when pressing Enter in Quick Open (`Cmd+Alt+R`) |
| `remoteOrganizer.showPinnedInGroups` | `false` | Keep pinned items visible inside regular groups too |
| `remoteOrganizer.includeRecentOnlySsh` | `false` | In Cursor, also include SSH items only in File > Open Recent |
| `remoteOrganizer.customRules` | `[]` | Custom regex rules: `[{ "name", "pattern", "icon" }]` |
| `remoteOrganizer.stateDbPath` | `""` | Optional manual path to `globalStorage/state.vscdb` |
| `remoteOrganizer.sshConnectTimeoutSeconds` | `8` | SSH timeout (seconds) for deleted-folder detection |
| `remoteOrganizer.confirmBeforeCleanInvalid` | `true` | Show 1-click confirmation before removing invalid folders (`false` = zero-prompt instant cleanup) |

## Requirements

- Read-only access to local `state.vscdb` via system `python3` (standard library `sqlite3`) or `sqlite3` CLI — zero native Node addons, works smoothly across VS Code and Cursor updates.
- Runs as a UI extension (`extensionKind: ["ui"]`) so your local history and pins stay unified even when connected to a remote window.

## License

MIT
