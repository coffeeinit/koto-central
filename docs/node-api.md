# Node daemon API contract

Central is the control plane. Each node runs the koto CLI daemon.
Two transports exist. Direct: an operator adds a node by IP address
and Central calls the node daemon API. Agent: the node joins with a
one-time join token and dials out, for nodes behind NAT. The node
daemon can also push heartbeat and VM data to Central.

## Auth

Central sends the node token on each call.

```http
Authorization: Bearer <node-token>
```

The node daemon must check the token on each route.
The token shows one time in Central at node join.
Rotate the token from the Central pairing page.

## Routes Central calls on the node

| Route | Use |
|---|---|
| `GET /health` | Join probe and periodic probe. Return 200 when up. |
| `GET /api/node/status` | Capacity, labels, arch, versions, KVM flag. |
| `POST /api/node/vms` | Create a VM. |
| `POST /api/node/vms/:id/start` | Start a VM. |
| `POST /api/node/vms/:id/stop` | Stop a VM. |
| `POST /api/node/vms/:id/restart` | Restart a VM. |
| `POST /api/node/vms/:id/delete` | Delete a VM. |
| `POST /api/node/vms/:id/resize` | Resize vCPU, memory, or disk. |
| `POST /api/node/vms/:id/snapshot` | Take a snapshot. |
| `POST /api/node/vms/:id/restore` | Restore a snapshot. |
| `POST /api/node/vms/:id/console` | Return a console URL. |
| `POST /api/node/vms/:id/logs` | Return recent VM logs. |
| `POST /api/node/drain` | Drain VMs from the node. |

## Command body

Central sends one JSON body per command.

```json
{
  "command_id": "cmd-abc123",
  "action": "vm.start",
  "target_id": "vm-001"
}
```

Create and resize calls add size fields.

```json
{
  "command_id": "cmd-abc123",
  "action": "vm.create",
  "target_id": "app-01",
  "name": "app-01",
  "region": "mumbai",
  "project": "default",
  "vcpus": 2,
  "memory_megabytes": 4096,
  "disk_gigabytes": 40,
  "image": "ubuntu-24.04"
}
```

## Command response

Return 200 with a detail message on success.
Central marks the command as acked.

```json
{ "ok": true, "detail": "VM app-01 started." }
```

Return a non-200 status with an error on failure.
Central marks the command as failed.

```json
{ "error": "VM app-01 not found." }
```

Console calls return `console_url`.
Log calls return `logs`.

## Node status response

```json
{
  "arch": "x86_64",
  "kvm_available": true,
  "firecracker_version": "v1.19.0",
  "kernel_version": "6.8.0",
  "region": "mumbai",
  "labels": { "pool": "general", "ssd": "true" },
  "capacity": {
    "cpu_cores": 32,
    "memory_total_mib": 65536,
    "memory_used_mib": 8192,
    "disk_total_gib": 1000,
    "disk_used_gib": 100
  }
}
```

## Routes the node calls on Central

Use the node token as a bearer token.

```http
POST /api/koto/v1/nodes/:id/heartbeat
POST /api/koto/v1/nodes/:id/vms
```

Heartbeat body uses the node status shape.
VM sync body holds a `vms` list.
Set `full` to true for a full sync.
Central drops VMs that left the node on a full sync.

```json
{
  "full": true,
  "vms": [
    {
      "resource_id": "vm-001",
      "title": "app-01",
      "status": "Running",
      "health": "Healthy",
      "project": "default",
      "labels": { "app": "web" },
      "vcpus": 2,
      "memory_megabytes": 4096,
      "disk_gigabytes": 40,
      "image": "ubuntu-24.04"
    }
  ]
}
```

## Modes

Single-node mode auto-registers the local node.
The scheduler pins new VMs to the local node.
Multi-node mode adds nodes by IP across regions.
The scheduler spreads VMs by free capacity.
Set mode in Settings, or with `KOTO_CENTRAL_MODE=single|multi`.

