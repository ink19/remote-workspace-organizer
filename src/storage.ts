import * as cp from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { shouldWatchStateDbFile } from './cleanerUtils';
import {
  mergeRemoteSources,
  parseRecentlyOpenedJson,
  parseRemoteSshStateJson,
} from './parser';
import { RemoteEntry, UserMetadata } from './types';

const METADATA_KEY = 'remoteOrganizer.userMetadata.v3';

const DEFAULT_METADATA: UserMetadata = {
  pinned: [],
  aliases: {},
  customGroups: {},
  customGroupOrder: [],
};

interface DbQueryResult {
  anysphereRemoteSsh: string;
  openRemoteSsh: string;
  recentlyOpened: string;
}

function execFileAsync(
  command: string,
  args: string[],
  timeoutMs = 5000,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    cp.execFile(
      command,
      args,
      { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(error);
          return;
        }
        resolve({ stdout, stderr });
      },
    );
  });
}

export class RemoteStorage {
  private watcher: fs.FSWatcher | undefined;
  private debounceTimer: NodeJS.Timeout | undefined;
  private readonly onExternalChangeEmitter = new vscode.EventEmitter<void>();
  public readonly onExternalChange = this.onExternalChangeEmitter.event;

  constructor(private readonly context: vscode.ExtensionContext) {}

  /**
   * Resolve Cursor / VS Code's globalStorage/state.vscdb path.
   */
  public resolveStateDbPath(): string {
    const configured = vscode.workspace
      .getConfiguration('remoteOrganizer')
      .get<string>('stateDbPath', '')
      .trim();

    if (configured) {
      return configured;
    }

    const globalStorageDir = path.dirname(this.context.globalStorageUri.fsPath);
    return path.join(globalStorageDir, 'state.vscdb');
  }

