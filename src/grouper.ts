import * as path from 'path';
import { extractDatePrefix, normalizePosixPath, parseDatePrefixToTimestamp } from './parser';
import {
  CustomRule,
  DirectoryTreeNode,
  GroupingOptions,
  HostSection,
  RemoteEntry,
  SortMode,
  TreeLayoutResult,
  UserMetadata,
  WorkspaceGroup,
} from './types';

export function isRootRemotePath(remotePath: string): boolean {
  return normalizePosixPath(remotePath) === '/';
}

/**
 * Find the deepest ancestor directory shared by the majority of DISTINCT parentPaths.
 * Using distinct parentPaths prevents one heavily populated subdirectory (e.g. a worktrees
 * folder with 30 entries) from absorbing the common root of the host.
 */
export function findDominantCommonRoot(parentPaths: string[]): string | null {
  const distinct = Array.from(new Set(parentPaths.filter((p) => p && p !== '/')));
  if (distinct.length === 0) {
    return null;
  }

  if (distinct.length === 1) {
    const parentOfOnly = path.posix.dirname(distinct[0]);
    return parentOfOnly && parentOfOnly !== '/' ? parentOfOnly : null;
  }

  const counts = new Map<string, number>();

  for (const p of distinct) {
    const parts = p.split('/').filter(Boolean);
    let acc = '';
    for (const part of parts) {
      acc += '/' + part;
      counts.set(acc, (counts.get(acc) ?? 0) + 1);
    }
  }

  const threshold = Math.max(2, Math.ceil(distinct.length * 0.6));
  let best: string | null = null;
  let bestDepth = 0;

  for (const [candidate, count] of counts.entries()) {
    if (count < threshold) {
      continue;
    }
    const depth = candidate.split('/').filter(Boolean).length;
    if (depth >= 2 && depth > bestDepth) {
      best = candidate;
      bestDepth = depth;
    }
  }

  return best;
}

/**
 * Derive a clean, human-readable auto-group name from a parentPath and the host's common root.
 */
export function derivePathGroupLabel(parentPath: string, commonRoot: string | null): string {
  if (!parentPath || parentPath === '/') {
    return '/';
  }

  if (commonRoot) {
    if (parentPath === commonRoot) {
      const rootName = path.posix.basename(commonRoot);
      return `${rootName} (Root)`;
    }
    const prefix = commonRoot.endsWith('/') ? commonRoot : `${commonRoot}/`;
    if (parentPath.startsWith(prefix)) {
      const rel = parentPath.slice(prefix.length);
      return rel.split('/').join(' / ');
    }
  }

  // Fallback for paths outside commonRoot: show last 2 segments for clarity
  const segments = parentPath.split('/').filter(Boolean);
  if (segments.length <= 2) {
    return parentPath;
  }
  return segments.slice(-2).join(' / ');
}

/**
 * Derive a group name in "prefix" mode (YYYY-MM, feat, fix, etc.).
 */
export function derivePrefixGroupLabel(entry: RemoteEntry): string {
  const datePrefix = extractDatePrefix(entry.folderName);
  if (datePrefix) {
    return `${datePrefix.slice(0, 4)}-${datePrefix.slice(4, 6)}`;
  }

  const lower = entry.folderName.toLowerCase();
  if (/^feat[-_.]/.test(lower)) {
    return 'feat-*';
  }
  if (/^fix[-_.]/.test(lower)) {
    return 'fix-*';
  }
  if (/^(chore|refactor|perf|docs|test|hotfix)[-_.]/.test(lower)) {
    const token = lower.split(/[-_.]/)[0];
    return `${token}-*`;
  }

  return 'Other Projects';
}

export function pickGroupIcon(label: string, kind: WorkspaceGroup['kind'], customIcon?: string): string {
  if (customIcon) {
    return customIcon;
  }
  if (kind === 'pinned') {
    return 'pinned';
  }
  if (kind === 'custom') {
    return 'tag';
  }

  const lower = label.toLowerCase();
  if (lower.includes('worktree')) {
    return 'git-branch';
  }
  if (lower.includes('workspace')) {
    return 'folder-library';
  }
  if (lower.endsWith('(root)')) {
    return 'repo';
  }
  if (/^\d{4}-\d{2}$/.test(lower)) {
    return 'calendar';
  }
  if (lower.startsWith('feat-')) {
    return 'sparkle';
  }
  if (lower.startsWith('fix-')) {
    return 'wrench';
  }
  return 'folder';
}

