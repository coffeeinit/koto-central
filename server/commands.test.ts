import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Integration test with a mock node daemon. Central must dispatch the
// command to the node, record status, and gate destructive actions.
const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'koto-central-test-'));
process.chdir(workdir);
process.env.KOTO_AUTH_SECRET = 'test-operator-secret-123456';
process.env.KOTO_NODE_PROBE_MS = '0';
delete process.env.KOTO_CENTRAL_SEED;

const express = (await import('express')).default;
const { registerKotoV1Routes } = await import('./kotoV1Routes.ts');
const { v1Store } = await import('./kotoV1Store.ts');
const { store } = await import('./store.ts');

const nodeCalls: { path: string; body: Record<string, unknown> }[] = [];
const nodeServer = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === '/health') return Response.json({ ok: true });
    if (url.pathname === '/api/node/status') {
      return Response.json({
        arch: 'x86_64',
        kvm_available: true,
        capacity: {
          cpu_cores: 32,
          memory_total_mib: 65536,
          memory_used_mib: 0,
          disk_total_gib: 1000,
          disk_used_gib: 0,
        },
      });
    }
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    nodeCalls.push({ path: url.pathname, body });
    return Response.json({ ok: true, detail: 'mock node ack' });
  },
});

const app = express();
app.use(express.json());
registerKotoV1Routes(app);
const central = app.listen(0);
await new Promise((resolve) => central.once('listening', resolve));
const address = central.address() as { port: number };
const base = `http://127.0.0.1:${address.port}`;
const auth = {
  Authorization: 'Bearer test-operator-secret-123456',
  'Content-Type': 'application/json',
};

async function call(pathname: string, body?: unknown, method = 'POST') {
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: auth,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as any };
}

let nodeId = '';

beforeAll(async () => {
  const joined = await call('/api/koto/v1/nodes', {
    name: 'mock-node',
    ip: '127.0.0.1',
    port: nodeServer.port,
    region: 'mumbai',
    token: 'mock-node-token',
  });
  expect(joined.status).toBe(201);
  expect(joined.body.reachable).toBe(true);
  nodeId = joined.body.node.id;
});

afterAll(() => {
  central.close();
  nodeServer.stop(true);
});

describe('command dispatch', () => {
  test('vm.create dispatches to the node and acks', async () => {
    const result = await call('/api/koto/v1/commands', {
      action: 'vm.create',
      target_id: 'app-01',
      payload: { name: 'app-01', region: 'mumbai', vcpus: 2, memory_megabytes: 4096, disk_gigabytes: 40 },
    });
    expect(result.status).toBe(201);
    expect(result.body.command.status).toBe('acked');
    expect(result.body.node_id).toBe(nodeId);
    expect(nodeCalls.some((c) => c.path === '/api/node/vms')).toBe(true);
  });

  test('destructive vm.delete needs confirm at API level', async () => {
    const blocked = await call('/api/koto/v1/commands', {
      action: 'vm.delete',
      target_id: 'app-01',
    });
    expect(blocked.status).toBe(400);
    const allowed = await call('/api/koto/v1/commands', {
      action: 'vm.delete',
      target_id: 'app-01',
      confirm: true,
    });
    expect(allowed.body.command.status).toBe('acked');
    expect(nodeCalls.some((c) => c.path === '/api/node/vms/app-01/delete')).toBe(true);
  });

  test('command and event history record the work', async () => {
    const commands = await call('/api/koto/v1/commands', undefined, 'GET');
    expect(commands.body.total).toBeGreaterThanOrEqual(2);
    const events = await call('/api/koto/v1/events', undefined, 'GET');
    expect(events.body.events.some((e: any) => e.kind === 'command.acked')).toBe(true);
  });

  test('single mode pins the one real node, no phantom local node', async () => {
    const nodes = await call('/api/koto/v1/nodes', undefined, 'GET');
    expect(nodes.body.nodes.some((n: any) => n.name === 'local-node')).toBe(false);
    const mode = await call('/api/koto/v1/cluster/mode', { mode: 'single' }, 'PUT');
    expect(mode.body.mode).toBe('single');
    expect(mode.body.local_node_id).toBe(nodeId);
    const scheduled = await call('/api/koto/v1/schedule', {
      region: 'anywhere',
      vcpus: 2,
      memory_megabytes: 4096,
      disk_gigabytes: 40,
    });
    expect(scheduled.body.node.id).toBe(nodeId);
    await call('/api/koto/v1/cluster/mode', { mode: 'multi' }, 'PUT');
    const after = await call('/api/koto/v1/nodes', undefined, 'GET');
    expect(after.body.nodes.some((n: any) => n.id === 'node-local')).toBe(false);
  });

  test('startup cleanup deletes never-seen phantom, keeps real node and VM host', async () => {
    const phantom: any = {
      id: 'node-local',
      name: 'local-node',
      url: 'http://127.0.0.1:8080',
      ip: '127.0.0.1',
      port: 8080,
      region: 'local',
      labels: { 'koto.io/mode': 'single' },
      token: 'phantom-token',
      token_preview: '',
      mode: 'local',
      transport: 'direct',
      status: 'Pending',
      firecracker_version: '',
      kernel_version: '',
      arch: '',
      kvm_available: false,
      last_seen_at: null,
      last_heartbeat_at: null,
      last_sync_at: null,
      last_check_error: null,
    };
    v1Store.state.linked_hosts.unshift(phantom);
    // A VM on the phantom keeps it for now.
    const vm: any = { resource_id: 'phantom-vm', name: 'phantom-vm', node_id: 'node-local' };
    store.state.servers.push(vm);
    registerKotoV1Routes(express());
    expect(v1Store.state.linked_hosts.some((h) => h.id === 'node-local')).toBe(true);
    // No VM and no heartbeat: startup cleanup deletes it. The real
    // joined node stays.
    store.state.servers = store.state.servers.filter((x) => x.resource_id !== 'phantom-vm');
    registerKotoV1Routes(express());
    expect(v1Store.state.linked_hosts.some((h) => h.id === 'node-local')).toBe(false);
    expect(v1Store.state.linked_hosts.some((h) => h.id === nodeId)).toBe(true);
  });
});
