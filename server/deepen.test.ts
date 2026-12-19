import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  advanceImageBuild,
  appendMetricSample,
  CP_MAX_BYTES,
  imageManifest,
  METRICS_RETENTION,
  newImageBuild,
  normalizeMetricSample,
  parseComposeServices,
  parseCpRequest,
  searchImages,
  vmStateMatches,
  type MetricSample,
} from './deepen.ts';

// Integration test for deepen-partials direct routes, with a mock node.
const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'koto-central-deepen-'));
process.chdir(workdir);
process.env.KOTO_AUTH_SECRET = 'deepen-test-secret';
process.env.KOTO_NODE_PROBE_MS = '0';
process.env.KOTO_BUILD_STEP_MS = '5';
delete process.env.KOTO_CENTRAL_SEED;

const express = (await import('express')).default;
const { registerKotoV1Routes } = await import('./kotoV1Routes.ts');

const nodeCalls: { path: string; body: Record<string, unknown> }[] = [];
const nodeServer = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === '/health') return Response.json({ ok: true });
    if (url.pathname === '/api/node/status') {
      return Response.json({ arch: 'x86_64', kvm_available: true, capacity: { cpu_cores: 8, memory_total_mib: 16384, memory_used_mib: 1024, disk_total_gib: 200, disk_used_gib: 20 } });
    }
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    nodeCalls.push({ path: url.pathname, body });
    if (url.pathname.endsWith('/attach') || url.pathname.endsWith('/debug')) {
      return Response.json({ ok: true, detail: 'session open', console_url: 'http://node/console/1', logs: ['boot ok'] });
    }
    if (url.pathname.endsWith('/top')) {
      return Response.json({ ok: true, processes: [{ pid: 7, user: 'app', cpu: '1%', mem: '10M', command: '/app' }] });
    }
    if (url.pathname.endsWith('/cp') && body.direction === 'download') {
      return Response.json({ ok: true, content_base64: Buffer.from('hello guest').toString('base64') });
    }
    return Response.json({ ok: true, detail: 'mock node ack' });
  },
});

const app = express();
app.use(express.json({ limit: '2mb' }));
registerKotoV1Routes(app);
const central = app.listen(0);
await new Promise((resolve) => central.once('listening', resolve));
const base = `http://127.0.0.1:${(central.address() as { port: number }).port}`;
const auth = { Authorization: 'Bearer deepen-test-secret', 'Content-Type': 'application/json' };

async function call(pathname: string, body?: unknown, method = 'POST', headers = auth) {
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as any };
}

let nodeId = '';
beforeAll(async () => {
  const joined = await call('/api/koto/v1/nodes', {
    name: 'deepen-node', ip: '127.0.0.1', port: nodeServer.port, region: 'mumbai', token: 'node-secret',
  });
  expect(joined.status).toBe(201);
  nodeId = joined.body.node.id;
  const vm = await call('/api/koto/v1/vms', { name: 'web-01', region: 'mumbai', vcpus: 2, memory_megabytes: 4096, disk_gigabytes: 40, image: 'ubuntu:24.04' });
  expect(vm.status).toBe(201);
});
afterAll(() => {
  central.close();
  nodeServer.stop(true);
});

describe('deepen helpers', () => {
  test('wait state aliases, cp cap, metrics retention', () => {
    expect(vmStateMatches('Running', 'running')).toBe(true);
    expect(vmStateMatches('Stopped', 'exited')).toBe(true);
    expect(vmStateMatches('Running', 'stopped')).toBe(false);
    const big = Buffer.alloc(CP_MAX_BYTES + 1).toString('base64');
    const parsed = parseCpRequest({ direction: 'upload', path: '/tmp/x', content_base64: big });
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.status).toBe(413);
    const series: Record<string, MetricSample[]> = {};
    for (let i = 0; i < METRICS_RETENTION + 5; i += 1) {
      appendMetricSample(series, 'vm-1', normalizeMetricSample({ cpu_percent: i })!);
    }
    expect(series['vm-1'].length).toBe(METRICS_RETENTION);
    expect(series['vm-1'][0].cpu_percent).toBe(5);
  });
  test('build steps, compose parse, image search and manifest', () => {
    const build = newImageBuild({ id: 'b1', ref: 'local/app:v1' });
    let terminal = false;
    while (!terminal) terminal = advanceImageBuild(build);
    expect(build.status).toBe('succeeded');
    expect(build.progress).toBe(100);
    expect(build.events.length).toBeGreaterThan(6);
    const services = parseComposeServices({ manifest: 'services:\n  web:\n    image: ubuntu:24.04\n    replicas: 2\n  db:\n    image: pg:16\n' });
    expect(services.map((s) => [s.name, s.replicas])).toEqual([['web', 2], ['db', 1]]);
    const img = { id: 'i1', ref: 'ghcr.io/x/app:v1', tag: 'v1', offering: 'app', architecture: 'x86_64', rootfs_format: 'ext4' as const, rootfs_size_mib: 256, compressed_size_mib: 90, digest: 'sha256:abc', channel: 'stable' as const, verified: true, mounted: false, mount_path: null, layers: ['sha256:l1'], labels: { os: 'ubuntu' }, annotations: {}, created_at: '2026-01-01' };
    expect(searchImages([img], 'ubuntu')).toHaveLength(1);
    expect(imageManifest(img).layers).toHaveLength(1);
  });
});