export function sortEntries(
  entries: RemoteEntry[],
  sortMode: SortMode,
  aliases: Record<string, string>,
): RemoteEntry[] {
  const copy = [...entries];

  if (sortMode === 'recent') {
    return copy.sort((a, b) => a.recentIndex - b.recentIndex);
  }

  if (sortMode === 'nameAsc') {
    return copy.sort((a, b) => {
      const nameA = (aliases[a.id] || a.folderName).toLowerCase();
      const nameB = (aliases[b.id] || b.folderName).toLowerCase();
      return nameA.localeCompare(nameB);
    });
  }

  // dateDesc: newest YYYYMMDD prefix first, then fallback to recentIndex
  return copy.sort((a, b) => {
    const tsA = parseDatePrefixToTimestamp(a.folderName);
    const tsB = parseDatePrefixToTimestamp(b.folderName);
    if (tsA !== null && tsB !== null && tsA !== tsB) {
      return tsB - tsA;
    }
    if (tsA !== null && tsB === null) {
      return -1;
    }
    if (tsA === null && tsB !== null) {
      return 1;
    }
    return a.recentIndex - b.recentIndex;
  });
}

function compileRules(rules: CustomRule[]): Array<{ rule: CustomRule; regex: RegExp }> {
  const compiled: Array<{ rule: CustomRule; regex: RegExp }> = [];
  for (const rule of rules) {
    if (!rule.name || !rule.pattern) {
      continue;
    }
    try {
      compiled.push({ rule, regex: new RegExp(rule.pattern, 'i') });
    } catch {
      // Ignore invalid regex in user settings
    }
  }
  return compiled;
}

export function matchesFilter(
  entry: RemoteEntry,
  filterQuery: string,
  metadata: UserMetadata,
  groupLabel?: string,
): boolean {
  const trimmed = filterQuery.trim().toLowerCase();
  if (!trimmed) {
    return true;
  }

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const haystack = [
    entry.folderName,
    entry.remotePath,
    entry.host,
    entry.remoteKind,
    entry.remoteKindLabel,
    metadata.aliases[entry.id] ?? '',
    metadata.customGroups[entry.id] ?? '',
    groupLabel ?? '',
  ]
    .join(' ')
    .toLowerCase();

  return tokens.every((t) => haystack.includes(t));
}

/**
 * Build grouped sections for a single host's entries (or across all hosts when flat).
 */
