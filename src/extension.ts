import * as vscode from 'vscode';
import {
  removeEntriesFromNativeHistory,
  runManualBatchRemove,
  runOneClickCleanInvalid,
  runSmartCleanupWizard,
} from './cleaner';
import { collectTreeNodeEntries, isRootRemotePath } from './grouper';
import { RemoteStorage } from './storage';
import {
  DirTreeNode,
  GroupNode,
  HostNode,
  RemoteOrganizerTreeProvider,
  WorkspaceNode,
} from './treeProvider';
import { GroupMode, RemoteEntry, SortMode } from './types';

function extractEntry(arg?: WorkspaceNode | DirTreeNode | RemoteEntry): RemoteEntry | undefined {
  if (!arg) {
    return undefined;
  }
  if ('nodeType' in arg) {
    if (arg.nodeType === 'workspace') {
      return arg.entry;
    }
    if (arg.nodeType === 'dir') {
      return arg.dir.selfEntry;
    }
    return undefined;
  }
  if ('rawUri' in arg) {
    return arg;
  }
  return undefined;
}

async function openRemoteEntry(entry: RemoteEntry, forceNewWindow: boolean): Promise<void> {
  // For SSH targets in Cursor, prefer `anysphere.remote-ssh` commands so host encoding matches 100%
  if (entry.remoteKind === 'ssh' && entry.inSshTargets) {
    const nativeCmd = forceNewWindow
      ? 'opensshremotes.explorer.reopenFolderInNewWindow'
      : 'opensshremotes.explorer.reopenFolderInCurrentWindow';
    try {
      await vscode.commands.executeCommand(nativeCmd, {
        hostname: entry.host,
        path: entry.remotePath,
      });
      return;
    } catch {
      // Fallback to vscode.openFolder when opensshremotes command is unavailable
    }
  }

  const uri = vscode.Uri.parse(entry.historyUri ?? entry.rawUri);
  await vscode.commands.executeCommand('vscode.openFolder', uri, { forceNewWindow });
}

async function connectHostToRoot(
  section: HostNode['section'],
  allEntries: RemoteEntry[],
  forceNewWindow: boolean,
): Promise<void> {
  const hostEntries = allEntries.filter(
    (e) => e.remoteKind === section.remoteKind && e.host === section.host,
  );

  // For SSH targets in Cursor, prefer `anysphere.remote-ssh` commands so host encoding matches 100%
  if (section.remoteKind === 'ssh' && hostEntries.some((e) => e.inSshTargets)) {
    const nativeCmd = forceNewWindow
      ? 'opensshremotes.explorer.reopenFolderInNewWindow'
      : 'opensshremotes.explorer.reopenFolderInCurrentWindow';
    try {
      await vscode.commands.executeCommand(nativeCmd, {
        hostname: section.host,
        path: '/',
      });
      return;
    } catch {
      // Fallback to vscode.openFolder when opensshremotes command is unavailable
    }
  }

  const rootEntry = hostEntries.find((e) => isRootRemotePath(e.remotePath));
  if (rootEntry) {
    const uri = vscode.Uri.parse(rootEntry.historyUri ?? rootEntry.rawUri);
    await vscode.commands.executeCommand('vscode.openFolder', uri, { forceNewWindow });
    return;
  }

  const sampleEntry = hostEntries[0];
  let rootUri: vscode.Uri;
  if (sampleEntry) {
    const base = vscode.Uri.parse(sampleEntry.historyUri ?? sampleEntry.rawUri);
    rootUri = base.with({ path: '/', query: '', fragment: '' });
  } else {
    const schemePrefix =
      section.remoteKind === 'ssh'
        ? 'ssh-remote'
        : section.remoteKind === 'wsl'
          ? 'wsl'
          : section.remoteKind === 'tunnel'
            ? 'tunnel'
            : section.remoteKind === 'codespaces'
              ? 'codespaces'
              : 'ssh-remote';
    rootUri = vscode.Uri.parse(`vscode-remote://${schemePrefix}+${encodeURIComponent(section.host)}/`);
  }

  await vscode.commands.executeCommand('vscode.openFolder', rootUri, { forceNewWindow });
}

interface QuickOpenItem extends vscode.QuickPickItem {
  entry?: RemoteEntry;
}