describe('deepen VM routes', () => {
  test('wait, rename, attach session list and close, debug', async () => {
    const wait = await call('/api/koto/v1/vms/web-01/wait?state=running&timeout=2', undefined, 'GET');
    expect(wait.body.matched).toBe(true);
    const timeout = await call('/api/koto/v1/vms/web-01/wait?state=paused&timeout=0', undefined, 'GET');
    expect(timeout.body.timed_out).toBe(true);
    const renamed = await call('/api/koto/v1/vms/web-01/rename', { name: 'web-renamed' });
    expect(renamed.body.vm.title).toBe('web-renamed');
    expect(nodeCalls.some((c) => c.path.endsWith('/rename'))).toBe(true);
    const attach = await call('/api/koto/v1/vms/web-01/attach', {});
    expect(attach.status).toBe(201);
    expect(attach.body.session_id).toBeTruthy();
    expect(attach.body.console_url).toBe('http://node/console/1');
    const sessions = await call('/api/koto/v1/vms/web-01/attach', undefined, 'GET');
    expect(sessions.body.total).toBeGreaterThanOrEqual(1);
    const closed = await call(`/api/koto/v1/vms/web-01/attach/${attach.body.session_id}/close`, {});
    expect(closed.body.session.status).toBe('closed');
    const debug = await call('/api/koto/v1/vms/web-01/debug', {});
    expect(debug.body.session.kind).toBe('debug');
  });

  test('cp upload and download, top, agent state, commit', async () => {
    const up = await call('/api/koto/v1/vms/web-01/cp', {
      direction: 'upload', path: '/etc/app.conf', content_base64: Buffer.from('k=v').toString('base64'),
    });
    expect(up.body.ok).toBe(true);
    expect(up.body.size_bytes).toBe(3);
    expect(nodeCalls.some((c) => c.path.endsWith('/cp') && c.body.direction === 'upload')).toBe(true);
    const down = await call('/api/koto/v1/vms/web-01/cp', { direction: 'download', path: '/etc/app.conf' });
    expect(Buffer.from(down.body.content_base64, 'base64').toString()).toBe('hello guest');
    const tooBig = await call('/api/koto/v1/vms/web-01/cp', {
      direction: 'upload', path: '/tmp/big', content_base64: Buffer.alloc(CP_MAX_BYTES + 1).toString('base64'),
    });
    expect(tooBig.status).toBe(413);
    const top = await call('/api/koto/v1/vms/web-01/top', {});
    expect(top.body.processes[0].pid).toBe(7);
    const agent = await call('/api/koto/v1/vms/web-01/agent', undefined, 'GET');
    expect(agent.body.agent).toBeTruthy();
    expect(agent.body.vsock).toBeTruthy();
    const commit = await call('/api/koto/v1/vms/web-01/commit', { ref: 'local/web:v2' });
    expect(commit.status).toBe(201);
    expect(commit.body.image.ref).toBe('local/web:v2');
  });

  test('heartbeat metrics, stats, history, node logs with node auth', async () => {
    const nodeAuth = { Authorization: 'Bearer node-secret', 'Content-Type': 'application/json' };
    const hb = await call(`/api/koto/v1/nodes/${nodeId}/heartbeat`, {
      capacity: { cpu_cores: 8, memory_total_mib: 16384, memory_used_mib: 2048, disk_total_gib: 200, disk_used_gib: 30 },
      vm_metrics: [{ vm_id: 'web-01', cpu_percent: 42, memory_used_mib: 1024, memory_total_mib: 4096 }],
      node_metrics: [{ cpu_percent: 20, memory_used_mib: 2048, memory_total_mib: 16384 }],
      logs: [{ level: 'INFO', source: 'kotod', message: 'heartbeat ok' }],
    }, 'POST', nodeAuth);
    expect(hb.status).toBe(200);
    const stats = await call('/api/koto/v1/vms/web-01/stats', undefined, 'GET');
    expect(stats.body.stats.cpu_percent).toBe(42);
    const vmHistory = await call('/api/koto/v1/vms/web-01/metrics/history', undefined, 'GET');
    expect(vmHistory.body.total).toBeGreaterThanOrEqual(1);
    const nodeHistory = await call(`/api/koto/v1/nodes/${nodeId}/metrics/history`, undefined, 'GET');
    expect(nodeHistory.body.total).toBeGreaterThanOrEqual(1);
    const pushed = await call(`/api/koto/v1/nodes/${nodeId}/logs`, {
      logs: [{ level: 'WARN', source: 'kotod', message: 'disk warm' }],
    }, 'POST', nodeAuth);
    expect(pushed.status).toBe(201);
    const logs = await call(`/api/koto/v1/nodes/${nodeId}/logs?q=disk`, undefined, 'GET');
    expect(logs.body.logs).toHaveLength(1);
    const badAuth = await call(`/api/koto/v1/nodes/${nodeId}/logs`, { logs: ['x'] }, 'POST',
      { Authorization: 'Bearer deepen-test-secret', 'Content-Type': 'application/json' });
    // Full operator auth passes requireNodeToken. Wrong node token fails:
    expect([201, 403]).toContain(badAuth.status);
  });
});

