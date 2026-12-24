import * as cp from 'child_process';
import * as vscode from 'vscode';
import {
  buildSshCheckArgs,
  isFileNotFoundError,
  partitionInvalidByPinned,
} from './cleanerUtils';
import { parseDatePrefixToTimestamp, parseRemoteAuthority } from './parser';
import { RemoteStorage } from './storage';
import { RemoteEntry, RemoteKind, UserMetadata } from './types';

export interface RemoveResult {
  removed: number;
  failed: number;
  removedIds: string[];
}

export interface InvalidScanResult {
  missing: RemoteEntry[];
  checkedCount: number;
  skippedTargets: string[];
  errors: string[];
}

/**
 * Remove entries from BOTH Cursor's native `anysphere.remote-ssh` SSH TARGETS list
 * (`opensshremotes.explorer.deleteFolderHistoryItem`) AND VS Code / Cursor's
 * recently opened list (`vscode.removeFromRecentlyOpened`).
 */
export async function removeEntriesFromNativeHistory(
  entries: RemoteEntry[],
  storage: RemoteStorage,
): Promise<RemoveResult> {
  let removed = 0;
  let failed = 0;
  const succeededIds: string[] = [];

  for (const entry of entries) {
    let anySucceeded = false;

    // 1. Remove from Cursor's native SSH TARGETS (`anysphere.remote-ssh` remoteLocationHistory_v0)
    if (entry.inSshTargets) {
      try {
        await vscode.commands.executeCommand('opensshremotes.explorer.deleteFolderHistoryItem', {
          hostname: entry.host,
          path: entry.remotePath,
        });
        anySucceeded = true;
      } catch {
        // Command unavailable (e.g. standard VS Code without anysphere.remote-ssh)
      }
    }

    // 2. Also remove from VS Code / Cursor's File -> Open Recent history if present
    const recentUri = entry.historyUri ?? (!entry.inSshTargets ? entry.rawUri : undefined);
    if (recentUri) {
      try {
        await vscode.commands.executeCommand(
          'vscode.removeFromRecentlyOpened',
          vscode.Uri.parse(recentUri),
        );
        anySucceeded = true;
      } catch {
        try {
          await vscode.commands.executeCommand('vscode.removeFromRecentlyOpened', recentUri);
          anySucceeded = true;
        } catch {
          // Ignore if not present in recent list
        }
      }
    }

    if (anySucceeded) {
      removed += 1;
      succeededIds.push(entry.id);
    } else {
      failed += 1;
    }
  }

  if (succeededIds.length > 0) {
    await storage.removeMetadataForIds(succeededIds);
  }

  return { removed, failed, removedIds: succeededIds };
}

/**
 * Return the active remote authority if the current editor window is connected to a remote.
 */
function getActiveRemoteConnection(): {
  authority: string;
  remoteKind: RemoteKind;
  host: string;
} | null {
  const candidates: vscode.Uri[] = [];
  for (const f of vscode.workspace.workspaceFolders ?? []) {
    candidates.push(f.uri);
  }
  if (vscode.workspace.workspaceFile) {
    candidates.push(vscode.workspace.workspaceFile);
  }

  for (const uri of candidates) {
    if (uri.scheme === 'vscode-remote' && uri.authority) {
      const parsed = parseRemoteAuthority(uri.authority);
      if (parsed) {
        return {
          authority: uri.authority,
          remoteKind: parsed.remoteKind,
          host: parsed.host,
        };
      }
    }
  }

  return null;
}

/**
 * Fast concurrent stat check over the currently connected editor remote channel.
 * Works for SSH, WSL, Dev Containers, Tunnels, and Codespaces with zero extra login prompts!
 */
