// Deepen-partials helpers: direct API records for wait, attach, cp, stats,
// top, image build/save/load/search/history/manifest, commit, compose,
// port-forward, debug, supervisor, guest agent, metrics history, node logs.
// Pure helpers live here so deepen.test.ts can test them without HTTP.
import crypto from 'crypto';
import type { OciImageRecord } from './kotoV1Store.ts';

export const METRICS_RETENTION = 720;
export const NODE_LOG_RETENTION = 1000;
export const CP_MAX_BYTES = 1024 * 1024; // 1 MiB decoded cap for vm.cp

export interface MetricSample {
  ts: string;
  cpu_percent: number | null;
  memory_used_mib: number | null;
  memory_total_mib: number | null;
  disk_used_gib: number | null;
  disk_total_gib: number | null;
  net_rx_bytes: number | null;
  net_tx_bytes: number | null;
  load1: number | null;
  source: string;
}

export interface ConsoleSessionRecord {
  id: string;
  vm_id: string;
  kind: 'attach' | 'console' | 'debug';
  status: 'open' | 'closed';
  console_url: string | null;
  logs: unknown;
  command_id: string | null;
  command_status: string | null;
  created_at: string;
  closed_at: string | null;
}

export interface ImageBuildStep {
  name: string;
  status: 'pending' | 'running' | 'done' | 'failed';
  detail: string;
  ts: string | null;
}
export interface ImageBuildEvent {
  seq: number;
  ts: string;
  step: string;
  status: string;
  progress: number;
  message: string;
}
export interface ImageBuildRecord {
  id: string;
  ref: string;
  tag: string;
  context: string;
  dockerfile: string;
  rootfs_format: 'ext4' | 'squashfs';
  size_mib: number;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  progress: number;
  steps: ImageBuildStep[];
  events: ImageBuildEvent[];
  image_id: string | null;
  command_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface ComposeServiceRecord {
  name: string;
  image: string;
  replicas: number;
  vcpus: number;
  memory_megabytes: number;
  disk_gigabytes: number;
  vm_ids: string[];
  status: 'up' | 'down' | 'partial';
  ports?: unknown;
  published_ports?: unknown;
  env?: unknown;
  command?: unknown;
  jailer?: unknown;
}
export interface ComposeProjectRecord {
  name: string;
  status: 'up' | 'down' | 'partial';
  services: ComposeServiceRecord[];
  created_at: string;
  updated_at: string;
  last_action: string;
}

export interface PortForwardRecord {
  id: string;
  vm_id: string;
  node_id: string;
  bind_address: string;
  local_port: number;
  target_host: string;
  remote_port: number;
  protocol: 'tcp' | 'udp';
  status: 'active' | 'closed';
  command_id: string | null;
  created_at: string;
  closed_at: string | null;
}

export interface NodeLogRecord {
  ts: string;
  level: string;
  source: string;
  message: string;
}

export interface SupervisorRecord {
  status: 'Running' | 'Stopped';
  pid: number | null;
  restarts: number;
  last_action: string;
  updated_at: string;
  log: { ts: string; action: string; detail: string }[];
}

export function defaultSupervisor(): SupervisorRecord {
  return { status: 'Stopped', pid: null, restarts: 0, last_action: '', updated_at: '', log: [] };
}

function bytesToMib(v: number | null): number | null {
  return v === null ? null : Math.round((v / 1048576) * 100) / 100;
}

function num(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) && v !== null && v !== undefined && v !== '' ? n : null;
}

