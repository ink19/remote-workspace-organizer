import * as path from 'path';
import { RemoteEntry, RemoteKind } from './types';

interface RawHistoryEntry {
  folderUri?: string;
  workspace?: {
    id?: string;
    configPath?: string;
  };
  label?: string;
  remoteAuthority?: string;
}

interface RawHistoryPayload {
  entries?: RawHistoryEntry[];
}

interface RawRemoteSshState {
  remoteLocationHistory_v0?: Record<string, string[]>;
}

export interface ParsedAuthority {
  remoteKind: RemoteKind;
  remoteKindLabel: string;
  host: string;
}

export function normalizePosixPath(p: string): string {
  if (!p) {
    return '/';
  }
  return p.length > 1 ? p.replace(/\/+$/, '') : p;
}

export function makeEntryId(remoteKind: RemoteKind, host: string, remotePath: string): string {
  return `${remoteKind}::${host}::${normalizePosixPath(remotePath)}`;
}

function tryDecodeHex(hexStr: string): string | null {
  if (!/^[0-9a-fA-F]+$/.test(hexStr) || hexStr.length % 2 !== 0 || hexStr.length < 4) {
    return null;
  }
  try {
    return Buffer.from(hexStr, 'hex').toString('utf8');
  } catch {
    return null;
  }
}

