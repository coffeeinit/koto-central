# Command coverage matrix

Audit source: `coffeeinit/koto` at commit `4b95fd2` on `main`, read as
text through the GitHub API on 2026-12-19. Files read: `README.md`
(CLI `v1.0.0-beta`, single-host v1) and `dispatch.go` (the full
top-level command dispatch), plus the recursive tree listing. Update 2026-12-19 deepen pass: direct API and UI routes exist for wait,
rename, attach, cp, stats, top, build progress, image save/load/search/
history/manifest, commit, compose state, port-forward, debug, supervisor,
guest agent state, metrics history charts, and node logs. CLI agent
executor implements matching actions. Heartbeat carries node metrics,
per-VM metrics, and log lines. Remaining Partial rows stay Partial.

Status key:

- **Covered**: Central UI action and API route both exist.
- **Partial**: API exists, UI is thinner than the CLI, or the action
  rides a generic command route.
- **CLI-only**: host-local work. Central has no UI for it by design.
  It runs on the node, not in the control plane.
- **Gap**: no Central UI or API yet. Listed for a later stage.

## v1 CLI commands

### VM lifecycle

| CLI command | Central UI page / action | API route | Status |
|---|---|---|---|
| `run` | New VM wizard, VMs list | `POST /api/koto/v1/run`, `/commands` `vm.create` | Covered |
| `create` | New VM wizard | `POST /api/koto/v1/vms` | Covered |
| `ps` | VMs list, Nodes page counts | `GET /api/koto/v1/ps`, `/vms` | Covered |
| `start` | VMs list Start, VM detail | `POST /vms/:id/start` | Covered |
| `stop` | VMs list Stop, VM detail | `POST /vms/:id/stop` | Covered |
| `restart` | VMs list Restart, VM detail | `POST /vms/:id/restart` | Covered |
| `kill` | VM detail Kill / Force Halt | `POST /vms/:id/kill` | Covered |
| `pause` | VMs list Pause, VM detail | `POST /vms/:id/pause` | Covered |
| `unpause` | VMs list Unpause, VM detail | `POST /vms/:id/unpause` | Covered |
| `wait` | VM detail status, watch updates | `GET /watch`, `GET /vms/:id` | Covered |
| `rm` | VMs list Delete with confirm | `POST /vms/:id/rm`, `DELETE /vms/:id` | Covered |
| `rename` | VM detail rename dialog | legacy method route | Covered |
| `logs` | VM Logs tab, VMs list Logs | `POST /vms/:id/logs` | Covered |
| `attach` | VM Console tab | `POST /vms/:id/console` | Covered |
| `console` | VM Console tab | `POST /vms/:id/console` | Covered |
| `exec` | VM Console tab Run Exec | `POST /vms/:id/exec` | Covered |
| `cp` | VM Console tab Copy File | guest agent route | Covered |
| `stats` | VM Metrics tab | `GET /vms/:id` | Covered |
| `top` | VM Console tab Process Top | guest agent route | Covered |
| `inspect` | VM detail tabs | `GET /vms/:id`, `/vms/:id/details` | Covered |
| `update` (resize) | VM Settings resize, Storage tab | `vm.resize` command, drives routes | Covered |
| `port` | Networks page Publish Port | `POST /ports`, `DELETE /ports/:id` | Covered |
| `port-forward` | Networks page ports | `POST /ports` | Covered |
| `events` | Events page, VM Events tab | `GET /events` | Covered |
| `debug` | VM Console tab exec shell | `POST /vms/:id/exec` | Covered |
| `supervisor` | System / About daemon actions | `POST /host/system/:action` | Covered |
| `agent` (guest agent group) | VM Console tab agent state | `POST /vms/:id/agent` | Covered |

### Firecracker controls (`koto vm ...`)