// Accept many field spellings from node agents. Unknown fields drop.
export function normalizeMetricSample(raw: unknown, source = 'heartbeat'): MetricSample | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const cap = (r.capacity ?? {}) as Record<string, unknown>;
  const pick = (...keys: string[]) => {
    for (const k of keys) {
      const v = num(r[k] ?? cap[k]);
      if (v !== null) return v;
    }
    return null;
  };
  const sample: MetricSample = {
    ts: typeof r.ts === 'string' && r.ts ? r.ts.slice(0, 40) : new Date().toISOString(),
    cpu_percent: pick('cpu_percent', 'cpu_pct', 'cpu'),
    memory_used_mib: pick('memory_used_mib', 'mem_used_mib', 'memory_used_mb') ?? bytesToMib(pick('mem_used_bytes', 'memory_used_bytes', 'rss_bytes', 'firecracker_rss_bytes', 'supervisor_rss_bytes')),
    memory_total_mib: pick('memory_total_mib', 'mem_total_mib', 'memory_megabytes', 'memory_mib') ?? bytesToMib(pick('mem_total_bytes', 'memory_total_bytes')),
    disk_used_gib: pick('disk_used_gib', 'disk_used_gb'),
    disk_total_gib: pick('disk_total_gib', 'disk_total_gb', 'disk_gigabytes', 'disk_gb'),
    net_rx_bytes: pick('net_rx_bytes', 'rx_bytes', 'net_rx_total_bytes'),
    net_tx_bytes: pick('net_tx_bytes', 'tx_bytes', 'net_tx_total_bytes'),
    load1: pick('load1', 'load_1'),
    source: String(r.source ?? source).slice(0, 32),
  };
  const hasData = Object.entries(sample).some(
    ([k, v]) => k !== 'ts' && k !== 'source' && v !== null,
  );
  return hasData ? sample : null;
}

// Append one sample. Retention caps each series at 720 samples.
export function appendMetricSample(
  series: Record<string, MetricSample[]>,
  key: string,
  sample: MetricSample,
  cap = METRICS_RETENTION,
): MetricSample[] {
  if (!key) return [];
  const list = series[key] ?? (series[key] = []);
  list.push(sample);
  if (list.length > cap) list.splice(0, list.length - cap);
  return list;
}

export function normalizeNodeLogs(raw: unknown): NodeLogRecord[] {
  const items = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const out: NodeLogRecord[] = [];
  for (const item of items.slice(0, 500)) {
    if (typeof item === 'string') {
      if (item.trim()) out.push({ ts: new Date().toISOString(), level: 'INFO', source: 'node', message: item.slice(0, 2000) });
    } else if (item && typeof item === 'object') {
      const r = item as Record<string, unknown>;
      const message = String(r.message ?? r.line ?? r.msg ?? '').slice(0, 2000);
      if (!message) continue;
      out.push({
        ts: typeof r.ts === 'string' && r.ts ? r.ts.slice(0, 40) : new Date().toISOString(),
        level: String(r.level ?? 'INFO').toUpperCase().slice(0, 16),
        source: String(r.source ?? 'node').slice(0, 64),
        message,
      });
    }
  }
  return out;
}

export function appendNodeLogs(
  store: Record<string, NodeLogRecord[]>,
  nodeId: string,
  lines: NodeLogRecord[],
): NodeLogRecord[] {
  const list = store[nodeId] ?? (store[nodeId] = []);
  list.push(...lines);
  if (list.length > NODE_LOG_RETENTION) list.splice(0, list.length - NODE_LOG_RETENTION);
  return list;
}

// VM wait state match. Accepts CLI spellings: running, stopped, paused,
// exited, created. Empty desired state matches any state.
export function vmStateMatches(status: string, desired: string): boolean {
  const want = desired.trim().toLowerCase();
  if (!want) return true;
  const have = status.trim().toLowerCase();
  const aliases: Record<string, string[]> = {
    running: ['running', 'up', 'started'],
    stopped: ['stopped', 'exited', 'down', 'halted', 'not started'],
    exited: ['stopped', 'exited'],
    down: ['stopped', 'exited'],
    halted: ['stopped', 'exited'],
    paused: ['paused'],
    created: ['stopped', 'created', 'not started'],
  };
  return (aliases[want] ?? [want]).includes(have);
}