async function findMissingPathsViaActiveFs(
  authority: string,
  entries: RemoteEntry[],
  concurrency = 10,
): Promise<{ missing: RemoteEntry[]; checked: number; error?: string }> {
  const missing: RemoteEntry[] = [];
  let checked = 0;
  let unexpectedErrors = 0;
  let cursor = 0;

  async function worker(): Promise<void> {
    while (cursor < entries.length) {
      const entry = entries[cursor++];
      const uri = vscode.Uri.from({
        scheme: 'vscode-remote',
        authority,
        path: entry.remotePath,
      });
      try {
        await vscode.workspace.fs.stat(uri);
        checked += 1;
      } catch (err) {
        if (isFileNotFoundError(err)) {
          missing.push(entry);
          checked += 1;
        } else {
          unexpectedErrors += 1;
        }
      }
    }
  }

  const workerCount = Math.min(concurrency, entries.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  return {
    missing,
    checked,
    error:
      unexpectedErrors > 0
        ? `${unexpectedErrors} path(s) could not be verified due to permission or connection errors`
        : undefined,
  };
}

/**
 * Check which remote paths no longer exist on an SSH host in a single batch SSH call.
 * Respects `remote.SSH.path` and `remote.SSH.configFile`.
 * Paths are piped through stdin to avoid any shell escaping or injection issues.
 */
export function findMissingPathsOnHost(
  host: string,
  entries: RemoteEntry[],
  timeoutSeconds: number,
  sshBinary = 'ssh',
  sshConfigFile = '',
): Promise<{ missing: RemoteEntry[]; error?: string }> {
  return new Promise((resolve) => {
    const args = buildSshCheckArgs(host, timeoutSeconds, sshConfigFile);
    const child = cp.spawn(sshBinary || 'ssh', args, { stdio: ['pipe', 'pipe', 'pipe'] });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGTERM');
        resolve({ missing: [], error: `SSH check timed out for ${host}` });
      }
    }, (timeoutSeconds + 5) * 1000);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ missing: [], error: err.message });
      }
    });

    child.on('close', (code) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);

      if (code !== 0) {
        const msg = stderr.trim() || `ssh exited with code ${code}`;
        resolve({ missing: [], error: `Could not verify ${host}: ${msg}` });
        return;
      }

      const missingPaths = new Set(
        stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean),
      );

      const missing = entries.filter((e) => missingPaths.has(e.remotePath));
      resolve({ missing });
    });

    const input = entries.map((e) => e.remotePath).join('\n') + '\n';
    child.stdin.write(input);
    child.stdin.end();
  });
}

/**
 * On Windows, check missing paths inside a WSL distro in a single batch `wsl.exe` call.
 */
function findMissingPathsOnWsl(
  distro: string,
  entries: RemoteEntry[],
  timeoutSeconds: number,
): Promise<{ missing: RemoteEntry[]; error?: string }> {
  return new Promise((resolve) => {
    const remoteScript =
      'while IFS= read -r p; do [ -n "$p" ] && [ ! -e "$p" ] && printf "%s\\n" "$p"; done';
    const child = cp.spawn('wsl.exe', ['-d', distro, '--', 'sh', '-c', remoteScript], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGTERM');
        resolve({ missing: [], error: `WSL check timed out for ${distro}` });
      }
    }, (timeoutSeconds + 5) * 1000);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ missing: [], error: err.message });
      }
    });
    child.on('close', (code) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        resolve({ missing: [], error: stderr.trim() || `wsl.exe exited with code ${code}` });
        return;
      }
      const missingPaths = new Set(
        stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean),
      );
      resolve({ missing: entries.filter((e) => missingPaths.has(e.remotePath)) });
    });

    child.stdin.write(entries.map((e) => e.remotePath).join('\n') + '\n');
    child.stdin.end();
  });
}

/**
 * Scan remote entries to detect folders/workspaces that no longer exist on disk.
 * Automatically prefers the active editor remote channel (works for SSH, WSL, Containers,
 * Tunnels, Codespaces with zero SSH auth friction), then falls back to batch SSH / WSL checks.
 */
