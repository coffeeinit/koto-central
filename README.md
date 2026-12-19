# koto-central

Central dashboard and API for koto nodes and VMs. Central is the
control plane. Each node runs the koto CLI daemon.

## Run

    bun install
    bun run dev        # Express API + Vite dashboard

Production:

    bun run build
    NODE_ENV=production bun run start

Open `/dashboard/`. Sign in with `admin` / `admin`. A warning banner
stays on each page until you change the password. Set
`KOTO_ADMIN_USER` and `KOTO_ADMIN_PASSWORD` to override the default
credentials. One admin account has full access. There are no roles.

## Pages

- Overview, Nodes, New VM, Virtual Machines, Projects, VM Groups,
  Events and Commands, Cluster Settings, Images and Kernels, Volumes,
  Networking, Snapshots, Presets and Apply, System / About, Tokens
  and Pairing.
- VM detail tabs: Overview, Console, Logs, Metrics, Snapshots,
  Network, Events, Settings, Firecracker, Storage.

## Nodes

Two transports exist. Direct: add a node by IP address and Central
calls its daemon. Agent: create a join token on the Nodes page, copy
the join command, and run it on the node. The agent dials out, so a
node behind NAT needs no inbound port. The contract is in
`docs/node-api.md`.

## Data

Empty state is the default. Sample data loads only with
`KOTO_CENTRAL_SEED=1`. State lives in SQLite in WAL mode
(`.koto-central.db`, or `KOTO_CENTRAL_DB`). Old JSON state files
migrate on first open. See `docs/database.md` for the store
interface, revision and watch model, and the etcd/Postgres HA
roadmap.

Token scopes: `read` can read only, `sync` can read and push node
state, `full` can do all work. List responses show token previews
only. A full token shows one time, in the create or rotate response.
Join tokens and node tokens rest as hashes only.

## Checks

    bun run lint
    bun run test
    bun run build