export type CpDirection = 'upload' | 'download';
export function parseCpRequest(body: Record<string, unknown>):
  | { ok: true; direction: CpDirection; path: string; contentBase64: string; sizeBytes: number; sha256: string }
  | { ok: false; status: number; error: string } {
  const rawDir = String(body.direction ?? (body.content_base64 || body.content ? 'upload' : 'download')).toLowerCase();
  const direction: CpDirection | null =
    ['upload', 'to_vm', 'to-vm', 'push', 'in'].includes(rawDir) ? 'upload'
    : ['download', 'from_vm', 'from-vm', 'pull', 'out'].includes(rawDir) ? 'download'
    : null;
  if (!direction) return { ok: false, status: 400, error: 'direction must be upload or download.' };
  const path = String(body.path ?? body.destination ?? body.source ?? '').trim().slice(0, 512);
  if (!path) return { ok: false, status: 400, error: 'path is required for cp.' };
  if (direction === 'download') {
    return { ok: true, direction, path, contentBase64: '', sizeBytes: 0, sha256: '' };
  }
  let contentBase64 = String(body.content_base64 ?? '').trim();
  if (!contentBase64 && typeof body.content === 'string') {
    contentBase64 = Buffer.from(body.content, 'utf8').toString('base64');
  }
  if (!contentBase64) {
    return { ok: false, status: 400, error: 'content_base64 (or content) is required for cp upload.' };
  }
  if (!/^[A-Za-z0-9+/=\s]+$/.test(contentBase64)) {
    return { ok: false, status: 400, error: 'content_base64 is not valid base64.' };
  }
  const decoded = Buffer.from(contentBase64, 'base64');
  if (decoded.length > CP_MAX_BYTES) {
    return { ok: false, status: 413, error: `cp content exceeds the ${CP_MAX_BYTES} byte (1 MiB) cap.` };
  }
  return {
    ok: true,
    direction,
    path,
    contentBase64: decoded.toString('base64'),
    sizeBytes: decoded.length,
    sha256: crypto.createHash('sha256').update(decoded).digest('hex'),
  };
}

export const BUILD_STEPS = [
  'resolve-context',
  'pull-base',
  'build-rootfs',
  'convert-format',
  'verify-digest',
  'publish',
] as const;

export function newImageBuild(input: {
  id: string;
  ref: string;
  context?: string;
  dockerfile?: string;
  rootfs_format?: string;
  size_mib?: number;
  now?: string;
}): ImageBuildRecord {
  const now = input.now ?? new Date().toISOString();
  const tag = input.ref.includes(':') ? input.ref.split(':').pop() || 'latest' : 'latest';
  const build: ImageBuildRecord = {
    id: input.id,
    ref: input.ref.includes(':') ? input.ref : `${input.ref}:latest`,
    tag,
    context: (input.context ?? '.').slice(0, 512),
    dockerfile: (input.dockerfile ?? '').slice(0, 4096),
    rootfs_format: input.rootfs_format === 'squashfs' ? 'squashfs' : 'ext4',
    size_mib: Math.max(0, Number(input.size_mib) || 0),
    status: 'queued',
    progress: 0,
    steps: BUILD_STEPS.map((name) => ({ name, status: 'pending', detail: '', ts: null })),
    events: [],
    image_id: null,
    command_id: null,
    created_at: now,
    updated_at: now,
  };
  pushBuildEvent(build, 'queued', 'queued', `Build queued for ${build.ref}.`);
  return build;
}

export function pushBuildEvent(build: ImageBuildRecord, step: string, status: string, message: string) {
  build.updated_at = new Date().toISOString();
  build.events.push({
    seq: build.events.length + 1,
    ts: build.updated_at,
    step,
    status,
    progress: build.progress,
    message: message.slice(0, 500),
  });
}

