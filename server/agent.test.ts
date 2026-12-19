import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Integration test for the outbound agent channel, watch, docker-like
// verbs, and k8s-like apply/scale/rollout. A mock direct node proves
// the direct fallback path.
const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'koto-central-agent-'));
process.chdir(workdir);
process.env.KOTO_AUTH_SECRET = 'agent-test-admin-secret-value';
process.env.KOTO_NODE_PROBE_MS = '0';
delete process.env.KOTO_CENTRAL_SEED;
delete process.env.KOTO_ADMIN_PASSWORD;

const express = (await import('express')).default;
const { registerKotoV1Routes } = await import('./kotoV1Routes.ts');
const { v1Store } = await import('./kotoV1Store.ts');
const { stateStore } = await import('./stateStore.ts');

const directCalls: string[] = [];
const directNode = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === '/health') return Response.json({ ok: true });
    if (url.pathname === '/api/node/status') {
      return Response.json({
        arch: 'x86_64',
        kvm_available: true,
        capacity: {
          cpu_cores: 16,
          memory_total_mib: 32768,
          memory_used_mib: 0,
          disk_total_gib: 500,
          disk_used_gib: 0,
        },
      });
    }
    directCalls.push(url.pathname);
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    if (String(body.action).endsWith('.logs')) {
      return Response.json({ ok: true, detail: 'logs ready', logs: 'boot ok\nready' });
    }
    if (String(body.action).endsWith('.console')) {
      return Response.json({ ok: true, detail: 'console ready', console_url: 'http://127.0.0.1/console' });
    }
    return Response.json({ ok: true, detail: 'direct node ack' });
  },
});

const app = express();
app.use(express.json());
registerKotoV1Routes(app);
const central = app.listen(0);
await new Promise((resolve) => central.once('listening', resolve));
const address = central.address() as { port: number };
const base = `http://127.0.0.1:${address.port}`;
const admin = {
  Authorization: 'Bearer agent-test-admin-secret-value',
  'Content-Type': 'application/json',
};

async function call(
  pathname: string,
  body?: unknown,
  method = 'POST',
  headers: Record<string, string> = admin,
) {
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {
    status: response.status,
    body: (await response.json().catch(() => ({}))) as any,
  };
}
const bearer = (token: string) => ({
  Authorization: `Bearer ${token}`,
  'Content-Type': 'application/json',
});

let agentNodeId = '';
let agentToken = '';
let directNodeId = '';

beforeAll(async () => {
  const direct = await call('/api/koto/v1/nodes', {
    name: 'direct-01',
    ip: '127.0.0.1',
    port: directNode.port,
    region: 'mumbai',
    token: 'direct-node-token-value',
  });
  expect(direct.status).toBe(201);
  directNodeId = direct.body.node.id;
  expect(direct.body.node.transport).toBe('direct');
});

afterAll(() => {
  central.close();
  directNode.stop(true);
});

