import * as assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSshCheckArgs,
  expandTilde,
  isFileNotFoundError,
  partitionInvalidByPinned,
  reconcilePendingRemovals,
  shouldWatchStateDbFile,
} from '../cleanerUtils';
import {
  buildGroupsForEntries,
  buildHostSections,
  buildTreeLayoutForEntries,
  collectTreeNodeEntries,
  derivePathGroupLabel,
  findDominantCommonRoot,
  isRootRemotePath,
} from '../grouper';
import {
  extractDatePrefix,
  mergeRemoteSources,
  parseDatePrefixToTimestamp,
  parseRecentlyOpenedJson,
  parseRemoteAuthority,
  parseRemoteSshStateJson,
  parseRemoteUri,
} from '../parser';
import { GroupingOptions, UserMetadata } from '../types';

const EMPTY_META: UserMetadata = {
  pinned: [],
  aliases: {},
  customGroups: {},
  customGroupOrder: [],
};

const DEFAULT_OPTS: GroupingOptions = {
  groupMode: 'path',
  sortMode: 'recent',
  showPinnedInGroups: false,
  customRules: [],
  filterQuery: '',
};

test('parseRemoteAuthority decodes SSH, WSL, Dev Containers, Tunnels, and Codespaces', () => {
  assert.deepEqual(parseRemoteAuthority('ssh-remote+9.134.11.40'), {
    remoteKind: 'ssh',
    remoteKindLabel: 'SSH',
    host: '9.134.11.40',
  });
  assert.deepEqual(parseRemoteAuthority('ssh-remote%2B9.134.11.40'), {
    remoteKind: 'ssh',
    remoteKindLabel: 'SSH',
    host: '9.134.11.40',
  });

  const sshHex = Buffer.from(JSON.stringify({ hostName: '9.134.11.40' }), 'utf8').toString('hex');
  assert.deepEqual(parseRemoteAuthority(`ssh-remote+${sshHex}`), {
    remoteKind: 'ssh',
    remoteKindLabel: 'SSH',
    host: '9.134.11.40',
  });

  assert.deepEqual(parseRemoteAuthority('wsl+Ubuntu-22.04'), {
    remoteKind: 'wsl',
    remoteKindLabel: 'WSL',
    host: 'Ubuntu-22.04',
  });

  const containerHex = Buffer.from(JSON.stringify({ containerName: '/my-devbox' }), 'utf8').toString('hex');
  assert.deepEqual(parseRemoteAuthority(`dev-container+${containerHex}`), {
    remoteKind: 'container',
    remoteKindLabel: 'Container',
    host: 'my-devbox',
  });

  assert.deepEqual(parseRemoteAuthority('tunnel+office-workstation'), {
    remoteKind: 'tunnel',
    remoteKindLabel: 'Tunnel',
    host: 'office-workstation',
  });

  assert.deepEqual(parseRemoteAuthority('codespaces+verbose-space-123'), {
    remoteKind: 'codespaces',
    remoteKindLabel: 'Codespaces',
    host: 'verbose-space-123',
  });
});

test('parseRemoteUri parses multi-remote folder and workspace URIs cleanly', () => {
  const parsed = parseRemoteUri(
    'vscode-remote://ssh-remote+9.134.11.40/data/home/gerongwu/WorkGit/worktree/qzone-backend/20261218-msp-gbk-charset-opt',
  );
  assert.ok(parsed);
  assert.equal(parsed.remoteKind, 'ssh');
  assert.equal(parsed.host, '9.134.11.40');
  assert.equal(parsed.parentPath, '/data/home/gerongwu/WorkGit/worktree/qzone-backend');
  assert.equal(parsed.folderName, '20261218-msp-gbk-charset-opt');

  const wsl = parseRemoteUri('vscode-remote://wsl+Ubuntu/home/dev/api-server');
  assert.ok(wsl);
  assert.equal(wsl.remoteKind, 'wsl');
  assert.equal(wsl.host, 'Ubuntu');
  assert.equal(wsl.folderName, 'api-server');
});

