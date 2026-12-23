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
