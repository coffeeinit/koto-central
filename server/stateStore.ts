// State store behind one interface.
//
// Central state lives in two JSON-shaped documents today: the VM/team
// document (server/store.ts) and the v1 document (server/kotoV1Store.ts).
// Both go through this interface, so the backing store can change
// without route changes:
//
// - SqliteStateStore (default): SQLite in WAL mode, busy_timeout set,
//   writes serialized through a single-writer queue. One Central
//   process owns the file. Legacy JSON state files migrate in on first
//   open and move aside as .migrated backups.
// - JsonStateStore: the old per-document JSON files. Set
//   KOTO_CENTRAL_STORE=json to use it, for example on a runtime with no
//   node:sqlite. It is a fallback, not the roadmap.
//
// Later multi-Central HA swaps in an etcd or Postgres implementation of
// the same interface. See docs/database.md for the roadmap and why.
//
// Every real change bumps a global revision counter. Watch clients
// long-poll GET /api/koto/v1/watch?since=<rev> and reload only when the
// revision moves. The revision persists, so it stays monotonic across
// restarts. A save with no change does not bump the revision.

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';

export interface WatchResult {
  revision: number;
  changed: boolean;
  keys: string[];
}

export interface StateStore {
  readonly kind: 'sqlite' | 'json';
  load<T>(key: string): T | null;
  save(key: string, value: unknown): number;
  revision(): number;
  waitForRevision(
    since: number,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<WatchResult>;
  close(): void;
}

interface ChangeEntry {
  revision: number;
  keys: string[];
}

const CHANGE_LOG_LIMIT = 512;

// Revision counter plus watch waiters. Shared by both store kinds.
class RevisionHub {
  private rev: number;
  private log: ChangeEntry[] = [];
  private waiters = new Set<() => void>();

  constructor(initialRevision: number) {
    this.rev = initialRevision;
  }

  revision(): number {
    return this.rev;
  }

  bump(keys: string[]): number {
    this.rev += 1;
    this.log.push({ revision: this.rev, keys });
    if (this.log.length > CHANGE_LOG_LIMIT) {
      this.log = this.log.slice(-CHANGE_LOG_LIMIT);
    }
    for (const wake of [...this.waiters]) wake();
    return this.rev;
  }

  private resultSince(since: number): WatchResult {
    if (since === this.rev) return { revision: this.rev, changed: false, keys: [] };
    if (since > this.rev || since < 0) {
      // Client is ahead of us (fresh database) or sent a bad value.
      // Force a resync instead of a silent wait.
      return { revision: this.rev, changed: true, keys: ['*'] };
    }
    const entries = this.log.filter((e) => e.revision > since);
    const covered =
      entries.length > 0 && entries[0].revision === since + 1;
    const keys = covered
      ? [...new Set(entries.flatMap((e) => e.keys))]
      : ['*'];
    return { revision: this.rev, changed: true, keys };
  }

  async waitForRevision(
    since: number,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<WatchResult> {
    const immediate = this.resultSince(since);
    if (immediate.changed || timeoutMs <= 0) return immediate;
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.waiters.delete(finish);
        signal?.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      timer.unref?.();
      this.waiters.add(finish);
      signal?.addEventListener('abort', finish, { once: true });
    });
    return this.resultSince(since);
  }
}

function hashValue(serialized: string): string {
  return crypto.createHash('sha256').update(serialized, 'utf8').digest('hex');
}

// Minimal node:sqlite surface. Loaded lazily so a runtime without it
// can still fall back to the JSON store instead of failing to boot.
interface SqliteStatement {
  get(...params: unknown[]): Record<string, unknown> | undefined;
  run(...params: unknown[]): unknown;
}
interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

function openSqlite(dbPath: string): SqliteDatabase {
  const require = createRequire(import.meta.url);
  const { DatabaseSync } = require('node:sqlite') as {
    DatabaseSync: new (path: string) => SqliteDatabase;
  };
  return new DatabaseSync(dbPath);
}

export interface SqliteStateStoreOptions {
  dbPath: string;
  // Legacy JSON files to import on first open, keyed by document key.
  legacyFiles?: Record<string, string>;
}

export class SqliteStateStore implements StateStore {
  readonly kind = 'sqlite' as const;
  private db: SqliteDatabase;
  private hub: RevisionHub;
  private hashes = new Map<string, string>();
  // Single-writer queue. The driver is synchronous and JS runs one
  // thread, so the queue drains in order inside save(). The queue is
  // the contract: no write path bypasses it, and an async driver later
  // keeps the same order without call-site changes.
  private writeQueue: (() => void)[] = [];
  private draining = false;