  /**
   * Read SSH remote folders/workspaces from Cursor's state.vscdb (strictly read-only).
   * Reads both `anysphere.remote-ssh` (`remoteLocationHistory_v0`, exact source of Cursor's
   * SSH TARGETS list) and `history.recentlyOpenedPathsList`.
   */
  public async readRemoteEntries(): Promise<{ entries: RemoteEntry[]; dbPath: string; error?: string }> {
    const dbPath = this.resolveStateDbPath();

    if (!fs.existsSync(dbPath)) {
      return {
        entries: [],
        dbPath,
        error: `Cursor state database not found at: ${dbPath}`,
      };
    }

    try {
      const raw = await this.queryStateDb(dbPath);
      const includeRecentOnlySsh = vscode.workspace
        .getConfiguration('remoteOrganizer')
        .get<boolean>('includeRecentOnlySsh', false);
      const sshTargetEntries = parseRemoteSshStateJson(raw.anysphereRemoteSsh || raw.openRemoteSsh);
      const recentEntries = parseRecentlyOpenedJson(raw.recentlyOpened);
      const entries = mergeRemoteSources(sshTargetEntries, recentEntries, includeRecentOnlySsh);
      return { entries, dbPath };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        entries: [],
        dbPath,
        error: `Failed to read state.vscdb: ${message}`,
      };
    }
  }

  private async queryStateDb(dbPath: string): Promise<DbQueryResult> {
    const errors: string[] = [];

    // 1. Prefer python3's built-in sqlite3 module in strict read-only URI mode
    const pyScript = [
      'import json, sqlite3, sys, urllib.parse',
      'db = sys.argv[1]',
      'uri = "file:" + urllib.parse.quote(db, safe="/:\\\\") + "?mode=ro"',
      'conn = sqlite3.connect(uri, uri=True, timeout=3.0)',
      'keys = ("anysphere.remote-ssh", "jeanp413.open-remote-ssh", "history.recentlyOpenedPathsList")',
      'cur = conn.execute("SELECT key, value FROM ItemTable WHERE key IN (?, ?, ?)", keys)',
      'out = {}',
      'for k, v in cur.fetchall():',
      '    if v is not None:',
      '        out[k] = v.decode("utf-8") if isinstance(v, bytes) else str(v)',
      'conn.close()',
      'sys.stdout.write(json.dumps(out))',
    ].join('\n');

    for (const pyBin of ['/usr/bin/python3', 'python3', 'python']) {
      try {
        const { stdout } = await execFileAsync(pyBin, ['-c', pyScript, dbPath]);
        const parsed = JSON.parse(stdout || '{}') as Record<string, string>;
        return {
          anysphereRemoteSsh: parsed['anysphere.remote-ssh'] ?? '',
          openRemoteSsh: parsed['jeanp413.open-remote-ssh'] ?? '',
          recentlyOpened: parsed['history.recentlyOpenedPathsList'] ?? '',
        };
      } catch (err) {
        errors.push(`${pyBin}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // 2. Fallback to sqlite3 CLI (JSON output)
    const sql =
      "SELECT json_group_object(key, value) FROM ItemTable WHERE key IN ('anysphere.remote-ssh', 'jeanp413.open-remote-ssh', 'history.recentlyOpenedPathsList');";
    for (const sqliteBin of ['/usr/bin/sqlite3', 'sqlite3']) {
      try {
        const { stdout } = await execFileAsync(sqliteBin, ['-readonly', '-batch', '-noheader', dbPath, sql]);
        const parsed = JSON.parse(stdout.trim() || '{}') as Record<string, string>;
        return {
          anysphereRemoteSsh: parsed['anysphere.remote-ssh'] ?? '',
          openRemoteSsh: parsed['jeanp413.open-remote-ssh'] ?? '',
          recentlyOpened: parsed['history.recentlyOpenedPathsList'] ?? '',
        };
      } catch (err) {
        errors.push(`${sqliteBin}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    throw new Error(`Neither python3 nor sqlite3 could read ${dbPath}. Details: ${errors.join(' | ')}`);
  }

  public startWatching(): void {
    this.stopWatching();
    const dbPath = this.resolveStateDbPath();
    const dir = path.dirname(dbPath);
    const dbName = path.basename(dbPath);

    if (!fs.existsSync(dir)) {
      return;
    }

    try {
      this.watcher = fs.watch(dir, (_eventType, filename) => {
        if (!shouldWatchStateDbFile(dbName, filename)) {
          return;
        }
        if (this.debounceTimer) {
          clearTimeout(this.debounceTimer);
        }
        this.debounceTimer = setTimeout(() => {
          this.debounceTimer = undefined;
          this.onExternalChangeEmitter.fire();
        }, 400);
      });
      this.watcher.on('error', () => {
        this.stopWatching();
      });
    } catch {
      // fs.watch may not be supported on some filesystems
    }
  }

  public stopWatching(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = undefined;
    }
    if (this.watcher) {
      this.watcher.close();
      this.watcher = undefined;
    }
  }

  public dispose(): void {
    this.stopWatching();
    this.onExternalChangeEmitter.dispose();
  }

  // --- User Metadata (GlobalState, keyed by entry.id = `${host}::${remotePath}`) ---

  public getMetadata(): UserMetadata {
    const stored = this.context.globalState.get<Partial<UserMetadata>>(METADATA_KEY);
    return {
      pinned: Array.isArray(stored?.pinned) ? [...stored.pinned] : [...DEFAULT_METADATA.pinned],
      aliases: stored?.aliases ? { ...stored.aliases } : {},
      customGroups: stored?.customGroups ? { ...stored.customGroups } : {},
      customGroupOrder: Array.isArray(stored?.customGroupOrder) ? [...stored.customGroupOrder] : [],
    };
  }

  private async saveMetadata(metadata: UserMetadata): Promise<void> {
    await this.context.globalState.update(METADATA_KEY, metadata);
  }

  public async pin(entryId: string): Promise<void> {
    const meta = this.getMetadata();
    if (!meta.pinned.includes(entryId)) {
      meta.pinned.unshift(entryId);
      await this.saveMetadata(meta);
    }
  }

  public async unpin(entryId: string): Promise<void> {
    const meta = this.getMetadata();
    meta.pinned = meta.pinned.filter((u) => u !== entryId);
    await this.saveMetadata(meta);
  }

  public async setAlias(entryId: string, alias: string): Promise<void> {
    const meta = this.getMetadata();
    const trimmed = alias.trim();
    if (trimmed) {
      meta.aliases[entryId] = trimmed;
    } else {
      delete meta.aliases[entryId];
    }
    await this.saveMetadata(meta);
  }

  public async assignCustomGroup(entryId: string, groupName: string | null): Promise<void> {
    const meta = this.getMetadata();
    const trimmed = groupName?.trim() ?? '';
    if (trimmed) {
      meta.customGroups[entryId] = trimmed;
      if (!meta.customGroupOrder.includes(trimmed)) {
        meta.customGroupOrder.push(trimmed);
      }
    } else {
      delete meta.customGroups[entryId];
    }
    this.pruneUnusedCustomGroups(meta);
    await this.saveMetadata(meta);
  }

  public async renameCustomGroup(oldName: string, newName: string): Promise<void> {
    const trimmed = newName.trim();
    if (!trimmed || trimmed === oldName) {
      return;
    }
    const meta = this.getMetadata();
    for (const [id, group] of Object.entries(meta.customGroups)) {
      if (group === oldName) {
        meta.customGroups[id] = trimmed;
      }
    }
    meta.customGroupOrder = Array.from(
      new Set(meta.customGroupOrder.map((g) => (g === oldName ? trimmed : g))),
    );
    await this.saveMetadata(meta);
  }

  public async deleteCustomGroup(groupName: string): Promise<void> {
    const meta = this.getMetadata();
    for (const [id, group] of Object.entries(meta.customGroups)) {
      if (group === groupName) {
        delete meta.customGroups[id];
      }
    }
    meta.customGroupOrder = meta.customGroupOrder.filter((g) => g !== groupName);
    await this.saveMetadata(meta);
  }

  public async removeMetadataForIds(ids: string[]): Promise<void> {
    const toRemove = new Set(ids);
    const meta = this.getMetadata();
    meta.pinned = meta.pinned.filter((id) => !toRemove.has(id));
    for (const id of ids) {
      delete meta.aliases[id];
      delete meta.customGroups[id];
    }
    this.pruneUnusedCustomGroups(meta);
    await this.saveMetadata(meta);
  }

  public getExistingCustomGroupNames(): string[] {
    const meta = this.getMetadata();
    const active = new Set(Object.values(meta.customGroups));
    const ordered = meta.customGroupOrder.filter((g) => active.has(g));
    for (const g of active) {
      if (!ordered.includes(g)) {
        ordered.push(g);
      }
    }
    return ordered;
  }

  private pruneUnusedCustomGroups(meta: UserMetadata): void {
    const used = new Set(Object.values(meta.customGroups));
    meta.customGroupOrder = meta.customGroupOrder.filter((g) => used.has(g));
  }
}