export function buildGroupsForEntries(
  entries: RemoteEntry[],
  metadata: UserMetadata,
  options: GroupingOptions,
  host?: string,
): WorkspaceGroup[] {
  const visibleEntries = entries.filter((e) => !isRootRemotePath(e.remotePath));
  const pinnedSet = new Set(metadata.pinned);
  const compiledRules = compileRules(options.customRules);
  const commonRoot =
    options.groupMode === 'path'
      ? findDominantCommonRoot(visibleEntries.map((e) => e.parentPath))
      : null;

  // 1. Pinned group (preserving user's pinned order)
  const entryById = new Map(visibleEntries.map((e) => [e.id, e]));
  const pinnedItems: RemoteEntry[] = [];
  for (const id of metadata.pinned) {
    const entry = entryById.get(id);
    if (entry && matchesFilter(entry, options.filterQuery, metadata, 'Pinned')) {
      pinnedItems.push(entry);
    }
  }

  // 2. Categorize remaining (or all, if showPinnedInGroups)
  const customMap = new Map<string, RemoteEntry[]>();
  const ruleMap = new Map<string, { icon?: string; items: RemoteEntry[] }>();
  const autoMap = new Map<string, RemoteEntry[]>();

  for (const entry of visibleEntries) {
    if (pinnedSet.has(entry.id) && !options.showPinnedInGroups) {
      continue;
    }

    const manualGroup = metadata.customGroups[entry.id];
    if (manualGroup) {
      if (!matchesFilter(entry, options.filterQuery, metadata, manualGroup)) {
        continue;
      }
      const list = customMap.get(manualGroup) ?? [];
      list.push(entry);
      customMap.set(manualGroup, list);
      continue;
    }

    let matchedRule: CustomRule | undefined;
    for (const { rule, regex } of compiledRules) {
      if (regex.test(entry.remotePath) || regex.test(entry.folderName)) {
        matchedRule = rule;
        break;
      }
    }

    if (matchedRule) {
      if (!matchesFilter(entry, options.filterQuery, metadata, matchedRule.name)) {
        continue;
      }
      const bucket = ruleMap.get(matchedRule.name) ?? { icon: matchedRule.icon, items: [] };
      bucket.items.push(entry);
      ruleMap.set(matchedRule.name, bucket);
      continue;
    }

    const groupLabel =
      options.groupMode === 'flat'
        ? 'All Workspaces'
        : options.groupMode === 'prefix'
          ? derivePrefixGroupLabel(entry)
          : derivePathGroupLabel(entry.parentPath, commonRoot);

    if (!matchesFilter(entry, options.filterQuery, metadata, groupLabel)) {
      continue;
    }

    const list = autoMap.get(groupLabel) ?? [];
    list.push(entry);
    autoMap.set(groupLabel, list);
  }

  const groups: WorkspaceGroup[] = [];
  const hostPrefix = host ? `${host}::` : 'all::';

  if (pinnedItems.length > 0) {
    groups.push({
      id: `${hostPrefix}pinned`,
      label: 'Pinned',
      kind: 'pinned',
      icon: 'pinned',
      host,
      items: pinnedItems,
    });
  }

  // Custom groups: follow customGroupOrder first, then alphabetical
  const customNames = Array.from(customMap.keys()).sort((a, b) => {
    const idxA = metadata.customGroupOrder.indexOf(a);
    const idxB = metadata.customGroupOrder.indexOf(b);
    if (idxA !== -1 && idxB !== -1) {
      return idxA - idxB;
    }
    if (idxA !== -1) {
      return -1;
    }
    if (idxB !== -1) {
      return 1;
    }
    return a.localeCompare(b);
  });

  for (const name of customNames) {
    const items = sortEntries(customMap.get(name)!, options.sortMode, metadata.aliases);
    groups.push({
      id: `${hostPrefix}custom::${name}`,
      label: name,
      kind: 'custom',
      icon: pickGroupIcon(name, 'custom'),
      host,
      items,
    });
  }

  // Custom regex rule groups in configured order
  for (const rule of options.customRules) {
    const bucket = ruleMap.get(rule.name);
    if (!bucket || bucket.items.length === 0) {
      continue;
    }
    groups.push({
      id: `${hostPrefix}rule::${rule.name}`,
      label: rule.name,
      kind: 'rule',
      icon: pickGroupIcon(rule.name, 'rule', bucket.icon),
      host,
      items: sortEntries(bucket.items, options.sortMode, metadata.aliases),
    });
  }

  // Auto groups sorted by most recently active item inside each group
  const autoEntries = Array.from(autoMap.entries()).map(([label, items]) => {
    const sorted = sortEntries(items, options.sortMode, metadata.aliases);
    const minRecent = Math.min(...items.map((i) => i.recentIndex));
    return { label, items: sorted, minRecent };
  });

  autoEntries.sort((a, b) => a.minRecent - b.minRecent);

  for (const bucket of autoEntries) {
    groups.push({
      id: `${hostPrefix}auto::${bucket.label}`,
      label: bucket.label,
      kind: 'auto',
      icon: pickGroupIcon(bucket.label, 'auto'),
      host,
      items: bucket.items,
    });
  }

  return groups;
}

/**
 * Collect all RemoteEntry items inside a DirectoryTreeNode subtree (including selfEntry).
 */