  constructor(options: SqliteStateStoreOptions) {
    const dir = path.dirname(path.resolve(options.dbPath));
    fs.mkdirSync(dir, { recursive: true });
    this.db = openSqlite(options.dbPath);
    this.db.exec('PRAGMA journal_mode=WAL;');
    this.db.exec('PRAGMA busy_timeout=5000;');
    this.db.exec('PRAGMA synchronous=NORMAL;');
    this.db.exec('PRAGMA foreign_keys=ON;');
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS kv_state (
         key TEXT PRIMARY KEY,
         value TEXT NOT NULL,
         revision INTEGER NOT NULL,
         updated_at TEXT NOT NULL
       );
       CREATE TABLE IF NOT EXISTS meta (
         key TEXT PRIMARY KEY,
         value TEXT NOT NULL
       );`,
    );
    const storedRev = this.db
      .prepare("SELECT value FROM meta WHERE key = 'revision'")
      .get();
    this.hub = new RevisionHub(storedRev ? Number(storedRev.value) || 0 : 0);
    this.migrateLegacyFiles(options.legacyFiles ?? {});
  }

  private migrateLegacyFiles(legacyFiles: Record<string, string>) {
    for (const [key, file] of Object.entries(legacyFiles)) {
      const existing = this.db
        .prepare('SELECT key FROM kv_state WHERE key = ?')
        .get(key);
      if (existing || !fs.existsSync(file)) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch {
        continue; // Corrupt legacy file: fresh state beats a boot crash.
      }
      this.writeDocument(key, JSON.stringify(parsed));
      this.db
        .prepare(
          "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        )
        .run(`migrated_from:${key}`, path.basename(file));
      // Move the JSON file aside. SQLite is the source of truth now,
      // and a stale state file with old tokens must not sit in place.
      try {
        fs.renameSync(file, `${file}.migrated`);
      } catch {
        // Keep the file if the rename fails. The database still wins.
      }
    }
  }

  private writeDocument(key: string, serialized: string): number {
    const revision = this.hub.bump([key]);
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      this.db
        .prepare(
          `INSERT INTO kv_state (key, value, revision, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET
             value = excluded.value,
             revision = excluded.revision,
             updated_at = excluded.updated_at`,
        )
        .run(key, serialized, revision, new Date().toISOString());
      this.db
        .prepare(
          "INSERT INTO meta (key, value) VALUES ('revision', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        )
        .run(String(revision));
      this.db.exec('COMMIT;');
    } catch (error) {
      this.db.exec('ROLLBACK;');
      throw error;
    }
    this.hashes.set(key, hashValue(serialized));
    return revision;
  }

  load<T>(key: string): T | null {
    const row = this.db
      .prepare('SELECT value FROM kv_state WHERE key = ?')
      .get(key);
    if (!row) return null;
    const serialized = String(row.value);
    this.hashes.set(key, hashValue(serialized));
    try {
      return JSON.parse(serialized) as T;
    } catch {
      return null;
    }
  }

  save(key: string, value: unknown): number {
    const serialized = JSON.stringify(value);
    if (this.hashes.get(key) === hashValue(serialized)) {
      return this.hub.revision();
    }
    let revision = this.hub.revision();
    this.writeQueue.push(() => {
      revision = this.writeDocument(key, serialized);
    });
    if (!this.draining) {
      this.draining = true;
      try {
        while (this.writeQueue.length) this.writeQueue.shift()!();
      } finally {
        this.draining = false;
      }
    }
    return revision;
  }

  revision(): number {
    return this.hub.revision();
  }

  waitForRevision(
    since: number,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<WatchResult> {
    return this.hub.waitForRevision(since, timeoutMs, signal);
  }

  journalMode(): string {
    const row = this.db.prepare('PRAGMA journal_mode;').get();
    return String(row?.journal_mode ?? '');
  }

  busyTimeoutMs(): number {
    const row = this.db.prepare('PRAGMA busy_timeout;').get();
    return Number(row?.timeout ?? 0);
  }

  close(): void {
    this.db.close();
  }
}

export class JsonStateStore implements StateStore {
  readonly kind = 'json' as const;
  private hub = new RevisionHub(0);
  private hashes = new Map<string, string>();

  constructor(private files: Record<string, string>) {}

  load<T>(key: string): T | null {
    const file = this.files[key];
    if (!file || !fs.existsSync(file)) return null;
    try {
      const serialized = fs.readFileSync(file, 'utf8');
      this.hashes.set(key, hashValue(serialized));
      return JSON.parse(serialized) as T;
    } catch {
      return null;
    }
  }

  save(key: string, value: unknown): number {
    const file = this.files[key];
    if (!file) return this.hub.revision();
    const serialized = JSON.stringify(value, null, 2);
    if (this.hashes.get(key) === hashValue(serialized)) {
      return this.hub.revision();
    }
    try {
      fs.writeFileSync(file, serialized, 'utf8');
      this.hashes.set(key, hashValue(serialized));
    } catch {
      return this.hub.revision();
    }
    return this.hub.bump([key]);
  }

  revision(): number {
    return this.hub.revision();
  }

  waitForRevision(
    since: number,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<WatchResult> {
    return this.hub.waitForRevision(since, timeoutMs, signal);
  }

  close(): void {}
}

// Document keys and their legacy JSON files. Both state modules share
// one store instance and one revision counter.
export const CENTRAL_STATE_KEY = 'central';
export const V1_STATE_KEY = 'v1';

function legacyFiles(): Record<string, string> {
  return {
    [CENTRAL_STATE_KEY]: path.resolve(process.cwd(), '.koto-central-test-state.json'),
    [V1_STATE_KEY]: path.resolve(process.cwd(), '.koto-central-v1-state.json'),
  };
}

function createStateStore(): StateStore {
  if (process.env.KOTO_CENTRAL_STORE === 'json') {
    return new JsonStateStore(legacyFiles());
  }
  const dbPath =
    process.env.KOTO_CENTRAL_DB ||
    path.resolve(process.cwd(), '.koto-central.db');
  try {
    return new SqliteStateStore({ dbPath, legacyFiles: legacyFiles() });
  } catch (error) {
    console.warn(
      `SQLite state store unavailable (${error instanceof Error ? error.message : error}). Falling back to JSON state files.`,
    );
    return new JsonStateStore(legacyFiles());
  }
}

export const stateStore: StateStore = createStateStore();