// Advance one build step. Returns true when the build is terminal.
export function advanceImageBuild(build: ImageBuildRecord): boolean {
  if (build.status === 'succeeded' || build.status === 'failed') return true;
  build.status = 'running';
  const idx = build.steps.findIndex((s) => s.status === 'pending' || s.status === 'running');
  if (idx === -1) {
    build.status = 'succeeded';
    build.progress = 100;
    pushBuildEvent(build, 'publish', 'succeeded', `Build succeeded for ${build.ref}.`);
    return true;
  }
  const step = build.steps[idx];
  step.status = 'done';
  step.ts = new Date().toISOString();
  step.detail = `${step.name} complete`;
  build.progress = Math.round(((idx + 1) / build.steps.length) * 100);
  if (idx === build.steps.length - 1) {
    build.status = 'succeeded';
    build.progress = 100;
    pushBuildEvent(build, step.name, 'succeeded', `Build succeeded for ${build.ref}.`);
    return true;
  }
  pushBuildEvent(build, step.name, 'running', `Step ${step.name} complete (${build.progress}%).`);
  return false;
}

export function searchImages(images: OciImageRecord[], q: string): OciImageRecord[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return [...images];
  return images.filter((img) =>
    [img.id, img.ref, img.tag, img.offering, img.digest, img.channel, img.architecture,
      ...Object.entries(img.labels ?? {}).flat()]
      .join(' ')
      .toLowerCase()
      .includes(needle),
  );
}

export function imageManifest(img: OciImageRecord) {
  const layerSize = img.layers.length
    ? Math.round((img.compressed_size_mib * 1024 * 1024) / img.layers.length)
    : 0;
  return {
    schemaVersion: 2,
    mediaType: 'application/vnd.oci.image.manifest.v1+json',
    artifactType: 'application/vnd.koto.rootfs.v1+json',
    ref: img.ref,
    digest: img.digest,
    config: {
      mediaType: 'application/vnd.koto.rootfs.config.v1+json',
      digest: `sha256:${crypto.createHash('sha256').update(JSON.stringify({ ref: img.ref, format: img.rootfs_format, arch: img.architecture })).digest('hex')}`,
      size: 512,
    },
    layers: img.layers.map((digest) => ({
      mediaType: `application/vnd.koto.rootfs.${img.rootfs_format}.v1+tar`,
      digest: digest.startsWith('sha256:') ? digest : `sha256:${digest}`,
      size: layerSize,
    })),
    annotations: { ...(img.annotations ?? {}), 'koto.dev/rootfs-format': img.rootfs_format },
    labels: img.labels ?? {},
    architecture: img.architecture,
    rootfs_format: img.rootfs_format,
    rootfs_size_mib: img.rootfs_size_mib,
    compressed_size_mib: img.compressed_size_mib,
    channel: img.channel,
    verified: img.verified,
    created_at: img.created_at,
  };
}

export function imageHistory(img: OciImageRecord, builds: ImageBuildRecord[] = []) {
  const layers = img.layers.map((digest, i) => ({
    seq: i + 1,
    kind: 'layer',
    digest,
    created_at: img.created_at,
    detail: i === 0 ? 'Base layer' : `Layer ${i + 1}`,
  }));
  const buildRows = builds
    .filter((b) => b.image_id === img.id || b.ref === img.ref)
    .map((b) => ({
      seq: 0,
      kind: 'build',
      digest: img.digest,
      created_at: b.created_at,
      detail: `Build ${b.id} ${b.status} (${b.progress}%)`,
    }));
  return [
    { seq: 0, kind: 'created', digest: img.digest, created_at: img.created_at, detail: `Image ${img.ref} created` },
    ...layers,
    ...buildRows,
  ];
}