describe('agent join', () => {
  test('admin creates a join token shown once with join command', async () => {
    const created = await call('/api/koto/v1/agent/join-tokens', {});
    expect(created.status).toBe(201);
    expect(created.body.join_command).toContain('koto agent join --central ');
    expect(created.body.join_command).toContain(`--token ${created.body.token}`);
    expect(created.body.ttl_seconds).toBe(900);
    // List view has metadata only. No token, no hash.
    const list = await call('/api/koto/v1/agent/join-tokens', undefined, 'GET');
    expect(JSON.stringify(list.body)).not.toContain(created.body.token);
    expect(JSON.stringify(list.body)).not.toContain('token_hash');
    // No auth and read scope cannot create join tokens.
    const noAuth = await call('/api/koto/v1/agent/join-tokens', {}, 'POST', {
      'Content-Type': 'application/json',
    });
    expect(noAuth.status).toBe(401);
    const readTok = await call('/api/koto/v1/pairing/tokens', { label: 'reader', scope: 'read' });
    const readTry = await call(
      '/api/koto/v1/agent/join-tokens',
      {},
      'POST',
      bearer(readTok.body.token),
    );
    expect(readTry.status).toBe(403);
  });

  test('join trades token for node token, hash only at rest', async () => {
    const created = await call('/api/koto/v1/agent/join-tokens', { label: 'blr agent' });
    const joinToken = created.body.token as string;
    const joined = await call(
      '/api/koto/v1/agent/join',
      {
        token: joinToken,
        name: 'agent-01',
        region: 'mumbai',
        labels: { pool: 'general' },
        capacity: {
          cpu_cores: 32,
          memory_total_mib: 65536,
          memory_used_mib: 0,
          disk_total_gib: 1000,
          disk_used_gib: 0,
        },
      },
      'POST',
      { 'Content-Type': 'application/json' },
    );
    expect(joined.status).toBe(201);
    agentNodeId = joined.body.node_id;
    agentToken = joined.body.node_token;
    expect(agentNodeId).toBeTruthy();
    expect(agentToken).toContain('koto_node_');
    expect(joined.body.node.transport).toBe('agent');
    expect(joined.body.node.last_seen_at).toBeTruthy();
    expect(joined.body.sync.heartbeat_interval_seconds).toBe(10);
    expect(joined.body.sync.vm_sync_full_interval_seconds).toBe(60);
    // Plaintext tokens do not sit in state.
    const stateText = JSON.stringify(v1Store.state);
    expect(stateText).not.toContain(joinToken);
    expect(stateText).not.toContain(agentToken);
    // Single use: the same join token fails a second time.
    const again = await call(
      '/api/koto/v1/agent/join',
      { token: joinToken, name: 'agent-02', region: 'mumbai' },
      'POST',
      { 'Content-Type': 'application/json' },
    );
    expect(again.status).toBe(401);
  });

  test('expired join token fails with 410', async () => {
    const created = await call('/api/koto/v1/agent/join-tokens', {});
    const record = v1Store.state.join_tokens.find((r) => r.id === created.body.id);
    expect(record).toBeTruthy();
    record!.expires_at = new Date(Date.now() - 1000).toISOString();
    const joined = await call(
      '/api/koto/v1/agent/join',
      { token: created.body.token, name: 'late-01', region: 'mumbai' },
      'POST',
      { 'Content-Type': 'application/json' },
    );
    expect(joined.status).toBe(410);
  });
});