test('parseRecentlyOpenedJson includes all remote types and skips local file:// URIs', () => {
  const payload = JSON.stringify({
    entries: [
      { folderUri: 'file:///Users/gerongwu/local-proj' },
      { folderUri: 'vscode-remote://ssh-remote+9.134.11.40/data/home/gerongwu/WorkGit/app' },
      { folderUri: 'vscode-remote://ssh-remote+9.134.11.40/data/home/gerongwu/WorkGit/app' },
      { folderUri: 'vscode-remote://wsl+Ubuntu-22.04/home/dev/web' },
      {
        workspace: {
          configPath: 'vscode-remote://tunnel+my-mac/Users/dev/demo.code-workspace',
        },
      },
    ],
  });

  const entries = parseRecentlyOpenedJson(payload);
  assert.equal(entries.length, 3);
  assert.equal(entries[0].remoteKind, 'ssh');
  assert.equal(entries[1].remoteKind, 'wsl');
  assert.equal(entries[2].remoteKind, 'tunnel');
  assert.equal(entries[2].isWorkspaceFile, true);
});

test('findDominantCommonRoot handles heavy skew in one worktree directory and stray outliers', () => {
  const parents = [
    ...Array(25).fill('/data/home/gerongwu/WorkGit/qzone-backend.worktrees'),
    ...Array(8).fill('/data/home/gerongwu/WorkGit/worktree/qzone-backend'),
    ...Array(4).fill('/data/home/gerongwu/WorkGit/cursor-workspace'),
    '/data/home/gerongwu/WorkGit/qzone-rcmd.worktrees',
    '/data/home/gerongwu/WorkGit',
    '/tmp/debug-scripts',
  ];

  const root = findDominantCommonRoot(parents);
  assert.equal(root, '/data/home/gerongwu/WorkGit');

  assert.equal(
    derivePathGroupLabel('/data/home/gerongwu/WorkGit/worktree/qzone-backend', root),
    'worktree / qzone-backend',
  );
  assert.equal(
    derivePathGroupLabel('/data/home/gerongwu/WorkGit/qzone-backend.worktrees', root),
    'qzone-backend.worktrees',
  );
  assert.equal(
    derivePathGroupLabel('/data/home/gerongwu/WorkGit/cursor-workspace', root),
    'cursor-workspace',
  );
  assert.equal(
    derivePathGroupLabel('/data/home/gerongwu/WorkGit', root),
    'WorkGit (Root)',
  );
  assert.equal(derivePathGroupLabel('/tmp/debug-scripts', root), '/tmp/debug-scripts');
});

