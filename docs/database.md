# Central database and watch design

## Choice now: SQLite, one Central

Central state sits behind one store interface (`server/stateStore.ts`).
Two documents go through it: the VM/team document and the v1 document
(nodes, projects, groups, events, commands, join tokens, tokens).

The default implementation is SQLite:

- WAL journal mode, so reads do not block the writer.
- `busy_timeout=5000`, so a short lock waits instead of erroring.
- `synchronous=NORMAL`, the usual WAL durability point.
- One writer queue. Each save goes through the queue in order. The
  driver is synchronous today, so the queue drains inside the save
  call and a save is durable when it returns.
- State file: `.koto-central.db` in the working directory, or
  `KOTO_CENTRAL_DB` when set.
- Schema: `kv_state(key, value, revision, updated_at)` plus a `meta`
  table. The document shape stays JSON inside the row. Table-per-entity
  schema is a later step and does not change the interface.

Legacy JSON state migrates on first open. If a document key has no row
and its old JSON file exists (`.koto-central-v1-state.json`,
`.koto-central-test-state.json`), Central imports it, records the
migration in `meta`, and renames the file to `<name>.migrated`. The
database wins from then on. A stale JSON file with old tokens does not
stay in place.

`KOTO_CENTRAL_STORE=json` selects the old JSON file store behind the
same interface. It is a fallback for a runtime with no `node:sqlite`,
not the roadmap. Central also falls back to it, with a warning, if the
SQLite driver fails to load.

One Central process owns the SQLite file. Do not run two Central
processes on one file and expect HA. That is what the roadmap below is
for.

## Revision and watch

Each real state change bumps a global revision counter. A save with no
change does not bump it. The revision persists in `meta`, so it stays
monotonic across restarts.

```http
GET /api/koto/v1/watch?since=<rev>&wait=25
```

- `since` is the last revision the client saw.
- The call waits up to 25 seconds. It returns at once when the
  revision moves.
- Response: `{ revision, changed, keys, server_time }`. `keys` names
  the changed documents, or `*` when the client must resync in full
  (stale log, or a revision from a fresh database).
- No `since` returns the current revision as a baseline.

The UI long-polls watch and reloads page data on change. There is no
fast polling loop. Agents can watch too, but command delivery keeps
its own long-poll queue (see `docs/node-api.md`).

Sync cadence contract for agents:

- Heartbeat lease: one heartbeat each 10 seconds, lease 30 seconds.
- VM sync on change, plus one full sync each 60 seconds as repair.
- Command long-poll: wait up to 25 seconds per call.

Join, heartbeat, and VM sync responses carry this policy in a `sync`
field, so the agent reads it from Central instead of hard-coding it.

## How Kubernetes does it

Kubernetes stores cluster state in etcd. etcd is a Raft-replicated
key-value store: a quorum of members agrees on each write, so the
control plane survives member loss. Each write gets a global revision.
Clients watch a key prefix from a revision and get an ordered change
stream. Leases in etcd back leader election and node heartbeats.

That model is the reference for Central: revision plus watch plus
lease. Central copies the shape at small scale with SQLite now, and
keeps the door open to the real thing later.

## HA options later

Master/slave or multi-Central HA needs a store with consensus or a
shared transactional database. The candidates:

| Option | Shape | Fit |
|---|---|---|
| etcd | Raft quorum, revisions, watch, leases | Closest to Kubernetes. Best watch semantics. More operations work: run a 3-member cluster. |
| Postgres | One primary, replicas for reads | Familiar operations. Watch needs LISTEN/NOTIFY or a revision table with polling. Failover needs an external tool. |
| rqlite | Raft-replicated SQLite over HTTP | Keeps SQL and SQLite habits, adds consensus. Smaller ecosystem. Watch is polling-based. |

Roadmap:

1. Now: SQLite in WAL mode, one Central, store interface, revision,
   watch, lease cadence.
2. Later, multi-Central HA: add an etcd or Postgres implementation of
   the same `StateStore` interface. Route code does not change. The
   revision counter maps to the etcd revision, or to a Postgres
   sequence with a change log table. Watch maps to an etcd watch, or
   to LISTEN/NOTIFY plus a revision check.
3. Entity tables or etcd keys per object can replace whole-document
   rows at that point, behind the same interface, when write volume
   asks for it.

The interface is the contract. SQLite is the first implementation, not
a lock-in.