function decodeContainerTarget(rawTarget: string): string {
  const decoded = tryDecodeHex(rawTarget);
  if (!decoded) {
    return rawTarget;
  }

  // Dev Containers can hex-encode a JSON config object or a plain local host path
  if (decoded.startsWith('{') && decoded.endsWith('}')) {
    try {
      const obj = JSON.parse(decoded) as {
        containerName?: string;
        name?: string;
        hostPath?: string;
        configFile?: { path?: string };
      };
      if (obj.containerName) {
        return obj.containerName.replace(/^\//, '');
      }
      if (obj.name) {
        return obj.name;
      }
      if (obj.hostPath) {
        return path.basename(obj.hostPath.replace(/\\/g, '/'));
      }
      if (obj.configFile?.path) {
        return path.basename(path.dirname(obj.configFile.path));
      }
    } catch {
      // Fall through to plain decoded text
    }
  }

  const normalized = decoded.replace(/\\/g, '/').replace(/\/+$/, '');
  if (normalized.includes('/')) {
    return path.posix.basename(normalized) || normalized;
  }
  return decoded.replace(/^\//, '') || rawTarget;
}

/**
 * Parse ANY VS Code / Cursor remote authority:
 * - ssh-remote+<host | hexJson>
 * - wsl+<distro>
 * - dev-container+<hex> / attached-container+<hex>
 * - tunnel+<machine>
 * - codespaces+<name>
 * - <other>+<target>
 */
export function parseRemoteAuthority(authority: string): ParsedAuthority | null {
  let decoded = authority;
  try {
    decoded = decodeURIComponent(authority);
  } catch {
    // Keep original if malformed percent encoding
  }

  const plusIdx = decoded.indexOf('+');
  if (plusIdx <= 0) {
    return null;
  }

  const scheme = decoded.slice(0, plusIdx).toLowerCase();
  const rawTarget = decoded.slice(plusIdx + 1).trim();
  if (!rawTarget) {
    return null;
  }

  if (scheme === 'ssh-remote') {
    let host = rawTarget;
    const hexText = tryDecodeHex(rawTarget);
    if (hexText && hexText.startsWith('{') && hexText.endsWith('}')) {
      try {
        const parsed = JSON.parse(hexText) as { hostName?: string; host?: string; user?: string };
        const hostName = parsed.hostName || parsed.host;
        if (hostName) {
          host = parsed.user ? `${parsed.user}@${hostName}` : hostName;
        }
      } catch {
        // Keep rawTarget
      }
    }
    return { remoteKind: 'ssh', remoteKindLabel: 'SSH', host };
  }

  if (scheme === 'wsl') {
    return { remoteKind: 'wsl', remoteKindLabel: 'WSL', host: rawTarget };
  }

  if (scheme === 'dev-container' || scheme === 'attached-container' || scheme === 'k8s-container') {
    return {
      remoteKind: 'container',
      remoteKindLabel: scheme === 'k8s-container' ? 'K8s' : 'Container',
      host: decodeContainerTarget(rawTarget),
    };
  }

  if (scheme === 'tunnel') {
    return { remoteKind: 'tunnel', remoteKindLabel: 'Tunnel', host: rawTarget };
  }

  if (scheme === 'codespaces') {
    return { remoteKind: 'codespaces', remoteKindLabel: 'Codespaces', host: rawTarget };
  }

  return {
    remoteKind: 'other',
    remoteKindLabel: scheme,
    host: rawTarget,
  };
}

/**
 * Parse a single vscode-remote://... URI into structured parts.
 */
export function parseRemoteUri(rawUri: string): {
  remoteKind: RemoteKind;
  remoteKindLabel: string;
  host: string;
  remotePath: string;
  parentPath: string;
  folderName: string;
} | null {
  if (!rawUri.startsWith('vscode-remote://')) {
    return null;
  }

  const afterScheme = rawUri.slice('vscode-remote://'.length);
  const slashIdx = afterScheme.indexOf('/');
  if (slashIdx <= 0) {
    return null;
  }

  const rawAuthority = afterScheme.slice(0, slashIdx);
  const parsedAuth = parseRemoteAuthority(rawAuthority);
  if (!parsedAuth) {
    return null;
  }

  const rawPath = afterScheme.slice(slashIdx);
  let remotePath = rawPath;
  try {
    remotePath = decodeURIComponent(rawPath);
  } catch {
    // Keep rawPath on malformed URI encoding
  }

  remotePath = normalizePosixPath(remotePath);
  const parentPath = path.posix.dirname(remotePath);
  const folderName = path.posix.basename(remotePath) || remotePath;

  return {
    remoteKind: parsedAuth.remoteKind,
    remoteKindLabel: parsedAuth.remoteKindLabel,
    host: parsedAuth.host,
    remotePath,
    parentPath,
    folderName,
  };
}

function buildFallbackSshUri(host: string, remotePath: string): string {
  const encodedPath = remotePath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return `vscode-remote://ssh-remote+${encodeURIComponent(host)}${encodedPath}`;
}

/**
 * Parse Cursor's `anysphere.remote-ssh` (or `jeanp413.open-remote-ssh`) globalState JSON:
 * `{ "remoteLocationHistory_v0": { "9.134.11.40": ["/path/a", "/path/b"] } }`
 */
export function parseRemoteSshStateJson(jsonText: string): RemoteEntry[] {
  if (!jsonText || !jsonText.trim()) {
    return [];
  }

  let payload: RawRemoteSshState;
  try {
    payload = JSON.parse(jsonText) as RawRemoteSshState;
  } catch {
    return [];
  }

  const historyMap = payload.remoteLocationHistory_v0;
  if (!historyMap || typeof historyMap !== 'object') {
    return [];
  }

  const seen = new Set<string>();
  const results: RemoteEntry[] = [];

  for (const [host, paths] of Object.entries(historyMap)) {
    if (!host || !Array.isArray(paths)) {
      continue;
    }
    for (const rawPath of paths) {
      if (typeof rawPath !== 'string' || !rawPath.trim()) {
        continue;
      }
      const remotePath = normalizePosixPath(rawPath.trim());
      const id = makeEntryId('ssh', host, remotePath);
      if (seen.has(id)) {
        continue;
      }
      seen.add(id);

      results.push({
        id,
        remoteKind: 'ssh',
        remoteKindLabel: 'SSH',
        rawUri: buildFallbackSshUri(host, remotePath),
        inSshTargets: true,
        host,
        remotePath,
        parentPath: path.posix.dirname(remotePath),
        folderName: path.posix.basename(remotePath) || remotePath,
        isWorkspaceFile: remotePath.endsWith('.code-workspace'),
        recentIndex: results.length,
      });
    }
  }

  return results;
}

/**
 * Parse VS Code / Cursor's `history.recentlyOpenedPathsList` JSON blob
 * and return ALL remote folder & workspace entries (SSH, WSL, Containers, Tunnels, Codespaces, etc.).
 */
export function parseRecentlyOpenedJson(jsonText: string): RemoteEntry[] {
  if (!jsonText || !jsonText.trim()) {
    return [];
  }

  let payload: RawHistoryPayload;
  try {
    payload = JSON.parse(jsonText) as RawHistoryPayload;
  } catch {
    return [];
  }

  if (!Array.isArray(payload.entries)) {
    return [];
  }

  const seen = new Set<string>();
  const results: RemoteEntry[] = [];

  for (const item of payload.entries) {
    const rawUri = item.folderUri ?? item.workspace?.configPath;
    if (!rawUri) {
      continue;
    }

    const parsed = parseRemoteUri(rawUri);
    if (!parsed) {
      continue;
    }

    const id = makeEntryId(parsed.remoteKind, parsed.host, parsed.remotePath);
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);

    results.push({
      id,
      remoteKind: parsed.remoteKind,
      remoteKindLabel: parsed.remoteKindLabel,
      historyUri: rawUri,
      rawUri,
      inSshTargets: false,
      host: parsed.host,
      remotePath: parsed.remotePath,
      parentPath: parsed.parentPath,
      folderName: parsed.folderName,
      isWorkspaceFile: Boolean(item.workspace?.configPath) || parsed.remotePath.endsWith('.code-workspace'),
      historyLabel: item.label,
      recentIndex: results.length,
    });
  }

  return results;
}

/**
 * Merge Cursor's `anysphere.remote-ssh` SSH TARGETS history with `history.recentlyOpenedPathsList`.
 * - Non-SSH remotes (WSL, Dev Containers, Tunnels, Codespaces, etc.) are ALWAYS included from recent history.
 * - For SSH remotes: if Cursor's `remoteLocationHistory_v0` is populated, it is authoritative unless
 *   `includeRecentOnlySsh` is enabled; in standard VS Code (where `sshTargetEntries` is empty),
 *   all SSH entries from `history.recentlyOpenedPathsList` are included automatically.
 */
export function mergeRemoteSources(
  sshTargetEntries: RemoteEntry[],
  recentEntries: RemoteEntry[],
  includeRecentOnlySsh = false,
): RemoteEntry[] {
  const recentById = new Map(recentEntries.map((e) => [e.id, e]));
  const merged: RemoteEntry[] = [];
  const seen = new Set<string>();

  for (const entry of sshTargetEntries) {
    const recentMatch = recentById.get(entry.id);
    seen.add(entry.id);
    merged.push({
      ...entry,
      historyUri: recentMatch?.historyUri,
      rawUri: recentMatch?.rawUri ?? entry.rawUri,
      historyLabel: recentMatch?.historyLabel ?? entry.historyLabel,
      isWorkspaceFile: entry.isWorkspaceFile || Boolean(recentMatch?.isWorkspaceFile),
      recentIndex: merged.length,
    });
  }

  const hasCursorSshTargets = sshTargetEntries.length > 0;
  for (const entry of recentEntries) {
    if (seen.has(entry.id)) {
      continue;
    }
    if (entry.remoteKind === 'ssh' && hasCursorSshTargets && !includeRecentOnlySsh) {
      continue;
    }
    seen.add(entry.id);
    merged.push({
      ...entry,
      recentIndex: merged.length,
    });
  }

  return merged;
}

/**
 * Extract a leading YYYYMMDD (or YYYY-MM-DD / YYYY_MM_DD) date from a folder name.
 * Returns normalized "YYYYMMDD" or null.
 */
export function extractDatePrefix(folderName: string): string | null {
  const match = folderName.match(/^(\d{4})[-_]?(\d{2})[-_]?(\d{2})(?:$|[-_.\s])/);
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }

  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }

  return `${match[1]}${match[2]}${match[3]}`;
}

/**
 * Convert a folder's leading date prefix into UTC epoch milliseconds, or null if none.
 */
export function parseDatePrefixToTimestamp(folderName: string): number | null {
  const yyyymmdd = extractDatePrefix(folderName);
  if (!yyyymmdd) {
    return null;
  }
  const year = Number(yyyymmdd.slice(0, 4));
  const month = Number(yyyymmdd.slice(4, 6));
  const day = Number(yyyymmdd.slice(6, 8));
  return Date.UTC(year, month - 1, day);
}