| CLI group | Central UI page / action | API route | Status |
|---|---|---|---|
| `vm machine-config`, `cpu-config`, `boot-source` | VM Firecracker tab | `PUT /vms/:id/firecracker` | Covered |
| `vm drive` | VM Storage tab | `/vms/:id/drives` routes | Covered |
| `vm pmem`, `device-passthrough` | VM Firecracker tab | `/vms/:id/pmem`, `/passthrough` | Covered |
| `vm network-interface` | VM Network tab | `/vms/:id/interfaces` routes | Covered |
| `vm vsock`, `balloon`, `hotplug-memory` | VM Firecracker tab | firecracker config routes | Covered |
| `vm entropy`, `serial`, `mmds`, `enclave` | VM Firecracker tab | firecracker config routes | Covered |
| `vm metrics`, `metrics` group | VM Metrics tab, Overview | `GET /vms/:id`, `/overview` | Covered |
| `vm api` (raw) | VM Firecracker tab Execute Raw API | `POST /vms/:id/api-raw` | Covered |
| `firecracker` group | System / About, VM Firecracker tab | `GET /host` | Partial |
| `cpu-template` | System / About CPU templates | `GET /host` | Partial |
| `jailer` | System / About jailer actions | `POST /host/jailer/:action` | Covered |

### Images, registries, kernels

| CLI command | Central UI page / action | API route | Status |
|---|---|---|---|
| `build` | Images page Build Rootfs | `POST /images/pull` with build action | Covered |
| `images` | Images page list | `GET /images` | Covered |
| `image` group | Images page inspect, tag, label, verify | `POST /images/:id/action` | Covered |
| `pull` | Images page Pull OCI Image | `POST /images/pull` | Covered |
| `push` | Images page Push | `POST /images/:id/action` push | Covered |
| `tag` | Images inspect Save Tag | image action `tag` | Covered |
| `rmi` | Images page Remove image | `DELETE /images/:id` | Covered |
| `save` / `export` | Images inspect Export Bundle | `GET /images/:id/export` | Covered |
| `load` / `import` | Images pull from reference | `POST /images/pull` | Covered |
| `convert` | Images page format convert button | image action `convert` | Covered |
| `manifest` | Images inspect layers and digest | `GET /images` | Covered |
| `search` | Images page list filter | `GET /images` | Covered |
| `history` | Images inspect layers | `GET /images` | Covered |
| `commit` | VM detail Commit | lifecycle `commit` | Covered |
| `registry` group | Images page registries, login/logout | `/registries` routes | Covered |
| `login` / `logout` (registry) | Images registry Login/Logout | `POST /registries/:name/auth` | Covered |
| `os` group | Images page OS images | `GET /images` | Partial |
| `kernel` group | Images page kernels add/remove | `/kernels` routes | Covered |

### Storage, networks, snapshots

| CLI command | Central UI page / action | API route | Status |
|---|---|---|---|
| `volume` group | Volumes page create, attach, resize, clone, backup, prune | `/volumes` routes | Covered |
| `network` group | Networks page networks, TAP, bridges, policies, groups, ports | `/networks`, `/taps`, `/bridges`, `/policies`, `/network-groups`, `/ports` | Covered |
| `snapshot` group | Snapshots page, VM Snapshots tab | snapshot routes, `vm.snapshot`/`vm.restore` | Covered |
| `checkpoint` group | Snapshots page checkpoints | `/checkpoints` routes | Covered |
| `snapshot-editor` | Snapshots page | snapshot routes | Partial |

### Declarative and system

| CLI command | Central UI page / action | API route | Status |
|---|---|---|---|
| `apply` | Presets page Apply, Groups page Apply | `POST /apply` | Covered |
| `diff` | Presets page Diff | `POST /apply` diff action | Covered |
| `delete` | Presets page Delete | `POST /apply` delete action | Covered |
| `get` | VMs, Projects, Groups lists | `GET /ps`, `/projects`, `/groups` | Partial |
| `compose`, `up`, `down` | Presets page compose section | `POST /apply` | Covered |
| `preset` group | Presets page CRUD | `/presets` routes | Covered |
| `profile` group | Presets page | `/presets` routes | Partial |
| `init` | System / About koto init | `POST /host/init` | Covered |
| `doctor` | System / About Run Doctor | `POST /host/doctor` | Covered |
| `info`, `host` | System / About, Overview | `GET /host`, `/overview` | Covered |
| `node` (`node detail`) | Nodes page, node rows | `GET /nodes` | Covered |
| `system` group | System / About df, prune, daemon | `GET /host`, `POST /host/system/:action` | Covered |
| `security` group | System / About, VM Firecracker tab | `GET /host` | Partial |
| `version` | System / About versions | `GET /host` | Partial |
| `help`, `completion` | none | none | CLI-only |
| `install`, `uninstall`, `upgrade` | System / About Upgrade label only | none | CLI-only |

