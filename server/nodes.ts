// Node control-plane logic. Central is the control plane. Each node runs
// the koto CLI daemon. An operator adds a node by IP address. Central then
// probes the node daemon and the node sends heartbeat and VM sync data.

export type NodeStatus = 'Connected' | 'Stale' | 'Unreachable' | 'Pending';

export interface NodeCapacity {
  cpu_cores: number;
  memory_total_mib: number;
  memory_used_mib: number;
  disk_total_gib: number;
  disk_used_gib: number;
}

export const emptyCapacity = (): NodeCapacity => ({
  cpu_cores: 0,
  memory_total_mib: 0,
  memory_used_mib: 0,
  disk_total_gib: 0,
  disk_used_gib: 0,
});

const HOSTNAME_RE =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const IPV6_RE = /^\[?[0-9a-f:]+\]?$/i;

export function isIpv4(value: string): boolean {
  const parts = value.split('.');
  return (
    parts.length === 4 &&
    parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
  );
}

// Validate an operator-added node address. Private and loopback IPs are
// allowed on purpose: nodes live on operator networks. Cloud metadata and
// link-local addresses stay blocked, so the probe cannot reach them.
export function validateNodeAddress(
  rawHost: unknown,
  rawPort: unknown,
): { valid: true; host: string; port: number; url: string } | { valid: false; error: string } {
  let host = String(rawHost ?? '').trim();
  // Accept a pasted URL and keep only its host and port.
  if (/^https?:\/\//i.test(host)) {
    try {
      const parsed = new URL(host);
      if (parsed.username || parsed.password) {
        return { valid: false, error: 'Node address must not hold credentials.' };
      }
      host = parsed.hostname;
      if (rawPort === undefined || rawPort === '') rawPort = parsed.port || undefined;
    } catch {
      return { valid: false, error: 'Enter a valid node IP address or hostname.' };
    }
  }
  host = host.replace(/^\[|\]$/g, '').toLowerCase();
  const port = rawPort === undefined || rawPort === '' ? 8080 : Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { valid: false, error: 'Port must be between 1 and 65535.' };
  }
  if (!host || /[\s/@?#]/.test(host)) {
    return { valid: false, error: 'Enter a valid node IP address or hostname.' };
  }
  if (host === 'metadata.google.internal' || host.startsWith('169.254.')) {
    return { valid: false, error: 'Metadata and link-local addresses are blocked.' };
  }
  if (isIpv4(host)) {
    const [a, b] = host.split('.').map(Number);
    if (a === 0 || a >= 224) {
      return { valid: false, error: 'Node IP address is not a unicast address.' };
    }
    if (a === 169 && b === 254) {
      return { valid: false, error: 'Metadata and link-local addresses are blocked.' };
    }
  } else if (host.includes(':')) {
    if (!IPV6_RE.test(host) || host.toLowerCase().startsWith('fe80:')) {
      return { valid: false, error: 'Enter a valid node IP address or hostname.' };
    }
  } else if (!HOSTNAME_RE.test(host)) {
    return { valid: false, error: 'Enter a valid node IP address or hostname.' };
  }
  const urlHost = host.includes(':') ? `[${host}]` : host;
  return { valid: true, host, port, url: `http://${urlHost}:${port}` };
}

export function parseLabels(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      const k = key.trim().slice(0, 64);
      if (k) out[k] = String(value).slice(0, 128);
    }
    return out;
  }
  // UI form sends "key=value, key2=value2".
  for (const part of String(raw ?? '').split(',')) {
    const [key, ...rest] = part.split('=');
    const k = (key ?? '').trim().slice(0, 64);
    if (k) out[k] = rest.join('=').trim().slice(0, 128);
  }
  return out;
}

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function parseCapacity(raw: unknown): NodeCapacity {
  const body = (raw ?? {}) as Record<string, unknown>;
  const cap = ((body.capacity ?? body) ?? {}) as Record<string, unknown>;
  return {
    cpu_cores: num(cap.cpu_cores ?? cap.cpus),
    memory_total_mib: num(cap.memory_total_mib ?? cap.memory_mib),
    memory_used_mib: num(cap.memory_used_mib),
    disk_total_gib: num(cap.disk_total_gib ?? cap.disk_gib),
    disk_used_gib: num(cap.disk_used_gib),
  };
}