test('buildGroupsForEntries organizes entries with pinning, custom groups, and filtering', () => {
  const raw = JSON.stringify({
    entries: [
      {
        folderUri:
          'vscode-remote://ssh-remote+9.134.11.40/data/home/gerongwu/WorkGit/worktree/qzone-backend/20261218-msp-gbk-charset-opt',
      },
      {
        folderUri:
          'vscode-remote://ssh-remote+9.134.11.40/data/home/gerongwu/WorkGit/worktree/qzone-backend/20261215-media-upload-hedged-retry-flex',
      },
      {
        folderUri:
          'vscode-remote://ssh-remote+9.134.11.40/data/home/gerongwu/WorkGit/qzone-backend.worktrees/feat-gerongwu-media_upload_logic-upload_limit',
      },
      {
        folderUri:
          'vscode-remote://ssh-remote+9.134.11.40/data/home/gerongwu/WorkGit/cursor-workspace/mr-reviewer',
      },
      {
        folderUri:
          'vscode-remote://ssh-remote+9.134.11.40/data/home/gerongwu/WorkGit/trpc-filter',
      },
    ],
  });

  const entries = parseRecentlyOpenedJson(raw);
  const meta: UserMetadata = {
    pinned: [entries[4].id],
    aliases: { [entries[1].id]: '媒体上传对冲重试' },
    customGroups: { [entries[3].id]: 'Tools' },
    customGroupOrder: ['Tools'],
  };

  const groups = buildGroupsForEntries(entries, meta, DEFAULT_OPTS, 'ssh::9.134.11.40');
  assert.deepEqual(
    groups.map((g) => g.label),
    ['Pinned', 'Tools', 'worktree / qzone-backend', 'qzone-backend.worktrees'],
  );

  // Filter matching alias + date + remoteKind
  const filtered = buildGroupsForEntries(
    entries,
    meta,
    { ...DEFAULT_OPTS, filterQuery: 'ssh 对冲 20261215' },
    'ssh::9.134.11.40',
  );
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].items[0].folderName, '20261215-media-upload-hedged-retry-flex');

  // Prefix mode
  const byPrefix = buildGroupsForEntries(
    entries,
    EMPTY_META,
    { ...DEFAULT_OPTS, groupMode: 'prefix' },
    'ssh::9.134.11.40',
  );
  assert.deepEqual(
    byPrefix.map((g) => g.label),
    ['2026-12', 'feat-*', 'Other Projects'],
  );
});

test('mergeRemoteSources keeps Cursor SSH TARGETS authoritative while including WSL/Container/Tunnel remotes', () => {
  const sshStateJson = JSON.stringify({
    remoteLocationHistory_v0: {
      '9.134.11.40': ['/data/home/gerongwu/WorkGit/trpc-filter'],
    },
  });

  const recentJson = JSON.stringify({
    entries: [
      { folderUri: 'vscode-remote://ssh-remote+9.134.11.40/data/home/gerongwu/WorkGit/trpc-filter' },
      { folderUri: 'vscode-remote://ssh-remote+9.134.11.40/data/home/gerongwu/WorkGit/deleted-from-ssh-targets' },
      { folderUri: 'vscode-remote://wsl+Ubuntu-22.04/home/dev/service-a' },
      { folderUri: 'vscode-remote://tunnel+work-box/home/dev/service-b' },
    ],
  });

  const sshEntries = parseRemoteSshStateJson(sshStateJson);
  const recentEntries = parseRecentlyOpenedJson(recentJson);

  // Default: excludes deleted-from-ssh-targets, keeps WSL + Tunnel
  const merged = mergeRemoteSources(sshEntries, recentEntries, false);
  assert.equal(merged.length, 3);
  assert.deepEqual(
    merged.map((e) => `${e.remoteKind}:${e.folderName}`),
    ['ssh:trpc-filter', 'wsl:service-a', 'tunnel:service-b'],
  );

  // With includeRecentOnlySsh=true: includes recent-only SSH entry too
  const mergedAll = mergeRemoteSources(sshEntries, recentEntries, true);
  assert.equal(mergedAll.length, 4);
});

test('buildHostSections separates multiple remote kinds and targets cleanly', () => {
  const raw = JSON.stringify({
    entries: [
      { folderUri: 'vscode-remote://ssh-remote+9.134.11.40/data/home/gerongwu/WorkGit/trpc-filter' },
      { folderUri: 'vscode-remote://wsl+Ubuntu-22.04/home/dev/service-a' },
      { folderUri: 'vscode-remote://tunnel+office-pc/home/dev/service-b' },
    ],
  });
  const entries = parseRecentlyOpenedJson(raw);
  const sections = buildHostSections(entries, EMPTY_META, DEFAULT_OPTS);
  assert.equal(sections.length, 3);
  assert.deepEqual(
    sections.map((s) => `${s.remoteKindLabel}:${s.host}`),
    ['SSH:9.134.11.40', 'WSL:Ubuntu-22.04', 'Tunnel:office-pc'],
  );
});

