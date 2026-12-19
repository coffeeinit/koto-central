# Agent communication

How a node agent talks to Central. One rule drives the design: the
agent dials out. Central never dials an agent node. The node needs no
inbound port, so it works behind NAT and on private networks.

Direct transport is the other path: Central dials a node IP. This file
covers the agent path. The route contract is in `docs/node-api.md`.
The store and watch model is in `docs/database.md`.

## Diagram

```text
  Operator browser                Central (HTTPS port)              Node (behind NAT)
  ----------------                --------------------              -----------------
        |                                |                                |
        | 1. Create join token           |                                |
        |------------------------------->|                                |
        |   join command, shown once     |  stores token hash, 15 min     |
        |<-------------------------------|                                |
        |                                |                                |
        | 2. Run join command on node    |                                |
        |--------------------------------------------------------------->|
        |                                | 3. POST /agent/join            |
        |                                |<-------------------------------|
        |                                |    {token, name, region,       |
        |                                |     labels, capacity}          |
        |                                | 4. {node_id, node_token}       |
        |                                |------------------------------->|
        |                                |    stores node token hash      |
        |                                |                                |
        |                                | 5. GET /agent/commands?wait=25 |
        |                                |<-------------------------------|
        | 6. VM start in UI              |    long-poll, held open        |
        |------------------------------->|                                |
        |                                | 7. Queued command returns      |
        |                                |------------------------------->|
        |                                |    command state: sent         |
        |                                | 8. Agent runs it locally       |
        |                                | 9. POST .../commands/:id/result|
        |                                |<-------------------------------|
        |                                |    {ok, detail} -> acked       |
        |                                |                                |
        |                                | 10. Heartbeat each 10 s        |
        |                                |<-------------------------------|
        |                                | 11. VM sync on change,         |
        |                                |     full sync each 60 s        |
        |                                |<-------------------------------|
```

All agent traffic is outbound HTTPS from the node to the Central
port. Firewall rule on the node side: allow egress to Central. No
inbound rule. No port forward. No VPN needed for command delivery.

## Join token trade

1. An admin creates a join token in the UI or with
   `POST /api/koto/v1/agent/join-tokens`. Admin auth is required.
2. Central stores the SHA-256 hash only. Life is 15 minutes. Use is
   one time.
3. The response shows the token and the join command one time:
   `koto agent join --central <url> --token <token>`. The Nodes page
   has a copy button for the command.
4. The agent posts the token with its name, region, labels, and
   capacity to `POST /api/koto/v1/agent/join`.
5. Central marks the join token used and returns a long-life
   `node_token` with the `node_id`. Central stores the node token
   hash only. The agent stores the node token on the node.
6. A used token fails with 401. An expired token fails with 410.
   A fresh join for the same agent name and region reuses the node
   row and rotates the node token.

## Command pull (long-poll)

- The agent calls `GET /api/koto/v1/agent/commands?wait=25` with
  `Authorization: Bearer <node-token>`.
- Central holds the call open up to 25 seconds. A queued command
  returns at once. An empty queue returns an empty list at timeout,
  and the agent calls again.
- Delivery moves each command `pending -> sent`. A second poll does
  not redeliver it.
- The agent runs the command on the local daemon, then posts
  `POST /api/koto/v1/agent/commands/:id/result` with
  `{ ok, detail, console_url?, logs? }`.
- `ok: true` moves the command to `acked`. `ok: false` moves it to
  `failed`. A result in any other state returns 409. A token for
  another node returns 403.
- Dispatch prefers this queue for `transport=agent` nodes. A stale
  agent node with a direct URL falls back to the direct IP path, and
  a direct failure queues the command for the agent instead.

## Heartbeat lease

- The agent posts `POST /api/koto/v1/nodes/:id/heartbeat` each
  10 seconds with the node token. Lease length is 30 seconds.
- The long-poll also counts as a sign of life and sets last seen.
- Central sets node status from heartbeat age: Connected, Stale,
  then Unreachable. The Nodes page shows last seen per node.
- No one-second sync loop exists. Lease cadence is 10 to 15 seconds.

## VM sync

- The agent posts `POST /api/koto/v1/nodes/:id/vms` on change: a VM
  starts, stops, or changes size or labels.
- One full sync each 60 seconds repairs drift. A full sync drops
  Central records for VMs that left the node.
- Join, heartbeat, and sync responses carry a `sync` policy object,
  so cadence comes from Central, not from agent constants.

## Single-node local mode

- Cluster Settings picks single mode or multi mode.
  `KOTO_CENTRAL_MODE` overrides the stored value.
- Single mode auto-registers the local node. The scheduler pins new
  VMs to it. Add-node and join-token controls hide in the UI.
- The local node uses direct transport on loopback by default. The
  same command, heartbeat, and sync routes apply.
- Multi mode adds nodes by IP across regions, or by agent join for
  nodes behind NAT. The scheduler spreads VMs by free capacity and
  skips cordoned nodes.

## Security notes

- Join tokens and node tokens rest as hashes in Central state.
- List APIs show token previews only. Full tokens show one time.
- Each agent token reads and acks only its own node queue.
- Run Central behind HTTPS in production. The join command carries
  the Central URL, so the URL in the command is the trust anchor.