async function showQuickOpen(
  provider: RemoteOrganizerTreeProvider,
  storage: RemoteStorage,
): Promise<void> {
  const entries = provider.getEntries().filter((e) => !isRootRemotePath(e.remotePath));
  if (entries.length === 0) {
    vscode.window.showInformationMessage('No remote workspaces found in history.');
    return;
  }

  const metadata = provider.getMetadata();
  const pinnedSet = new Set(metadata.pinned);

  const openNewBtn: vscode.QuickInputButton = {
    iconPath: new vscode.ThemeIcon('empty-window'),
    tooltip: 'Open in New Window',
  };
  const pinBtn: vscode.QuickInputButton = {
    iconPath: new vscode.ThemeIcon('pin'),
    tooltip: 'Pin Workspace',
  };
  const unpinBtn: vscode.QuickInputButton = {
    iconPath: new vscode.ThemeIcon('pinned'),
    tooltip: 'Unpin Workspace',
  };
  const removeBtn: vscode.QuickInputButton = {
    iconPath: new vscode.ThemeIcon('trash'),
    tooltip: 'Remove from Native SSH History',
  };

  const orderedEntries: RemoteEntry[] = [
    ...metadata.pinned
      .map((id) => entries.find((e) => e.id === id))
      .filter((e): e is RemoteEntry => Boolean(e)),
    ...entries.filter((e) => !pinnedSet.has(e.id)),
  ];

  const items: QuickOpenItem[] = [];
  let addedPinnedSep = false;
  let addedRecentSep = false;

  for (const entry of orderedEntries) {
    const isPinned = pinnedSet.has(entry.id);
    if (isPinned && !addedPinnedSep) {
      items.push({ label: 'Pinned', kind: vscode.QuickPickItemKind.Separator });
      addedPinnedSep = true;
    } else if (!isPinned && !addedRecentSep) {
      items.push({ label: 'Recent Remote Workspaces', kind: vscode.QuickPickItemKind.Separator });
      addedRecentSep = true;
    }

    const alias = metadata.aliases[entry.id];
    const customGroup = metadata.customGroups[entry.id];
    const descParts = [`${entry.remoteKindLabel}: ${entry.host}`];
    if (customGroup) {
      descParts.unshift(`[${customGroup}]`);
    }
    if (alias) {
      descParts.push(entry.folderName);
    }

    items.push({
      label: `${isPinned ? '$(pinned) ' : '$(folder) '}${alias || entry.folderName}`,
      description: descParts.join(' · '),
      detail: entry.remotePath,
      entry,
      buttons: [openNewBtn, isPinned ? unpinBtn : pinBtn, removeBtn],
    });
  }

  const quickPick = vscode.window.createQuickPick<QuickOpenItem>();
  quickPick.title = 'Quick Open Remote Workspace';
  quickPick.placeholder = 'Search by folder, alias, path, group, remote type (SSH/WSL/Container), or target';
  quickPick.matchOnDescription = true;
  quickPick.matchOnDetail = true;
  quickPick.items = items;

  quickPick.onDidAccept(async () => {
    const selected = quickPick.selectedItems[0];
    quickPick.hide();
    if (selected?.entry) {
      const defaultNew = vscode.workspace
        .getConfiguration('remoteOrganizer')
        .get<boolean>('defaultOpenInNewWindow', false);
      await openRemoteEntry(selected.entry, defaultNew);
    }
  });

  quickPick.onDidTriggerItemButton(async (ev) => {
    const entry = ev.item.entry;
    if (!entry) {
      return;
    }
    if (ev.button === openNewBtn) {
      quickPick.hide();
      await openRemoteEntry(entry, true);
    } else if (ev.button === pinBtn) {
      await storage.pin(entry.id);
      provider.refreshViewOnly();
      quickPick.hide();
      await showQuickOpen(provider, storage);
    } else if (ev.button === unpinBtn) {
      await storage.unpin(entry.id);
      provider.refreshViewOnly();
      quickPick.hide();
      await showQuickOpen(provider, storage);
    } else if (ev.button === removeBtn) {
      const res = await removeEntriesFromNativeHistory([entry], storage);
      provider.applyOptimisticRemoval(res.removedIds);
      quickPick.hide();
      await showQuickOpen(provider, storage);
    }
  });

  quickPick.onDidHide(() => quickPick.dispose());
  quickPick.show();
}