test('extractDatePrefix and parseDatePrefixToTimestamp handle valid and invalid dates', () => {
  assert.equal(extractDatePrefix('20261218-msp-gbk-charset-opt'), '20261218');
  assert.equal(extractDatePrefix('2026-12-15_foo'), '20261215');
  assert.equal(extractDatePrefix('20261399-invalid'), null);
  assert.equal(extractDatePrefix('feat-gerongwu-storage_1027'), null);
  assert.equal(parseDatePrefixToTimestamp('20261218-msp'), Date.UTC(2026, 11, 18));
});

test('cleanerUtils handles tilde expansion, SSH args, FileNotFound detection, and pinned protection', () => {
  assert.equal(expandTilde('~/.ssh/custom_config', '/Users/demo'), '/Users/demo/.ssh/custom_config');
  assert.equal(expandTilde('/etc/ssh/config', '/Users/demo'), '/etc/ssh/config');

  const args = buildSshCheckArgs('9.134.11.40', 6, '~/.ssh/my_config', '/Users/demo');
  assert.equal(args[0], '-F');
  assert.equal(args[1], '/Users/demo/.ssh/my_config');
  assert.ok(args.includes('ConnectTimeout=6'));
  assert.ok(args.includes('9.134.11.40'));

  assert.equal(isFileNotFoundError({ code: 'FileNotFound' }), true);
  assert.equal(isFileNotFoundError({ code: 'ENOENT' }), true);
  assert.equal(isFileNotFoundError(new Error('ENOENT: no such file or directory')), true);
  assert.equal(isFileNotFoundError({ code: 'NoPermissions', message: 'Permission denied' }), false);
  assert.equal(isFileNotFoundError(new Error('Connection timed out')), false);

  const entries = parseRecentlyOpenedJson(
    JSON.stringify({
      entries: [
        { folderUri: 'vscode-remote://ssh-remote+9.134.11.40/data/a' },
        { folderUri: 'vscode-remote://ssh-remote+9.134.11.40/data/b' },
      ],
    }),
  );
  const { unpinned, pinned } = partitionInvalidByPinned(entries, [entries[0].id]);
  assert.equal(pinned.length, 1);
  assert.equal(pinned[0].folderName, 'a');
  assert.equal(unpinned.length, 1);
  assert.equal(unpinned[0].folderName, 'b');
});

