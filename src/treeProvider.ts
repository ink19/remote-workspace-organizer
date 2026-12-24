import * as vscode from 'vscode';
import { reconcilePendingRemovals } from './cleanerUtils';
import {
  buildGroupsForEntries,
  buildHostSections,
  buildTreeLayoutForEntries,
  isRootRemotePath,
} from './grouper';
import { makeEntryId, parseRemoteAuthority } from './parser';
import { RemoteStorage } from './storage';
import {
  CustomRule,
  DirectoryTreeNode,
  GroupByHostMode,
  GroupMode,
  HostSection,
  RemoteEntry,
  RemoteKind,
  SortMode,
  TreeLayoutResult,
  UserMetadata,
  WorkspaceGroup,
} from './types';

function iconForRemoteKind(kind: RemoteKind): string {
  switch (kind) {
    case 'ssh':
      return 'vm';
    case 'wsl':
      return 'terminal-linux';
    case 'container':
      return 'package';
    case 'tunnel':
      return 'globe';
    case 'codespaces':
      return 'cloud';
    default:
      return 'remote';
  }
}

export type TreeNode = HostNode | GroupNode | DirTreeNode | WorkspaceNode;

export class HostNode {
  public readonly nodeType = 'host' as const;
  constructor(public readonly section: HostSection) {}
}

export class GroupNode {
  public readonly nodeType = 'group' as const;
  constructor(
    public readonly group: WorkspaceGroup,
    public readonly expandByDefault: boolean,
  ) {}
}

export class DirTreeNode {
  public readonly nodeType = 'dir' as const;
  constructor(
    public readonly dir: DirectoryTreeNode,
    public readonly depth: number,
    public readonly expandByDefault: boolean,
    public readonly showHostInDesc: boolean,
  ) {}
}

export class WorkspaceNode {
  public readonly nodeType = 'workspace' as const;
  constructor(
    public readonly entry: RemoteEntry,
    public readonly groupKind: WorkspaceGroup['kind'],
    public readonly isPinned: boolean,
    public readonly showHostInDesc: boolean,
  ) {}
}

export class RemoteOrganizerTreeProvider implements vscode.TreeDataProvider<TreeNode> {
  private readonly onDidChangeTreeDataEmitter = new vscode.EventEmitter<TreeNode | undefined | void>();
  public readonly onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event;

  private entries: RemoteEntry[] = [];
  private metadata: UserMetadata = {
    pinned: [],
    aliases: {},
    customGroups: {},
    customGroupOrder: [],
  };
  private filterQuery = '';
  private lastError: string | undefined;
  private invalidIds = new Set<string>();
  private pendingRemovedIds = new Map<string, number>();
  private reconcileTimer: NodeJS.Timeout | undefined;
  private treeView: vscode.TreeView<TreeNode> | undefined;

  private static readonly OPTIMISTIC_REMOVE_GRACE_MS = 5000;
  private static readonly RECONCILE_DELAY_MS = 1200;

  constructor(private readonly storage: RemoteStorage) {}

  public dispose(): void {
    if (this.reconcileTimer) {
      clearTimeout(this.reconcileTimer);
      this.reconcileTimer = undefined;
    }
    this.onDidChangeTreeDataEmitter.dispose();
  }

  public clearPendingRemovals(): void {
    this.pendingRemovedIds.clear();
    if (this.reconcileTimer) {
      clearTimeout(this.reconcileTimer);
      this.reconcileTimer = undefined;
    }
  }

  private scheduleReconcile(delayMs: number): void {
    if (this.reconcileTimer) {
      clearTimeout(this.reconcileTimer);
    }
    this.reconcileTimer = setTimeout(() => {
      this.reconcileTimer = undefined;
      void this.reload();
    }, delayMs);
  }

