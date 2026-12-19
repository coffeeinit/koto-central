import { describe, expect, test } from 'bun:test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { JsonStateStore, SqliteStateStore } from './stateStore.ts';

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'koto-state-store-'));
}

describe('sqlite state store', () => {
  test('persists across restart with monotonic revision', () => {
    const dir = tempDir();
    const dbPath = path.join(dir, 'central.db');
    const first = new SqliteStateStore({ dbPath });
    expect(first.journalMode()).toBe('wal');
    expect(first.busyTimeoutMs()).toBe(5000);
    const rev1 = first.save('v1', { mode: 'multi', nodes: ['a'] });
    const rev2 = first.save('central', { servers: [] });
    expect(rev2).toBe(rev1 + 1);
    // No-change save does not bump revision.
    expect(first.save('v1', { mode: 'multi', nodes: ['a'] })).toBe(rev2);
    first.close();

    const second = new SqliteStateStore({ dbPath });
    expect(second.load('v1')).toEqual({ mode: 'multi', nodes: ['a'] });
    expect(second.revision()).toBe(rev2);
    const rev3 = second.save('v1', { mode: 'single', nodes: ['a'] });
    expect(rev3).toBe(rev2 + 1);
    second.close();

    const third = new SqliteStateStore({ dbPath });
    expect(third.load<{ mode: string }>('v1')?.mode).toBe('single');
    expect(third.revision()).toBe(rev3);
    third.close();
  });

  test('migrates legacy JSON state and moves the file aside', () => {
    const dir = tempDir();
    const legacy = path.join(dir, '.koto-central-v1-state.json');
    fs.writeFileSync(legacy, JSON.stringify({ mode: 'single', marker: 'legacy' }));
    const store = new SqliteStateStore({
      dbPath: path.join(dir, 'central.db'),
      legacyFiles: { v1: legacy },
    });
    expect(store.load('v1')).toEqual({ mode: 'single', marker: 'legacy' });
    expect(fs.existsSync(legacy)).toBe(false);
    expect(fs.existsSync(`${legacy}.migrated`)).toBe(true);
    store.close();
    // Reopen does not re-import over newer database state.
    const again = new SqliteStateStore({
      dbPath: path.join(dir, 'central.db'),
      legacyFiles: { v1: legacy },
    });
    expect(again.load<{ marker: string }>('v1')?.marker).toBe('legacy');
    again.close();
  });

  test('watch delivers revision changes and times out quiet', async () => {
    const dir = tempDir();
    const store = new SqliteStateStore({ dbPath: path.join(dir, 'central.db') });
    store.save('v1', { n: 1 });
    const since = store.revision();
    const waiting = store.waitForRevision(since, 5000);
    store.save('v1', { n: 2 });
    const delivered = await waiting;
    expect(delivered.changed).toBe(true);
    expect(delivered.revision).toBe(since + 1);
    expect(delivered.keys).toContain('v1');
    const quiet = await store.waitForRevision(store.revision(), 30);
    expect(quiet.changed).toBe(false);
    const stale = await store.waitForRevision(store.revision() + 99, 30);
    expect(stale.changed).toBe(true);
    expect(stale.keys).toContain('*');
    store.close();
  });
});

describe('json state store fallback', () => {
  test('same interface over JSON files', async () => {
    const dir = tempDir();
    const file = path.join(dir, 'state.json');
    const store = new JsonStateStore({ v1: file });
    expect(store.kind).toBe('json');
    store.save('v1', { ok: true });
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ ok: true });
    expect(store.load('v1')).toEqual({ ok: true });
    const watched = await store.waitForRevision(0, 30);
    expect(watched.changed).toBe(true);
    store.close();
  });
});
