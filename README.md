# Remote Workspace Organizer

**Stop scrolling through dozens of flat remote folders.**

Remote Workspace Organizer adds a clean, organized **Remote Workspaces** sidebar for **VS Code** and **Cursor** — supporting **Remote - SSH**, **WSL**, **Dev Containers**, **Remote Tunnels**, and **GitHub Codespaces** out of the box.

## Why?

When you work heavily with Git worktrees, microservices, or multiple remote hosts/containers, native Remote Explorer lists turn into a flat wall of 40+ mixed folders — including old branches that were deleted weeks ago.

Remote Workspace Organizer automatically groups your remote workspaces into a clean tree, lets you pin favorites and add short aliases, opens anything via fuzzy search, and cleans up stale entries directly in native editor history.

## Features

- **All Remote Types Supported**:
  - **SSH** (full 1:1 sync with Cursor's `anysphere.remote-ssh` `SSH TARGETS` + standard VS Code `Remote - SSH`)
  - **WSL** (`wsl+*`)
  - **Dev Containers / Attached Containers / K8s** (`dev-container+*`, `attached-container+*`, `k8s-container+*`)
  - **Remote Tunnels** (`tunnel+*`) & **GitHub Codespaces** (`codespaces+*`)
- **Hierarchical Directory Tree & Smart Grouping (Zero Config)**:
  - **Directory Tree (Default)**: Organizes remote folders into a true nested filesystem tree with VS Code-style **compact folders** (single-child directory chains merge automatically, and common home/root prefixes unwrap cleanly). Nested parent folders that are themselves opened workspaces stay expandable and directly openable via hover icons.
  - Also switchable in one click to **Flat Parent Directory Groups**, **By Date / Prefix** (`2026-12`, `feat-*`, `fix-*`), or **Flat List**, plus optional custom regex grouping rules via `remoteOrganizer.customRules`.
- **Pinning, Custom Groups & Aliases**:
  - Pin frequently used workspaces to the top **Pinned** section.
  - Create custom groups and assign workspaces to them.
  - Give long worktree/branch names a short readable alias/note.
  - Highlights the **currently open** remote workspace (`● current`).
- **Fuzzy Quick Open & Live Filtering**:
  - Press `Cmd+Alt+R` (macOS) / `Ctrl+Alt+R` (Windows/Linux) to fuzzy-search across folder names, aliases, paths, groups, remote types, and targets — with inline actions for New Window, Pin, and Delete.
  - Use the toolbar filter button (`🔍`) for live multi-keyword filtering.
- **One-Click Clean Invalid Folders & Native History Sync**:
  - **One-Click Clean Invalid Folders** (trash icon in the title bar or inline on any host/target node): Automatically detects folders that no longer exist on disk — reusing the live editor remote connection when already connected (works for SSH, WSL, Dev Containers, Tunnels, and Codespaces with zero extra SSH auth prompts!) and falling back to fast single-roundtrip batch SSH / WSL checks for disconnected targets.
  - Offers instant **`Clean All (N)`** or **`Review List...`**, marks remaining missing folders with an orange `⚠ missing` indicator, and protects pinned items by default (or set `remoteOrganizer.confirmBeforeCleanInvalid` to `false` for zero-prompt instant cleanup).
  - **Smart Cleanup** (`...` menu): Clean old dated worktrees (`YYYYMMDD-*` older than 7/14/30/60 days), keep only the most recent N, or manual multi-select batch remove.
  - Syncs immediately with Cursor's native `SSH TARGETS` (`opensshremotes.explorer.deleteFolderHistoryItem`) and VS Code/Cursor's recent history (`vscode.removeFromRecentlyOpened`). Remote files on disk are **never** touched.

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