  /**
   * Immediately remove deleted entries from the visible tree and protect them
   * from stale state.vscdb reads while Cursor/VS Code flushes asynchronously.
   */
  public applyOptimisticRemoval(ids: string[]): void {
    if (ids.length === 0) {
      return;
    }
    const expiresAt = Date.now() + RemoteOrganizerTreeProvider.OPTIMISTIC_REMOVE_GRACE_MS;
    const idSet = new Set(ids);
    for (const id of idSet) {
      this.pendingRemovedIds.set(id, expiresAt);
      this.invalidIds.delete(id);
    }
    this.metadata = this.storage.getMetadata();
    this.entries = this.entries.filter((e) => !idSet.has(e.id));
    this.updateViewDescription();
    this.onDidChangeTreeDataEmitter.fire();
    this.scheduleReconcile(RemoteOrganizerTreeProvider.RECONCILE_DELAY_MS);
  }

  public setInvalidIds(ids: Set<string>): void {
    this.invalidIds = new Set(ids);
    this.onDidChangeTreeDataEmitter.fire();
  }

  public clearInvalidIds(): void {
    if (this.invalidIds.size > 0) {
      this.invalidIds.clear();
      this.onDidChangeTreeDataEmitter.fire();
    }
  }

  public bindTreeView(treeView: vscode.TreeView<TreeNode>): void {
    this.treeView = treeView;
    this.updateViewDescription();
  }

  public getEntries(): RemoteEntry[] {
    return this.entries;
  }

  public getMetadata(): UserMetadata {
    return this.metadata;
  }

  public getFilterQuery(): string {
    return this.filterQuery;
  }

  public setFilterQuery(query: string): void {
    this.filterQuery = query.trim();
    void vscode.commands.executeCommand(
      'setContext',
      'remoteOrganizer.hasFilter',
      this.filterQuery.length > 0,
    );
    this.updateViewDescription();
    this.onDidChangeTreeDataEmitter.fire();
  }

  public async reload(): Promise<void> {
    this.metadata = this.storage.getMetadata();
    const { entries, error } = await this.storage.readRemoteEntries();
    const now = Date.now();
    const reconciled = reconcilePendingRemovals(entries, this.pendingRemovedIds, now);
    this.pendingRemovedIds = reconciled.remainingPending;
    this.entries = reconciled.entries;
    this.lastError = error;
    if (this.invalidIds.size > 0) {
      const presentIds = new Set(this.entries.map((e) => e.id));
      for (const id of Array.from(this.invalidIds)) {
        if (!presentIds.has(id)) {
          this.invalidIds.delete(id);
        }
      }
    }
    this.updateViewDescription();
    this.onDidChangeTreeDataEmitter.fire();

    if (this.pendingRemovedIds.size > 0) {
      const soonestExpiry = Math.min(...this.pendingRemovedIds.values());
      const nextDelay = Math.max(
        200,
        Math.min(2000, soonestExpiry - Date.now() + 50),
      );
      this.scheduleReconcile(nextDelay);
    }
  }

  public refreshViewOnly(): void {
    this.metadata = this.storage.getMetadata();
    this.updateViewDescription();
    this.onDidChangeTreeDataEmitter.fire();
  }

  private getConfig() {
    const cfg = vscode.workspace.getConfiguration('remoteOrganizer');
    return {
      groupMode: cfg.get<GroupMode>('groupMode', 'tree'),
      sortMode: cfg.get<SortMode>('sortMode', 'recent'),
      groupByHost: cfg.get<GroupByHostMode>('groupByHost', 'auto'),
      clickAction: cfg.get<'none' | 'newWindow' | 'currentWindow'>('clickAction', 'none'),
      showPinnedInGroups: cfg.get<boolean>('showPinnedInGroups', false),
      customRules: cfg.get<CustomRule[]>('customRules', []),
    };
  }

  private getCurrentWorkspaceIds(): Set<string> {
    const set = new Set<string>();
    const addUri = (uri: vscode.Uri) => {
      if (uri.scheme === 'vscode-remote') {
        const parsed = parseRemoteAuthority(uri.authority);
        if (parsed) {
          set.add(makeEntryId(parsed.remoteKind, parsed.host, uri.path));
        }
      }
    };
    for (const f of vscode.workspace.workspaceFolders ?? []) {
      addUri(f.uri);
    }
    if (vscode.workspace.workspaceFile) {
      addUri(vscode.workspace.workspaceFile);
    }
    return set;
  }