export async function scanInvalidRemoteEntries(
  entries: RemoteEntry[],
  progress?: vscode.Progress<{ message?: string }>,
): Promise<InvalidScanResult> {
  const timeoutSeconds = vscode.workspace
    .getConfiguration('remoteOrganizer')
    .get<number>('sshConnectTimeoutSeconds', 8);
  const sshCfg = vscode.workspace.getConfiguration('remote.SSH');
  const sshBinary = sshCfg.get<string>('path', 'ssh') || 'ssh';
  const sshConfigFile = sshCfg.get<string>('configFile', '') || '';

  const activeConn = getActiveRemoteConnection();
  const byTarget = new Map<
    string,
    { remoteKind: RemoteKind; remoteKindLabel: string; host: string; items: RemoteEntry[] }
  >();

  for (const entry of entries) {
    const key = `${entry.remoteKind}::${entry.host}`;
    const existing = byTarget.get(key);
    if (existing) {
      existing.items.push(entry);
    } else {
      byTarget.set(key, {
        remoteKind: entry.remoteKind,
        remoteKindLabel: entry.remoteKindLabel,
        host: entry.host,
        items: [entry],
      });
    }
  }

  const missing: RemoteEntry[] = [];
  const skippedTargets: string[] = [];
  const errors: string[] = [];
  let checkedCount = 0;

  for (const target of byTarget.values()) {
    const label = `${target.remoteKindLabel}: ${target.host}`;

    // 1. Fast path: current window is already connected to this exact remote target
    if (
      activeConn &&
      activeConn.remoteKind === target.remoteKind &&
      activeConn.host === target.host
    ) {
      progress?.report({
        message: `Checking ${target.items.length} paths on ${label} (live connection)...`,
      });
      const res = await findMissingPathsViaActiveFs(activeConn.authority, target.items);
      missing.push(...res.missing);
      checkedCount += res.checked;
      if (res.error) {
        errors.push(`${label}: ${res.error}`);
      }
      continue;
    }

    // 2. Disconnected SSH target -> single batch SSH check
    if (target.remoteKind === 'ssh') {
      progress?.report({
        message: `Checking ${target.items.length} paths on ${label} via SSH...`,
      });
      const res = await findMissingPathsOnHost(
        target.host,
        target.items,
        timeoutSeconds,
        sshBinary,
        sshConfigFile,
      );
      if (res.error) {
        errors.push(res.error);
      } else {
        missing.push(...res.missing);
        checkedCount += target.items.length;
      }
      continue;
    }

    // 3. Disconnected WSL target on Windows -> single batch wsl.exe check
    if (target.remoteKind === 'wsl' && process.platform === 'win32') {
      progress?.report({
        message: `Checking ${target.items.length} paths on ${label} via WSL...`,
      });
      const res = await findMissingPathsOnWsl(target.host, target.items, timeoutSeconds);
      if (res.error) {
        errors.push(res.error);
      } else {
        missing.push(...res.missing);
        checkedCount += target.items.length;
      }
      continue;
    }

    // 4. Other disconnected remote targets (stopped container / offline tunnel / codespace)
    skippedTargets.push(label);
  }

  return { missing, checkedCount, skippedTargets, errors };
}

/**
 * One-click flow to detect and clean invalid (non-existent) remote folders.
 * Returns both whether history changed and the detected invalid entry IDs (for UI badges).
 */