test('buildTreeLayoutForEntries builds a nested compact directory tree and handles parent+child workspaces', () => {
  const raw = JSON.stringify({
    entries: [
      { folderUri: 'vscode-remote://ssh-remote+9.134.11.40/data/home/gerongwu/WorkGit/worktree/qzone-backend/20261218-a' },
      { folderUri: 'vscode-remote://ssh-remote+9.134.11.40/data/home/gerongwu/WorkGit/worktree/qzone-backend/20261217-b' },
      { folderUri: 'vscode-remote://ssh-remote+9.134.11.40/data/home/gerongwu/WorkGit/worktree/qzone-rcmd/20261216-c' },
      { folderUri: 'vscode-remote://ssh-remote+9.134.11.40/data/home/gerongwu/WorkGit/trpc-filter' },
      { folderUri: 'vscode-remote://ssh-remote+9.134.11.40/data/home/gerongwu/workspace/base/svc1' },
      { folderUri: 'vscode-remote://ssh-remote+9.134.11.40/data/home/gerongwu/workspace/mobile/svc2' },
      { folderUri: 'vscode-remote://ssh-remote+9.134.11.40/data/home/gerongwu/Study' },
      { folderUri: 'vscode-remote://ssh-remote+9.134.11.40/data/home/gerongwu/Study/fsharp/demo' },
    ],
  });

  const entries = parseRecentlyOpenedJson(raw);
  const layout = buildTreeLayoutForEntries(
    entries,
    EMPTY_META,
    { ...DEFAULT_OPTS, groupMode: 'tree' },
    'ssh::9.134.11.40',
  );

  // Common root /data/home/gerongwu should be unwrapped automatically!
  assert.equal(layout.unwrappedRootPath, '/data/home/gerongwu');
  assert.deepEqual(
    layout.rootDirs.map((d) => d.label),
    ['WorkGit', 'workspace', 'Study'],
  );

  // Under WorkGit: worktree (nested qzone-backend & qzone-rcmd) + leaf trpc-filter
  const workGit = layout.rootDirs[0];
  assert.equal(workGit.totalCount, 4);
  assert.equal(workGit.childDirs.length, 1);
  assert.equal(workGit.childDirs[0].label, 'worktree');
  assert.deepEqual(
    workGit.childDirs[0].childDirs.map((d) => `${d.label}:${d.totalCount}`),
    ['qzone-backend:2', 'qzone-rcmd:1'],
  );
  assert.equal(workGit.workspaces.length, 1);
  assert.equal(workGit.workspaces[0].folderName, 'trpc-filter');

  // Under workspace: base & mobile collapsed cleanly under one workspace parent
  const workspace = layout.rootDirs[1];
  assert.equal(workspace.totalCount, 2);
  assert.deepEqual(
    workspace.childDirs.map((d) => d.label),
    ['base', 'mobile'],
  );

  // Study is BOTH an opened workspace (selfEntry) AND has nested Study/fsharp/demo
  const study = layout.rootDirs[2];
  assert.equal(study.totalCount, 2);
  assert.equal(study.selfEntry?.folderName, 'Study');
  assert.equal(study.childDirs.length, 1);
  assert.equal(study.childDirs[0].label, 'fsharp');
  assert.equal(collectTreeNodeEntries(study).length, 2);
});

test('buildTreeLayoutForEntries keeps stray root-level paths separated cleanly without collapsing tree', () => {
  const raw = JSON.stringify({
    entries: [
      { folderUri: 'vscode-remote://ssh-remote+9.134.11.40/data/home/gerongwu/WorkGit/app1' },
      { folderUri: 'vscode-remote://ssh-remote+9.134.11.40/data/home/gerongwu/workspace/app2' },
      { folderUri: 'vscode-remote://ssh-remote+9.134.11.40/etc' },
    ],
  });
  const entries = parseRecentlyOpenedJson(raw);
  const layout = buildTreeLayoutForEntries(
    entries,
    EMPTY_META,
    { ...DEFAULT_OPTS, groupMode: 'tree' },
    'ssh::9.134.11.40',
  );

  assert.equal(layout.unwrappedRootPath, undefined);
  assert.equal(layout.rootDirs.length, 1);
  assert.equal(layout.rootDirs[0].label, '/data/home/gerongwu');
  assert.deepEqual(
    layout.rootDirs[0].childDirs.map((d) => d.label),
    ['WorkGit', 'workspace'],
  );
  assert.equal(layout.rootWorkspaces.length, 1);
  assert.equal(layout.rootWorkspaces[0].remotePath, '/etc');
});

test('reconcilePendingRemovals filters stale DB entries until flushed or expired', () => {
  const entries = parseRecentlyOpenedJson(
    JSON.stringify({
      entries: [
        { folderUri: 'vscode-remote://ssh-remote+9.134.11.40/data/a' },
        { folderUri: 'vscode-remote://ssh-remote+9.134.11.40/data/b' },
        { folderUri: 'vscode-remote://ssh-remote+9.134.11.40/data/c' },
      ],
    }),
  );
  const [a, b, c] = entries;

  // Before flush: a is still in DB and within grace window -> stays hidden
  const pending = new Map<string, number>([
    [a.id, 2000],
    [b.id, 500],
  ]);
  const r1 = reconcilePendingRemovals([a, b, c], pending, 1000);
  assert.deepEqual(
    r1.entries.map((e) => e.folderName),
    ['b', 'c'],
  );
  assert.deepEqual(Array.from(r1.remainingPending.keys()), [a.id]);

  // After DB flushes a away: pending entry is cleared automatically
  const r2 = reconcilePendingRemovals([b, c], r1.remainingPending, 1200);
  assert.deepEqual(
    r2.entries.map((e) => e.folderName),
    ['b', 'c'],
  );
  assert.equal(r2.remainingPending.size, 0);

  // If a is still in DB after grace window expires: item reappears honestly
  const r3 = reconcilePendingRemovals([a, b, c], r1.remainingPending, 2500);
  assert.deepEqual(
    r3.entries.map((e) => e.folderName),
    ['a', 'b', 'c'],
  );
  assert.equal(r3.remainingPending.size, 0);
});