describe('agent command queue', () => {
  test('dispatch queues for agent, poll delivers once, result acks', async () => {
    const created = await call('/api/koto/v1/run', {
      name: 'agent-vm',
      region: 'mumbai',
      node_id: agentNodeId,
      image: 'ubuntu-24.04',
      vcpus: 2,
      memory_megabytes: 4096,
      disk_gigabytes: 40,
    });
    expect(created.status).toBe(201);
    expect(created.body.command.status).toBe('pending');
    expect(created.body.command.transport).toBe('agent');
    const commandId = created.body.command.id as string;

    // Result before delivery breaks transition order.
    const early = await call(
      `/api/koto/v1/agent/commands/${commandId}/result`,
      { ok: true, detail: 'too soon' },
      'POST',
      bearer(agentToken),
    );
    expect(early.status).toBe(409);

    // Wrong token and admin token cannot read the queue.
    const wrong = await call('/api/koto/v1/agent/commands?wait=0', undefined, 'GET', bearer('nope'));
    expect(wrong.status).toBe(401);
    const asAdmin = await call('/api/koto/v1/agent/commands?wait=0', undefined, 'GET');
    expect(asAdmin.status).toBe(403);

    const poll = await call('/api/koto/v1/agent/commands?wait=0', undefined, 'GET', bearer(agentToken));
    expect(poll.status).toBe(200);
    expect(poll.body.commands.length).toBe(1);
    expect(poll.body.commands[0].action).toBe('vm.create');
    expect(poll.body.commands[0].status).toBe('sent');

    // No redelivery.
    const pollAgain = await call('/api/koto/v1/agent/commands?wait=0', undefined, 'GET', bearer(agentToken));
    expect(pollAgain.body.commands.length).toBe(0);

    const ack = await call(
      `/api/koto/v1/agent/commands/${commandId}/result`,
      { ok: true, detail: 'VM agent-vm created.', console_url: 'http://node/console' },
      'POST',
      bearer(agentToken),
    );
    expect(ack.status).toBe(200);
    expect(ack.body.command.status).toBe('acked');
    expect(ack.body.command.payload.console_url).toBe('http://node/console');

    const repeat = await call(
      `/api/koto/v1/agent/commands/${commandId}/result`,
      { ok: true, detail: 'again' },
      'POST',
      bearer(agentToken),
    );
    expect(repeat.status).toBe(409);

    // VM record moved to Running on ack. Inspect and ps see it.
    const inspect = await call('/api/koto/v1/vms/agent-vm', undefined, 'GET');
    expect(inspect.body.vm.status).toBe('Running');
    expect(inspect.body.node.transport).toBe('agent');
    const ps = await call('/api/koto/v1/ps', undefined, 'GET');
    expect(ps.body.vms.some((v: any) => v.name === 'agent-vm')).toBe(true);
  });

  test('failed result marks command failed', async () => {
    const stop = await call('/api/koto/v1/vms/agent-vm/stop', {});
    expect(stop.body.command.status).toBe('pending');
    const poll = await call('/api/koto/v1/agent/commands?wait=0', undefined, 'GET', bearer(agentToken));
    const commandId = poll.body.commands[0].id;
    const result = await call(
      `/api/koto/v1/agent/commands/${commandId}/result`,
      { ok: false, detail: 'guest did not stop' },
      'POST',
      bearer(agentToken),
    );
    expect(result.body.command.status).toBe('failed');
    expect(result.body.command.detail).toContain('guest did not stop');
  });

  test('long poll wakes on dispatch', async () => {
    const pollPromise = call(
      '/api/koto/v1/agent/commands?wait=10',
      undefined,
      'GET',
      bearer(agentToken),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    const started = Date.now();
    await call('/api/koto/v1/vms/agent-vm/start', {});
    const poll = await pollPromise;
    expect(Date.now() - started).toBeLessThan(5000);
    expect(poll.body.commands.length).toBe(1);
    expect(poll.body.commands[0].action).toBe('vm.start');
    await call(
      `/api/koto/v1/agent/commands/${poll.body.commands[0].id}/result`,
      { ok: true, detail: 'started' },
      'POST',
      bearer(agentToken),
    );
  });

  test('heartbeat and VM sync accept the node token', async () => {
    const heartbeat = await call(
      `/api/koto/v1/nodes/${agentNodeId}/heartbeat`,
      { capacity: { cpu_cores: 32, memory_total_mib: 65536, disk_total_gib: 1000 } },
      'POST',
      bearer(agentToken),
    );
    expect(heartbeat.status).toBe(200);
    expect(heartbeat.body.lease_expires_at).toBeTruthy();
    const sync = await call(
      `/api/koto/v1/nodes/${agentNodeId}/vms`,
      {
        full: false,
        vms: [
          {
            resource_id: 'synced-vm',
            title: 'synced-vm',
            status: 'Running',
            vcpus: 1,
            memory_megabytes: 1024,
            disk_gigabytes: 10,
          },
        ],
      },
      'POST',
      bearer(agentToken),
    );
    expect(sync.status).toBe(200);
    expect(sync.body.created).toBe(1);
    const badSync = await call(
      `/api/koto/v1/nodes/${agentNodeId}/vms`,
      { vms: [] },
      'POST',
      bearer('wrong-token'),
    );
    expect(badSync.status).toBe(401);
  });
});

describe('direct fallback', () => {
  test('direct node dispatch goes over IP and acks', async () => {
    const created = await call('/api/koto/v1/run', {
      name: 'direct-vm',
      region: 'mumbai',
      node_id: directNodeId,
      vcpus: 1,
      memory_megabytes: 1024,
      disk_gigabytes: 10,
    });
    expect(created.body.command.status).toBe('acked');
    expect(created.body.command.transport).toBe('direct');
    expect(directCalls).toContain('/api/node/vms');
    const logs = await call('/api/koto/v1/vms/direct-vm/logs', {});
    expect(logs.body.command.payload.logs).toContain('boot ok');
    const exec = await call('/api/koto/v1/vms/direct-vm/exec', { command: 'uname -a' });
    expect(exec.body.command.status).toBe('acked');
    const rm = await call('/api/koto/v1/vms/direct-vm/rm', { confirm: true });
    expect(rm.body.command.status).toBe('acked');
    const inspect = await call('/api/koto/v1/vms/direct-vm', undefined, 'GET');
    expect(inspect.status).toBe(404);
  });

  test('stale agent with direct URL falls back to direct, then queues', async () => {
    const host = v1Store.state.linked_hosts.find((h) => h.id === agentNodeId)!;
    const oldSeen = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    host.url = `http://127.0.0.1:${directNode.port}`;
    host.last_seen_at = oldSeen;
    host.last_heartbeat_at = oldSeen;
    const viaDirect = await call('/api/koto/v1/vms/agent-vm/restart', {});
    expect(viaDirect.body.command.status).toBe('acked');
    expect(viaDirect.body.command.transport).toBe('direct');

    // Direct path dead and agent stale: queue instead of fail.
    host.url = 'http://127.0.0.1:1';
    host.last_seen_at = oldSeen;
    host.last_heartbeat_at = oldSeen;
    const queued = await call('/api/koto/v1/vms/agent-vm/restart', {});
    expect(queued.body.command.status).toBe('pending');
    expect(queued.body.command.transport).toBe('agent');
    expect(queued.body.command.detail).toContain('Direct path failed');

    // Drain the queue and restore agent-only shape.
    const poll = await call('/api/koto/v1/agent/commands?wait=0', undefined, 'GET', bearer(agentToken));
    for (const command of poll.body.commands) {
      await call(
        `/api/koto/v1/agent/commands/${command.id}/result`,
        { ok: true, detail: 'done' },
        'POST',
        bearer(agentToken),
      );
    }
    host.url = '';
  });
});

describe('watch and desired state', () => {
  test('watch returns at once on change and waits when quiet', async () => {
    const baseline = await call('/api/koto/v1/watch?wait=0', undefined, 'GET');
    const rev = baseline.body.revision as number;
    expect(rev).toBe(stateStore.revision());
    const watchPromise = call(`/api/koto/v1/watch?since=${rev}&wait=10`, undefined, 'GET');
    await new Promise((resolve) => setTimeout(resolve, 100));
    await call('/api/koto/v1/projects', { name: 'watch-proj' });
    const watched = await watchPromise;
    expect(watched.body.changed).toBe(true);
    expect(watched.body.revision).toBeGreaterThan(rev);
    const quiet = await call(
      `/api/koto/v1/watch?since=${watched.body.revision}&wait=0`,
      undefined,
      'GET',
    );
    expect(quiet.body.changed).toBe(false);
  });

  test('apply upserts project, group, and VM; scale and rollout work', async () => {
    const applied = await call('/api/koto/v1/apply', {
      projects: [{ name: 'apply-proj', quota: { max_vms: 10 } }],
      groups: [
        {
          name: 'apply-group',
          project: 'apply-proj',
          region: 'mumbai',
          replicas: 1,
          template: { vcpus: 1, memory_megabytes: 1024, disk_gigabytes: 10, image: 'alpine' },
        },
      ],
      vms: [
        {
          name: 'apply-vm',
          region: 'mumbai',
          node_id: directNodeId,
          project: 'apply-proj',
          vcpus: 1,
          memory_megabytes: 1024,
          disk_gigabytes: 10,
        },
      ],
    });
    expect(applied.body.ok).toBe(true);
    expect(applied.body.applied.projects).toContain('apply-proj');
    expect(applied.body.applied.groups).toContain('apply-group');
    // Idempotent repeat.
    const again = await call('/api/koto/v1/apply', {
      projects: [{ name: 'apply-proj', quota: { max_vms: 20 } }],
      groups: [],
      vms: [],
    });
    expect(again.body.ok).toBe(true);
    const projects = await call('/api/koto/v1/projects', undefined, 'GET');
    expect(
      projects.body.projects.filter((p: any) => p.name === 'apply-proj').length,
    ).toBe(1);

    const groups = await call('/api/koto/v1/groups', undefined, 'GET');
    const group = groups.body.groups.find((g: any) => g.name === 'apply-group');
    const scaled = await call(`/api/koto/v1/groups/${group.id}/scale`, { replicas: 2 });
    expect(scaled.body.group.replicas).toBe(2);
    expect(scaled.body.group.reconcile.pending_actions[0].action).toBe('create');
    const reconciled = await call(`/api/koto/v1/groups/${group.id}/reconcile`, {});
    expect(reconciled.body.commands.length).toBeGreaterThanOrEqual(1);
    const rollout = await call(`/api/koto/v1/groups/${group.id}/rollout`, {});
    expect(rollout.body.ok).toBe(true);
    // Drain any agent queue left by reconcile creates on the agent node.
    const poll = await call('/api/koto/v1/agent/commands?wait=0', undefined, 'GET', bearer(agentToken));
    for (const command of poll.body.commands) {
      await call(
        `/api/koto/v1/agent/commands/${command.id}/result`,
        { ok: true, detail: 'done' },
        'POST',
        bearer(agentToken),
      );
    }
  });
});