## Outbound agent channel

A node behind NAT cannot take inbound calls. It dials out instead.
Transport per node is `agent` (node dials out) or `direct` (Central
dials the node IP). The Nodes page shows the transport and last seen
time for each node.

### Join

An admin creates a one-time join token. Admin auth is required. The
token lives 15 minutes and works one time. Central stores its hash
only. The token and the join command show one time, in the create
response.

```http
POST /api/koto/v1/agent/join-tokens
```

```json
{
  "id": "join-...",
  "token": "koto_join_...",
  "expires_at": "2026-12-19T10:15:00.000Z",
  "ttl_seconds": 900,
  "join_command": "koto agent join --central https://central.example.com --token koto_join_..."
}
```

The operator runs the join command on the node. The agent trades the
join token for a long-life node token:

```http
POST /api/koto/v1/agent/join
```

```json
{
  "token": "koto_join_...",
  "name": "blr-01",
  "region": "mumbai",
  "labels": { "pool": "general" },
  "capacity": {
    "cpu_cores": 32,
    "memory_total_mib": 65536,
    "memory_used_mib": 8192,
    "disk_total_gib": 1000,
    "disk_used_gib": 100
  }
}
```

Response `201`:

```json
{
  "node_id": "node-...",
  "node_token": "koto_node_...",
  "transport": "agent",
  "sync": {
    "heartbeat_interval_seconds": 10,
    "heartbeat_lease_seconds": 30,
    "vm_sync_on_change": true,
    "vm_sync_full_interval_seconds": 60,
    "command_poll_wait_seconds": 25
  }
}
```

Central stores the node token hash only. A used join token returns
401. An expired join token returns 410. A repeat join with a fresh
token for the same agent name and region reuses the node row and
rotates the node token.

### Command queue

The agent long-polls for commands with its node token. The call waits
up to 25 seconds (`?wait=<seconds>`, default 25) and returns at once
when work is queued. Delivery marks each command `sent`. A second poll
does not redeliver it. The poll also sets last seen.

```http
GET /api/koto/v1/agent/commands?wait=25
Authorization: Bearer <node-token>
```

```json
{
  "node_id": "node-...",
  "commands": [
    {
      "id": "cmd-...",
      "command_id": "cmd-...",
      "action": "vm.start",
      "target_type": "vm",
      "target_id": "app-01",
      "status": "sent",
      "payload": {}
    }
  ]
}
```

The agent posts one result per command:

```http
POST /api/koto/v1/agent/commands/:id/result
Authorization: Bearer <node-token>
```

```json
{ "ok": true, "detail": "VM app-01 started." }
```

Console results add `console_url`. Log results add `logs`.
Transitions hold in order: `pending -> sent -> acked` on `ok: true`,
`pending -> sent -> failed` on `ok: false`. A result for a command in
any other state returns 409. A token for another node returns 403.

### Dispatch preference and fallback

- `transport=agent` and the agent was seen in the last 90 seconds:
  queue the command. It stays `pending` until the agent polls it.
- `transport=agent`, agent stale, node also has a direct URL: try the
  direct IP path first. If that call fails, queue for the agent.
- `transport=direct`: Central calls the node daemon API at once, as
  in the routes table above.

### Heartbeat and VM sync with the node token

Agent nodes use the same push routes as direct nodes, with the node
token as bearer token:

```http
POST /api/koto/v1/nodes/:id/heartbeat
POST /api/koto/v1/nodes/:id/vms
```

Cadence: heartbeat each 10 seconds (30 second lease), VM sync on
change plus a full sync each 60 seconds. No one-second sync loop.
Responses carry the `sync` policy and the state `revision`.

### Watch

```http
GET /api/koto/v1/watch?since=<rev>&wait=25
```

Long-poll for state changes. The UI reloads on change instead of
polling fast. See `docs/database.md` for the revision model.