test('shouldWatchStateDbFile matches SQLite db sidecars and null filenames', () => {
  assert.equal(shouldWatchStateDbFile('state.vscdb', 'state.vscdb'), true);
  assert.equal(shouldWatchStateDbFile('state.vscdb', 'state.vscdb-wal'), true);
  assert.equal(shouldWatchStateDbFile('state.vscdb', 'state.vscdb-journal'), true);
  assert.equal(shouldWatchStateDbFile('state.vscdb', 'state.vscdb-shm'), true);
  assert.equal(shouldWatchStateDbFile('state.vscdb', null), true);
  assert.equal(shouldWatchStateDbFile('state.vscdb', undefined), true);
  assert.equal(shouldWatchStateDbFile('state.vscdb', 'other.db'), false);
  assert.equal(shouldWatchStateDbFile('state.vscdb', 'state.vscdb.backup'), false);
});

test('root directory entries are hidden while preserving host sections and unwrapping single root dir', () => {
  assert.equal(isRootRemotePath('/'), true);
  assert.equal(isRootRemotePath('///'), true);
  assert.equal(isRootRemotePath('/data'), false);

  const raw = JSON.stringify({
    entries: [
      { folderUri: 'vscode-remote://ssh-remote+host-a/data/home/user/WorkGit/app1' },
      { folderUri: 'vscode-remote://ssh-remote+host-a/data/home/user/workspace/app2' },
      { folderUri: 'vscode-remote://ssh-remote+host-a/' },
      { folderUri: 'vscode-remote://ssh-remote+host-b/' },
    ],
  });
  const entries = parseRecentlyOpenedJson(raw);
  const meta: UserMetadata = {
    pinned: [entries[2].id],
    aliases: {},
    customGroups: {},
    customGroupOrder: [],
  };

  // Tree mode hides `/`, unwraps /data/home/user, and keeps host-b with count 0
  const sections = buildHostSections(entries, meta, { ...DEFAULT_OPTS, groupMode: 'tree' });
  assert.equal(sections.length, 2);

  const hostA = sections[0];
  assert.equal(hostA.host, 'host-a');
  assert.equal(hostA.totalCount, 2);
  assert.equal(hostA.tree?.unwrappedRootPath, '/data/home/user');
  assert.deepEqual(hostA.tree?.rootWorkspaces, []);
  assert.deepEqual(
    hostA.tree?.rootDirs.map((d) => d.label),
    ['WorkGit', 'workspace'],
  );

  const hostB = sections[1];
  assert.equal(hostB.host, 'host-b');
  assert.equal(hostB.totalCount, 0);
  assert.deepEqual(hostB.tree?.rootDirs, []);
  assert.deepEqual(hostB.tree?.rootWorkspaces, []);

  // Non-tree group mode also excludes `/` (even if pinned)
  const groups = buildGroupsForEntries(entries.slice(0, 3), meta, DEFAULT_OPTS, 'ssh::host-a');
  assert.deepEqual(
    groups.flatMap((g) => g.items.map((i) => i.remotePath)),
    ['/data/home/user/WorkGit/app1', '/data/home/user/workspace/app2'],
  );
});