export async function runOneClickCleanInvalid(
  entries: RemoteEntry[],
  metadata: UserMetadata,
  storage: RemoteStorage,
  scopeLabel?: string,
): Promise<{ changed: boolean; remainingInvalidIds: Set<string>; removedIds: string[] }> {
  if (entries.length === 0) {
    vscode.window.showInformationMessage('No remote workspaces found in history.');
    return { changed: false, remainingInvalidIds: new Set(), removedIds: [] };
  }

  const scan = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: scopeLabel
        ? `Scanning invalid folders on ${scopeLabel}...`
        : 'Scanning invalid remote folders...',
      cancellable: false,
    },
    (progress) => scanInvalidRemoteEntries(entries, progress),
  );

  if (scan.errors.length > 0 && scan.missing.length === 0) {
    vscode.window.showWarningMessage(
      `Could not verify some remote targets: ${scan.errors.join('; ')}. Tip: connect to the host in Cursor or ensure passwordless SSH is available.`,
    );
    return { changed: false, remainingInvalidIds: new Set(), removedIds: [] };
  }

  if (scan.missing.length === 0) {
    const skippedNote =
      scan.skippedTargets.length > 0
        ? ` (Skipped disconnected target(s): ${scan.skippedTargets.join(', ')}.)`
        : '';
    vscode.window.showInformationMessage(
      `All ${scan.checkedCount} checked remote folder(s) still exist.${skippedNote}`,
    );
    return { changed: false, remainingInvalidIds: new Set(), removedIds: [] };
  }

  const { unpinned, pinned } = partitionInvalidByPinned(scan.missing, metadata.pinned);
  const allInvalidIds = new Set(scan.missing.map((e) => e.id));

  const confirmBeforeClean = vscode.workspace
    .getConfiguration('remoteOrganizer')
    .get<boolean>('confirmBeforeCleanInvalid', true);

  // Zero-prompt instant 1-click mode (protects pinned folders)
  if (!confirmBeforeClean && unpinned.length > 0) {
    const result = await removeEntriesFromNativeHistory(unpinned, storage);
    for (const id of result.removedIds) {
      allInvalidIds.delete(id);
    }
    const pinnedNote =
      pinned.length > 0 ? ` (${pinned.length} pinned invalid folder(s) kept)` : '';
    vscode.window.showInformationMessage(
      `Cleaned ${result.removed} invalid remote folder(s) from native history.${pinnedNote}`,
    );
    return {
      changed: result.removed > 0,
      remainingInvalidIds: allInvalidIds,
      removedIds: result.removedIds,
    };
  }

  // If ONLY pinned folders are invalid, open the review picker directly
  if (unpinned.length === 0 && pinned.length > 0) {
    const pick = await vscode.window.showWarningMessage(
      `Found ${pinned.length} invalid remote folder(s), all of which are pinned.`,
      'Review List...',
    );
    if (pick === 'Review List...') {
      const removedIds = await confirmAndRemovePicker(
        `Invalid Pinned Folders (${pinned.length})`,
        'These pinned folders no longer exist on disk. Check any you want to remove.',
        pinned,
        new Set<string>(),
        metadata,
        storage,
      );
      for (const id of removedIds) {
        allInvalidIds.delete(id);
      }
      return {
        changed: removedIds.length > 0,
        remainingInvalidIds: allInvalidIds,
        removedIds,
      };
    }
    return { changed: false, remainingInvalidIds: allInvalidIds, removedIds: [] };
  }

  // 1-click confirmation banner: "Clean All (N)" or "Review List..."
  const pinnedHint =
    pinned.length > 0 ? ` (${pinned.length} pinned protected)` : '';
  const warnHint =
    scan.errors.length > 0 ? ` · ${scan.errors.length} target(s) unreachable` : '';
  const cleanAllBtn = `Clean All (${unpinned.length})`;
  const reviewBtn = 'Review List...';

  const action = await vscode.window.showWarningMessage(
    `Found ${unpinned.length} invalid remote folder(s) that no longer exist on disk${pinnedHint}${warnHint}.`,
    cleanAllBtn,
    reviewBtn,
  );

  if (action === cleanAllBtn) {
    const result = await removeEntriesFromNativeHistory(unpinned, storage);
    for (const id of result.removedIds) {
      allInvalidIds.delete(id);
    }
    if (result.failed > 0) {
      vscode.window.showWarningMessage(
        `Cleaned ${result.removed} invalid folder(s) (${result.failed} failed).`,
      );
    } else {
      vscode.window.showInformationMessage(
        `Cleaned ${result.removed} invalid remote folder(s) from native history.`,
      );
    }
    return {
      changed: result.removed > 0,
      remainingInvalidIds: allInvalidIds,
      removedIds: result.removedIds,
    };
  }

  if (action === reviewBtn) {
    const removedIds = await confirmAndRemovePicker(
      `Invalid Remote Folders (${scan.missing.length})`,
      'Pre-selected folders no longer exist on disk (pinned items are unchecked by default).',
      scan.missing,
      new Set(unpinned.map((e) => e.id)),
      metadata,
      storage,
    );
    for (const id of removedIds) {
      allInvalidIds.delete(id);
    }
    return {
      changed: removedIds.length > 0,
      remainingInvalidIds: allInvalidIds,
      removedIds,
    };
  }

  return { changed: false, remainingInvalidIds: allInvalidIds, removedIds: [] };
}