export function collectTreeNodeEntries(node: DirectoryTreeNode): RemoteEntry[] {
  const result: RemoteEntry[] = [];
  if (node.selfEntry) {
    result.push(node.selfEntry);
  }
  result.push(...node.workspaces);
  for (const child of node.childDirs) {
    result.push(...collectTreeNodeEntries(child));
  }
  return result;
}

interface RawTrieNode {
  segment: string;
  fullPath: string;
  selfEntry?: RemoteEntry;
  children: Map<string, RawTrieNode>;
}

function pickDirIcon(label: string, hasSelfEntry: boolean): string {
  const lower = label.toLowerCase();
  if (lower.includes('worktree')) {
    return 'git-branch';
  }
  if (lower.includes('workspace')) {
    return 'folder-library';
  }
  if (hasSelfEntry) {
    return 'root-folder';
  }
  return 'folder';
}

function convertAndCompactTrie(
  raw: RawTrieNode,
  sortMode: SortMode,
  aliases: Record<string, string>,
  idPrefix: string,
): DirectoryTreeNode {
  const childDirs: DirectoryTreeNode[] = [];
  const workspaces: RemoteEntry[] = [];

  for (const child of raw.children.values()) {
    if (child.selfEntry && child.children.size === 0) {
      workspaces.push(child.selfEntry);
    } else {
      childDirs.push(convertAndCompactTrie(child, sortMode, aliases, idPrefix));
    }
  }

  let label = raw.segment;
  let fullPath = raw.fullPath;
  let selfEntry = raw.selfEntry;
  let finalChildDirs = childDirs;
  let finalWorkspaces = workspaces;

  // Compact single-child directory chains (VS Code Explorer "Compact Folders" style)
  while (!selfEntry && finalWorkspaces.length === 0 && finalChildDirs.length === 1) {
    const only = finalChildDirs[0];
    label = label === '/' ? `/${only.label}` : `${label}/${only.label}`;
    fullPath = only.fullPath;
    selfEntry = only.selfEntry;
    finalChildDirs = only.childDirs;
    finalWorkspaces = only.workspaces;
  }

  finalWorkspaces = sortEntries(finalWorkspaces, sortMode, aliases);
  finalChildDirs.sort((a, b) => {
    if (sortMode === 'nameAsc') {
      return a.label.toLowerCase().localeCompare(b.label.toLowerCase());
    }
    return a.minRecentIndex - b.minRecentIndex;
  });

  const allEntriesCount =
    (selfEntry ? 1 : 0) +
    finalWorkspaces.length +
    finalChildDirs.reduce((sum, c) => sum + c.totalCount, 0);

  const minRecentCandidates: number[] = [];
  if (selfEntry) {
    minRecentCandidates.push(selfEntry.recentIndex);
  }
  for (const w of finalWorkspaces) {
    minRecentCandidates.push(w.recentIndex);
  }
  for (const c of finalChildDirs) {
    minRecentCandidates.push(c.minRecentIndex);
  }

  const minRecentIndex =
    minRecentCandidates.length > 0 ? Math.min(...minRecentCandidates) : Number.MAX_SAFE_INTEGER;

  return {
    id: `${idPrefix}dir::${fullPath}`,
    label,
    fullPath,
    icon: pickDirIcon(label, Boolean(selfEntry)),
    selfEntry,
    childDirs: finalChildDirs,
    workspaces: finalWorkspaces,
    totalCount: allEntriesCount,
    minRecentIndex,
  };
}

/**
 * Build a true hierarchical directory tree layout (with Pinned / Custom / Rule groups at top,
 * and compacted nested directories below).
 */