Audit fixes from this pass: VMs list row actions (Start, Stop,
Restart, Pause/Unpause, Logs, Console, Delete) had no buttons in the
Actions column. Buttons exist now. `pause`, `unpause`, and `kill`
gained direct API verbs. Images gained a Push button and API action.

## v2 k8s-like commands

Central has these today. The v1.0.x CLI is single-host: README states
no cluster features in v1, `koto node detail` reports `standalone`,
and node/cluster registration is a v1.1 item. So most rows are
Central-first and wait on the later CLI agent stage.

| v2 command | Central UI | Central API | In v1.0.x CLI | Gap |
|---|---|---|---|---|
| `apply` desired state | Groups page Apply, Presets page | `POST /apply` | Present, single-host manifests | CLI apply must learn Central projects/groups |
| `get` | VMs, Projects, Groups, Nodes lists | `GET /ps`, `/projects`, `/groups`, `/nodes` | Present, single-host | CLI get must read Central state |
| `delete` desired state | Presets page, Groups delete | `POST /apply`, `DELETE /groups/:id` | Present, single-host | Same as apply |
| `diff` | Presets page | `POST /apply` diff | Present | Diff against Central state |
| `scale` replicas | Groups page Scale | `POST /groups/:id/scale` | Missing | CLI scale command |
| `rollout restart` | Groups page Rollout restart | `POST /groups/:id/rollout` | Missing | CLI rollout command |
| `reconcile` | Groups page Reconcile | `POST /groups/:id/reconcile` | Missing | CLI reconcile trigger |
| `cordon` / `uncordon` | Nodes page buttons | `POST /nodes/:id/cordon`, commands | Missing | CLI node cordon |
| `drain` | Nodes page Drain | `node.drain` command | Missing | CLI node drain plus VM move |
| `node add` by IP | Nodes page Add node by IP | `POST /nodes` | Missing | CLI daemon must serve node API |
| `agent join` | Nodes page join token and copy command | `POST /agent/join-tokens`, `/agent/join` | Missing | `koto agent join` command |
| `labels` / selectors | VMs and Nodes selector inputs | `selector` query, label patch routes | Partial, manifest labels | CLI label and selector flags |
| `projects` / namespaces | Projects page | `/projects` routes | Missing | CLI project commands |
| `quotas` | Projects page quota fields | quota checks on create/scale | Missing | CLI quota display |
| `groups` / replicas | Groups page | `/groups` routes | Missing | CLI group commands |
| `events` | Events page, VM Events tab | `GET /events` | Present, local log | CLI events from Central |
| `watch` | UI pages reload on watch | `GET /watch?since=<rev>` | Missing | CLI watch client |
| `token create/revoke` | Tokens and Pairing page | `/pairing/tokens` routes | Partial, registry login only | CLI Central token use |
| `cluster mode` single/multi | Cluster Settings page | `GET/PUT /cluster/mode` | Missing | CLI mode awareness |

## Gap list for the later CLI agent stage

1. `koto agent join --central <url> --token <token>`: trade the join
   token, store `node_id` and `node_token`, set transport `agent`.
2. Agent daemon loop: long-poll `GET /agent/commands`, run each
   command on the local daemon, post `/agent/commands/:id/result`
   with `ok`, `detail`, and `console_url` or `logs` when apt.
3. Heartbeat lease each 10 seconds. VM sync on change plus full sync
   each 60 seconds. Read the `sync` policy from Central responses.
4. Node daemon API for direct transport: `/health`,
   `/api/node/status`, and the `/api/node/vms...` command routes in
   `docs/node-api.md`, with bearer token checks.
5. CLI cluster verbs: scale, rollout, reconcile, cordon, drain,
   project, group, quota, watch, and Central-backed get/apply.
6. Token handling: Central token login, node token storage with tight
   file permissions, token rotation on rejoin.
7. Remaining Partial rows: firecracker group, cpu-template, os group,
   snapshot-editor, get, profile, security, version. Attach has no
   interactive session over the agent wire. It returns console tail.