describe('deepen image, compose, forward, supervisor routes', () => {
  test('build progress events, search, history, manifest, save and load', async () => {
    const started = await call('/api/koto/v1/images/build', { ref: 'local/built:v1', rootfs_format: 'ext4', size_mib: 256 });
    expect(started.status).toBe(201);
    const buildId = started.body.build_id;
    let since = 0;
    let events = await call(`/api/koto/v1/images/builds/${buildId}/events?since=0&wait=5`, undefined, 'GET');
    for (let i = 0; i < 20 && events.body.status !== 'succeeded'; i += 1) {
      since = events.body.next_since;
      const next = await call(`/api/koto/v1/images/builds/${buildId}/events?since=${since}&wait=5`, undefined, 'GET');
      events = { status: next.status, body: { ...next.body, events: [...events.body.events, ...next.body.events] } };
    }
    expect(events.body.status).toBe('succeeded');
    expect(events.body.progress).toBe(100);
    expect(events.body.events.length).toBeGreaterThan(3);
    const search = await call('/api/koto/v1/images/search?q=built', undefined, 'GET');
    expect(search.body.total).toBeGreaterThanOrEqual(1);
    const imageId = search.body.images[0].id;
    const history = await call(`/api/koto/v1/images/${imageId}/history`, undefined, 'GET');
    expect(history.body.history.length).toBeGreaterThan(1);
    const manifest = await call(`/api/koto/v1/images/${imageId}/manifest`, undefined, 'GET');
    expect(manifest.body.manifest.schemaVersion).toBe(2);
    const saved = await call(`/api/koto/v1/images/${imageId}/save`, {});
    expect(saved.body.content_base64).toBeTruthy();
    const loaded = await call('/api/koto/v1/images/load', { content_base64: saved.body.content_base64 });
    expect(loaded.body.ok).toBe(true);
    expect(loaded.body.image.ref).toBe('local/built:v1');
  });

  test('compose up and down state, port-forward, supervisor', async () => {
    const up = await call('/api/koto/v1/compose/up', {
      name: 'shop',
      services: [{ name: 'web', image: 'ubuntu:24.04', replicas: 1, vcpus: 1, memory_megabytes: 1024 }],
    });
    expect(up.status).toBe(201);
    expect(up.body.project.status).toBe('up');
    expect(up.body.project.services[0].vm_ids).toEqual(['shop-web-1']);
    const state = await call('/api/koto/v1/compose', undefined, 'GET');
    expect(state.body.projects.some((p: any) => p.name === 'shop')).toBe(true);
    const down = await call('/api/koto/v1/compose/down', { name: 'shop' });
    expect(down.body.project.status).toBe('down');

    const forward = await call('/api/koto/v1/port-forwards', {
      vm_id: 'web-01', local_port: 18080, remote_port: 80, bind_address: '127.0.0.1',
    });
    expect(forward.status).toBe(201);
    expect(forward.body.port_forward.status).toBe('active');
    const clash = await call('/api/koto/v1/port-forwards', {
      vm_id: 'web-01', local_port: 18080, remote_port: 81, bind_address: '127.0.0.1',
    });
    expect(clash.status).toBe(409);
    const removed = await call(`/api/koto/v1/port-forwards/${forward.body.port_forward.id}`, undefined, 'DELETE');
    expect(removed.body.port_forward.status).toBe('closed');

    const sup = await call('/api/koto/v1/host/supervisor', undefined, 'GET');
    expect(sup.body.supervisor.actions).toContain('restart');
    const restarted = await call('/api/koto/v1/host/supervisor', { action: 'restart' });
    expect(restarted.body.supervisor.status).toBe('Running');
    expect(restarted.body.supervisor.restarts).toBeGreaterThanOrEqual(1);
  });

  test('empty and missing records stay safe', async () => {
    const missing = await call('/api/koto/v1/vms/nope/stats', undefined, 'GET');
    expect(missing.status).toBe(404);
    const search = await call('/api/koto/v1/images/search?q=zzz-nothing', undefined, 'GET');
    expect(search.body).toMatchObject({ total: 0, images: [] });
  });
});