  private updateViewDescription(): void {
    if (!this.treeView) {
      return;
    }

    if (this.lastError && this.entries.length === 0) {
      this.treeView.description = 'DB unavailable';
      this.treeView.message = this.lastError;
      return;
    }

    this.treeView.message = undefined;
    const visibleEntries = this.entries.filter((e) => !isRootRemotePath(e.remotePath));
    const targets = Array.from(new Set(this.entries.map((e) => `${e.remoteKind}::${e.host}`)));
    const parts: string[] = [];

    if (targets.length === 1 && this.entries.length > 0) {
      parts.push(`${this.entries[0].remoteKindLabel}: ${this.entries[0].host}`);
    } else if (targets.length > 1) {
      parts.push(`${targets.length} targets`);
    }

    parts.push(`${visibleEntries.length}`);

    if (this.filterQuery) {
      parts.push(`Filter: "${this.filterQuery}"`);
    }

    this.treeView.description = parts.join(' · ');
  }

  private renderTreeLayoutChildren(
    layout: TreeLayoutResult,
    totalInScope: number,
    showHostInDesc: boolean,
  ): TreeNode[] {
    const nodes: TreeNode[] = [];
    const pinnedSet = new Set(this.metadata.pinned);

    for (const group of layout.pinnedAndCustomGroups) {
      nodes.push(new GroupNode(group, true));
    }

    for (const dir of layout.rootDirs) {
      // Auto-expand a dominant top-level wrapper (e.g. /data/home/user holding 64/65 items)
      const isDominantWrapper =
        dir.childDirs.length > 0 &&
        totalInScope > 0 &&
        dir.totalCount / totalInScope >= 0.6 &&
        layout.rootDirs.length + layout.rootWorkspaces.length <= 5;
      nodes.push(new DirTreeNode(dir, 0, isDominantWrapper, showHostInDesc));
    }

    for (const entry of layout.rootWorkspaces) {
      nodes.push(new WorkspaceNode(entry, 'auto', pinnedSet.has(entry.id), showHostInDesc));
    }

    return nodes;
  }

  public getTreeItem(element: TreeNode): vscode.TreeItem {
    if (element.nodeType === 'host') {
      const item = new vscode.TreeItem(
        element.section.host,
        vscode.TreeItemCollapsibleState.Expanded,
      );
      item.id = `host::${element.section.sectionKey}`;
      const descParts = [element.section.remoteKindLabel, String(element.section.totalCount)];
      if (element.section.tree?.unwrappedRootPath) {
        descParts.push(element.section.tree.unwrappedRootPath);
      }
      item.description = descParts.join(' · ');
      item.iconPath = new vscode.ThemeIcon(iconForRemoteKind(element.section.remoteKind));
      item.contextValue = 'host';
      const tooltip = new vscode.MarkdownString(undefined, true);
      tooltip.appendMarkdown(
        `**${element.section.host}** (${element.section.remoteKindLabel} · ${element.section.totalCount})\n\n`,
      );
      if (element.section.tree?.unwrappedRootPath) {
        tooltip.appendMarkdown(`- **Common Root**: \`${element.section.tree.unwrappedRootPath}\`\n`);
      }
      tooltip.appendMarkdown(`- Click $(plug) to connect to \`/\`\n`);
      item.tooltip = tooltip;
      return item;
    }

    if (element.nodeType === 'group') {
      const { group, expandByDefault } = element;
      const state =
        this.filterQuery.length > 0 || expandByDefault
          ? vscode.TreeItemCollapsibleState.Expanded
          : vscode.TreeItemCollapsibleState.Collapsed;
      const item = new vscode.TreeItem(group.label, state);
      item.id = `group::${group.id}`;
      item.description = `${group.items.length}`;
      item.iconPath = new vscode.ThemeIcon(group.icon);
      item.contextValue =
        group.kind === 'pinned'
          ? 'pinnedGroup'
          : group.kind === 'custom'
            ? 'customGroup'
            : 'group';
      item.tooltip = `${group.label} (${group.items.length} workspace${group.items.length === 1 ? '' : 's'})`;
      return item;
    }

    if (element.nodeType === 'dir') {
      const { dir, expandByDefault } = element;
      const state =
        this.filterQuery.length > 0 || expandByDefault
          ? vscode.TreeItemCollapsibleState.Expanded
          : vscode.TreeItemCollapsibleState.Collapsed;

      const selfEntry = dir.selfEntry;
      const currentIds = this.getCurrentWorkspaceIds();
      const pinnedSet = new Set(this.metadata.pinned);
      const isCurrent = Boolean(selfEntry && currentIds.has(selfEntry.id));
      const isInvalid = Boolean(selfEntry && this.invalidIds.has(selfEntry.id));
      const isPinned = Boolean(selfEntry && pinnedSet.has(selfEntry.id));
      const alias = selfEntry ? this.metadata.aliases[selfEntry.id] : undefined;

      const label = alias ? `${alias} (${dir.label})` : dir.label;
      const descParts: string[] = [];
      if (isCurrent) {
        descParts.push('● current');
      } else if (isInvalid) {
        descParts.push('⚠ missing');
      }
      descParts.push(`${dir.totalCount}`);

      const item = new vscode.TreeItem(label, state);
      item.id = `tree::${dir.id}`;
      item.description = descParts.join(' · ');

      if (selfEntry) {
        item.contextValue = isPinned ? 'dirWorkspacePinned' : 'dirWorkspace';
      } else {
        item.contextValue = 'dirNode';
      }

      if (isCurrent) {
        item.iconPath = new vscode.ThemeIcon('folder-active', new vscode.ThemeColor('charts.green'));
      } else if (isInvalid) {
        item.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('charts.orange'));
      } else {
        item.iconPath = new vscode.ThemeIcon(dir.icon);
      }

      const tooltip = new vscode.MarkdownString(undefined, true);
      tooltip.appendMarkdown(`**${dir.label}** (${dir.totalCount} workspace${dir.totalCount === 1 ? '' : 's'})\n\n`);
      tooltip.appendMarkdown(`- **Path**: \`${dir.fullPath}\`\n`);
      if (selfEntry) {
        tooltip.appendMarkdown(
          `- **Openable Workspace**: Hover and click $(folder-opened) / $(empty-window) to open this folder directly.\n`,
        );
      }
      item.tooltip = tooltip;

      return item;
    }