export function buildTreeLayoutForEntries(
  entries: RemoteEntry[],
  metadata: UserMetadata,
  options: GroupingOptions,
  host?: string,
): TreeLayoutResult {
  const visibleEntries = entries.filter((e) => !isRootRemotePath(e.remotePath));
  const pinnedSet = new Set(metadata.pinned);
  const compiledRules = compileRules(options.customRules);
  const hostPrefix = host ? `${host}::` : 'all::';

  // 1. Pinned group
  const entryById = new Map(visibleEntries.map((e) => [e.id, e]));
  const pinnedItems: RemoteEntry[] = [];
  for (const id of metadata.pinned) {
    const entry = entryById.get(id);
    if (entry && matchesFilter(entry, options.filterQuery, metadata, 'Pinned')) {
      pinnedItems.push(entry);
    }
  }

  // 2. Custom groups & Custom regex rules (shown cleanly above the directory tree)
  const customMap = new Map<string, RemoteEntry[]>();
  const ruleMap = new Map<string, { icon?: string; items: RemoteEntry[] }>();
  const treeEntries: RemoteEntry[] = [];

  for (const entry of visibleEntries) {
    if (pinnedSet.has(entry.id) && !options.showPinnedInGroups) {
      continue;
    }

    const manualGroup = metadata.customGroups[entry.id];
    if (manualGroup) {
      if (matchesFilter(entry, options.filterQuery, metadata, manualGroup)) {
        const list = customMap.get(manualGroup) ?? [];
        list.push(entry);
        customMap.set(manualGroup, list);
      }
      continue;
    }

    let matchedRule: CustomRule | undefined;
    for (const { rule, regex } of compiledRules) {
      if (regex.test(entry.remotePath) || regex.test(entry.folderName)) {
        matchedRule = rule;
        break;
      }
    }

    if (matchedRule) {
      if (matchesFilter(entry, options.filterQuery, metadata, matchedRule.name)) {
        const bucket = ruleMap.get(matchedRule.name) ?? { icon: matchedRule.icon, items: [] };
        bucket.items.push(entry);
        ruleMap.set(matchedRule.name, bucket);
      }
      continue;
    }

    if (matchesFilter(entry, options.filterQuery, metadata)) {
      treeEntries.push(entry);
    }
  }

  const pinnedAndCustomGroups: WorkspaceGroup[] = [];

  if (pinnedItems.length > 0) {
    pinnedAndCustomGroups.push({
      id: `${hostPrefix}pinned`,
      label: 'Pinned',
      kind: 'pinned',
      icon: 'pinned',
      host,
      items: pinnedItems,
    });
  }

  const customNames = Array.from(customMap.keys()).sort((a, b) => {
    const idxA = metadata.customGroupOrder.indexOf(a);
    const idxB = metadata.customGroupOrder.indexOf(b);
    if (idxA !== -1 && idxB !== -1) {
      return idxA - idxB;
    }
    if (idxA !== -1) {
      return -1;
    }
    if (idxB !== -1) {
      return 1;
    }
    return a.localeCompare(b);
  });

  for (const name of customNames) {
    pinnedAndCustomGroups.push({
      id: `${hostPrefix}custom::${name}`,
      label: name,
      kind: 'custom',
      icon: pickGroupIcon(name, 'custom'),
      host,
      items: sortEntries(customMap.get(name)!, options.sortMode, metadata.aliases),
    });
  }

  for (const rule of options.customRules) {
    const bucket = ruleMap.get(rule.name);
    if (!bucket || bucket.items.length === 0) {
      continue;
    }
    pinnedAndCustomGroups.push({
      id: `${hostPrefix}rule::${rule.name}`,
      label: rule.name,
      kind: 'rule',
      icon: pickGroupIcon(rule.name, 'rule', bucket.icon),
      host,
      items: sortEntries(bucket.items, options.sortMode, metadata.aliases),
    });
  }

  if (treeEntries.length === 0) {
    return {
      pinnedAndCustomGroups,
      rootDirs: [],
      rootWorkspaces: [],
    };
  }

  // 3. Build POSIX path trie for treeEntries
  const root: RawTrieNode = {
    segment: '/',
    fullPath: '/',
    children: new Map(),
  };

  for (const entry of treeEntries) {
    const segments = entry.remotePath.split('/').filter(Boolean);
    if (segments.length === 0) {
      root.selfEntry = entry;
      continue;
    }

    let curr = root;
    let acc = '';
    for (const seg of segments) {
      acc += '/' + seg;
      let next = curr.children.get(seg);
      if (!next) {
        next = { segment: seg, fullPath: acc, children: new Map() };
        curr.children.set(seg, next);
      }
      curr = next;
    }
    curr.selfEntry = entry;
  }

  // 4. Convert & compact children of root
  let rootDirs: DirectoryTreeNode[] = [];
  let rootWorkspaces: RemoteEntry[] = [];
  let unwrappedRootPath: string | undefined;

  for (const child of root.children.values()) {
    if (child.selfEntry && child.children.size === 0) {
      rootWorkspaces.push(child.selfEntry);
    } else {
      const compacted = convertAndCompactTrie(child, options.sortMode, metadata.aliases, hostPrefix);
      // Prefix top-level absolute path label with "/" for clarity when not unwrapped
      compacted.label = `/${compacted.label}`;
      rootDirs.push(compacted);
    }
  }

  if (root.selfEntry) {
    rootWorkspaces.push(root.selfEntry);
  }

  rootWorkspaces = sortEntries(rootWorkspaces, options.sortMode, metadata.aliases);
  rootDirs.sort((a, b) => {
    if (options.sortMode === 'nameAsc') {
      return a.label.toLowerCase().localeCompare(b.label.toLowerCase());
    }
    return a.minRecentIndex - b.minRecentIndex;
  });

  // 5. Unwrap redundant single top-level directory wrapper (e.g. if all paths live under /data/home/user)
  if (rootDirs.length === 1 && rootWorkspaces.length === 0 && !rootDirs[0].selfEntry) {
    const only = rootDirs[0];
    unwrappedRootPath = only.fullPath;
    rootDirs = only.childDirs;
    rootWorkspaces = only.workspaces;
  }

  return {
    pinnedAndCustomGroups,
    rootDirs,
    rootWorkspaces,
    unwrappedRootPath,
  };
}

