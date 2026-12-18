# Connecting the `koto` Go CLI (`coffeeinit/koto`) to `koto-central`

This UI app uses the official `coffeeinit/koto-central/dashboard` Vue 3 + `frappe-ui` frontend paired with a stateful Express test server (`server.ts` + `server/store.ts`) on port `3000`.

Sign in to the dashboard at `/dashboard/login` using **any email address** and verification code **`123456`**.

---

## Architecture Overview

There are two ways your Go `koto` CLI / host daemon connects with `koto-central`:

1. **CLI -> Central (Push state / manage fleet)**
   Your `koto` CLI authenticates with Central (or uses `KOTO_CLI_TOKEN`) and pushes real Firecracker microVM inventory, status updates, and snapshots to Central, or executes Central RPC methods directly.
2. **Central -> Koto Host API (Dispatch UI actions)**
   When you click **Create Server**, **Start**, **Stop**, **Restart**, **Resize**, **Terminate**, or **Take Snapshot** in the UI, `server.ts` updates state and (when `KOTO_HOST_URL` is configured) forwards the command to your Go `koto` daemon HTTP API.

---

## Mode 1: Local ("Own" Machine)

Run both `koto` and `koto-central` on the same Linux host (or inside Docker/WSL2 with KVM `/dev/kvm`).

### A. Push local `koto` VMs into `koto-central`

If `koto-central` is running locally on `http://127.0.0.1:3000`:

```bash
# Sync local microVM state into the dashboard
curl -X POST http://127.0.0.1:3000/api/koto/v1/sync \
  -H "Content-Type: application/json" \
  -d '{
    "region": "mumbai",
    "vms": [
      {
        "id": "vm-local-01",
        "title": "koto-dev-01",
        "status": "Running",
        "vcpus": 2,
        "memory_mib": 2048,
        "disk_gb": 20,
        "ipv4": "172.24.0.10",
        "ipv6": "fdaa:0:1::101",
        "kernel_id": "vmlinux-6.6.58",
        "image": "Ubuntu 24.04 LTS"
      }
    ]
  }'
```

Or read the dashboard fleet from the CLI:

```bash
curl http://127.0.0.1:3000/api/koto/v1/vms
```

### B. Have UI button clicks trigger your local Go `koto` daemon

Expose an HTTP listener in your Go `koto` binary (e.g. `127.0.0.1:8080`) handling:
- `POST /v1/vms/create`
- `POST /v1/vms/:id/start`
- `POST /v1/vms/:id/stop`
- `POST /v1/vms/:id/restart`
- `POST /v1/vms/:id/resize`
- `POST /v1/vms/:id/terminate`
- `POST /v1/vms/:id/snapshots`

Set in your `.env`:

```env
KOTO_HOST_URL="http://127.0.0.1:8080"
KOTO_HOST_TOKEN="local-dev-secret"
```

---

## Mode 2: Remote (KVM Host <-> Central Control Plane)

When the `koto` Firecracker host runs on a remote bare-metal/VPS Linux box and `koto-central` runs in the cloud (or vice versa):

### A. Secure Transport

Choose one of two recommended transports:
1. **WireGuard Mesh (`fdac::/16` / `fdaa::/16`)**: Bind your remote `koto` daemon HTTP API to its private WireGuard IPv6/IPv4 address (`http://[fdac:0:1::1]:8080`) so it is never exposed on the public internet.
2. **TLS Reverse Proxy (Caddy / Nginx / Cloudflare Tunnel)**: Put HTTPS + bearer authentication in front of `koto`:
   ```caddy
   koto-mumbai.example.com {
     reverse_proxy 127.0.0.1:8080
   }
   ```

### B. Authenticate CLI -> Central Remotely

Set `KOTO_CLI_TOKEN` in Central's environment:

```env
KOTO_CLI_TOKEN="replace-with-strong-random-token"
```

In your Go `koto` CLI (e.g. `koto --central https://your-central-url --token $KOTO_CLI_TOKEN sync`):

```go
req, _ := http.NewRequest("POST", centralURL+"/api/koto/v1/sync", bytes.NewReader(payload))
req.Header.Set("Content-Type", "application/json")
req.Header.Set("Authorization", "Bearer "+cliToken)
```

Or authenticate directly via the Central RPC contract used by the frontend:

1. `POST /api/method/central.api.auth.send_code` `{ "email": "ops@example.com" }`
2. `POST /api/method/central.api.auth.verify_code` `{ "email": "ops@example.com", "code": "123456" }` -> saves `user_id` session cookie
3. `POST /api/v2/method/central.api.servers.registry` `{ "team": "acme-labs" }`
4. `POST /api/v2/method/central.api.servers.create_server` / `start_server` / `stop_server` / `take_snapshot`

### C. Authenticate Central -> Remote `koto` Host

Set on Central:

```env
KOTO_HOST_URL="https://koto-mumbai.example.com"
KOTO_HOST_TOKEN="replace-with-host-secret"
```

Every action triggered from the `koto-central` dashboard forwards `Authorization: Bearer <KOTO_HOST_TOKEN>` in the request header so your remote `koto` daemon can verify requests before calling Firecracker (`koto vm run`, `start`, `stop`, `restart`, `resize`, `snapshot create`).

---

## CLI Command <-> Central RPC Mapping

| `koto` CLI command | Central RPC Method (`/api/v2/method/...`) |
| :--- | :--- |
| `koto vm list` | `central.api.servers.registry` |
| `koto vm run` | `central.api.servers.create_server` |
| `koto vm start <id>` | `central.api.servers.start_server` |
| `koto vm stop <id>` | `central.api.servers.stop_server` |
| `koto vm restart <id>` | `central.api.servers.restart_server` |
| `koto vm resize <id>` | `central.api.servers.resize_server` |
| `koto vm exec <id>` | `central.api.servers.open_console` |
| `koto snapshot create <id>` | `central.api.snapshots.take_snapshot` |
