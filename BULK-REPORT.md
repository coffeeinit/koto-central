# koto-central bulk work report

Base commit: `8499b98`

## Nodes and VMs

`/servers` is the Nodes page.
Nodes group by region.
Region cards show node, VM, and running counts.
`/vms` is a list-only VM page.
It has search, filters, and pagination.
`GET /api/koto/v1/nodes` serves node data.
`GET /api/koto/v1/vms` serves VM data.
VMs map to nodes by `node_id`, then by region.

## Security

Committed state files are removed.
`.aistudio` and `__pycache__` are removed.
`.gitignore` blocks state files and caches.
Rotate tokens from the old committed state file.
Token scopes now gate v1 routes.
Read tokens can read only.
Sync tokens can read and sync only.
Full tokens and sessions can do all work.
Pairing list responses show previews only.
A full token shows one time at create or rotate.
First setup needs a setup token or loopback.
The operator secret needs 16 characters or more.
Login and setup have a rate limit.
The console route needs auth.
Console title and IP text use HTML escape.
Sync needs origin protection and sync scope.
The Python dev backend is removed.
Its fixed login code is gone.

## Real data

Empty state is the default.
Sample data loads only with `KOTO_CENTRAL_SEED=1`.

## Checks

`bun install` passes.
`bun run lint` passes.
`bun run test` passes with 6 tests.
`bun run build` passes.
Live checks pass for health, setup, nodes, VMs, pairing, console auth, and read-token scope.
The dashboard sub-app tests did not run.
That sub-app has no test script.
No pre-existing failure blocked the root checks.

## Node control plane

Central is the control plane.
Each node runs the koto CLI daemon.
An operator adds a node by IP address.
`POST /api/koto/v1/nodes` probes daemon `/health` and `/api/node/status`.
Metadata and link-local addresses stay blocked.
Private node IPs work on purpose.
Nodes store IP, port, region, labels, and capacity.
Capacity holds CPU, memory, and disk values.
Heartbeat age sets Connected, Stale, or Unreachable status.
Central probes nodes on a timer.
`KOTO_NODE_PROBE_MS` sets the probe interval.
A node can push heartbeat data with its node token.
A node can push VM data with its node token.
VM sync upserts VMs with `node_id`.
Full sync removes VMs that left the node.
`POST /api/koto/v1/schedule` picks a node for a new VM.
It picks the least allocated connected node with free capacity.
It returns 409 with a reason if no node fits.
The Nodes page has an Add node dialog.
Node rows show capacity bars, heartbeat age, and labels.
The New VM page shows the scheduler node for a custom size.
Tests pass with 17 tests.
Lint, type check, and build pass.
Live checks pass for join, heartbeat, VM sync, and scheduler reject.

## v2: full Central features and command layer

- Mode choice: single-node and multi-node both work.
- Single mode auto-registers the local node.
- Single mode pins the scheduler to the local node.
- Single mode hides add-node and region grouping in the UI.
- Multi mode adds nodes by IP across regions.
- Multi mode spreads VMs by free capacity.
- Mode persists in state. `KOTO_CENTRAL_MODE` overrides state.
- Projects act as namespaces. Projects hold labels and quotas.
- Quota checks reject VM create and group create past quota.
- Labels live on nodes and VMs. Selectors filter nodes and VMs.
- Selector terms support equality, inequality, and exists.
- Node cordon and drain flags exist. The scheduler skips cordoned nodes.
- VM groups hold desired replicas. Reconcile shows desired and actual.
- Reconcile lists pending create, delete, and start actions.
- Events feed records node, VM, project, and command activity.
- VM health shows Healthy, Unhealthy, or Unknown.
- Command layer covers VM create, start, stop, restart, delete, resize,
  snapshot, restore, console, and logs.
- Command layer covers node add, remove, cordon, uncordon, and drain.
- Command layer covers project create and delete.
- Command layer covers token create and revoke.
- Each command dispatches to the target node daemon API.
- Each command records pending, sent, acked, or failed status.
- Destructive actions need `confirm=true` at API level.
- UI asks confirm on destructive actions.
- `docs/node-api.md` holds the node daemon contract.
- New UI pages: Overview, Projects, Events and Commands, Cluster Settings.
- Nodes page has cordon, drain, and remove actions.
- VMs page has command buttons and a label selector input.
- VM detail tabs keep their routes.

## v2 checks

- Lint and type-check pass.
- Tests pass: 31 tests, 0 failures.
- Tests cover mode, cordon skip, quota reject, reconcile, label filter,
  command dispatch with a mock node, status transitions, and confirm gate.
- Build passes.
- Live check: single mode, overview, project create, quota reject, events.

## Final Central bundle

### Login

- Login uses one admin account. No roles exist.
- Default credentials are admin and admin.
- Env values `KOTO_ADMIN_USER` and `KOTO_ADMIN_PASSWORD` override them.
- A warning banner shows on each page with the default password.
- The banner dialog changes the password.
- Token sign-in stays as a second path for CLI payloads.