/**
 * Partition all remote entries by (remoteKind, target/host), ordered by most recently used target.
 */
export function buildHostSections(
  allEntries: RemoteEntry[],
  metadata: UserMetadata,
  options: GroupingOptions,
): HostSection[] {
  const bySection = new Map<
    string,
    { host: string; remoteKind: RemoteEntry['remoteKind']; remoteKindLabel: string; entries: RemoteEntry[] }
  >();

  for (const entry of allEntries) {
    const key = `${entry.remoteKind}::${entry.host}`;
    const existing = bySection.get(key);
    if (existing) {
      existing.entries.push(entry);
    } else {
      bySection.set(key, {
        host: entry.host,
        remoteKind: entry.remoteKind,
        remoteKindLabel: entry.remoteKindLabel,
        entries: [entry],
      });
    }
  }

  const sections: HostSection[] = [];
  for (const [sectionKey, bucket] of bySection.entries()) {
    if (options.groupMode === 'tree') {
      const tree = buildTreeLayoutForEntries(bucket.entries, metadata, options, sectionKey);
      const idSet = new Set<string>();
      for (const g of tree.pinnedAndCustomGroups) {
        for (const i of g.items) {
          idSet.add(i.id);
        }
      }
      for (const w of tree.rootWorkspaces) {
        idSet.add(w.id);
      }
      for (const d of tree.rootDirs) {
        for (const i of collectTreeNodeEntries(d)) {
          idSet.add(i.id);
        }
      }
      const filteredCount = idSet.size;
      if (filteredCount > 0 || !options.filterQuery.trim()) {
        sections.push({
          sectionKey,
          host: bucket.host,
          remoteKind: bucket.remoteKind,
          remoteKindLabel: bucket.remoteKindLabel,
          totalCount: filteredCount,
          groups: tree.pinnedAndCustomGroups,
          tree,
        });
      }
      continue;
    }

    const groups = buildGroupsForEntries(bucket.entries, metadata, options, sectionKey);
    const filteredCount = new Set(groups.flatMap((g) => g.items.map((i) => i.id))).size;
    if (filteredCount > 0 || !options.filterQuery.trim()) {
      sections.push({
        sectionKey,
        host: bucket.host,
        remoteKind: bucket.remoteKind,
        remoteKindLabel: bucket.remoteKindLabel,
        totalCount: filteredCount,
        groups,
      });
    }
  }

  return sections;
}
