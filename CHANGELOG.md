# Changelog

All notable changes to **Remote Workspace Organizer** will be documented in this file.

## [0.2.1] - 2026-12-22

### Changed
- Single-clicking a workspace in the sidebar now selects it without accidentally switching the current window (matching native `SSH TARGETS`); use the hover buttons or context menu to open, or configure `remoteOrganizer.clickAction` (`"none"` / `"newWindow"` / `"currentWindow"`).

## [0.2.0] - 2026-12-22

### Added
- Hierarchical **Directory Tree** view (default) with VS Code-style compact folders, automatic common-root unwrapping, parent+child workspace support, and subtree cleanup.
- One-click **Clean Invalid Folders** action in the toolbar and per-host context menu with dual-channel detection (live remote `fs.stat` + batch SSH/WSL fallback), `⚠ missing` badges, and pinned protection.

## [0.1.0] - 2026-12-21

### Added
- Dedicated **Remote Workspaces** Activity Bar view supporting **SSH**, **WSL**, **Dev Containers**, **Remote Tunnels**, and **Codespaces**.
- 1:1 native sync with Cursor's `anysphere.remote-ssh` (`remoteLocationHistory_v0`) and VS Code/Cursor's `history.recentlyOpenedPathsList`.
- Auto-grouping by parent directory, date/prefix, flat list, and custom regex rules.
- Pinning, custom groups (create/rename/dissolve), aliases/notes, and active workspace highlighting.
- Fuzzy Quick Open (`Cmd+Alt+R` / `Ctrl+Alt+R`) and live multi-keyword toolbar filter.
- Smart Batch Cleanup wizard: old dated worktrees (`YYYYMMDD-*`), keep most recent N, clean group, and manual multi-select batch removal synced directly to native history.