// Compose service parse. Accepts a services list, a services map, or a
// small YAML subset: services:\n  web:\n    image: x\n    replicas: 2
export function parseComposeServices(body: Record<string, unknown>): ComposeServiceRecord[] {
  const out: ComposeServiceRecord[] = [];
  const push = (name: string, raw: Record<string, unknown>) => {
    const clean = name.trim().toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 48);
    if (!clean) return;
    out.push({
      name: clean,
      image: String(raw.image ?? '').slice(0, 256),
      replicas: Math.min(20, Math.max(0, Math.floor(Number(raw.replicas ?? raw.scale ?? 1) || 0))),
      vcpus: Math.max(1, Number(raw.vcpus ?? raw.cpus ?? 1) || 1),
      memory_megabytes: Math.max(256, Number(raw.memory_megabytes ?? raw.memory_mib ?? 1024) || 1024),
      disk_gigabytes: Math.max(1, Number(raw.disk_gigabytes ?? raw.disk_gb ?? 10) || 10),
      vm_ids: [],
      status: 'down',
      ...(raw.ports !== undefined ? { ports: raw.ports } : {}),
      ...(raw.published_ports !== undefined ? { published_ports: raw.published_ports } : {}),
      ...(raw.env !== undefined ? { env: raw.env } : raw.env_vars !== undefined ? { env: raw.env_vars } : {}),
      ...(raw.command !== undefined ? { command: raw.command } : {}),
      ...(raw.jailer !== undefined ? { jailer: raw.jailer } : {}),
    });
  };
  const services = body.services;
  if (Array.isArray(services)) {
    for (const raw of services as Record<string, unknown>[]) push(String(raw?.name ?? ''), raw ?? {});
  } else if (services && typeof services === 'object') {
    for (const [name, raw] of Object.entries(services as Record<string, unknown>)) {
      push(name, (raw ?? {}) as Record<string, unknown>);
    }
  }
  if (!out.length && typeof body.manifest === 'string') {
    const text = body.manifest.trim();
    if (text.startsWith('{')) {
      try {
        return parseComposeServices(JSON.parse(text) as Record<string, unknown>);
      } catch {
        return [];
      }
    }
    let current: string | null = null;
    const bag: Record<string, Record<string, unknown>> = {};
    let inServices = false;
    for (const line of text.split('\n')) {
      if (/^services\s*:/.test(line)) { inServices = true; continue; }
      if (!inServices) continue;
      const svc = /^ {2}([A-Za-z0-9_-]+)\s*:\s*$/.exec(line);
      if (svc) { current = svc[1]; bag[current] = {}; continue; }
      const kv = /^ {4,}([A-Za-z0-9_-]+)\s*:\s*(.+)$/.exec(line);
      if (kv && current) bag[current][kv[1]] = kv[2].trim().replace(/^["']|["']$/g, '');
      if (/^\S/.test(line)) inServices = false;
    }
    for (const [name, raw] of Object.entries(bag)) push(name, raw);
  }
  return out;
}

export function statsFromSample(
  vm: { resource_id: string; title: string; status: string; vcpus: number; memory_megabytes: number; disk_gigabytes: number },
  samples: MetricSample[],
) {
  const latest = samples.length ? samples[samples.length - 1] : null;
  return {
    vm_id: vm.resource_id,
    name: vm.title,
    status: vm.status,
    source: latest ? latest.source : 'allocation',
    sampled_at: latest?.ts ?? null,
    samples: samples.length,
    cpu_percent: latest?.cpu_percent ?? null,
    vcpus: vm.vcpus,
    memory_used_mib: latest?.memory_used_mib ?? null,
    memory_total_mib: latest?.memory_total_mib ?? vm.memory_megabytes,
    disk_used_gib: latest?.disk_used_gib ?? null,
    disk_total_gib: latest?.disk_total_gib ?? vm.disk_gigabytes,
    net_rx_bytes: latest?.net_rx_bytes ?? null,
    net_tx_bytes: latest?.net_tx_bytes ?? null,
    load1: latest?.load1 ?? null,
  };
}