### Pages and screens

- Login page.
- Overview page with mode, store, revision, capacity, and events.
- Nodes page with add by IP and agent join token create.
- Nodes page shows transport, capacity, heartbeat, and last seen.
- Nodes page has cordon, drain, and remove actions.
- New VM wizard page with scheduler preview.
- VMs list page with search, filters, selector, and command buttons.
- VM detail tabs: Overview, Console, Logs, Metrics, Snapshots.
- VM detail tabs: Network, Events, Settings, Firecracker, Storage.
- Images and Kernels page with pull and remove actions.
- Volumes page. Networks page. Snapshots page.
- Projects page with namespaces and quotas.
- VM Groups page with scale, reconcile, rollout, and apply.
- Events and Commands page.
- Tokens and Pairing page.
- Cluster Settings page with single mode and multi mode.
- System / About page.
- Presets and Apply page.
- Sidebar links reach each page. Old product paths redirect to real pages.
- A catch-all route sends bad paths to Overview.

### Docker-like verbs

- API has run and create at `POST /api/koto/v1/run` and `/vms`.
- API has ps and list at `GET /api/koto/v1/ps` and `/vms`.
- API has start, stop, restart, rm, logs, exec, and console per VM.
- API has inspect at `GET /api/koto/v1/vms/:id`.
- Images pull, list, and remove work in UI and API.
- Volumes and networks work in UI and API.
- Create writes a VM record at once. Ack moves the record state.

### Kubernetes-like verbs

- Apply upserts projects, groups, and VMs in one document.
- Scale sets desired replicas with a quota check.
- Reconcile creates and starts VMs to close drift.
- Rollout restarts each replica in a group.
- Cordon and drain work per node.
- Labels and selectors filter nodes and VMs.
- Quotas gate VM create, group create, and scale.
- Events record node, VM, project, group, and command work.
- Watch sends revision updates to UI pages.

### Agent channel

- Admin creates a one-time join token. Life is 15 minutes.
- The join command shows one time with a copy button.
- Join trades the token for a node token. Hashes rest in state.
- Used tokens fail. Expired tokens fail with status 410.
- Agent long-poll waits up to 25 seconds for queued commands.
- Result posts move commands to acked or failed.
- Dispatch prefers the agent queue for agent nodes.
- Stale agent nodes with a direct URL fall back to the direct path.
- Direct failure for an agent node queues the command.
- Heartbeat and VM sync accept the node token.
- Heartbeat cadence is 10 seconds. Lease is 30 seconds.
- VM sync runs on change plus a full sync each 60 seconds.

### Database and watch

- State sits behind one store interface.
- SQLite in WAL mode is the default store.
- Busy timeout is 5000 ms. Writes pass one writer queue.
- Legacy JSON state migrates on first open.
- The old JSON file moves aside with a `.migrated` suffix.
- Each change bumps a global revision. Revision persists.
- `GET /api/koto/v1/watch?since=<rev>` long-polls for changes.
- UI pages reload on watch events. No fast poll loop exists.
- `docs/database.md` holds the etcd and Postgres HA roadmap.
- `docs/node-api.md` holds the node and agent contract.

### Final checks

- Lint and type check pass.
- Tests pass: 48 tests, 0 failures.
- Tests cover join single use, expiry, queue delivery, and ack states.
- Tests cover direct fallback, watch delivery, and apply.
- Tests cover SQLite restart persistence and JSON migration.
- Build passes.
- Live smoke passes in empty state and sample seed state.
- Smoke covers login, password change, 16 pages, and main APIs.
- Smoke covers join token create in both states.

### Command coverage audit

- Audit source is `coffeeinit/koto` commit `4b95fd2`.
- Audit read README and dispatch text through the GitHub API.
- `docs/command-coverage.md` holds the full matrix.
- Each v1 CLI command maps to a UI page, an API route, and a status.
- Each v2 command maps to UI, API, CLI presence, and gap.
- Audit fix: VM list row action buttons exist now.
- Audit fix: pause, unpause, and kill API verbs exist now.
- Audit fix: Images page Push button and API action exist now.
- Main CLI gaps: agent join, agent daemon loop, cluster verbs.
- `docs/agent-communication.md` holds the agent flow diagram.
- Agent traffic is outbound to the Central HTTPS port only.
- No node inbound port is needed for agent nodes.

### Deepen partial commands and live metrics

- Direct routes exist for wait, rename, attach, cp, stats, and top.
- Direct routes exist for build progress and image save, load, search, history, and manifest.
- Direct routes exist for commit, compose state, port-forward, debug, supervisor, and guest agent state.
- Metrics history holds 720 samples per VM and per node.
- Node logs hold 1000 lines per node.
- Heartbeat accepts metrics, vm_metrics, and log_lines fields from the CLI agent.
- VM Metrics tab and Nodes page show history charts.
- Tests pass with 56 tests. Lint and build pass.
- Test script uses a fresh temp database per run.