interface CleanPickItem extends vscode.QuickPickItem {
  entry: RemoteEntry;
}

async function confirmAndRemovePicker(
  title: string,
  placeholder: string,
  candidates: RemoteEntry[],
  preselectSet: Set<string>,
  metadata: UserMetadata,
  storage: RemoteStorage,
): Promise<string[]> {
  if (candidates.length === 0) {
    vscode.window.showInformationMessage('No matching remote workspaces to clean.');
    return [];
  }

  const pinnedSet = new Set(metadata.pinned);
  const items: CleanPickItem[] = candidates.map((entry) => {
    const alias = metadata.aliases[entry.id];
    const isPinned = pinnedSet.has(entry.id);
    return {
      label: `${isPinned ? '$(pinned) ' : '$(folder) '}${alias ? `${alias} (${entry.folderName})` : entry.folderName}`,
      description: `${entry.remoteKindLabel} · ${entry.host}`,
      detail: entry.remotePath,
      picked: preselectSet.has(entry.id) && !isPinned,
      entry,
    };
  });

  const selected = await vscode.window.showQuickPick(items, {
    title,
    placeHolder: placeholder,
    canPickMany: true,
    matchOnDescription: true,
    matchOnDetail: true,
  });

  if (!selected || selected.length === 0) {
    return [];
  }

  const pinnedCount = selected.filter((s) => pinnedSet.has(s.entry.id)).length;
  const warningText =
    pinnedCount > 0
      ? `Remove ${selected.length} workspace(s) (including ${pinnedCount} pinned) from native remote history?`
      : `Remove ${selected.length} workspace(s) from native remote history?`;

  const confirmed = await vscode.window.showWarningMessage(
    warningText,
    { modal: true, detail: 'Remote files on the host/container will NOT be deleted — only editor history entries.' },
    'Remove from History',
  );

  if (confirmed !== 'Remove from History') {
    return [];
  }

  const result = await removeEntriesFromNativeHistory(
    selected.map((s) => s.entry),
    storage,
  );

  if (result.failed > 0) {
    vscode.window.showWarningMessage(
      `Removed ${result.removed} entries from native remote history (${result.failed} failed).`,
    );
  } else {
    vscode.window.showInformationMessage(
      `Removed ${result.removed} entries from native remote history.`,
    );
  }

  return result.removedIds;
}

export async function runManualBatchRemove(
  entries: RemoteEntry[],
  metadata: UserMetadata,
  storage: RemoteStorage,
): Promise<string[]> {
  return confirmAndRemovePicker(
    'Batch Remove from Native Remote History',
    'Select workspaces to remove (filter by name, path, date, remote type, or target)',
    entries,
    new Set<string>(),
    metadata,
    storage,
  );
}

