import * as os from 'os';
import * as path from 'path';
import { RemoteEntry } from './types';

export function expandTilde(filePath: string, homeDir = os.homedir()): string {
  const trimmed = filePath.trim();
  if (trimmed === '~') {
    return homeDir;
  }
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(homeDir, trimmed.slice(2));
  }
  return trimmed;
}

export function buildSshCheckArgs(
  host: string,
  timeoutSeconds: number,
  configFile?: string,
  homeDir = os.homedir(),
): string[] {
  const remoteScript =
    'sh -c \'while IFS= read -r p; do [ -n "$p" ] && [ ! -e "$p" ] && printf "%s\\n" "$p"; done\'';
  const args: string[] = [];
  if (configFile && configFile.trim()) {
    args.push('-F', expandTilde(configFile, homeDir));
  }
  args.push(
    '-o',
    'BatchMode=yes',
    '-o',
    `ConnectTimeout=${Math.max(2, Math.min(30, timeoutSeconds))}`,
    '-o',
    'StrictHostKeyChecking=accept-new',
    host,
    remoteScript,
  );
  return args;
}

export function isFileNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const maybe = err as { code?: unknown; message?: unknown };
  if (maybe.code === 'FileNotFound' || maybe.code === 'ENOENT') {
    return true;
  }
  if (typeof maybe.message === 'string') {
    return /FileNotFound|ENOENT|no such file or directory/i.test(maybe.message);
  }
  return false;
}

export function partitionInvalidByPinned(
  missing: RemoteEntry[],
  pinnedIds: string[],
): { unpinned: RemoteEntry[]; pinned: RemoteEntry[] } {
  const pinnedSet = new Set(pinnedIds);
  const unpinned: RemoteEntry[] = [];
  const pinned: RemoteEntry[] = [];
  for (const entry of missing) {
    if (pinnedSet.has(entry.id)) {
      pinned.push(entry);
    } else {
      unpinned.push(entry);
    }
  }
  return { unpinned, pinned };
}

/**
 * Filter out entries that are still within an optimistic-removal grace window,
 * and drop pending IDs that are either confirmed gone from the DB snapshot or expired.
 */
export function reconcilePendingRemovals(
  entries: RemoteEntry[],
  pendingRemovedIds: Map<string, number>,
  now = Date.now(),
): { entries: RemoteEntry[]; remainingPending: Map<string, number> } {
  if (pendingRemovedIds.size === 0) {
    return { entries, remainingPending: new Map() };
  }

  const presentIds = new Set(entries.map((e) => e.id));
  const remainingPending = new Map<string, number>();

  for (const [id, expiresAt] of pendingRemovedIds.entries()) {
    if (!presentIds.has(id)) {
      // Confirmed removed from the database snapshot
      continue;
    }
    if (now >= expiresAt) {
      // Grace window expired; fall back to real database state
      continue;
    }
    remainingPending.set(id, expiresAt);
  }

  if (remainingPending.size === 0) {
    return { entries, remainingPending };
  }

  return {
    entries: entries.filter((e) => !remainingPending.has(e.id)),
    remainingPending,
  };
}

/**
 * Return true when an fs.watch event filename may correspond to a state.vscdb write.
 * When filename is missing (null/undefined on some platforms), treat it as relevant.
 */
export function shouldWatchStateDbFile(
  dbName: string,
  filename: string | Buffer | null | undefined,
): boolean {
  if (!filename) {
    return true;
  }
  const name = filename.toString();
  return (
    name === dbName ||
    name === `${dbName}-wal` ||
    name === `${dbName}-journal` ||
    name === `${dbName}-shm`
  );
}