// Heartbeat age drives status. A fresh heartbeat is Connected. An old one
// is Stale, then Unreachable. No heartbeat keeps the stored status.
export function nodeStatusFromHeartbeat(
  lastHeartbeatAt: string | null | undefined,
  stored: string,
  now = Date.now(),
): NodeStatus {
  if (!lastHeartbeatAt) {
    return stored === 'Connected' || stored === 'Unreachable' ? stored : 'Pending';
  }
  const normalized = lastHeartbeatAt.replace(' ', 'T');
  const ageMs = now - Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(normalized) ? normalized : normalized + 'Z');
  if (!Number.isFinite(ageMs) || ageMs < 0) return 'Connected';
  if (ageMs <= 90_000) return 'Connected';
  if (ageMs <= 300_000) return 'Stale';
  return 'Unreachable';
}

export interface SchedulableNode {
  id: string;
  name: string;
  region: string;
  status: NodeStatus;
  cordoned?: boolean;
  capacity: NodeCapacity;
  allocated: { vcpus: number; memory_megabytes: number; disk_gigabytes: number };
}

export interface ScheduleRequest {
  region: string;
  vcpus: number;
  memory_megabytes: number;
  disk_gigabytes: number;
}

// Pick a Connected node in the region with enough free capacity. Free
// capacity is node capacity minus VM allocation, and minus reported use
// for memory and disk. The least allocated node wins.
export function pickNode(
  nodes: SchedulableNode[],
  request: ScheduleRequest,
): { node: SchedulableNode } | { error: string } {
  const inRegion = nodes.filter((n) => n.region === request.region);
  if (!inRegion.length) return { error: `No nodes in region ${request.region}.` };
  const connected = inRegion.filter((n) => n.status === 'Connected' && !n.cordoned);
  if (!connected.length) return { error: `No connected, uncordoned nodes in region ${request.region}.` };
  const fits = connected.filter((n) => {
    const cap = n.capacity;
    // A node with no capacity report cannot take a scheduled VM.
    if (!cap.cpu_cores || !cap.memory_total_mib || !cap.disk_total_gib) return false;
    const freeCpu = cap.cpu_cores - n.allocated.vcpus;
    const freeMem =
      cap.memory_total_mib - Math.max(n.allocated.memory_megabytes, cap.memory_used_mib);
    const freeDisk = cap.disk_total_gib - Math.max(n.allocated.disk_gigabytes, cap.disk_used_gib);
    return (
      freeCpu >= request.vcpus &&
      freeMem >= request.memory_megabytes &&
      freeDisk >= request.disk_gigabytes
    );
  });
  if (!fits.length) {
    return { error: `No connected node in region ${request.region} has enough free capacity.` };
  }
  fits.sort((a, b) => {
    const score = (n: SchedulableNode) =>
      n.allocated.vcpus / Math.max(1, n.capacity.cpu_cores) +
      n.allocated.memory_megabytes / Math.max(1, n.capacity.memory_total_mib) +
      n.allocated.disk_gigabytes / Math.max(1, n.capacity.disk_total_gib);
    return score(a) - score(b) || a.name.localeCompare(b.name);
  });
  return { node: fits[0] };
}

// Phantom local node. Old builds auto-created a default local-node at
// 127.0.0.1:8080 in single mode, before any node joined. That record is
// not a real node. A record counts as phantom only when it matches the
// default shape, no heartbeat or sighting exists, and no VM sits on it.
// A real joined node never matches: it has a sighting, or another name,
// address, or id.
export interface PhantomCheckHost {
  id: string;
  name: string;
  url?: string;
  ip?: string;
  port?: number;
  status?: string;
  last_seen_at?: string | null;
  last_heartbeat_at?: string | null;
  last_sync_at?: string | null;
}

export function isPhantomLocalNode(
  host: PhantomCheckHost,
  vmNodeIds: ReadonlySet<string> | readonly string[] = [],
): boolean {
  if (host.id !== 'node-local' || host.name !== 'local-node') return false;
  const loopback =
    host.ip === '127.0.0.1' ||
    host.url === 'http://127.0.0.1:8080' ||
    (host.ip === '127.0.0.1' && (host.port === undefined || host.port === 8080));
  if (!loopback) return false;
  if (host.port !== undefined && host.port !== 8080) return false;
  if (host.last_seen_at || host.last_heartbeat_at) return false;
  const ids = vmNodeIds instanceof Set ? vmNodeIds : new Set(vmNodeIds);
  if (ids.has(host.id)) return false;
  return true;
}

export function prunePhantomLocalNodes<T extends PhantomCheckHost>(
  hosts: T[],
  vmNodeIds: ReadonlySet<string> | readonly string[] = [],
): { hosts: T[]; removed: T[] } {
  const removed = hosts.filter((h) => isPhantomLocalNode(h, vmNodeIds));
  if (!removed.length) return { hosts, removed };
  const drop = new Set<T>(removed);
  return { hosts: hosts.filter((h) => !drop.has(h)), removed };
}