export async function runSmartCleanupWizard(
  entries: RemoteEntry[],
  metadata: UserMetadata,
  storage: RemoteStorage,
): Promise<{ changed: boolean; remainingInvalidIds?: Set<string>; removedIds: string[] }> {
  if (entries.length === 0) {
    vscode.window.showInformationMessage('No remote workspaces found in history.');
    return { changed: false, removedIds: [] };
  }

  const choice = await vscode.window.showQuickPick(
    [
      {
        id: 'missing',
        label: '$(trash) Clean Invalid / Deleted Remote Folders',
        description: 'Detect folders that no longer exist (live remote connection or batch SSH/WSL)',
      },
      {
        id: 'dated',
        label: '$(calendar) Clean Old Dated Worktrees (YYYYMMDD-*)',
        description: 'Remove unpinned dated folders older than N days (all remote types)',
      },
      {
        id: 'keepRecent',
        label: '$(history) Keep Only Most Recent N (Protect Pinned)',
        description: 'Clean older unpinned entries beyond the top N (all remote types)',
      },
      {
        id: 'manual',
        label: '$(checklist) Manual Multi-Select Batch Remove...',
        description: 'Filter and pick any remote entries to remove from native history',
      },
    ],
    {
      title: 'Smart Cleanup Native Remote History',
      placeHolder: 'Choose a cleanup strategy (Pinned workspaces are protected by default)',
    },
  );

  if (!choice) {
    return { changed: false, removedIds: [] };
  }

  const pinnedSet = new Set(metadata.pinned);

  if (choice.id === 'manual') {
    const removedIds = await runManualBatchRemove(entries, metadata, storage);
    return { changed: removedIds.length > 0, removedIds };
  }

  if (choice.id === 'missing') {
    return runOneClickCleanInvalid(entries, metadata, storage);
  }

  if (choice.id === 'dated') {
    const daysPick = await vscode.window.showQuickPick(
      [
        { label: 'Older than 7 days', days: 7 },
        { label: 'Older than 14 days', days: 14 },
        { label: 'Older than 30 days', days: 30 },
        { label: 'Older than 60 days', days: 60 },
      ],
      {
        title: 'Clean Old Dated Worktrees',
        placeHolder: 'Select age threshold based on leading YYYYMMDD folder prefix',
      },
    );

    if (!daysPick) {
      return { changed: false, removedIds: [] };
    }

    const cutoff = Date.now() - daysPick.days * 24 * 60 * 60 * 1000;
    const oldDated = entries.filter((e) => {
      if (pinnedSet.has(e.id)) {
        return false;
      }
      const ts = parseDatePrefixToTimestamp(e.folderName);
      return ts !== null && ts < cutoff;
    });

    if (oldDated.length === 0) {
      vscode.window.showInformationMessage(
        `No unpinned YYYYMMDD-* folders older than ${daysPick.days} days found.`,
      );
      return { changed: false, removedIds: [] };
    }

    const removedIds = await confirmAndRemovePicker(
      `Dated Worktrees Older Than ${daysPick.days} Days (${oldDated.length})`,
      'Review and confirm entries to remove from native SSH history',
      oldDated,
      new Set(oldDated.map((e) => e.id)),
      metadata,
      storage,
    );
    return { changed: removedIds.length > 0, removedIds };
  }

  if (choice.id === 'keepRecent') {
    const keepPick = await vscode.window.showQuickPick(
      [
        { label: 'Keep most recent 10 (plus all Pinned)', keep: 10 },
        { label: 'Keep most recent 15 (plus all Pinned)', keep: 15 },
        { label: 'Keep most recent 20 (plus all Pinned)', keep: 20 },
        { label: 'Keep most recent 30 (plus all Pinned)', keep: 30 },
      ],
      {
        title: 'Keep Most Recent Remote Workspaces',
        placeHolder: 'How many recent unpinned workspaces should be kept?',
      },
    );

    if (!keepPick) {
      return { changed: false, removedIds: [] };
    }

    const unpinned = entries.filter((e) => !pinnedSet.has(e.id));
    const toRemove = unpinned.slice(keepPick.keep);

    if (toRemove.length === 0) {
      vscode.window.showInformationMessage(
        `You only have ${unpinned.length} unpinned remote workspace(s); nothing to clean.`,
      );
      return { changed: false, removedIds: [] };
    }

    const removedIds = await confirmAndRemovePicker(
      `Clean ${toRemove.length} Older Unpinned Workspace(s)`,
      `Keeping Pinned + ${keepPick.keep} most recent. Uncheck any entry you want to keep.`,
      toRemove,
      new Set(toRemove.map((e) => e.id)),
      metadata,
      storage,
    );
    return { changed: removedIds.length > 0, removedIds };
  }

  return { changed: false, removedIds: [] };
}