    // WorkspaceNode
    const { entry, isPinned, showHostInDesc, groupKind } = element;
    const alias = this.metadata.aliases[entry.id];
    const currentIds = this.getCurrentWorkspaceIds();
    const isCurrent = currentIds.has(entry.id);
    const isInvalid = this.invalidIds.has(entry.id);

    const label = alias || entry.folderName;
    const descParts: string[] = [];
    if (isCurrent) {
      descParts.push('● current');
    } else if (isInvalid) {
      descParts.push('⚠ missing');
    }
    if (alias) {
      descParts.push(entry.folderName);
    }
    if (showHostInDesc) {
      descParts.push(`${entry.remoteKindLabel}: ${entry.host}`);
    } else if (groupKind === 'pinned' || groupKind === 'custom' || groupKind === 'rule') {
      const segments = entry.parentPath.split('/').filter(Boolean);
      const shortParent = segments.slice(-2).join('/');
      if (shortParent) {
        descParts.push(shortParent);
      }
    }

    const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
    item.id = `ws::${groupKind}::${entry.id}`;
    item.description = descParts.join(' · ');
    item.contextValue = isPinned ? 'workspacePinned' : 'workspace';

    if (isCurrent) {
      item.iconPath = new vscode.ThemeIcon(
        entry.isWorkspaceFile ? 'root-folder-opened' : 'folder-active',
        new vscode.ThemeColor('charts.green'),
      );
    } else if (isInvalid) {
      item.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('charts.orange'));
    } else if (isPinned && groupKind !== 'pinned') {
      item.iconPath = new vscode.ThemeIcon('pinned');
    } else if (entry.isWorkspaceFile) {
      item.iconPath = new vscode.ThemeIcon('root-folder');
    } else {
      item.iconPath = new vscode.ThemeIcon('folder');
    }

    const tooltip = new vscode.MarkdownString(undefined, true);
    tooltip.appendMarkdown(`**${label}**${isCurrent ? ' _(Current Window)_' : ''}\n\n`);
    if (isInvalid) {
      tooltip.appendMarkdown(`> $(warning) **Not found on remote host** (detected during last scan)\n\n`);
    }
    tooltip.appendMarkdown(`- **Remote**: ${entry.remoteKindLabel} · \`${entry.host}\`\n`);
    tooltip.appendMarkdown(`- **Path**: \`${entry.remotePath}\`\n`);
    if (alias) {
      tooltip.appendMarkdown(`- **Folder**: \`${entry.folderName}\`\n`);
    }
    if (this.metadata.customGroups[entry.id]) {
      tooltip.appendMarkdown(`- **Group**: ${this.metadata.customGroups[entry.id]}\n`);
    }
    item.tooltip = tooltip;

    const cfg = this.getConfig();
    if (cfg.clickAction === 'currentWindow' || cfg.clickAction === 'newWindow') {
      item.command = {
        command:
          cfg.clickAction === 'newWindow'
            ? 'remoteOrganizer.openNewWindow'
            : 'remoteOrganizer.openCurrentWindow',
        title: 'Open Remote Workspace',
        arguments: [element],
      };
    }

    return item;
  }

  public getChildren(element?: TreeNode): TreeNode[] {
    const cfg = this.getConfig();
    const groupingOptions = {
      groupMode: cfg.groupMode,
      sortMode: cfg.sortMode,
      showPinnedInGroups: cfg.showPinnedInGroups,
      customRules: cfg.customRules,
      filterQuery: this.filterQuery,
    };

    const distinctTargets = Array.from(
      new Set(this.entries.map((e) => `${e.remoteKind}::${e.host}`)),
    );
    const showHostLevel =
      cfg.groupByHost === 'always' || (cfg.groupByHost === 'auto' && distinctTargets.length > 1);
    const showHostInDesc = cfg.groupByHost === 'never' && distinctTargets.length > 1;

    if (!element) {
      if (this.entries.length === 0) {
        return [];
      }

      if (showHostLevel) {
        const sections = buildHostSections(this.entries, this.metadata, groupingOptions);
        return sections.map((s) => new HostNode(s));
      }

      if (cfg.groupMode === 'tree') {
        const layout = buildTreeLayoutForEntries(
          this.entries,
          this.metadata,
          groupingOptions,
          distinctTargets.length === 1 ? distinctTargets[0] : undefined,
        );
        return this.renderTreeLayoutChildren(layout, this.entries.length, showHostInDesc);
      }

      const groups = buildGroupsForEntries(
        this.entries,
        this.metadata,
        groupingOptions,
        distinctTargets.length === 1 ? distinctTargets[0] : undefined,
      );

      let autoExpanded = 0;
      return groups.map((g) => {
        const shouldExpand =
          g.kind === 'pinned' ||
          g.kind === 'custom' ||
          g.kind === 'rule' ||
          (g.kind === 'auto' && autoExpanded++ < 2);
        return new GroupNode(g, shouldExpand);
      });
    }

    if (element.nodeType === 'host') {
      if (element.section.tree) {
        return this.renderTreeLayoutChildren(
          element.section.tree,
          element.section.totalCount,
          false,
        );
      }

      let autoExpanded = 0;
      return element.section.groups.map((g) => {
        const shouldExpand =
          g.kind === 'pinned' ||
          g.kind === 'custom' ||
          g.kind === 'rule' ||
          (g.kind === 'auto' && autoExpanded++ < 2);
        return new GroupNode(g, shouldExpand);
      });
    }

    if (element.nodeType === 'dir') {
      const pinnedSet = new Set(this.metadata.pinned);
      const children: TreeNode[] = [
        ...element.dir.childDirs.map(
          (child) => new DirTreeNode(child, element.depth + 1, false, element.showHostInDesc),
        ),
        ...element.dir.workspaces.map(
          (entry) =>
            new WorkspaceNode(entry, 'auto', pinnedSet.has(entry.id), element.showHostInDesc),
        ),
      ];
      return children;
    }

    if (element.nodeType === 'group') {
      const pinnedSet = new Set(this.metadata.pinned);
      return element.group.items.map(
        (entry) =>
          new WorkspaceNode(entry, element.group.kind, pinnedSet.has(entry.id), showHostInDesc),
      );
    }

    return [];
  }
}
