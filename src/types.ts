export type RemoteKind = 'ssh' | 'wsl' | 'container' | 'tunnel' | 'codespaces' | 'other';

export interface RemoteEntry {
  /** Canonical stable key: `${remoteKind}::${host}::${remotePath}` */
  id: string;
  /** Remote transport type */
  remoteKind: RemoteKind;
  /** Human-readable badge for remote kind (e.g. "SSH", "WSL", "Container", "Tunnel") */
  remoteKindLabel: string;
  /** Exact URI string if present in history.recentlyOpenedPathsList */
  historyUri?: string;
  /** Fallback URI string for vscode.openFolder */
  rawUri: string;
  /** Whether this entry exists in Cursor's anysphere.remote-ssh remoteLocationHistory_v0 */
  inSshTargets: boolean;
  /** Decoded target name (SSH host, WSL distro, Container name, Tunnel machine, etc.) */
  host: string;
  /** Decoded POSIX path on the remote target */
  remotePath: string;
  /** Parent directory path on the remote target */
  parentPath: string;
  /** Basename of the folder or workspace file */
  folderName: string;
  /** Whether this entry points to a .code-workspace file */
  isWorkspaceFile: boolean;
  /** Optional label from native history entry */
  historyLabel?: string;
  /** 0-based recency index (0 = most recent) */
  recentIndex: number;
}

export interface UserMetadata {
  /** Ordered list of pinned entry ids */
  pinned: string[];
  /** Custom display aliases keyed by entry id */
  aliases: Record<string, string>;
  /** Manual custom group assignments keyed by entry id */
  customGroups: Record<string, string>;
  /** Custom group display order */
  customGroupOrder: string[];
}

export type GroupMode = 'tree' | 'path' | 'prefix' | 'flat';
export type SortMode = 'recent' | 'dateDesc' | 'nameAsc';
export type GroupByHostMode = 'auto' | 'always' | 'never';

export interface CustomRule {
  name: string;
  pattern: string;
  icon?: string;
}

export type WorkspaceGroupKind = 'pinned' | 'custom' | 'rule' | 'auto';

export interface WorkspaceGroup {
  id: string;
  label: string;
  kind: WorkspaceGroupKind;
  icon: string;
  host?: string;
  description?: string;
  items: RemoteEntry[];
}

export interface GroupingOptions {
  groupMode: GroupMode;
  sortMode: SortMode;
  showPinnedInGroups: boolean;
  customRules: CustomRule[];
  filterQuery: string;
}

export interface DirectoryTreeNode {
  id: string;
  label: string;
  fullPath: string;
  icon: string;
  selfEntry?: RemoteEntry;
  childDirs: DirectoryTreeNode[];
  workspaces: RemoteEntry[];
  totalCount: number;
  minRecentIndex: number;
}

export interface TreeLayoutResult {
  /** Top-level Pinned / Custom / Regex-Rule groups shown above the directory tree */
  pinnedAndCustomGroups: WorkspaceGroup[];
  /** Top-level directory nodes in the hierarchical tree */
  rootDirs: DirectoryTreeNode[];
  /** Top-level direct leaf workspaces (if any sit directly at the unwrapped root) */
  rootWorkspaces: RemoteEntry[];
  /** Common stripped root path, if the single top-level wrapper was unwrapped */
  unwrappedRootPath?: string;
}

export interface HostSection {
  sectionKey: string;
  host: string;
  remoteKind: RemoteKind;
  remoteKindLabel: string;
  totalCount: number;
  groups: WorkspaceGroup[];
  tree?: TreeLayoutResult;
}