export function activate(context: vscode.ExtensionContext): void {
  const storage = new RemoteStorage(context);
  const provider = new RemoteOrganizerTreeProvider(storage);

  const treeView = vscode.window.createTreeView('remoteOrganizer.workspaces', {
    treeDataProvider: provider,
    showCollapseAll: true,
  });
  provider.bindTreeView(treeView);

  storage.startWatching();
  const watchSub = storage.onExternalChange(() => {
    void provider.reload();
  });

  // Also refresh when window regains focus (catches changes made in other Cursor windows)
  const focusSub = vscode.window.onDidChangeWindowState((state) => {
    if (state.focused) {
      void provider.reload();
    }
  });

  const commands: vscode.Disposable[] = [
    vscode.commands.registerCommand('remoteOrganizer.refresh', async () => {
      provider.clearInvalidIds();
      provider.clearPendingRemovals();
      await provider.reload();
    }),

    vscode.commands.registerCommand('remoteOrganizer.quickOpen', async () => {
      await provider.reload();
      await showQuickOpen(provider, storage);
    }),

    vscode.commands.registerCommand('remoteOrganizer.filter', async () => {
      const value = await vscode.window.showInputBox({
        title: 'Filter Remote Workspaces',
        prompt: 'Space-separated keywords (matches folder name, alias, path, group, remote type, or target)',
        value: provider.getFilterQuery(),
        placeHolder: 'e.g. media_upload 202612 or wsl ubuntu',
      });
      if (value !== undefined) {
        provider.setFilterQuery(value);
      }
    }),

    vscode.commands.registerCommand('remoteOrganizer.clearFilter', () => {
      provider.setFilterQuery('');
    }),

    vscode.commands.registerCommand('remoteOrganizer.switchGroupMode', async () => {
      const current = vscode.workspace
        .getConfiguration('remoteOrganizer')
        .get<GroupMode>('groupMode', 'tree');

      const picked = await vscode.window.showQuickPick(
        [
          {
            mode: 'tree' as GroupMode,
            label: '$(list-tree) Directory Tree (Compact Folders, Recommended)',
            description: current === 'tree' ? 'Current' : 'True nested directory tree with compact folders',
          },
          {
            mode: 'path' as GroupMode,
            label: '$(folder-library) Flat Parent Directory Groups',
            description: current === 'path' ? 'Current' : '1-level groups by parent directory',
          },
          {
            mode: 'prefix' as GroupMode,
            label: '$(calendar) By Date / Prefix (YYYY-MM, feat-*, fix-*)',
            description: current === 'prefix' ? 'Current' : 'Group by folder name prefix',
          },
          {
            mode: 'flat' as GroupMode,
            label: '$(list-flat) Flat List',
            description: current === 'flat' ? 'Current' : 'Pinned at top, rest flat',
          },
        ],
        { title: 'Switch Grouping Mode' },
      );

      if (picked) {
        await vscode.workspace
          .getConfiguration('remoteOrganizer')
          .update('groupMode', picked.mode, vscode.ConfigurationTarget.Global);
        provider.refreshViewOnly();
      }
    }),

    vscode.commands.registerCommand('remoteOrganizer.switchSortMode', async () => {
      const current = vscode.workspace
        .getConfiguration('remoteOrganizer')
        .get<SortMode>('sortMode', 'recent');

      const picked = await vscode.window.showQuickPick(
        [
          {
            mode: 'recent' as SortMode,
            label: '$(history) Most Recently Opened',
            description: current === 'recent' ? 'Current' : 'Matches Cursor native recency',
          },
          {
            mode: 'dateDesc' as SortMode,
            label: '$(calendar) Date Prefix (Newest First)',
            description: current === 'dateDesc' ? 'Current' : 'Sort YYYYMMDD-* newest first',
          },
          {
            mode: 'nameAsc' as SortMode,
            label: '$(sort-precedence) Name (A - Z)',
            description: current === 'nameAsc' ? 'Current' : 'Alphabetical by alias/folder name',
          },
        ],
        { title: 'Switch Sort Order' },
      );

      if (picked) {
        await vscode.workspace
          .getConfiguration('remoteOrganizer')
          .update('sortMode', picked.mode, vscode.ConfigurationTarget.Global);
        provider.refreshViewOnly();
      }
    }),

    vscode.commands.registerCommand('remoteOrganizer.openCurrentWindow', async (arg?: WorkspaceNode) => {
      const entry = extractEntry(arg);
      if (entry) {
        await openRemoteEntry(entry, false);
      }
    }),

    vscode.commands.registerCommand('remoteOrganizer.openNewWindow', async (arg?: WorkspaceNode) => {
      const entry = extractEntry(arg);
      if (entry) {
        await openRemoteEntry(entry, true);
      }
    }),

    vscode.commands.registerCommand('remoteOrganizer.connectHost', async (arg?: HostNode) => {
      if (!arg || arg.nodeType !== 'host') {
        return;
      }
      const defaultNew = vscode.workspace
        .getConfiguration('remoteOrganizer')
        .get<boolean>('defaultOpenInNewWindow', false);
      await connectHostToRoot(arg.section, provider.getEntries(), defaultNew);
    }),

    vscode.commands.registerCommand('remoteOrganizer.connectHostCurrentWindow', async (arg?: HostNode) => {
      if (!arg || arg.nodeType !== 'host') {
        return;
      }
      await connectHostToRoot(arg.section, provider.getEntries(), false);
    }),

    vscode.commands.registerCommand('remoteOrganizer.connectHostNewWindow', async (arg?: HostNode) => {
      if (!arg || arg.nodeType !== 'host') {
        return;
      }
      await connectHostToRoot(arg.section, provider.getEntries(), true);
    }),

    vscode.commands.registerCommand('remoteOrganizer.pin', async (arg?: WorkspaceNode) => {
      const entry = extractEntry(arg);
      if (entry) {
        await storage.pin(entry.id);
        provider.refreshViewOnly();
      }
    }),

    vscode.commands.registerCommand('remoteOrganizer.unpin', async (arg?: WorkspaceNode) => {
      const entry = extractEntry(arg);
      if (entry) {
        await storage.unpin(entry.id);
        provider.refreshViewOnly();
      }
    }),

    vscode.commands.registerCommand('remoteOrganizer.setAlias', async (arg?: WorkspaceNode) => {
      const entry = extractEntry(arg);
      if (!entry) {
        return;
      }
      const existing = provider.getMetadata().aliases[entry.id] ?? '';
      const value = await vscode.window.showInputBox({
        title: `Set Alias for ${entry.folderName}`,
        prompt: 'Enter a short display name / note (leave empty to clear)',
        value: existing,
        placeHolder: 'e.g. 媒体上传对冲重试',
      });
      if (value !== undefined) {
        await storage.setAlias(entry.id, value);
        provider.refreshViewOnly();
      }
    }),

    vscode.commands.registerCommand('remoteOrganizer.assignGroup', async (arg?: WorkspaceNode) => {
      const entry = extractEntry(arg);
      if (!entry) {
        return;
      }
      const existingGroups = storage.getExistingCustomGroupNames();
      const currentGroup = provider.getMetadata().customGroups[entry.id];

      const picks: Array<vscode.QuickPickItem & { action: 'new' | 'clear' | 'group'; groupName?: string }> = [
        {
          label: '$(add) Create New Custom Group...',
          action: 'new',
        },
        ...existingGroups.map((g) => ({
          label: `$(tag) ${g}`,
          description: g === currentGroup ? 'Current' : undefined,
          action: 'group' as const,
          groupName: g,
        })),
      ];

      if (currentGroup) {
        picks.push({
          label: '$(close) Reset to Auto-Grouping',
          description: `Remove from "${currentGroup}"`,
          action: 'clear',
        });
      }

      const picked = await vscode.window.showQuickPick(picks, {
        title: `Move "${entry.folderName}" to Group`,
        placeHolder: 'Pick an existing custom group or create a new one',
      });

      if (!picked) {
        return;
      }

      if (picked.action === 'clear') {
        await storage.assignCustomGroup(entry.id, null);
        provider.refreshViewOnly();
        return;
      }

      if (picked.action === 'group' && picked.groupName) {
        await storage.assignCustomGroup(entry.id, picked.groupName);
        provider.refreshViewOnly();
        return;
      }

      const newName = await vscode.window.showInputBox({
        title: 'New Custom Group Name',
        prompt: 'Enter a name for the custom group',
        placeHolder: 'e.g. Active Tasks / Core Repos',
      });
      if (newName && newName.trim()) {
        await storage.assignCustomGroup(entry.id, newName.trim());
        provider.refreshViewOnly();
      }
    }),

    vscode.commands.registerCommand('remoteOrganizer.copyPath', async (arg?: WorkspaceNode | DirTreeNode) => {
      if (arg && 'nodeType' in arg && arg.nodeType === 'dir') {
        await vscode.env.clipboard.writeText(arg.dir.fullPath);
        vscode.window.showInformationMessage(`Copied: ${arg.dir.fullPath}`);
        return;
      }
      const entry = extractEntry(arg);
      if (entry) {
        await vscode.env.clipboard.writeText(entry.remotePath);
        vscode.window.showInformationMessage(`Copied: ${entry.remotePath}`);
      }
    }),

    vscode.commands.registerCommand('remoteOrganizer.removeFromHistory', async (arg?: WorkspaceNode | DirTreeNode) => {
      const entry = extractEntry(arg);
      if (!entry) {
        return;
      }
      const res = await removeEntriesFromNativeHistory([entry], storage);
      provider.applyOptimisticRemoval(res.removedIds);
    }),

    vscode.commands.registerCommand('remoteOrganizer.cleanGroup', async (arg?: GroupNode | DirTreeNode) => {
      if (!arg || (arg.nodeType !== 'group' && arg.nodeType !== 'dir')) {
        return;
      }
      const label = arg.nodeType === 'group' ? arg.group.label : arg.dir.label;
      const items =
        arg.nodeType === 'group' ? arg.group.items : collectTreeNodeEntries(arg.dir);

      const pinnedSet = new Set(provider.getMetadata().pinned);
      const unpinned = items.filter((i) => !pinnedSet.has(i.id));

      if (unpinned.length === 0) {
        vscode.window.showInformationMessage(
          `All workspaces in "${label}" are pinned; nothing to clean.`,
        );
        return;
      }

      const confirmed = await vscode.window.showWarningMessage(
        `Remove ${unpinned.length} unpinned workspace(s) in "${label}" from native remote history?`,
        { modal: true, detail: 'Remote files on the host/container will NOT be deleted — only editor history entries.' },
        'Remove from History',
      );

      if (confirmed !== 'Remove from History') {
        return;
      }

      const res = await removeEntriesFromNativeHistory(unpinned, storage);
      provider.applyOptimisticRemoval(res.removedIds);
      vscode.window.showInformationMessage(
        `Removed ${res.removed} workspace(s) from native remote history.`,
      );
    }),

    vscode.commands.registerCommand('remoteOrganizer.renameCustomGroup', async (arg?: GroupNode) => {
      if (!arg || arg.nodeType !== 'group' || arg.group.kind !== 'custom') {
        return;
      }
      const next = await vscode.window.showInputBox({
        title: `Rename Custom Group "${arg.group.label}"`,
        value: arg.group.label,
      });
      if (next && next.trim() && next.trim() !== arg.group.label) {
        await storage.renameCustomGroup(arg.group.label, next.trim());
        provider.refreshViewOnly();
      }
    }),

    vscode.commands.registerCommand('remoteOrganizer.deleteCustomGroup', async (arg?: GroupNode) => {
      if (!arg || arg.nodeType !== 'group' || arg.group.kind !== 'custom') {
        return;
      }
      await storage.deleteCustomGroup(arg.group.label);
      provider.refreshViewOnly();
    }),

    vscode.commands.registerCommand('remoteOrganizer.cleanInvalidFolders', async (arg?: HostNode) => {
      await provider.reload();
      const allEntries = provider.getEntries();
      const targetEntries =
        arg && arg.nodeType === 'host'
          ? allEntries.filter(
              (e) => e.remoteKind === arg.section.remoteKind && e.host === arg.section.host,
            )
          : allEntries;
      const scopeLabel =
        arg && arg.nodeType === 'host'
          ? `${arg.section.remoteKindLabel}: ${arg.section.host}`
          : undefined;

      const res = await runOneClickCleanInvalid(
        targetEntries,
        provider.getMetadata(),
        storage,
        scopeLabel,
      );
      provider.setInvalidIds(res.remainingInvalidIds);
      if (res.removedIds.length > 0) {
        provider.applyOptimisticRemoval(res.removedIds);
      }
    }),

    vscode.commands.registerCommand('remoteOrganizer.smartCleanup', async () => {
      await provider.reload();
      const res = await runSmartCleanupWizard(
        provider.getEntries(),
        provider.getMetadata(),
        storage,
      );
      if (res.remainingInvalidIds) {
        provider.setInvalidIds(res.remainingInvalidIds);
      }
      if (res.removedIds.length > 0) {
        provider.applyOptimisticRemoval(res.removedIds);
      }
    }),

    vscode.commands.registerCommand('remoteOrganizer.batchRemove', async () => {
      await provider.reload();
      const removedIds = await runManualBatchRemove(
        provider.getEntries(),
        provider.getMetadata(),
        storage,
      );
      if (removedIds.length > 0) {
        provider.applyOptimisticRemoval(removedIds);
      }
    }),

    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('remoteOrganizer')) {
        if (
          e.affectsConfiguration('remoteOrganizer.stateDbPath') ||
          e.affectsConfiguration('remoteOrganizer.includeRecentOnlySsh')
        ) {
          storage.startWatching();
          void provider.reload();
        } else {
          provider.refreshViewOnly();
        }
      }
    }),
  ];

  context.subscriptions.push(treeView, provider, storage, watchSub, focusSub, ...commands);

  void provider.reload();
}

export function deactivate(): void {
  // All resources cleaned up via context.subscriptions
}
