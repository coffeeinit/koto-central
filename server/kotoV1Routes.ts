import { type Express, type NextFunction, type Request, type Response } from 'express';
import {
  getAuthorizedIdentity,
  getAuthorizedScope,
  getBearerSecret,
  timingSafeStringEqual,
  isSafeHttpUrl,
  isScopeAllowed,
  requireCookieOriginProtection,
} from './kotoAuth.ts';
import {
  createDefaultVmConfig,
  generateOpaqueToken,
  maskToken,
  replaceNodeSyncedImages,
  v1Store,
  type OciImageRecord,
} from './kotoV1Store.ts';
import { PLAN_CATALOG, REGIONS, SERVER_CAPABILITIES, store, TEAM_NAME, type StoredServer } from './store.ts';
import {
  emptyCapacity,
  nodeStatusFromHeartbeat,
  parseCapacity,
  parseLabels,
  pickNode,
  isPhantomLocalNode,
  prunePhantomLocalNodes,
  validateNodeAddress,
  type NodeCapacity,
} from './nodes.ts';
import {
  commandGate,
  commandIsDone,
  commandPhase,
  matchesSelector,
  parseProjectQuota,
  quotaError,
  reconcileGroup,
  resolveMode,
  type CommandRecord,
  type EventRecord,
  type ProjectRecord,
  type VmGroupRecord,
} from './cluster.ts';
import {
  agentSeenFresh,
  applyCommandResult,
  commandResultFromBody,
  normalizeVmPorts,
  vmCreateArgs,
  vmIpv4FromSync,
  CommandWaiters,
  consumeJoinToken,
  createJoinToken,
  hashToken,
  JOIN_TOKEN_TTL_MS,
  nodeTransport,
  pruneJoinTokens,
  takeQueuedCommands,
  tokenMatchesHash,
  AGENT_POLL_MAX_WAIT_MS,
  HEARTBEAT_LEASE_SECONDS,
  syncPolicy,
} from './agent.ts';
import { stateStore } from './stateStore.ts';
import {
  advanceImageBuild,
  appendMetricSample,
  appendNodeLogs,
  CP_MAX_BYTES,
  imageHistory,
  imageManifest,
  newImageBuild,
  normalizeMetricSample,
  normalizeNodeLogs,
  parseComposeServices,
  parseCpRequest,
  searchImages,
  statsFromSample,
  vmStateMatches,
  type ComposeProjectRecord,
  type ConsoleSessionRecord,
  type ImageBuildRecord,
} from './deepen.ts';

function nowStr(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

function findServer(id: string): StoredServer | undefined {
  return store.state.servers.find((s) => s.resource_id === id || s.name === id);
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let val = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    val = ((val << 8) | n) >>> 0;
  }
  return val;
}

function parseIpv4Cidr(cidr: string): { net: number; mask: number; prefix: number } | null {
  const [ipStr, prefixStr] = cidr.split('/');
  const ip = ipv4ToInt(ipStr);
  if (ip === null) return null;
  const prefix = prefixStr === undefined ? 32 : Number(prefixStr);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return { net: (ip & mask) >>> 0, mask, prefix };
}

function validateFirewallRule(ruleStr: string, networkSubnet?: string): { valid: boolean; normalized?: string; error?: string } {
  const trimmed = ruleStr.trim().replace(/\s+/g, ' ');
  const m = /^(allow|deny)\s+(tcp|udp)\s+(\d{1,5})(?:\s+to\s+(\S+))?$/i.exec(trimmed);
  if (!m) {
    return {
      valid: false,
      error: 'Rule must follow syntax: allow|deny tcp|udp PORT [to DESTINATION-CIDR]',
    };
  }
  const action = m[1].toLowerCase();
  const proto = m[2].toLowerCase();
  const port = Number(m[3]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { valid: false, error: 'Port must be between 1 and 65535.' };
  }
  const dest = m[4] || networkSubnet || '';
  if (dest) {
    const parsedDest = parseIpv4Cidr(dest);
    if (!parsedDest) {
      return { valid: false, error: `Invalid destination CIDR '${dest}'.` };
    }
    if (networkSubnet && dest !== '0.0.0.0/0') {
      const parsedNet = parseIpv4Cidr(networkSubnet);
      if (parsedNet) {
        const inside = parsedDest.prefix >= parsedNet.prefix && ((parsedDest.net & parsedNet.mask) >>> 0) === parsedNet.net;
        if (!inside) {
          return {
            valid: false,
            error: `Destination CIDR '${dest}' must be inside network subnet '${networkSubnet}'.`,
          };
        }
      }
    }
  }
  return {
    valid: true,
    normalized: dest ? `${action} ${proto} ${port} to ${dest}` : `${action} ${proto} ${port}`,
  };
}

function requireAuth(req: Request, res: Response, next: NextFunction) {
  const scope = getAuthorizedScope(req);
  if (!scope || !getAuthorizedIdentity(req)) {
    res.status(401).json({ error: 'Authentication required (Koto URL + secret or Central bearer token).' });
    return;
  }
  if (!isScopeAllowed(scope, req.method, req.path)) {
    res.status(403).json({ error: `Token scope '${scope}' cannot do this work.` });
    return;
  }
  next();
}

// Pairing reads return previews only. A full token shows one time, in the
// create or rotate response, and never in a list response.
function publicToken<T extends { token: string }>(
  record: T,
): Omit<T, 'token' | 'token_hash'> {
  const { token: _token, token_hash: _tokenHash, ...rest } = record as T & {
    token_hash?: string;
  };
  return rest;
}

// The agent join route is the one v1 route with no Central credential:
// the one-time join token in the body is the credential. Every other
// route keeps the normal auth and origin checks.
function isAgentJoinRequest(req: Request): boolean {
  const path = req.path.startsWith('/api/koto/v1/')
    ? req.path.slice('/api/koto/v1'.length)
    : req.path;
  return req.method.toUpperCase() === 'POST' && path === '/agent/join';
}

export function registerKotoV1Routes(app: Express) {
  // Secure all /api/koto/v1/* endpoints (session + CSRF origin protection).
  // POST /agent/join is exempt: its one-time join token is the credential,
  // and the handler checks it before it creates anything.
  app.use('/api/koto/v1', (req: Request, res: Response, next: NextFunction) => {
    if (isAgentJoinRequest(req)) return next();
    return requireAuth(req, res, () => requireCookieOriginProtection(req, res, next));
  });

  // Long-poll waiters for the agent command queue, keyed by node id.
  const commandWaiters = new CommandWaiters();

  // Startup cleanup. Old builds auto-created a phantom local-node at
  // 127.0.0.1:8080. Delete that record when no heartbeat and no VM
  // exists for it. Real joined nodes stay untouched. No default node
  // is created at startup or in single mode.
  {
    const vmNodeIds = new Set(
      store.state.servers.map((vm) => vm.node_id).filter((id): id is string => Boolean(id)),
    );
    const pruned = prunePhantomLocalNodes(v1Store.state.linked_hosts, vmNodeIds);
    if (pruned.removed.length) {
      v1Store.state.linked_hosts = pruned.hosts;
      v1Store.save();
    }
  }

  // Canonical VM sync fields for list and detail responses. ip, ipv4,
  // and public_ipv4 hold the same value. ports holds structured
  // [{host, guest, protocol, host_ip?, host_port, guest_port}] and
  // published_ports holds ["8080->80/tcp"] strings.
  function vmSyncFields(server: StoredServer) {
    const ipv4 = server.ipv4 ?? server.public_ipv4 ?? null;
    const normalized = normalizeVmPorts(server.ports, server.published_ports) ?? {
      ports: [],
      published_ports: [],
    };
    const imageRef = server.image_ref || server.image_title || '';
    return {
      ip: ipv4,
      ipv4,
      public_ipv4: ipv4,
      ports: normalized.ports,
      published_ports: normalized.published_ports,
      image_ref: imageRef,
      image: imageRef,
    };
  }
  function publicVm(server: StoredServer) {
    return { ...server, ...vmSyncFields(server) };
  }

  // Image response shape. vm_count counts real VMs on the same node
  // with an exact image ref match. instances is a compat alias.
  function publicImage(img: OciImageRecord) {
    const candidates = new Set(
      [img.ref, img.name, img.name && img.tag ? `${img.name}:${img.tag}` : '']
        .filter(Boolean)
        .map((x) => String(x).toLowerCase()),
    );
    const matching = store.state.servers.filter((vm) => {
      if (img.node_id && vm.node_id !== img.node_id) return false;
      const refs = [vm.image_ref, vm.image_title, vm.image_offering]
        .filter(Boolean)
        .map((x) => String(x).toLowerCase());
      return refs.some((ref) => candidates.has(ref));
    });
    const host = img.node_id
      ? v1Store.state.linked_hosts.find((h) => h.id === img.node_id)
      : undefined;
    return {
      ...img,
      name: img.name ?? img.offering,
      registry: img.registry ?? '',
      size_bytes: img.size_bytes ?? null,
      node_id: img.node_id ?? null,
      node_name: img.node_name ?? host?.name ?? null,
      source: img.source ?? 'central',
      synced_at: img.synced_at ?? null,
      vm_count: matching.length,
      instances: matching.length,
      vm_ids: matching.map((vm) => vm.resource_id),
    };
  }

  function centralUrl(req: Request): string {
    if (v1Store.state.central_url_override) return v1Store.state.central_url_override;
    const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
    const hostHeader =
      (req.headers['x-forwarded-host'] as string) || req.get('host') || '127.0.0.1:3000';
    return `${proto}://${hostHeader}`;
  }

  // =========================================================================
  // 1. Bidirectional Pairing: Central URL + Central Tokens <-> Host URL + Token
  // =========================================================================
  app.get('/api/koto/v1/pairing', (req: Request, res: Response) => {
    const detectedUrl = centralUrl(req);
    res.json({
      detected_central_url: detectedUrl,
      central_url: v1Store.state.central_url_override || detectedUrl,
      central_url_override: v1Store.state.central_url_override,
      tokens: v1Store.state.central_tokens.map(publicToken),
      hosts: v1Store.state.linked_hosts.map(publicToken),
    });
  });

  app.put('/api/koto/v1/pairing/central-url', (req: Request, res: Response) => {
    const url = String(req.body?.central_url || '').trim().replace(/\/+$/, '');
    if (url && !isSafeHttpUrl(url).valid) {
      res.status(400).json({ error: 'Central URL must be a valid http:// or https:// URL' });
      return;
    }
    v1Store.state.central_url_override = url;
    v1Store.save();
    res.json({ ok: true, central_url_override: url });
  });

  app.post('/api/koto/v1/pairing/tokens', (req: Request, res: Response) => {
    const label = String(req.body?.label || 'koto CLI token').trim();
    const scope = (['full', 'sync', 'read'].includes(String(req.body?.scope))
      ? String(req.body?.scope)
      : 'full') as 'full' | 'sync' | 'read';
    const token = generateOpaqueToken('koto_ct');
    const rec = {
      id: `tok-${Date.now().toString(36)}`,
      label,
      token,
      token_preview: maskToken(token),
      scope,
      created_at: nowStr(),
      last_used_at: null,
    };
    v1Store.state.central_tokens.unshift(rec);
    v1Store.save();
    res.json(rec);
  });

  app.delete('/api/koto/v1/pairing/tokens/:id', (req: Request, res: Response) => {
    v1Store.state.central_tokens = v1Store.state.central_tokens.filter((t) => t.id !== req.params.id);
    v1Store.save();
    res.json({ ok: true });
  });

  app.post('/api/koto/v1/pairing/hosts', (req: Request, res: Response) => {
    const name = String(req.body?.name || '').trim() || `koto-host-${v1Store.state.linked_hosts.length + 1}`;
    const url = String(req.body?.url || '').trim().replace(/\/+$/, '');
    const check = isSafeHttpUrl(url);
    if (!check.valid || !check.parsed) {
      res.status(400).json({ error: check.reason || 'Invalid Host URL' });
      return;
    }
    const providedToken = String(req.body?.token || '').trim();
    const token = providedToken || generateOpaqueToken('koto_ht');
    const isLocal = ['127.0.0.1', 'localhost', '::1'].includes(check.parsed.hostname);
    const link = check.parsed.hostname.startsWith('fd')
      ? 'wireguard'
      : check.parsed.protocol === 'https:'
        ? 'https'
        : 'http';

    const host = {
      id: `host-${Date.now().toString(36)}`,
      name,
      url,
      token,
      token_preview: maskToken(token),
      mode: (isLocal ? 'local' : 'remote') as 'local' | 'remote',
      transport: 'direct' as const,
      link,
      last_seen_at: null,
      status: 'Pending' as const,
      firecracker_version: 'v1.19.0-dev',
      kernel_version: '6.8.0-49-generic',
      arch: 'x86_64',
      kvm_available: true,
      last_sync_at: null,
      last_check_error: null,
    };
    v1Store.state.linked_hosts.unshift(host);
    v1Store.save();
    res.json({ ...publicToken(host), token: host.token });
  });

  app.post('/api/koto/v1/pairing/hosts/:id/rotate-token', (req: Request, res: Response) => {
    const h = v1Store.state.linked_hosts.find((x) => x.id === req.params.id);
    if (!h) {
      res.status(404).json({ error: 'Host not found' });
      return;
    }
    h.token = generateOpaqueToken('koto_ht');
    h.token_hash = undefined;
    h.token_preview = maskToken(h.token);
    v1Store.save();
    res.json({ ...publicToken(h), token: h.token });
  });

  app.post('/api/koto/v1/pairing/hosts/:id/verify', async (req: Request, res: Response) => {
    const h = v1Store.state.linked_hosts.find((x) => x.id === req.params.id);
    if (!h) {
      res.status(404).json({ error: 'Host not found' });
      return;
    }
    const check = isSafeHttpUrl(h.url);
    if (!check.valid) {
      res.status(400).json({ error: check.reason });
      return;
    }
    // Attempt live probe when reachable; gracefully mark status
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 1800);
      const r = await fetch(`${h.url}/health`, {
        headers: h.token ? { Authorization: `Bearer ${h.token}` } : {},
        signal: controller.signal,
      });
      clearTimeout(t);
      if (r.ok) {
        h.status = 'Connected';
        h.last_check_error = null;
        h.last_sync_at = nowStr();
      } else {
        h.status = 'Unreachable';
        h.last_check_error = `HTTP ${r.status} from ${h.url}/health`;
      }
    } catch {
      // Built-in local loopback fallback simulation when testing UI standalone
      if (h.mode === 'local' && h.id === 'host-local') {
        h.status = 'Connected';
        h.last_check_error = null;
        h.last_sync_at = nowStr();
      } else {
        h.status = 'Unreachable';
        h.last_check_error = `Could not connect to ${h.url}/health (start your Go koto daemon or check tunnel)`;
      }
    }
    v1Store.save();
    res.json(publicToken(h));
  });

  app.delete('/api/koto/v1/pairing/hosts/:id', (req: Request, res: Response) => {
    v1Store.state.linked_hosts = v1Store.state.linked_hosts.filter((x) => x.id !== req.params.id);
    v1Store.save();
    res.json({ ok: true });
  });


  // =========================================================================
  // 1b. Nodes (machines per region) and VMs (list only, many per node)
  // =========================================================================
  // A node is one linked koto host machine. A region can hold many nodes,
  // and one node can hold many VMs, so VMs are a flat paginated list and
  // nodes are grouped by region. VMs map to a node by node_id first, then
  // by region, then to a synthetic region node until a host links.
  function nodeSummaries() {
    const servers = store.state.servers;
    const hosts = v1Store.state.linked_hosts;
    const regionMeta = new Map(REGIONS.map((r) => [r.name, r]));
    const nodeIdFor = (server: StoredServer): string => {
      if (server.node_id && hosts.some((h) => h.id === server.node_id)) return server.node_id;
      const byRegion = hosts.find((h) => h.region && h.region === server.region);
      return byRegion ? byRegion.id : `region:${server.region}`;
    };
    const blank = () => ({ vm_count: 0, running_count: 0, stopped_count: 0, vcpus: 0, memory_megabytes: 0, disk_gigabytes: 0 });
    const totals = new Map<string, ReturnType<typeof blank>>();
    for (const server of servers) {
      const id = nodeIdFor(server);
      const total = totals.get(id) ?? blank();
      total.vm_count += 1;
      if (server.status === 'Running') total.running_count += 1;
      if (server.status === 'Stopped') total.stopped_count += 1;
      total.vcpus += server.vcpus || 0;
      total.memory_megabytes += server.memory_megabytes || 0;
      total.disk_gigabytes += server.disk_gigabytes || 0;
      totals.set(id, total);
    }
    const nodes = hosts.map((h) => {
      const region = h.region || '';
      const meta = regionMeta.get(region);
      return {
        id: h.id, name: h.name, url: h.url, mode: h.mode,
        transport: nodeTransport(h.transport),
        link: h.link ?? h.transport,
        last_seen_at: h.last_seen_at ?? h.last_heartbeat_at ?? null,
        status: nodeStatusFromHeartbeat(h.last_heartbeat_at, h.status), region,
        ip: h.ip ?? '', port: h.port ?? null,
        labels: h.labels ?? {},
        capacity: h.capacity ?? emptyCapacity(),
        last_heartbeat_at: h.last_heartbeat_at ?? null,
        cordoned: Boolean(h.cordoned),
        draining: Boolean(h.draining),
        region_display_name: meta?.display_name ?? region,
        country_code: meta?.country_code ?? null,
        latitude: meta?.latitude ?? null, longitude: meta?.longitude ?? null,
        arch: h.arch, kvm_available: h.kvm_available,
        firecracker_version: h.firecracker_version, kernel_version: h.kernel_version,
        last_sync_at: h.last_sync_at, last_check_error: h.last_check_error,
        ...(totals.get(h.id) ?? blank()),
      };
    });
    for (const [id, total] of totals) {
      if (!id.startsWith('region:')) continue;
      const region = id.slice('region:'.length);
      const meta = regionMeta.get(region);
      nodes.push({
        id, name: meta?.display_name ?? region, url: '', mode: 'remote' as const,
        transport: 'direct' as const, link: 'http', last_seen_at: null,
        status: 'Pending' as const, region,
        ip: '', port: null, labels: {}, capacity: emptyCapacity(), last_heartbeat_at: null, cordoned: false, draining: false,
        region_display_name: meta?.display_name ?? region,
        country_code: meta?.country_code ?? null,
        latitude: meta?.latitude ?? null, longitude: meta?.longitude ?? null,
        arch: '', kvm_available: false, firecracker_version: '', kernel_version: '',
        last_sync_at: null, last_check_error: 'No linked host for this region yet',
        ...total,
      });
    }
    nodes.sort((a, b) => a.region.localeCompare(b.region) || a.name.localeCompare(b.name));
    return { nodes, nodeIdFor };
  }

  app.get('/api/koto/v1/nodes', (req: Request, res: Response) => {
    const selector = String(req.query.selector ?? '');
    const { nodes: allNodes } = nodeSummaries();
    const nodes = allNodes.filter((n) => matchesSelector(n.labels, selector));
    const regions = [...new Set(nodes.map((n) => n.region).filter(Boolean))].map((region) => {
      const inRegion = nodes.filter((n) => n.region === region);
      return {
        region,
        display_name: inRegion[0]?.region_display_name ?? region,
        country_code: inRegion[0]?.country_code ?? null,
        latitude: inRegion[0]?.latitude ?? null,
        longitude: inRegion[0]?.longitude ?? null,
        node_count: inRegion.length,
        vm_count: inRegion.reduce((sum, n) => sum + n.vm_count, 0),
        running_count: inRegion.reduce((sum, n) => sum + n.running_count, 0),
      };
    });
    res.json({ nodes, regions });
  });

  app.get('/api/koto/v1/vms', (req: Request, res: Response) => {
    const { nodes, nodeIdFor } = nodeSummaries();
    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    const q = String(req.query.q ?? '').toLowerCase();
    const nodeFilter = String(req.query.node ?? '');
    const regionFilter = String(req.query.region ?? '');
    const statusFilter = String(req.query.status ?? '');
    const selector = String(req.query.selector ?? '');
    const projectFilter = String(req.query.project ?? '');
    const limit = Math.min(500, Math.max(1, Number(req.query.limit ?? 100) || 100));
    const offset = Math.max(0, Number(req.query.offset ?? 0) || 0);
    const all = store.state.servers
      .map((server) => {
        const nodeId = nodeIdFor(server);
        const node = nodeById.get(nodeId);
        return {
          id: server.resource_id,
          resource_id: server.resource_id, name: server.name, title: server.title,
          status: server.status, region: server.region,
          node_id: nodeId, node_name: node?.name ?? '',
          vcpus: server.vcpus, memory_megabytes: server.memory_megabytes,
          memory_mib: server.memory_megabytes,
          disk_gigabytes: server.disk_gigabytes, disk_gb: server.disk_gigabytes,
          ...vmSyncFields(server),
          public_ipv6: server.public_ipv6, ipv6: server.public_ipv6,
          ipv6_address: server.ipv6_address,
          image_title: server.image_title, image_offering: server.image_offering,
          creation: server.creation, state_observed_at: server.state_observed_at,
          project: server.project ?? 'default', group_id: server.group_id ?? '',
          labels: server.labels ?? {}, health: server.health ?? 'Unknown',
        };
      })
      .filter((vm) =>
        (!nodeFilter || vm.node_id === nodeFilter) &&
        (!regionFilter || vm.region === regionFilter) &&
        (!statusFilter || vm.status === statusFilter) &&
        (!projectFilter || vm.project === projectFilter) &&
        matchesSelector(vm.labels, selector) &&
        (!q || `${vm.title} ${vm.name} ${vm.resource_id} ${vm.node_name} ${vm.region}`.toLowerCase().includes(q)))
      .sort((a, b) => a.region.localeCompare(b.region) || a.node_name.localeCompare(b.node_name) || a.title.localeCompare(b.title));
    res.json({ team: TEAM_NAME, vms: all.slice(offset, offset + limit), total: all.length, limit, offset });
  });


  // =========================================================================
  // 1c. Node control plane: join by IP, heartbeat, VM sync, scheduler
  // =========================================================================
  // Central talks to the koto CLI daemon on each node. An operator adds a
  // node by IP address. Central probes the daemon. The daemon can also
  // push heartbeat and VM data with its node token.
  type LinkedHost = (typeof v1Store.state.linked_hosts)[number];

  function applyNodeStatus(host: LinkedHost, body: Record<string, unknown>) {
    const capacity = parseCapacity(body);
    if (capacity.cpu_cores || capacity.memory_total_mib || capacity.disk_total_gib) {
      host.capacity = capacity;
    }
    if (body.labels !== undefined) host.labels = { ...(host.labels ?? {}), ...parseLabels(body.labels) };
    if (typeof body.arch === 'string' && body.arch) host.arch = body.arch.slice(0, 32);
    if (typeof body.firecracker_version === 'string' && body.firecracker_version) {
      host.firecracker_version = body.firecracker_version.slice(0, 64);
    }
    if (typeof body.kernel_version === 'string' && body.kernel_version) {
      host.kernel_version = body.kernel_version.slice(0, 64);
    }
    if (typeof body.kvm_available === 'boolean') host.kvm_available = body.kvm_available;
    if (typeof body.region === 'string' && body.region && !host.region) {
      host.region = body.region.slice(0, 64);
    }
  }

  async function probeNode(host: LinkedHost): Promise<boolean> {
    // Agent nodes dial out. Central cannot probe them; poll and
    // heartbeat traffic sets their status instead.
    if (nodeTransport(host.transport) === 'agent') return false;
    const base = host.url.replace(/\/+$/, '');
    if (!base || !isSafeHttpUrl(base).valid) return false;
    const headers = host.token ? { Authorization: `Bearer ${host.token}` } : undefined;
    const get = async (path: string) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1800);
      try {
        return await fetch(`${base}${path}`, { headers, signal: controller.signal });
      } finally {
        clearTimeout(timer);
      }
    };
    try {
      const health = await get('/health');
      if (!health.ok) throw new Error(`HTTP ${health.status} from ${base}/health`);
      host.last_heartbeat_at = new Date().toISOString();
      host.last_seen_at = host.last_heartbeat_at;
      host.status = 'Connected';
      host.last_check_error = null;
      host.last_sync_at = nowStr();
      try {
        const status = await get('/api/node/status');
        if (status.ok) {
          const body = (await status.json().catch(() => ({}))) as Record<string, unknown>;
          applyNodeStatus(host, body);
        }
      } catch {
        // Health alone still proves the node is up.
      }
      v1Store.save();
      return true;
    } catch (error) {
      host.last_check_error =
        error instanceof Error ? error.message : `Could not connect to ${base}/health`;
      host.status = nodeStatusFromHeartbeat(host.last_heartbeat_at, 'Unreachable');
      v1Store.save();
      return false;
    }
  }

  // Periodic Central-side probe. Node heartbeat push also works, so a node
  // behind NAT can still report in.
  const probeMs = Number(process.env.KOTO_NODE_PROBE_MS ?? 30_000);
  if (probeMs > 0) {
    let probing = false;
    const timer = setInterval(() => {
      if (probing) return;
      probing = true;
      void Promise.all(v1Store.state.linked_hosts.map((host) => probeNode(host))).finally(() => {
        probing = false;
      });
    }, probeMs);
    timer.unref?.();
  }

  function requireNodeToken(req: Request, res: Response, host: LinkedHost): boolean {
    if (getAuthorizedScope(req) === 'full') return true;
    const bearer = getBearerSecret(req);
    if (
      bearer &&
      ((host.token && timingSafeStringEqual(bearer, host.token)) ||
        tokenMatchesHash(bearer, host.token_hash))
    ) {
      return true;
    }
    res.status(403).json({ error: 'Node token does not match this node.' });
    return false;
  }

  // Resolve the node that owns a presented node token. Agent routes use
  // this, so a token for one node cannot read or ack another node queue.
  function nodeForBearer(req: Request): LinkedHost | null {
    const bearer = getBearerSecret(req);
    if (!bearer) return null;
    return (
      v1Store.state.linked_hosts.find(
        (h) =>
          (h.token && timingSafeStringEqual(bearer, h.token)) ||
          tokenMatchesHash(bearer, h.token_hash),
      ) ?? null
    );
  }

  function touchNodeSeen(host: LinkedHost) {
    host.last_seen_at = new Date().toISOString();
    host.last_heartbeat_at = host.last_seen_at;
    host.status = 'Connected';
    host.last_check_error = null;
  }

  app.post('/api/koto/v1/nodes', async (req: Request, res: Response) => {
    const name = String(req.body?.name ?? '').trim().slice(0, 80);
    const region = String(req.body?.region ?? '').trim().slice(0, 64);
    if (!name) return res.status(400).json({ error: 'Node name is required.' });
    if (!region) return res.status(400).json({ error: 'Node region is required.' });
    const address = validateNodeAddress(req.body?.ip ?? req.body?.host, req.body?.port);
    if (!address.valid) return res.status(400).json({ error: address.error });
    if (v1Store.state.linked_hosts.some((h) => h.ip === address.host && h.port === address.port)) {
      return res.status(409).json({ error: 'A node with this IP address and port exists.' });
    }
    const providedToken = String(req.body?.token ?? '').trim();
    const token = providedToken || generateOpaqueToken('koto_ht');
    const isLocal = ['127.0.0.1', 'localhost', '::1'].includes(address.host);
    const host: LinkedHost = {
      id: `node-${Date.now().toString(36)}`,
      name,
      url: address.url,
      ip: address.host,
      port: address.port,
      region,
      labels: parseLabels(req.body?.labels),
      capacity: emptyCapacity(),
      last_heartbeat_at: null,
      token,
      token_preview: maskToken(token),
      mode: isLocal ? 'local' : 'remote',
      transport: 'direct',
      link: address.host.startsWith('fd') ? 'wireguard' : 'http',
      last_seen_at: null,
      status: 'Pending',
      firecracker_version: '',
      kernel_version: '',
      arch: '',
      kvm_available: false,
      last_sync_at: null,
      last_check_error: null,
    };
    v1Store.state.linked_hosts.unshift(host);
    v1Store.save();
    const reachable = await probeNode(host);
    const { nodes } = nodeSummaries();
    const node = nodes.find((n) => n.id === host.id);
    // The node token shows one time, only if Central generated it.
    res.status(201).json({ node, reachable, ...(providedToken ? {} : { token }) });
  });

  // Apply one agent VM sync payload. The payload can hold vms and
  // top-level images. Each VM can hold ip/ipv4/public_ipv4, structured
  // ports, published_ports strings, and an image ref. Absent fields
  // keep stored values. Present empty values clear them.
  function applyVmSync(
    host: LinkedHost,
    body: Record<string, unknown>,
  ): { created: number; updated: number; removed: number; total: number; images: number } {
    const syncedImages = replaceNodeSyncedImages(v1Store.state.images, host, body.images);
    if (syncedImages) v1Store.state.images = syncedImages;
    const imageCount = v1Store.state.images.filter(
      (img) => img.source === 'agent-sync' && img.node_id === host.id,
    ).length;
    const incoming = Array.isArray(body.vms) ? (body.vms as Record<string, unknown>[]) : [];
    const region = host.region || 'unknown';
    const seen = new Set<string>();
    let created = 0;
    let updated = 0;
    for (const raw of incoming) {
      if (!raw || typeof raw !== 'object') continue;
      const resourceId = String(raw.resource_id ?? raw.id ?? raw.name ?? '').trim().slice(0, 128);
      if (!resourceId) continue;
      seen.add(resourceId);
      const statusRaw = String(raw.status ?? 'Stopped');
      const status = (['Running', 'Stopped', 'Paused'].includes(statusRaw)
        ? statusRaw
        : 'Stopped') as StoredServer['status'];
      const ipv4 = vmIpv4FromSync(raw);
      const portFields = normalizeVmPorts(raw.ports, raw.published_ports);
      const imageRef = String(raw.image_ref ?? raw.image ?? raw.image_title ?? '')
        .trim()
        .slice(0, 512);
      const fields = {
        title: String(raw.title ?? raw.name ?? resourceId).slice(0, 128),
        name: String(raw.name ?? resourceId).slice(0, 128),
        region: String(raw.region ?? region).slice(0, 64),
        node_id: host.id,
        status,
        vcpus: Math.max(0, Number(raw.vcpus ?? raw.cpus ?? 0) || 0),
        memory_megabytes: Math.max(0, Number(raw.memory_megabytes ?? raw.memory_mib ?? 0) || 0),
        disk_gigabytes: Math.max(0, Number(raw.disk_gigabytes ?? raw.disk_gb ?? 0) || 0),
        ...(ipv4 !== undefined
          ? { public_ipv4: ipv4, ipv4, has_ipv4_internet: (ipv4 ? 1 : 0) as 0 | 1 }
          : {}),
        public_ipv6:
          typeof raw.public_ipv6 === 'string'
            ? raw.public_ipv6
            : typeof raw.ipv6 === 'string'
              ? raw.ipv6
              : null,
        ...(portFields ? { ports: portFields.ports, published_ports: portFields.published_ports } : {}),
        ...(imageRef
          ? { image_ref: imageRef, image_title: imageRef, image_offering: imageRef }
          : {}),
        project: String(raw.project ?? 'default').slice(0, 64),
        group_id: String(raw.group_id ?? '').slice(0, 64),
        labels: parseLabels(raw.labels),
        health: (['Healthy', 'Unhealthy', 'Unknown'].includes(String(raw.health))
          ? String(raw.health)
          : status === 'Running' ? 'Healthy' : 'Unknown') as StoredServer['health'],
        state_observed_at: nowStr(),
      };
      const existing = store.state.servers.find((x) => x.resource_id === resourceId);
      if (existing) {
        // Keep the stored IPv6 when the sync omits it.
        if (raw.public_ipv6 === undefined && raw.ipv6 === undefined) {
          delete (fields as Record<string, unknown>).public_ipv6;
        }
        Object.assign(existing, fields);
        updated += 1;
      } else {
        store.state.servers.push({
          resource_id: resourceId,
          atlas_vm_id: '',
          team: TEAM_NAME,
          sleep_state: '',
          plan: '',
          plan_title: '',
          plan_rate: 0,
          plan_currency: 'USD',
          plan_billing_cycle: 'Monthly',
          frappe_version: null,
          ipv6_address: fields.public_ipv6,
          public_ipv4: null,
          ipv4: null,
          ports: [],
          published_ports: [],
          image_ref: '',
          image_title: '',
          image_offering: '',
          image_description: '',
          gateway_url: null,
          creation: nowStr(),
          created_by: `node:${host.name}`,
          created_by_name: host.name,
          has_public_ipv6: fields.public_ipv6 ? 1 : 0,
          is_firewall_enabled: 0,
          is_termination_protected: 0,
          has_ipv4_internet: 0,
          has_wireguard_access: 0,
          sleep_after_idle_seconds: 0,
          is_idle_sleep_available: false,
          kernel_id: '',
          firewall_rules: { inbound: [], outbound: [] },
          firewall_rulesets: [],
          ssh_key_ids: [],
          automatic_snapshots: false,
          ...fields,
        } as StoredServer);
        created += 1;
      }
    }
    // A full sync drops VMs that left this node. Partial sync keeps them.
    let removed = 0;
    if (body.full === true && Array.isArray(body.vms)) {
      const before = store.state.servers.length;
      store.state.servers = store.state.servers.filter(
        (x) => x.node_id !== host.id || seen.has(x.resource_id),
      );
      removed = before - store.state.servers.length;
    }
    return { created, updated, removed, total: seen.size, images: imageCount };
  }

  app.post('/api/koto/v1/nodes/:id/heartbeat', (req: Request, res: Response) => {
    const host = v1Store.state.linked_hosts.find((h) => h.id === req.params.id);
    if (!host) return res.status(404).json({ error: 'Node not found' });
    if (!requireNodeToken(req, res, host)) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    applyNodeStatus(host, body);
    ingestHeartbeatData(host, body);
    // Heartbeat can carry top-level images and a VM list.
    const syncResult =
      body.images !== undefined || Array.isArray(body.vms) ? applyVmSync(host, body) : null;
    touchNodeSeen(host);
    host.last_sync_at = nowStr();
    if (syncResult) store.save();
    v1Store.save();
    const { nodes } = nodeSummaries();
    res.json({
      ok: true,
      node: nodes.find((n) => n.id === host.id),
      ...(syncResult ? { sync_result: syncResult, images: syncResult.images } : {}),
      lease_expires_at: new Date(Date.now() + HEARTBEAT_LEASE_SECONDS * 1000).toISOString(),
      sync: syncPolicy(),
      revision: stateStore.revision(),
    });
  });

  app.post('/api/koto/v1/nodes/:id/vms', (req: Request, res: Response) => {
    const host = v1Store.state.linked_hosts.find((h) => h.id === req.params.id);
    if (!host) return res.status(404).json({ error: 'Node not found' });
    if (!requireNodeToken(req, res, host)) return;
    const incoming = Array.isArray(req.body?.vms) ? req.body.vms : null;
    if (!incoming) return res.status(400).json({ error: 'Body must hold a vms list.' });
    if (incoming.length > 5000) return res.status(400).json({ error: 'VM sync list is too large.' });
    const result = applyVmSync(host, (req.body ?? {}) as Record<string, unknown>);
    touchNodeSeen(host);
    host.last_sync_at = nowStr();
    store.save();
    v1Store.save();
    res.json({
      ok: true,
      node_id: host.id,
      ...result,
      sync: syncPolicy(),
      revision: stateStore.revision(),
    });
  });

  app.post('/api/koto/v1/schedule', (req: Request, res: Response) => {
    const region = String(req.body?.region ?? '').trim();
    const vcpus = Number(req.body?.vcpus ?? 0);
    const memory = Number(req.body?.memory_megabytes ?? req.body?.memory_mib ?? 0);
    const disk = Number(req.body?.disk_gigabytes ?? req.body?.disk_gb ?? 0);
    if (!region || !(vcpus > 0) || !(memory > 0) || !(disk > 0)) {
      return res
        .status(400)
        .json({ error: 'region, vcpus, memory_megabytes, and disk_gigabytes are required.' });
    }
    if (clusterMode() === 'single') {
      const local = ensureSingleNode();
      if (!local) {
        return res.status(409).json({ error: 'No node has joined yet. Join a node first.' });
      }
      const { nodes } = nodeSummaries();
      const node = nodes.find((n) => n.id === local.id);
      return res.json({ node, region, vcpus, memory_megabytes: memory, disk_gigabytes: disk, mode: 'single' });
    }
    const { nodes } = nodeSummaries();
    const result = pickNode(
      nodes.map((n) => ({
        id: n.id,
        name: n.name,
        region: n.region,
        status: n.status as 'Connected' | 'Stale' | 'Unreachable' | 'Pending',
        cordoned: Boolean(n.cordoned),
        capacity: n.capacity as NodeCapacity,
        allocated: {
          vcpus: n.vcpus,
          memory_megabytes: n.memory_megabytes,
          disk_gigabytes: n.disk_gigabytes,
        },
      })),
      { region, vcpus, memory_megabytes: memory, disk_gigabytes: disk },
    );
    if ('error' in result) return res.status(409).json({ error: result.error });
    const node = nodes.find((n) => n.id === result.node.id);
    res.json({ node, region, vcpus, memory_megabytes: memory, disk_gigabytes: disk });
  });




  // =========================================================================
  // 1c2. Outbound agent channel: join tokens, join, command queue
  // =========================================================================
  // A node behind NAT dials out. An admin creates a one-time join token.
  // The operator runs the join command on the node. The agent trades the
  // join token for a long-life node token, then long-polls for commands
  // and posts results. Central stores hashes only for both tokens.
  const joinAttempts = new Map<string, number[]>();
  function joinRateLimited(req: Request): boolean {
    const now = Date.now();
    const key = req.socket?.remoteAddress || 'unknown';
    const recent = (joinAttempts.get(key) ?? []).filter((t) => now - t < 15 * 60 * 1000);
    if (recent.length >= 60) return true;
    recent.push(now);
    joinAttempts.set(key, recent);
    return false;
  }

  function requireAdmin(req: Request, res: Response): boolean {
    if (getAuthorizedScope(req) === 'full') return true;
    res.status(403).json({ error: 'Admin auth is required for this work.' });
    return false;
  }

  // Create a join token. Admin auth only. The token and the join command
  // show one time, in this response. No list route returns them again.
  app.post('/api/koto/v1/agent/join-tokens', (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const label = String(req.body?.label ?? '').trim().slice(0, 80);
    const { token, record } = createJoinToken(label);
    v1Store.state.join_tokens = pruneJoinTokens(v1Store.state.join_tokens);
    v1Store.state.join_tokens.unshift(record);
    recordEvent('agent.join_token_created', 'system', record.id, 'Agent join token created.');
    v1Store.save();
    const url = centralUrl(req);
    res.status(201).json({
      id: record.id,
      token,
      expires_at: record.expires_at,
      ttl_seconds: JOIN_TOKEN_TTL_MS / 1000,
      central_url: url,
      join_command: `koto agent join --central ${url} --token ${token}`,
    });
  });

  // Join token metadata for audit. No token and no hash in the response.
  app.get('/api/koto/v1/agent/join-tokens', (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    res.json({
      join_tokens: v1Store.state.join_tokens.map((r) => ({
        id: r.id,
        label: r.label,
        created_at: r.created_at,
        expires_at: r.expires_at,
        used_at: r.used_at,
        used_by_node_id: r.used_by_node_id,
      })),
    });
  });

  // Trade a join token for a node identity. Single use, 15 minute life.
  // A repeat join with a fresh token for the same agent name and region
  // reuses the node row and rotates its node token.
  app.post('/api/koto/v1/agent/join', (req: Request, res: Response) => {
    if (joinRateLimited(req)) {
      return res.status(429).json({ error: 'Too many join attempts. Try again later.' });
    }
    const name = String(req.body?.name ?? '').trim().slice(0, 80);
    const region = String(req.body?.region ?? '').trim().slice(0, 64);
    if (!name) return res.status(400).json({ error: 'Node name is required.' });
    if (!region) return res.status(400).json({ error: 'Node region is required.' });
    const consumed = consumeJoinToken(
      v1Store.state.join_tokens,
      String(req.body?.token ?? ''),
    );
    if (!consumed.ok) return res.status(consumed.status).json({ error: consumed.error });

    const nodeToken = generateOpaqueToken('koto_node');
    let host = v1Store.state.linked_hosts.find(
      (h) => nodeTransport(h.transport) === 'agent' && h.name === name && h.region === region,
    );
    if (!host) {
      host = {
        id: `node-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        name,
        url: '',
        ip: '',
        region,
        labels: {},
        capacity: emptyCapacity(),
        last_heartbeat_at: null,
        last_seen_at: null,
        token: '',
        token_preview: '',
        mode: 'remote',
        transport: 'agent',
        link: 'agent',
        status: 'Pending',
        firecracker_version: '',
        kernel_version: '',
        arch: '',
        kvm_available: false,
        last_sync_at: null,
        last_check_error: null,
      };
      v1Store.state.linked_hosts.unshift(host);
    }
    host.token = '';
    host.token_hash = hashToken(nodeToken);
    host.token_preview = maskToken(nodeToken);
    host.labels = { ...(host.labels ?? {}), ...parseLabels(req.body?.labels) };
    const capacity = parseCapacity(req.body ?? {});
    if (capacity.cpu_cores || capacity.memory_total_mib || capacity.disk_total_gib) {
      host.capacity = capacity;
    }
    applyNodeStatus(host, (req.body ?? {}) as Record<string, unknown>);
    // Join can carry top-level images and a first VM list.
    const joinBody = (req.body ?? {}) as Record<string, unknown>;
    const joinSync =
      joinBody.images !== undefined || Array.isArray(joinBody.vms)
        ? applyVmSync(host, joinBody)
        : null;
    touchNodeSeen(host);
    host.last_sync_at = nowStr();
    if (joinSync) store.save();
    consumed.record.used_by_node_id = host.id;
    recordEvent('node.joined', 'node', host.id, `Agent node ${name} joined in ${region}.`);
    v1Store.save();
    const { nodes } = nodeSummaries();
    res.status(201).json({
      node_id: host.id,
      node_token: nodeToken,
      transport: 'agent',
      ...(joinSync ? { sync_result: joinSync, images: joinSync.images } : {}),
      sync: syncPolicy(),
      revision: stateStore.revision(),
      node: nodes.find((n) => n.id === host.id),
    });
  });

  // Long-poll the command queue. Wait up to 25 seconds for work, then
  // return an empty list. Delivery marks each command sent. The poll
  // itself is a heartbeat: it sets last seen.
  app.get('/api/koto/v1/agent/commands', async (req: Request, res: Response) => {
    const host = nodeForBearer(req);
    if (!host) return res.status(403).json({ error: 'Node token does not match a node.' });
    const waitSeconds = Number(req.query.wait ?? req.query.wait_seconds ?? 25);
    const waitMsRaw = Number(req.query.wait_ms ?? NaN);
    const waitMs = Math.min(
      AGENT_POLL_MAX_WAIT_MS,
      Math.max(
        0,
        Number.isFinite(waitMsRaw)
          ? waitMsRaw
          : (Number.isFinite(waitSeconds) ? waitSeconds : 25) * 1000,
      ),
    );
    const seenWasFresh = agentSeenFresh(host.last_seen_at ?? host.last_heartbeat_at);
    touchNodeSeen(host);
    let queued = takeQueuedCommands(v1Store.state.commands, host.id);
    if (!queued.length && waitMs > 0) {
      const controller = new AbortController();
      const onClose = () => controller.abort();
      req.on('close', onClose);
      await commandWaiters.wait(host.id, waitMs, controller.signal);
      req.off('close', onClose);
      if (res.writableEnded) return;
      touchNodeSeen(host);
      queued = takeQueuedCommands(v1Store.state.commands, host.id);
    }
    for (const command of queued) {
      recordEvent(
        'command.sent',
        'command',
        command.id,
        `${command.action} sent to agent node ${host.name}.`,
      );
    }
    // Persist last seen at lease cadence, not on each empty poll cycle.
    if (queued.length || !seenWasFresh) v1Store.save();
    res.json({
      node_id: host.id,
      revision: stateStore.revision(),
      sync: syncPolicy(),
      commands: queued.map((c) => ({
        id: c.id,
        command_id: c.id,
        action: c.action,
        target_type: c.target_type,
        target_id: c.target_id,
        node_id: c.node_id,
        status: c.status,
        payload: c.payload,
        ts: c.ts,
      })),
    });
  });

  // Post one command result. Transitions sent -> acked or sent -> failed.
  app.post('/api/koto/v1/agent/commands/:id/result', (req: Request, res: Response) => {
    const host = nodeForBearer(req);
    if (!host) return res.status(403).json({ error: 'Node token does not match a node.' });
    const command = v1Store.state.commands.find((c) => c.id === req.params.id);
    if (!command) return res.status(404).json({ error: 'Command not found' });
    if (command.node_id !== host.id) {
      return res.status(403).json({ error: 'Command belongs to another node.' });
    }
    const applied = applyCommandResult(command, (req.body ?? {}) as Record<string, unknown>);
    if (!applied.ok) return res.status(applied.status).json({ error: applied.error });
    applyCommandToVmRecord(command);
    applyDeepenCommandResult(command);
    touchNodeSeen(host);
    recordEvent(
      `command.${command.status}`,
      'command',
      command.id,
      `${command.action} for ${command.target_id}: ${command.detail}`,
      command.status === 'failed' ? 'error' : 'info',
    );
    v1Store.save();
    res.json({ ok: true, command });
  });

  // Watch: revision long-poll for the UI and agents. A client sends the
  // last revision it saw. The call waits up to 25 seconds and returns
  // at once when state changes. No fast polling loop is needed.
  app.get('/api/koto/v1/watch', async (req: Request, res: Response) => {
    const sinceRaw = Number(req.query.since ?? NaN);
    const waitSeconds = Number(req.query.wait ?? 25);
    const waitMs = Math.min(
      AGENT_POLL_MAX_WAIT_MS,
      Math.max(0, (Number.isFinite(waitSeconds) ? waitSeconds : 25) * 1000),
    );
    if (!Number.isFinite(sinceRaw)) {
      return res.json({
        revision: stateStore.revision(),
        changed: false,
        keys: [],
        server_time: new Date().toISOString(),
      });
    }
    const controller = new AbortController();
    const onClose = () => controller.abort();
    req.on('close', onClose);
    const result = await stateStore.waitForRevision(
      Math.floor(sinceRaw),
      waitMs,
      controller.signal,
    );
    req.off('close', onClose);
    if (res.writableEnded) return;
    res.json({ ...result, server_time: new Date().toISOString() });
  });

  // =========================================================================
  // 1d. Cluster v2: mode, projects, groups, events, commands
  // =========================================================================
  function clusterMode() {
    return resolveMode(v1Store.state.mode, process.env.KOTO_CENTRAL_MODE);
  }
  function recordEvent(
    kind: string,
    subjectType: EventRecord['subject_type'],
    subjectId: string,
    message: string,
    level: EventRecord['level'] = 'info',
  ) {
    v1Store.state.events.unshift({
      id: `evt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      ts: new Date().toISOString(),
      kind,
      subject_type: subjectType,
      subject_id: subjectId,
      message,
      level,
    });
    v1Store.state.events = v1Store.state.events.slice(0, 1000);
  }
  // Single mode pins work to the one real joined node. It never
  // creates a default local node. With no joined node it returns null
  // and callers fail with a clear error.
  function ensureSingleNode(): LinkedHost | null {
    if (clusterMode() !== 'single') return null;
    const vmNodeIds = new Set(
      store.state.servers.map((vm) => vm.node_id).filter((id): id is string => Boolean(id)),
    );
    const real = v1Store.state.linked_hosts.filter(
      (h) => !isPhantomLocalNode(h, vmNodeIds),
    );
    return (
      real.find((h) => h.id === 'node-local') ??
      real.find((h) => h.mode === 'local') ??
      (real.length === 1 ? real[0] : undefined) ??
      real.find((h) => h.status === 'Connected') ??
      real[0] ??
      null
    );
  }

  app.get('/api/koto/v1/cluster/mode', (_req: Request, res: Response) => {
    const local = ensureSingleNode();
    res.json({
      mode: clusterMode(),
      env_override: Boolean(process.env.KOTO_CENTRAL_MODE),
      local_node_id: local?.id ?? null,
    });
  });
  app.put('/api/koto/v1/cluster/mode', (req: Request, res: Response) => {
    const mode = String(req.body?.mode ?? '');
    if (mode !== 'single' && mode !== 'multi') {
      return res.status(400).json({ error: 'Mode must be single or multi.' });
    }
    v1Store.state.mode = mode;
    recordEvent('cluster.mode', 'system', 'central', `Cluster mode set to ${mode}.`);
    v1Store.save();
    const local = ensureSingleNode();
    res.json({ mode: clusterMode(), local_node_id: local?.id ?? null });
  });

  app.get('/api/koto/v1/overview', (_req: Request, res: Response) => {
    const { nodes } = nodeSummaries();
    const regions = [...new Set(nodes.map((n) => n.region).filter(Boolean))].map((region) => {
      const inRegion = nodes.filter((n) => n.region === region);
      return {
        region,
        display_name: inRegion[0]?.region_display_name ?? region,
        node_count: inRegion.length,
        vm_count: inRegion.reduce((sum, n) => sum + n.vm_count, 0),
        running_count: inRegion.reduce((sum, n) => sum + n.running_count, 0),
      };
    });
    const capacity = nodes.reduce(
      (acc, n) => ({
        cpu_cores: acc.cpu_cores + (n.capacity?.cpu_cores ?? 0),
        memory_total_mib: acc.memory_total_mib + (n.capacity?.memory_total_mib ?? 0),
        disk_total_gib: acc.disk_total_gib + (n.capacity?.disk_total_gib ?? 0),
        allocated_vcpus: acc.allocated_vcpus + n.vcpus,
        allocated_memory_megabytes: acc.allocated_memory_megabytes + n.memory_megabytes,
        allocated_disk_gigabytes: acc.allocated_disk_gigabytes + n.disk_gigabytes,
      }),
      { cpu_cores: 0, memory_total_mib: 0, disk_total_gib: 0, allocated_vcpus: 0, allocated_memory_megabytes: 0, allocated_disk_gigabytes: 0 },
    );
    res.json({
      mode: clusterMode(),
      revision: stateStore.revision(),
      store: stateStore.kind,
      nodes: nodes.length,
      connected_nodes: nodes.filter((n) => n.status === 'Connected').length,
      regions,
      vms: store.state.servers.length,
      running_vms: store.state.servers.filter((s) => s.status === 'Running').length,
      projects: v1Store.state.projects.length,
      capacity,
      events: v1Store.state.events.slice(0, 20),
      commands: v1Store.state.commands.slice(0, 20),
    });
  });

  function projectUse(name: string) {
    const vms = store.state.servers.filter((s) => (s.project || 'default') === name);
    return {
      vms: vms.length,
      vcpus: vms.reduce((a, s) => a + s.vcpus, 0),
      memory_megabytes: vms.reduce((a, s) => a + s.memory_megabytes, 0),
      disk_gigabytes: vms.reduce((a, s) => a + s.disk_gigabytes, 0),
    };
  }
  app.get('/api/koto/v1/projects', (_req: Request, res: Response) => {
    res.json({
      projects: v1Store.state.projects.map((p) => ({ ...p, use: projectUse(p.name) })),
    });
  });
  app.post('/api/koto/v1/projects', (req: Request, res: Response) => {
    const name = String(req.body?.name ?? '').trim().toLowerCase().slice(0, 64);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
      return res.status(400).json({ error: 'Project name must be lowercase letters, digits, and hyphens.' });
    }
    if (v1Store.state.projects.some((p) => p.name === name)) {
      return res.status(409).json({ error: 'Project exists.' });
    }
    const project: ProjectRecord = {
      id: `prj-${Date.now().toString(36)}`,
      name,
      labels: parseLabels(req.body?.labels),
      quota: parseProjectQuota(req.body?.quota),
      created_at: new Date().toISOString(),
    };
    v1Store.state.projects.push(project);
    recordEvent('project.created', 'project', project.id, `Project ${name} created.`);
    v1Store.save();
    res.status(201).json({ project: { ...project, use: projectUse(name) } });
  });
  app.delete('/api/koto/v1/projects/:id', (req: Request, res: Response) => {
    const gate = commandGate('project.delete', req.body?.confirm ?? req.query.confirm === 'true');
    if (!gate.ok) return res.status(400).json({ error: gate.error });
    const project = v1Store.state.projects.find((p) => p.id === req.params.id || p.name === req.params.id);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    v1Store.state.projects = v1Store.state.projects.filter((p) => p.id !== project.id);
    recordEvent('project.deleted', 'project', project.id, `Project ${project.name} deleted.`, 'warn');
    v1Store.save();
    res.json({ ok: true });
  });

  function groupActual(group: VmGroupRecord) {
    return store.state.servers.filter(
      (s) => s.group_id === group.id || s.labels?.['koto.io/group'] === group.name,
    );
  }
  app.get('/api/koto/v1/groups', (_req: Request, res: Response) => {
    res.json({
      groups: v1Store.state.vm_groups.map((g) => ({
        ...g,
        reconcile: reconcileGroup(g, groupActual(g)),
      })),
    });
  });
  app.post('/api/koto/v1/groups', (req: Request, res: Response) => {
    const name = String(req.body?.name ?? '').trim().toLowerCase().slice(0, 64);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
      return res.status(400).json({ error: 'Group name must be lowercase letters, digits, and hyphens.' });
    }
    const template = {
      vcpus: Math.max(1, Number(req.body?.template?.vcpus ?? req.body?.vcpus ?? 2) || 2),
      memory_megabytes: Math.max(256, Number(req.body?.template?.memory_megabytes ?? req.body?.memory_megabytes ?? 4096) || 4096),
      disk_gigabytes: Math.max(1, Number(req.body?.template?.disk_gigabytes ?? req.body?.disk_gigabytes ?? 40) || 40),
      image: String(req.body?.template?.image ?? req.body?.image ?? '').slice(0, 128),
    };
    const replicas = Math.max(0, Math.floor(Number(req.body?.replicas ?? 1) || 0));
    const projectName = String(req.body?.project ?? 'default').slice(0, 64);
    const project = v1Store.state.projects.find((p) => p.name === projectName);
    if (project) {
      const error = quotaError(project, projectUse(projectName), {
        vms: replicas,
        vcpus: replicas * template.vcpus,
        memory_megabytes: replicas * template.memory_megabytes,
        disk_gigabytes: replicas * template.disk_gigabytes,
      });
      if (error) return res.status(409).json({ error });
    }
    const group: VmGroupRecord = {
      id: `grp-${Date.now().toString(36)}`,
      name,
      project: projectName,
      region: String(req.body?.region ?? (clusterMode() === 'single' ? 'local' : '')).slice(0, 64),
      replicas,
      template,
      labels: parseLabels(req.body?.labels),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    v1Store.state.vm_groups.push(group);
    recordEvent('group.created', 'project', group.id, `VM group ${name} wants ${replicas} replicas.`);
    v1Store.save();
    res.status(201).json({ group: { ...group, reconcile: reconcileGroup(group, groupActual(group)) } });
  });
  app.put('/api/koto/v1/groups/:id', (req: Request, res: Response) => {
    const group = v1Store.state.vm_groups.find((g) => g.id === req.params.id || g.name === req.params.id);
    if (!group) return res.status(404).json({ error: 'Group not found' });
    if (req.body?.replicas !== undefined) {
      group.replicas = Math.max(0, Math.floor(Number(req.body.replicas) || 0));
    }
    if (req.body?.labels !== undefined) group.labels = parseLabels(req.body.labels);
    group.updated_at = new Date().toISOString();
    recordEvent('group.updated', 'project', group.id, `VM group ${group.name} wants ${group.replicas} replicas.`);
    v1Store.save();
    res.json({ group: { ...group, reconcile: reconcileGroup(group, groupActual(group)) } });
  });

  function findGroup(id: string) {
    return v1Store.state.vm_groups.find((g) => g.id === id || g.name === id);
  }
  // Scale: set desired replicas. Quota checks the growth delta.
  app.post('/api/koto/v1/groups/:id/scale', (req: Request, res: Response) => {
    const group = findGroup(String(req.params.id));
    if (!group) return res.status(404).json({ error: 'Group not found' });
    const replicas = Math.max(0, Math.floor(Number(req.body?.replicas) || 0));
    const delta = replicas - group.replicas;
    if (delta > 0) {
      const project = v1Store.state.projects.find((p) => p.name === group.project);
      if (project) {
        const error = quotaError(project, projectUse(group.project), {
          vms: delta,
          vcpus: delta * group.template.vcpus,
          memory_megabytes: delta * group.template.memory_megabytes,
          disk_gigabytes: delta * group.template.disk_gigabytes,
        });
        if (error) return res.status(409).json({ error });
      }
    }
    group.replicas = replicas;
    group.updated_at = new Date().toISOString();
    recordEvent('group.scaled', 'project', group.id, `VM group ${group.name} scaled to ${replicas} replicas.`);
    v1Store.save();
    res.json({ group: { ...group, reconcile: reconcileGroup(group, groupActual(group)) } });
  });
  // Rollout restart: restart each actual replica through the command layer.
  app.post('/api/koto/v1/groups/:id/rollout', async (req: Request, res: Response) => {
    const group = findGroup(String(req.params.id));
    if (!group) return res.status(404).json({ error: 'Group not found' });
    const actual = groupActual(group);
    const commands = [];
    for (const vm of actual) {
      commands.push(
        await dispatchCommand('vm.restart', 'vm', vm.resource_id, nodeForVm(vm.resource_id), {
          group_id: group.id,
          rollout: true,
        }),
      );
    }
    recordEvent('group.rollout', 'project', group.id, `Rollout restart for group ${group.name}: ${commands.length} VMs.`);
    v1Store.save();
    res.json({ ok: true, group_id: group.id, commands });
  });
  // Reconcile act: create missing replicas, start stopped ones. Delete
  // of excess replicas needs confirm=true, like other destructive work.
  app.post('/api/koto/v1/groups/:id/reconcile', async (req: Request, res: Response) => {
    const group = findGroup(String(req.params.id));
    if (!group) return res.status(404).json({ error: 'Group not found' });
    const actual = groupActual(group);
    const plan = reconcileGroup(group, actual);
    const commands: CommandRecord[] = [];
    for (const action of plan.pending_actions) {
      if (action.action === 'create') {
        for (let i = 0; i < action.count; i += 1) {
          const name = `${group.name}-${actual.length + i + 1}`;
          const result = await createVm(name, {
            name,
            region: group.region,
            project: group.project,
            group_id: group.id,
            labels: { ...group.labels, 'koto.io/group': group.name },
            vcpus: group.template.vcpus,
            memory_megabytes: group.template.memory_megabytes,
            disk_gigabytes: group.template.disk_gigabytes,
            image: group.template.image,
          });
          const command = (result.body as { command?: CommandRecord }).command;
          if (command) commands.push(command);
        }
      } else if (action.action === 'start') {
        for (const vm of actual.filter((x) => x.status !== 'Running')) {
          commands.push(
            await dispatchCommand('vm.start', 'vm', vm.resource_id, nodeForVm(vm.resource_id), {
              group_id: group.id,
            }),
          );
        }
      } else if (action.action === 'delete' && req.body?.confirm === true) {
        const excess = actual.slice(group.replicas);
        for (const vm of excess) {
          commands.push(
            await dispatchCommand('vm.delete', 'vm', vm.resource_id, nodeForVm(vm.resource_id), {
              group_id: group.id,
            }),
          );
        }
      }
    }
    recordEvent('group.reconciled', 'project', group.id, `Group ${group.name} reconcile ran ${commands.length} commands.`);
    v1Store.save();
    res.json({
      ok: true,
      plan,
      commands,
      group: { ...group, reconcile: reconcileGroup(group, groupActual(group)) },
    });
  });
  app.delete('/api/koto/v1/groups/:id', (req: Request, res: Response) => {
    const gate = commandGate('project.delete', req.body?.confirm ?? req.query.confirm === 'true');
    if (!gate.ok) return res.status(400).json({ error: gate.error });
    const group = findGroup(String(req.params.id));
    if (!group) return res.status(404).json({ error: 'Group not found' });
    v1Store.state.vm_groups = v1Store.state.vm_groups.filter((g) => g.id !== group.id);
    recordEvent('group.deleted', 'project', group.id, `VM group ${group.name} deleted.`, 'warn');
    v1Store.save();
    res.json({ ok: true });
  });

  app.get('/api/koto/v1/events', (req: Request, res: Response) => {
    const subject = String(req.query.subject ?? '');
    const kind = String(req.query.kind ?? '');
    const limit = Math.min(500, Math.max(1, Number(req.query.limit ?? 100) || 100));
    const events = v1Store.state.events.filter(
      (e) => (!subject || e.subject_id === subject) && (!kind || e.kind === kind),
    );
    res.json({ events: events.slice(0, limit), total: events.length });
  });
  app.get('/api/koto/v1/commands', (req: Request, res: Response) => {
    const status = String(req.query.status ?? '');
    const commands = v1Store.state.commands.filter((c) => !status || c.status === status);
    res.json({ commands: commands.slice(0, 200), total: commands.length });
  });

  // Poll one command: queued -> sent -> done/failed. Stored status
  // stays pending/sent/acked/failed; phase gives the display names.
  // Result fields repeat at the top level for simple UI code.
  function commandStatus(req: Request, res: Response) {
    const command = v1Store.state.commands.find((c) => c.id === req.params.id);
    if (!command) return res.status(404).json({ error: 'Command not found' });
    const result = command.result ?? null;
    res.json({
      command,
      id: command.id,
      command_id: command.id,
      action: command.action,
      target_id: command.target_id,
      node_id: command.node_id,
      status: command.status,
      phase: commandPhase(command.status),
      done: commandIsDone(command.status),
      ok: result ? result.ok : null,
      detail: command.detail,
      result,
      stdout: result?.stdout ?? null,
      stderr: result?.stderr ?? null,
      exit_code: result?.exit_code ?? null,
      data: result?.data ?? null,
      logs: result?.logs ?? null,
      processes: result?.processes ?? null,
      stats: result?.stats ?? null,
      content_base64: result?.content_base64 ?? null,
      console_url: result?.console_url ?? null,
      ts: command.ts,
      updated_at: command.updated_at,
      revision: stateStore.revision(),
    });
  }
  app.get('/api/koto/v1/commands/:id', commandStatus);
  app.get('/api/koto/v1/commands/:id/result', commandStatus);
  app.get('/api/koto/v1/commands/:id/status', commandStatus);

  // Command dispatch. Transport choice per node:
  // - transport=agent and the agent was seen recently: queue the command.
  //   It stays pending until the agent long-polls it (sent), then the
  //   agent result acks or fails it.
  // - transport=agent, agent stale, node also has a direct URL: try the
  //   direct IP path first. If that call fails, queue for the agent.
  // - transport=direct: Central calls the node daemon API at once.
  // The contract is in docs/node-api.md. Each command records pending,
  // sent, then acked or failed, plus an event.
  const NODE_ENDPOINTS: Record<string, (id: string) => string> = {
    'vm.create': () => '/api/node/vms',
    'vm.start': (id) => `/api/node/vms/${encodeURIComponent(id)}/start`,
    'vm.stop': (id) => `/api/node/vms/${encodeURIComponent(id)}/stop`,
    'vm.restart': (id) => `/api/node/vms/${encodeURIComponent(id)}/restart`,
    'vm.delete': (id) => `/api/node/vms/${encodeURIComponent(id)}/delete`,
    'vm.resize': (id) => `/api/node/vms/${encodeURIComponent(id)}/resize`,
    'vm.snapshot': (id) => `/api/node/vms/${encodeURIComponent(id)}/snapshot`,
    'vm.restore': (id) => `/api/node/vms/${encodeURIComponent(id)}/restore`,
    'vm.console': (id) => `/api/node/vms/${encodeURIComponent(id)}/console`,
    'vm.logs': (id) => `/api/node/vms/${encodeURIComponent(id)}/logs`,
    'vm.exec': (id) => `/api/node/vms/${encodeURIComponent(id)}/exec`,
    'vm.pause': (id) => `/api/node/vms/${encodeURIComponent(id)}/pause`,
    'vm.unpause': (id) => `/api/node/vms/${encodeURIComponent(id)}/unpause`,
    'vm.kill': (id) => `/api/node/vms/${encodeURIComponent(id)}/kill`,
    'vm.attach': (id) => `/api/node/vms/${encodeURIComponent(id)}/attach`,
    'vm.cp': (id) => `/api/node/vms/${encodeURIComponent(id)}/cp`,
    'vm.top': (id) => `/api/node/vms/${encodeURIComponent(id)}/top`,
    'vm.debug': (id) => `/api/node/vms/${encodeURIComponent(id)}/debug`,
    'vm.commit': (id) => `/api/node/vms/${encodeURIComponent(id)}/commit`,
    'vm.rename': (id) => `/api/node/vms/${encodeURIComponent(id)}/rename`,
    'vm.port-forward': (id) => `/api/node/vms/${encodeURIComponent(id)}/port-forward`,
    'vm.stats': (id) => `/api/node/vms/${encodeURIComponent(id)}/stats`,
    'vm.wait': (id) => `/api/node/vms/${encodeURIComponent(id)}/wait`,
    'vm.inspect': (id) => `/api/node/vms/${encodeURIComponent(id)}/inspect`,
    'image.build': () => '/api/node/images/build',
    'image.pull': () => '/api/node/images/pull',
    'image.push': () => '/api/node/images/push',
    'image.inspect': () => '/api/node/images/inspect',
    'image.delete': () => '/api/node/images/delete',
    'image.save': () => '/api/node/images/save',
    'image.load': () => '/api/node/images/load',
    'compose.up': () => '/api/node/compose/up',
    'compose.down': () => '/api/node/compose/down',
    'node.drain': () => '/api/node/drain',
    'node.logs': () => '/api/node/logs',
  };

  // Direct IP path. Returns true when the node acked. On failure the
  // command holds the error detail; the caller decides failed vs queue.
  async function tryDirectDispatch(
    command: CommandRecord,
    host: LinkedHost,
    endpoint: (id: string) => string,
    payload: Record<string, unknown>,
  ): Promise<boolean> {
    command.transport = 'direct';
    command.status = 'sent';
    command.updated_at = new Date().toISOString();
    recordEvent(
      'command.sent',
      'command',
      command.id,
      `${command.action} sent to node ${host.name}.`,
    );
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const response = await fetch(
        `${host.url.replace(/\/+$/, '')}${endpoint(command.target_id)}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(host.token ? { Authorization: `Bearer ${host.token}` } : {}),
          },
          body: JSON.stringify({
            command_id: command.id,
            action: command.action,
            target_id: command.target_id,
            ...payload,
          }),
          signal: controller.signal,
        },
      ).finally(() => clearTimeout(timer));
      const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      if (!response.ok) {
        throw new Error(String(body.error ?? `Node returned HTTP ${response.status}`));
      }
      const resultBody = {
        ...body,
        ok: body.ok !== false,
        detail: body.detail ?? body.message,
      };
      command.result = commandResultFromBody(resultBody);
      command.detail = command.result.detail;
      if (command.result.console_url) {
        command.payload = { ...payload, console_url: command.result.console_url };
      }
      if (command.result.logs !== undefined) {
        command.payload = { ...payload, logs: command.result.logs };
      }
      if (!command.result.ok) {
        command.status = 'failed';
        return false;
      }
      command.status = 'acked';
      touchNodeSeen(host);
      return true;
    } catch (error) {
      command.detail = error instanceof Error ? error.message : 'Node dispatch failed.';
      return false;
    }
  }

  function queueForAgent(command: CommandRecord, host: LinkedHost, note?: string) {
    command.transport = 'agent';
    command.status = 'pending';
    command.detail = note ?? `Queued for agent node ${host.name}.`;
    command.updated_at = new Date().toISOString();
    recordEvent(
      'command.queued',
      'command',
      command.id,
      `${command.action} queued for agent node ${host.name}.`,
    );
    commandWaiters.notify(host.id);
  }

  // Central keeps a VM record for each desired VM. Create writes the
  // record at once (Stopped). An acked command moves it: create, start,
  // and restart to Running, stop to Stopped, delete removes it. A queued
  // agent command leaves the record in place until its result acks.
  function upsertVmRecord(input: {
    id: string;
    name: string;
    nodeId: string;
    region: string;
    project: string;
    groupId?: string;
    labels: Record<string, string>;
    vcpus: number;
    memory_megabytes: number;
    disk_gigabytes: number;
    image: string;
    ports?: StoredServer['ports'];
    published_ports?: string[];
  }): StoredServer {
    let vm = store.state.servers.find(
      (x) => x.resource_id === input.id || x.name === input.id,
    );
    if (!vm) {
      vm = {
        resource_id: input.id,
        name: input.id,
        title: input.name,
        atlas_vm_id: '',
        team: TEAM_NAME,
        sleep_state: '',
        plan: '',
        plan_title: '',
        plan_rate: 0,
        plan_currency: 'USD',
        plan_billing_cycle: 'Monthly',
        frappe_version: null,
        region: input.region,
        node_id: input.nodeId,
        project: input.project,
        group_id: input.groupId ?? '',
        labels: input.labels,
        health: 'Unknown',
        status: 'Stopped',
        vcpus: input.vcpus,
        memory_megabytes: input.memory_megabytes,
        disk_gigabytes: input.disk_gigabytes,
        ipv6_address: null,
        public_ipv4: null,
        ipv4: null,
        ports: input.ports ?? [],
        published_ports: input.published_ports ?? [],
        image_ref: input.image,
        public_ipv6: null,
        image_title: input.image,
        image_offering: input.image,
        image_description: '',
        gateway_url: null,
        creation: nowStr(),
        created_by: 'central',
        created_by_name: 'Central',
        has_public_ipv6: 0,
        is_firewall_enabled: 0,
        is_termination_protected: 0,
        has_ipv4_internet: 0,
        has_wireguard_access: 0,
        sleep_after_idle_seconds: 0,
        is_idle_sleep_available: false,
        kernel_id: '',
        firewall_rules: { inbound: [], outbound: [] },
        firewall_rulesets: [],
        ssh_key_ids: [],
        automatic_snapshots: false,
        state_observed_at: nowStr(),
      } as StoredServer;
      store.state.servers.unshift(vm);
    } else {
      vm.title = input.name;
      vm.node_id = input.nodeId || vm.node_id;
      vm.region = input.region || vm.region;
      vm.project = input.project;
      if (input.groupId !== undefined) vm.group_id = input.groupId;
      vm.labels = { ...(vm.labels ?? {}), ...input.labels };
      vm.vcpus = input.vcpus;
      vm.memory_megabytes = input.memory_megabytes;
      vm.disk_gigabytes = input.disk_gigabytes;
      if (input.image) {
        vm.image_ref = input.image;
        vm.image_title = input.image;
        vm.image_offering = input.image;
      }
      if (input.ports !== undefined) vm.ports = input.ports;
      if (input.published_ports !== undefined) vm.published_ports = input.published_ports;
    }
    vm.state_observed_at = nowStr();
    store.save();
    return vm;
  }

  function applyCommandToVmRecord(command: CommandRecord) {
    if (command.target_type !== 'vm' || command.status !== 'acked') return;
    const vm = store.state.servers.find(
      (x) => x.resource_id === command.target_id || x.name === command.target_id,
    );
    if (command.action === 'vm.delete') {
      store.state.servers = store.state.servers.filter((x) => x !== vm);
      store.save();
      return;
    }
    if (!vm) return;
    if (['vm.create', 'vm.start', 'vm.restart', 'vm.unpause'].includes(command.action)) {
      vm.status = 'Running';
      vm.health = 'Healthy';
    } else if (command.action === 'vm.pause') {
      vm.status = 'Paused';
    } else if (command.action === 'vm.stop' || command.action === 'vm.kill') {
      vm.status = 'Stopped';
      vm.health = 'Unknown';
    } else if (command.action === 'vm.resize') {
      const payload = command.payload;
      if (Number(payload.vcpus) > 0) vm.vcpus = Number(payload.vcpus);
      if (Number(payload.memory_megabytes) > 0) {
        vm.memory_megabytes = Number(payload.memory_megabytes);
      }
      if (Number(payload.disk_gigabytes) > 0) {
        vm.disk_gigabytes = Number(payload.disk_gigabytes);
      }
    }
    vm.state_observed_at = nowStr();
    store.save();
  }

  async function dispatchCommand(
    action: string,
    targetType: CommandRecord['target_type'],
    targetId: string,
    nodeId: string,
    payload: Record<string, unknown>,
  ): Promise<CommandRecord> {
    const command: CommandRecord = {
      id: `cmd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      ts: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      action,
      target_type: targetType,
      target_id: targetId,
      node_id: nodeId,
      status: 'pending',
      detail: '',
      payload,
    };
    v1Store.state.commands.unshift(command);
    recordEvent('command.pending', 'command', command.id, `${action} for ${targetId} is pending.`);
    const host = v1Store.state.linked_hosts.find((h) => h.id === nodeId);
    const endpoint = NODE_ENDPOINTS[action];
    if (!host || !endpoint) {
      command.status = 'failed';
      command.detail = !host ? 'Target node not found.' : `No node endpoint for ${action}.`;
    } else if (nodeTransport(host.transport) === 'agent') {
      const seenFresh = agentSeenFresh(host.last_seen_at ?? host.last_heartbeat_at);
      if (seenFresh || !host.url) {
        // Preferred path for agent nodes: the outbound queue.
        queueForAgent(command, host);
      } else {
        // Agent is stale but a direct address exists: fall back to the
        // direct IP path, and queue if that path fails too.
        const acked = await tryDirectDispatch(command, host, endpoint, payload);
        if (!acked) {
          const directError = command.detail;
          queueForAgent(
            command,
            host,
            `Direct path failed (${directError}). Queued for agent node ${host.name}.`,
          );
        }
      }
    } else {
      const acked = await tryDirectDispatch(command, host, endpoint, payload);
      if (!acked) command.status = 'failed';
    }
    command.updated_at = new Date().toISOString();
    recordEvent(
      `command.${command.status}`,
      'command',
      command.id,
      `${action} for ${targetId}: ${command.detail}`,
      command.status === 'failed' ? 'error' : 'info',
    );
    applyCommandToVmRecord(command);
    v1Store.state.commands = v1Store.state.commands.slice(0, 1000);
    v1Store.save();
    return command;
  }

  function nodeForVm(vmId: string): string {
    const vm = store.state.servers.find((s) => s.resource_id === vmId || s.name === vmId);
    if (vm?.node_id) return vm.node_id;
    if (clusterMode() === 'single') return ensureSingleNode()?.id ?? '';
    const { nodes, nodeIdFor } = nodeSummaries();
    if (vm) return nodeIdFor(vm);
    return nodes.find((n) => n.status === 'Connected' && !n.id.startsWith('region:'))?.id ?? '';
  }

  app.post('/api/koto/v1/commands', async (req: Request, res: Response) => {
    const action = String(req.body?.action ?? '');
    const targetId = String(req.body?.target_id ?? '');
    const payload = (req.body?.payload ?? {}) as Record<string, unknown>;
    const gate = commandGate(action, req.body?.confirm);
    if (!gate.ok) return res.status(400).json({ error: gate.error });

    if (action === 'project.create' || action === 'project.delete') {
      // Project commands run in Central. No node dispatch is needed.
      if (action === 'project.create') {
        const name = String(payload.name ?? targetId).trim().toLowerCase();
        if (!name || v1Store.state.projects.some((p) => p.name === name)) {
          return res.status(409).json({ error: 'Project name is invalid or taken.' });
        }
        const project: ProjectRecord = {
          id: `prj-${Date.now().toString(36)}`, name,
          labels: parseLabels(payload.labels), quota: parseProjectQuota(payload.quota),
          created_at: new Date().toISOString(),
        };
        v1Store.state.projects.push(project);
        recordEvent('project.created', 'project', project.id, `Project ${name} created.`);
        v1Store.save();
        return res.status(201).json({ ok: true, project });
      }
      const before = v1Store.state.projects.length;
      v1Store.state.projects = v1Store.state.projects.filter((p) => p.id !== targetId && p.name !== targetId);
      recordEvent('project.deleted', 'project', targetId, `Project ${targetId} deleted.`, 'warn');
      v1Store.save();
      return res.json({ ok: v1Store.state.projects.length < before });
    }
    if (action === 'token.create' || action === 'token.revoke') {
      if (action === 'token.create') {
        const scope = (['full', 'sync', 'read'].includes(String(payload.scope))
          ? String(payload.scope) : 'read') as 'full' | 'sync' | 'read';
        const token = generateOpaqueToken('koto_ct');
        const record = {
          id: `tok-${Date.now().toString(36)}`,
          label: String(payload.label ?? 'koto CLI token').slice(0, 80),
          token, token_preview: maskToken(token), scope,
          created_at: nowStr(), last_used_at: null,
        };
        v1Store.state.central_tokens.unshift(record);
        recordEvent('token.created', 'system', record.id, `Token ${record.label} created with ${scope} scope.`);
        v1Store.save();
        return res.status(201).json({ ok: true, token: record });
      }
      const before = v1Store.state.central_tokens.length;
      v1Store.state.central_tokens = v1Store.state.central_tokens.filter((t) => t.id !== targetId);
      recordEvent('token.revoked', 'system', targetId, `Token ${targetId} revoked.`, 'warn');
      v1Store.save();
      return res.json({ ok: v1Store.state.central_tokens.length < before });
    }
    if (action.startsWith('node.')) {
      const host = v1Store.state.linked_hosts.find((h) => h.id === targetId);
      if (!host) return res.status(404).json({ error: 'Node not found' });
      if (action === 'node.cordon' || action === 'node.uncordon') {
        host.cordoned = action === 'node.cordon';
        if (!host.cordoned) host.draining = false;
        recordEvent(action, 'node', host.id, `Node ${host.name} ${host.cordoned ? 'cordoned' : 'uncordoned'}.`);
        v1Store.save();
        return res.json({ ok: true, node_id: host.id, cordoned: host.cordoned });
      }
      if (action === 'node.remove') {
        v1Store.state.linked_hosts = v1Store.state.linked_hosts.filter((h) => h.id !== host.id);
        recordEvent('node.removed', 'node', host.id, `Node ${host.name} removed.`, 'warn');
        v1Store.save();
        return res.json({ ok: true });
      }
      if (action === 'node.drain') {
        host.cordoned = true;
        host.draining = true;
        v1Store.save();
        const command = await dispatchCommand(action, 'node', host.id, host.id, payload);
        return res.json({ command });
      }
      if (action === 'node.logs') {
        const command = await dispatchCommand(action, 'node', host.id, host.id, payload);
        return res.json({ command });
      }
      return res.status(400).json({ error: `Unknown action ${action}.` });
    }
    if (action === 'vm.create') {
      const merged = { ...vmCreateArgs((req.body ?? {}) as Record<string, unknown>), ...payload };
      const result = await createVm(targetId, merged);
      return res.status(result.status).json(result.body);
    }
    if (action.startsWith('vm.')) {
      const command = await dispatchCommand(action, 'vm', targetId, nodeForVm(targetId), payload);
      return res.status(command.status === 'failed' ? 502 : 200).json({ command });
    }
    if (action.startsWith('image.')) {
      const nodeId = String(payload.node_id ?? targetId ?? '');
      const command = await dispatchCommand(action, 'image', targetId, nodeId, payload);
      return res.status(command.status === 'failed' ? 502 : 200).json({ command });
    }
    return res.status(400).json({ error: `Unknown action ${action}.` });
  });

  // Docker-like VM surface. run/create, ps/list, start, stop, restart,
  // rm, logs, exec, console, and inspect map onto the command layer, so
  // agent queue and direct dispatch both work behind each verb.
  async function createVm(
    targetId: string,
    payload: Record<string, unknown>,
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const name = String(payload.name ?? targetId ?? '').trim().slice(0, 80);
    const vmId = (targetId || name || `vm-${Date.now().toString(36)}`)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '-')
      .slice(0, 80);
    if (!vmId) return { status: 400, body: { error: 'VM name is required.' } };
    const region = String(payload.region ?? (clusterMode() === 'single' ? 'local' : ''));
    const size = {
      vcpus: Math.max(1, Number(payload.vcpus ?? payload.cpus ?? 2) || 2),
      memory_megabytes: Math.max(
        256,
        Number(payload.memory_megabytes ?? payload.memory_mib ?? 4096) || 4096,
      ),
      disk_gigabytes: Math.max(1, Number(payload.disk_gigabytes ?? payload.disk_gb ?? 40) || 40),
    };
    const projectName = String(payload.project ?? 'default').slice(0, 64);
    const existing = store.state.servers.find(
      (x) => x.resource_id === vmId || x.name === vmId,
    );
    const project = v1Store.state.projects.find((p) => p.name === projectName);
    if (project && !existing) {
      const error = quotaError(project, projectUse(projectName), { vms: 1, ...size });
      if (error) return { status: 409, body: { error } };
    }
    let nodeId = String(payload.node_id ?? '');
    if (clusterMode() === 'single') {
      nodeId = ensureSingleNode()?.id ?? '';
    } else if (!nodeId && region) {
      const { nodes } = nodeSummaries();
      const picked = pickNode(
        nodes.map((n) => ({
          id: n.id, name: n.name, region: n.region,
          status: n.status as 'Connected' | 'Stale' | 'Unreachable' | 'Pending',
          cordoned: Boolean((n as { cordoned?: boolean }).cordoned),
          capacity: n.capacity as NodeCapacity,
          allocated: { vcpus: n.vcpus, memory_megabytes: n.memory_megabytes, disk_gigabytes: n.disk_gigabytes },
        })),
        { region, ...size },
      );
      if ('error' in picked) return { status: 409, body: { error: picked.error } };
      nodeId = picked.node.id;
    } else if (!nodeId) {
      nodeId = existing?.node_id ?? nodeForVm(vmId);
    }
    const createArgs = vmCreateArgs(payload);
    const portFields = normalizeVmPorts(createArgs.ports, createArgs.published_ports);
    const vm = upsertVmRecord({
      id: vmId,
      name: name || vmId,
      nodeId,
      region,
      project: projectName,
      groupId: String(payload.group_id ?? ''),
      labels: parseLabels(payload.labels),
      ...size,
      image: String(payload.image_ref ?? payload.image ?? '').slice(0, 512),
      ...(portFields
        ? { ports: portFields.ports, published_ports: portFields.published_ports }
        : {}),
    });
    recordEvent('vm.created', 'vm', vmId, `VM ${vm.title} created in project ${projectName}.`);
    const command = await dispatchCommand('vm.create', 'vm', vmId, nodeId, {
      ...payload,
      ...createArgs,
      ...size,
      region,
      name: vm.title,
      project: projectName,
    });
    return {
      status: command.status === 'failed' ? 502 : 201,
      body: { command, node_id: nodeId, vm: publicVm(vm) },
    };
  }

  app.post('/api/koto/v1/run', async (req: Request, res: Response) => {
    const payload = (req.body ?? {}) as Record<string, unknown>;
    const result = await createVm(String(payload.name ?? ''), payload);
    res.status(result.status).json(result.body);
  });
  app.post('/api/koto/v1/vms', async (req: Request, res: Response) => {
    const payload = (req.body ?? {}) as Record<string, unknown>;
    const result = await createVm(String(payload.name ?? ''), payload);
    res.status(result.status).json(result.body);
  });
  app.get('/api/koto/v1/ps', (req: Request, res: Response) => {
    const selector = String(req.query.selector ?? '');
    const project = String(req.query.project ?? '');
    const vms = store.state.servers
      .filter(
        (vm) =>
          (!project || (vm.project ?? 'default') === project) &&
          matchesSelector(vm.labels ?? {}, selector),
      )
      .map((vm) => ({
        id: vm.resource_id,
        name: vm.title,
        status: vm.status,
        node_id: vm.node_id ?? '',
        region: vm.region,
        project: vm.project ?? 'default',
        group_id: vm.group_id ?? '',
        labels: vm.labels ?? {},
        ...vmSyncFields(vm),
        image_title: vm.image_title,
        vcpus: vm.vcpus,
        memory_megabytes: vm.memory_megabytes,
        disk_gigabytes: vm.disk_gigabytes,
        health: vm.health ?? 'Unknown',
      }));
    res.json({ vms, total: vms.length, revision: stateStore.revision() });
  });
  app.get('/api/koto/v1/vms/:id', (req: Request, res: Response) => {
    const vm = findServer(String(req.params.id));
    if (!vm) return res.status(404).json({ error: 'VM not found' });
    const { nodes, nodeIdFor } = nodeSummaries();
    const node = nodes.find((n) => n.id === nodeIdFor(vm));
    res.json({
      vm: publicVm(vm),
      node: node ?? null,
      commands: v1Store.state.commands
        .filter((c) => c.target_id === vm.resource_id)
        .slice(0, 20),
      events: v1Store.state.events
        .filter((e) => e.subject_id === vm.resource_id)
        .slice(0, 50),
      revision: stateStore.revision(),
    });
  });
  for (const verb of ['start', 'stop', 'restart', 'pause', 'unpause', 'kill', 'logs', 'exec', 'console'] as const) {
    app.post(`/api/koto/v1/vms/:id/${verb}`, async (req: Request, res: Response) => {
      const vm = findServer(String(req.params.id));
      const targetId = vm?.resource_id ?? String(req.params.id);
      const payload = (req.body ?? {}) as Record<string, unknown>;
      if (verb === 'exec' && !String(payload.command ?? '').trim()) {
        return res.status(400).json({ error: 'command is required for exec.' });
      }
      const command = await dispatchCommand(
        `vm.${verb}`,
        'vm',
        targetId,
        nodeForVm(targetId),
        payload,
      );
      res.status(command.status === 'failed' ? 502 : 200).json({ command, vm: vm ?? null });
    });
  }
  const removeVm = async (req: Request, res: Response) => {
    const gate = commandGate(
      'vm.delete',
      req.body?.confirm ?? req.query.confirm === 'true',
    );
    if (!gate.ok) return res.status(400).json({ error: gate.error });
    const vm = findServer(String(req.params.id));
    const targetId = vm?.resource_id ?? String(req.params.id);
    const command = await dispatchCommand(
      'vm.delete',
      'vm',
      targetId,
      nodeForVm(targetId),
      {},
    );
    // Force remove drops the Central record even if the node is gone.
    if (command.status === 'failed' && (req.body?.force === true || req.query.force === 'true')) {
      store.state.servers = store.state.servers.filter((x) => x.resource_id !== targetId);
      store.save();
      return res.json({ ok: true, forced: true, command });
    }
    res.status(command.status === 'failed' ? 502 : 200).json({ ok: command.status !== 'failed', command });
  };
  app.post('/api/koto/v1/vms/:id/rm', removeVm);
  app.delete('/api/koto/v1/vms/:id', removeVm);

  // Node cordon, drain, remove, and labels.
  app.post('/api/koto/v1/nodes/:id/cordon', (req: Request, res: Response) => {
    const host = v1Store.state.linked_hosts.find((h) => h.id === req.params.id);
    if (!host) return res.status(404).json({ error: 'Node not found' });
    host.cordoned = req.body?.cordoned !== false;
    if (!host.cordoned) host.draining = false;
    recordEvent(host.cordoned ? 'node.cordoned' : 'node.uncordoned', 'node', host.id, `Node ${host.name} ${host.cordoned ? 'cordoned' : 'uncordoned'}.`);
    v1Store.save();
    res.json({ ok: true, node_id: host.id, cordoned: host.cordoned });
  });
  app.delete('/api/koto/v1/nodes/:id', (req: Request, res: Response) => {
    const gate = commandGate('node.remove', req.body?.confirm ?? req.query.confirm === 'true');
    if (!gate.ok) return res.status(400).json({ error: gate.error });
    const host = v1Store.state.linked_hosts.find((h) => h.id === req.params.id);
    if (!host) return res.status(404).json({ error: 'Node not found' });
    v1Store.state.linked_hosts = v1Store.state.linked_hosts.filter((h) => h.id !== host.id);
    recordEvent('node.removed', 'node', host.id, `Node ${host.name} removed.`, 'warn');
    v1Store.save();
    res.json({ ok: true });
  });
  app.patch('/api/koto/v1/nodes/:id/labels', (req: Request, res: Response) => {
    const host = v1Store.state.linked_hosts.find((h) => h.id === req.params.id);
    if (!host) return res.status(404).json({ error: 'Node not found' });
    host.labels = parseLabels(req.body?.labels);
    v1Store.save();
    res.json({ ok: true, labels: host.labels });
  });
  app.patch('/api/koto/v1/vms/:id/labels', (req: Request, res: Response) => {
    const vm = store.state.servers.find((s) => s.resource_id === req.params.id || s.name === req.params.id);
    if (!vm) return res.status(404).json({ error: 'VM not found' });
    vm.labels = parseLabels(req.body?.labels);
    if (typeof req.body?.project === 'string') vm.project = req.body.project.slice(0, 64);
    store.save();
    res.json({ ok: true, labels: vm.labels, project: vm.project ?? 'default' });
  });


  // =========================================================================
  // 2. Host Setup, System, Doctor, Firecracker & Jailer
  // =========================================================================
  app.get('/api/koto/v1/host', (_req: Request, res: Response) => {
    res.json({
      ...v1Store.state.host,
      vm_count: store.state.servers.length,
      running_vm_count: store.state.servers.filter((s) => s.status === 'Running').length,
      image_count: v1Store.state.images.length,
      volume_count: v1Store.state.volumes.length,
      snapshot_count: store.state.snapshots.length,
    });
  });

  app.post('/api/koto/v1/host/init', (_req: Request, res: Response) => {
    v1Store.state.host.initialized = true;
    v1Store.state.host.system_logs.unshift({
      ts: nowStr(),
      source: 'init',
      level: 'INFO',
      message: 'koto init verified /var/lib/koto, /run/koto, KVM, TAP, and Firecracker v1.19.0-dev',
    });
    v1Store.save();
    res.json(v1Store.state.host);
  });

  app.post('/api/koto/v1/host/doctor', (_req: Request, res: Response) => {
    for (const chk of v1Store.state.host.doctor_checks) {
      chk.status = 'pass';
    }
    v1Store.state.host.system_logs.unshift({
      ts: nowStr(),
      source: 'doctor',
      level: 'INFO',
      message: 'koto doctor completed: 5/5 runtime checks passed',
    });
    v1Store.save();
    res.json(v1Store.state.host);
  });

  app.post('/api/koto/v1/host/system/:action', (req: Request, res: Response) => {
    const action = String(req.params.action);
    const h = v1Store.state.host;
    if (action === 'start' || action === 'restart') {
      h.daemon_status = 'Running';
      h.uptime_seconds = action === 'restart' ? 1 : h.uptime_seconds;
    } else if (action === 'stop') {
      h.daemon_status = 'Stopped';
    } else if (action === 'prune') {
      h.disk_usage.build_cache_mib = 0;
      h.disk_usage.logs_mib = 12;
      v1Store.state.build_cache = { total_mib: 0, entries: 0, last_pruned: nowStr() };
    }
    h.system_logs.unshift({
      ts: nowStr(),
      source: 'system',
      level: 'INFO',
      message: `Executed koto system ${action}`,
    });
    v1Store.save();
    res.json(h);
  });

  app.post('/api/koto/v1/host/jailer/:action', (req: Request, res: Response) => {
    const action = String(req.params.action);
    const h = v1Store.state.host;
    if (action === 'start' || action === 'verify') h.jailer_status = 'Active';
    else if (action === 'stop') h.jailer_status = 'Idle';
    h.system_logs.unshift({
      ts: nowStr(),
      source: 'jailer',
      level: 'INFO',
      message: `Executed koto jailer ${action}`,
    });
    v1Store.save();
    res.json(h);
  });

  app.get('/api/koto/v1/host/debug', (_req: Request, res: Response) => {
    res.json({
      generated_at: nowStr(),
      koto_cli_version: 'v1.0.0',
      firecracker_version: v1Store.state.host.firecracker_version,
      host: {
        hostname: v1Store.state.host.hostname,
        arch: v1Store.state.host.arch,
        host_kernel: v1Store.state.host.host_kernel,
        kvm_available: v1Store.state.host.kvm_available,
        daemon_status: v1Store.state.host.daemon_status,
        jailer_status: v1Store.state.host.jailer_status,
        doctor_checks: v1Store.state.host.doctor_checks,
      },
      summary: {
        vms: store.state.servers.length,
        running_vms: store.state.servers.filter((s) => s.status === 'Running').length,
        images: v1Store.state.images.length,
        volumes: v1Store.state.volumes.length,
        networks: v1Store.state.networks.length,
        snapshots: store.state.snapshots.length,
        checkpoints: v1Store.state.checkpoints.length,
      },
      recent_logs: v1Store.state.host.system_logs.slice(0, 20),
    });
  });

  // =========================================================================
  // 3. Images, Builds, Kernels & Registries
  // =========================================================================
  app.get('/api/koto/v1/images', (_req: Request, res: Response) => {
    const images = v1Store.state.images.map(publicImage);
    res.json({
      images,
      total: images.length,
      kernels: v1Store.state.kernels,
      registries: v1Store.state.registries,
      build_cache: v1Store.state.build_cache,
      builds: v1Store.state.image_builds.slice(0, 50),
    });
  });

  app.post('/api/koto/v1/images/pull', (req: Request, res: Response) => {
    const ref = String(req.body?.ref || '').trim();
    if (!ref) {
      res.status(400).json({ error: 'Image reference is required (e.g. ghcr.io/org/app:v1)' });
      return;
    }
    const [base, tag = 'latest'] = ref.split(':');
    const slug = (base.split('/').pop() || 'custom').replace(/[^a-z0-9-]/gi, '-').toLowerCase();
    const fmt = req.body?.rootfs_format === 'squashfs' ? 'squashfs' : 'ext4';
    const img = {
      id: `img-${slug}-${tag}-${Date.now().toString(36).slice(-4)}`,
      ref: ref.includes(':') ? ref : `${ref}:latest`,
      tag,
      offering: slug,
      architecture: 'x86_64',
      rootfs_format: fmt as 'ext4' | 'squashfs',
      rootfs_size_mib: Math.max(0, Number(req.body?.size_mib ?? 0) || 0),
      compressed_size_mib: Math.max(0, Number(req.body?.compressed_size_mib ?? 0) || 0),
      size_bytes: Math.max(0, Math.trunc(Number(req.body?.size_bytes ?? 0) || 0)) || undefined,
      digest: typeof req.body?.digest === 'string' ? req.body.digest.slice(0, 256) : '',
      channel: 'stable' as const,
      verified: false,
      mounted: false,
      mount_path: null,
      layers: [],
      labels: { source: req.body?.action === 'build' ? 'koto-build' : 'oci-pull' },
      annotations: {},
      created_at: nowStr(),
    };
    v1Store.state.images.unshift(img);
    v1Store.save();
    res.json(img);
  });

  app.post('/api/koto/v1/images/:id/action', (req: Request, res: Response) => {
    const img = v1Store.state.images.find((i) => i.id === req.params.id);
    if (!img) {
      res.status(404).json({ error: 'Image not found' });
      return;
    }
    const action = String(req.body?.action || '');
    if (action === 'verify') img.verified = true;
    else if (action === 'convert') {
      img.rootfs_format = req.body?.rootfs_format === 'squashfs' ? 'squashfs' : 'ext4';
    } else if (action === 'promote') {
      img.channel = req.body?.channel === 'candidate' ? 'candidate' : 'stable';
    } else if (action === 'deprecate') {
      img.channel = 'deprecated';
    } else if (action === 'mount') {
      img.mounted = true;
      img.mount_path = `/mnt/koto/images/${img.id}`;
    } else if (action === 'unmount') {
      img.mounted = false;
      img.mount_path = null;
    } else if (action === 'tag' && req.body?.target) {
      const target = String(req.body.target).trim();
      img.ref = target;
      img.tag = target.split(':')[1] || img.tag;
    } else if (action === 'label' && req.body?.key) {
      img.labels[String(req.body.key)] = String(req.body.value || '');
    } else if (action === 'unlabel' && req.body?.key) {
      delete img.labels[String(req.body.key)];
    } else if (action === 'rebuild') {
      img.verified = true;
      img.created_at = nowStr();
    } else if (action === 'push') {
      img.verified = true;
      recordEvent('image.pushed', 'system', img.id, `Image ${img.ref} pushed to its registry.`);
    }
    v1Store.save();
    res.json(img);
  });

  app.get('/api/koto/v1/images/diff', (req: Request, res: Response) => {
    const aId = String(req.query.a || '');
    const bId = String(req.query.b || '');
    const imgA = v1Store.state.images.find((i) => i.id === aId || i.ref === aId);
    const imgB = v1Store.state.images.find((i) => i.id === bId || i.ref === bId);
    if (!imgA || !imgB) {
      res.status(404).json({ error: 'Both images must exist to compare.' });
      return;
    }
    const layersA = new Set(imgA.layers);
    const layersB = new Set(imgB.layers);
    res.json({
      a: { id: imgA.id, ref: imgA.ref, format: imgA.rootfs_format, size_mib: imgA.rootfs_size_mib, digest: imgA.digest },
      b: { id: imgB.id, ref: imgB.ref, format: imgB.rootfs_format, size_mib: imgB.rootfs_size_mib, digest: imgB.digest },
      size_delta_mib: imgB.rootfs_size_mib - imgA.rootfs_size_mib,
      format_changed: imgA.rootfs_format !== imgB.rootfs_format,
      added_layers: imgB.layers.filter((l) => !layersA.has(l)),
      removed_layers: imgA.layers.filter((l) => !layersB.has(l)),
      shared_layers: imgB.layers.filter((l) => layersA.has(l)),
    });
  });

  app.get('/api/koto/v1/images/:id/export', (req: Request, res: Response) => {
    const img = v1Store.state.images.find((i) => i.id === req.params.id);
    if (!img) {
      res.status(404).json({ error: 'Image not found' });
      return;
    }
    res.json({
      format: 'koto-image-bundle/v1',
      exported_at: nowStr(),
      image: img,
    });
  });

  app.delete('/api/koto/v1/images/:id', (req: Request, res: Response) => {
    v1Store.state.images = v1Store.state.images.filter((i) => i.id !== req.params.id);
    v1Store.save();
    res.json({ ok: true });
  });

  app.post('/api/koto/v1/build-cache/prune', (_req: Request, res: Response) => {
    v1Store.state.build_cache = { total_mib: 0, entries: 0, last_pruned: nowStr() };
    v1Store.save();
    res.json(v1Store.state.build_cache);
  });

  app.post('/api/koto/v1/kernels', (req: Request, res: Response) => {
    const name = String(req.body?.name || '').trim();
    const kernelPath = String(req.body?.path || `/var/lib/koto/kernels/${name}`).trim();
    if (!name) {
      res.status(400).json({ error: 'Kernel name is required' });
      return;
    }
    const k = {
      name,
      version: String(req.body?.version || name.replace(/^vmlinux-/, '')),
      arch: String(req.body?.arch || 'x86_64'),
      path: kernelPath,
      default_boot_args: String(req.body?.boot_args || 'console=ttyS0 reboot=k panic=1 pci=off init=/koto-init'),
      size_mib: Number(req.body?.size_mib || 40),
      created_at: nowStr(),
    };
    v1Store.state.kernels.unshift(k);
    v1Store.save();
    res.json(k);
  });

  app.delete('/api/koto/v1/kernels/:name', (req: Request, res: Response) => {
    v1Store.state.kernels = v1Store.state.kernels.filter((k) => k.name !== req.params.name);
    v1Store.save();
    res.json({ ok: true });
  });

  app.post('/api/koto/v1/registries', (req: Request, res: Response) => {
    const name = String(req.body?.name || '').trim();
    const url = String(req.body?.url || '').trim();
    if (!name || !url) {
      res.status(400).json({ error: 'Registry name and URL are required' });
      return;
    }
    const reg = {
      name,
      url,
      authenticated: Boolean(req.body?.username),
      username: req.body?.username ? String(req.body.username) : null,
      is_default: false,
      created_at: nowStr(),
    };
    v1Store.state.registries.push(reg);
    v1Store.save();
    res.json(reg);
  });

  app.post('/api/koto/v1/registries/:name/auth', (req: Request, res: Response) => {
    const r = v1Store.state.registries.find((x) => x.name === req.params.name);
    if (!r) {
      res.status(404).json({ error: 'Registry not found' });
      return;
    }
    if (req.body?.logout) {
      r.authenticated = false;
      r.username = null;
    } else {
      r.authenticated = true;
      r.username = String(req.body?.username || 'koto-user');
    }
    v1Store.save();
    res.json(r);
  });

  app.delete('/api/koto/v1/registries/:name', (req: Request, res: Response) => {
    v1Store.state.registries = v1Store.state.registries.filter((r) => r.name !== req.params.name);
    v1Store.save();
    res.json({ ok: true });
  });

  // =========================================================================
  // 4. Persistent Volumes
  // =========================================================================
  app.get('/api/koto/v1/volumes', (_req: Request, res: Response) => {
    res.json({
      volumes: v1Store.state.volumes,
      vms: store.state.servers.map((s) => ({ resource_id: s.resource_id, title: s.title, status: s.status })),
    });
  });

  app.post('/api/koto/v1/volumes', (req: Request, res: Response) => {
    const name = String(req.body?.name || '').trim().replace(/[^a-z0-9-_]/gi, '-').toLowerCase();
    if (!name) {
      res.status(400).json({ error: 'Volume name is required' });
      return;
    }
    if (v1Store.state.volumes.some((v) => v.name === name)) {
      res.status(400).json({ error: `Volume '${name}' already exists` });
      return;
    }
    const fmt = (['ext4', 'xfs', 'raw'].includes(String(req.body?.format)) ? String(req.body?.format) : 'ext4') as 'ext4' | 'xfs' | 'raw';
    const vol = {
      name,
      size_gb: Math.max(1, Number(req.body?.size_gb || 20)),
      used_gb: 0.2,
      format: fmt,
      status: 'Available' as const,
      attached_vm: null,
      mount_point: null,
      path: `/var/lib/koto/volumes/${name}.${fmt}`,
      snapshots: [],
      backups: [],
      created_at: nowStr(),
    };
    v1Store.state.volumes.unshift(vol);
    v1Store.save();
    res.json(vol);
  });

  app.post('/api/koto/v1/volumes/:name/action', (req: Request, res: Response) => {
    const vol = v1Store.state.volumes.find((v) => v.name === req.params.name);
    if (!vol) {
      res.status(404).json({ error: 'Volume not found' });
      return;
    }
    const action = String(req.body?.action || '');
    if (action === 'attach') {
      const vmId = String(req.body?.vm_id || '');
      if (!vmId || !findServer(vmId)) {
        res.status(400).json({ error: 'Select a valid VM to attach' });
        return;
      }
      vol.attached_vm = vmId;
      vol.status = 'In-Use';
      vol.mount_point = String(req.body?.mount_point || `/mnt/${vol.name}`);
      const cfg = v1Store.ensureVmConfig(vmId, findServer(vmId)?.title || vmId);
      if (!cfg.drives.some((d) => d.drive_id === `vol-${vol.name}`)) {
        cfg.drives.push({
          drive_id: `vol-${vol.name}`,
          path_on_host: vol.path,
          is_root_device: false,
          is_read_only: false,
          cache_type: 'Writeback',
          io_engine: 'Sync',
          partuuid: '',
          num_queues: 1,
          blk_size: 4096,
          discard: true,
          image_format: 'Raw',
          dmb_size_mib: 0,
        });
      }
    } else if (action === 'detach') {
      if (vol.attached_vm) {
        const cfg = v1Store.state.vm_configs[vol.attached_vm];
        if (cfg) {
          cfg.drives = cfg.drives.filter((d) => d.drive_id !== `vol-${vol.name}`);
        }
      }
      vol.attached_vm = null;
      vol.status = 'Available';
      vol.mount_point = null;
    } else if (action === 'resize') {
      const nextSize = Number(req.body?.size_gb || vol.size_gb);
      if (nextSize < vol.size_gb) {
        res.status(400).json({ error: 'Volume size can only increase' });
        return;
      }
      vol.size_gb = nextSize;
    } else if (action === 'clone') {
      const target = String(req.body?.new_name || `${vol.name}-clone`).trim();
      v1Store.state.volumes.unshift({
        ...JSON.parse(JSON.stringify(vol)),
        name: target,
        status: 'Available',
        attached_vm: null,
        mount_point: null,
        path: `/var/lib/koto/volumes/${target}.${vol.format}`,
        created_at: nowStr(),
      });
    } else if (action === 'format' || action === 'restore') {
      // Safety check rule from v1 spec Section 8
      if (vol.attached_vm) {
        res.status(400).json({ error: `Cannot ${action} active volume attached to ${vol.attached_vm}. Detach first.` });
        return;
      }
      if (action === 'format') {
        vol.used_gb = 0.1;
        vol.format = (req.body?.format === 'xfs' ? 'xfs' : 'ext4');
      }
    } else if (action === 'snapshot') {
      vol.snapshots.unshift({
        id: `vsnap-${Date.now().toString(36).slice(-4)}`,
        label: String(req.body?.label || `snap-${vol.name}`),
        created_at: nowStr(),
        size_gb: vol.used_gb,
      });
    } else if (action === 'backup') {
      vol.backups.unshift({
        id: `vbkp-${Date.now().toString(36).slice(-4)}`,
        created_at: nowStr(),
        size_gb: Number((vol.used_gb * 0.65).toFixed(1)),
      });
    } else if (action === 'mount') {
      vol.mount_point = String(req.body?.mount_point || `/mnt/${vol.name}`);
    } else if (action === 'unmount') {
      vol.mount_point = null;
    } else if (action === 'check') {
      res.json({
        ...vol,
        check_result: {
          clean: true,
          filesystem: vol.format,
          checked_at: nowStr(),
          summary: `${vol.name} (${vol.format}): clean, ${vol.used_gb}/${vol.size_gb} GiB used`,
        },
      });
      return;
    }
    v1Store.save();
    res.json(vol);
  });

  app.post('/api/koto/v1/volumes/prune', (_req: Request, res: Response) => {
    const before = v1Store.state.volumes.length;
    v1Store.state.volumes = v1Store.state.volumes.filter((v) => v.status === 'In-Use');
    v1Store.save();
    res.json({ pruned: before - v1Store.state.volumes.length });
  });

  app.delete('/api/koto/v1/volumes/:name', (req: Request, res: Response) => {
    const vol = v1Store.state.volumes.find((v) => v.name === req.params.name);
    if (vol?.attached_vm) {
      res.status(400).json({ error: 'Detach volume from VM before deleting.' });
      return;
    }
    v1Store.state.volumes = v1Store.state.volumes.filter((v) => v.name !== req.params.name);
    v1Store.save();
    res.json({ ok: true });
  });

  // =========================================================================
  // 5. Networking, TAPs, Bridges, Policies, Groups, Ports
  // =========================================================================
  app.get('/api/koto/v1/networking', (_req: Request, res: Response) => {
    res.json({
      networks: v1Store.state.networks,
      tap_devices: v1Store.state.tap_devices,
      bridges: v1Store.state.bridges,
      policies: v1Store.state.network_policies,
      groups: v1Store.state.network_groups,
      ports: v1Store.state.published_ports,
      port_forwards: v1Store.state.port_forwards,
      vms: store.state.servers.map((s) => ({ resource_id: s.resource_id, title: s.title, status: s.status })),
    });
  });

  app.post('/api/koto/v1/networks', (req: Request, res: Response) => {
    const name = String(req.body?.name || '').trim();
    if (!name) {
      res.status(400).json({ error: 'Network name is required' });
      return;
    }
    const subnet = String(req.body?.subnet || '172.26.0.0/24');
    const bridge = String(req.body?.bridge || `br-${name.slice(0, 8)}`);
    const net = {
      name,
      subnet,
      bridge,
      gateway: String(req.body?.gateway || subnet.replace('.0/', '.1/').split('/')[0]),
      nat_enabled: req.body?.nat_enabled !== false,
      dns_enabled: req.body?.dns_enabled !== false,
      policy: null,
      allocated_ips: [],
      routes: [],
      firewall_rules: [],
    };
    v1Store.state.networks.push(net);
    if (!v1Store.state.bridges.some((b) => b.name === bridge)) {
      v1Store.state.bridges.push({ name: bridge, cidr: `${net.gateway}/24`, stp: false, interfaces: [] });
    }
    v1Store.save();
    res.json(net);
  });

  app.post('/api/koto/v1/networks/:name/action', (req: Request, res: Response) => {
    const net = v1Store.state.networks.find((n) => n.name === req.params.name);
    if (!net) {
      res.status(404).json({ error: 'Network not found' });
      return;
    }
    const action = String(req.body?.action || '');
    if (action === 'nat') net.nat_enabled = Boolean(req.body?.enabled);
    else if (action === 'dns') net.dns_enabled = Boolean(req.body?.enabled);
    else if (action === 'connect') {
      const vmId = String(req.body?.vm_id || '');
      const octet = 10 + net.allocated_ips.length;
      const base = net.subnet.split('.').slice(0, 3).join('.');
      net.allocated_ips.push({
        ip: `${base}.${octet}`,
        vm_id: vmId,
        mac: `06:00:ac:18:01:${String(octet).padStart(2, '0')}`,
      });
    } else if (action === 'disconnect') {
      net.allocated_ips = net.allocated_ips.filter((a) => a.vm_id !== String(req.body?.vm_id || ''));
    } else if (action === 'ip-alloc') {
      const octet = 20 + net.allocated_ips.length;
      const base = net.subnet.split('.').slice(0, 3).join('.');
      net.allocated_ips.push({ ip: String(req.body?.ip || `${base}.${octet}`), vm_id: null, mac: '06:00:ac:18:ff:01' });
    } else if (action === 'ip-release') {
      net.allocated_ips = net.allocated_ips.filter((a) => a.ip !== String(req.body?.ip || ''));
    } else if (action === 'route-add' && req.body?.destination) {
      net.routes.push({
        id: `rt-${Date.now().toString(36).slice(-4)}`,
        destination: String(req.body.destination),
        via: String(req.body.via || net.gateway),
      });
    } else if (action === 'route-rm') {
      net.routes = net.routes.filter((r) => r.id !== String(req.body?.id || ''));
    } else if (action === 'fw-add' && req.body?.rule) {
      const check = validateFirewallRule(String(req.body.rule), net.subnet);
      if (!check.valid || !check.normalized) {
        res.status(400).json({ error: check.error || 'Invalid firewall rule' });
        return;
      }
      net.firewall_rules.push({ id: `fw-${Date.now().toString(36).slice(-4)}`, rule: check.normalized });
    } else if (action === 'fw-rm') {
      net.firewall_rules = net.firewall_rules.filter((r) => r.id !== String(req.body?.id || ''));
    }
    v1Store.save();
    res.json(net);
  });

  app.delete('/api/koto/v1/networks/:name', (req: Request, res: Response) => {
    v1Store.state.networks = v1Store.state.networks.filter((n) => n.name !== req.params.name);
    v1Store.save();
    res.json({ ok: true });
  });

  app.post('/api/koto/v1/taps', (req: Request, res: Response) => {
    const name = String(req.body?.name || '').trim();
    if (!name) {
      res.status(400).json({ error: 'TAP name required' });
      return;
    }
    const tap = {
      name,
      host_dev: String(req.body?.host_dev || name),
      bridge: String(req.body?.bridge || 'br-koto0'),
      attached_vm: req.body?.vm_id ? String(req.body.vm_id) : null,
      status: 'UP' as const,
    };
    v1Store.state.tap_devices.push(tap);
    v1Store.save();
    res.json(tap);
  });

  app.delete('/api/koto/v1/taps/:name', (req: Request, res: Response) => {
    v1Store.state.tap_devices = v1Store.state.tap_devices.filter((t) => t.name !== req.params.name);
    v1Store.save();
    res.json({ ok: true });
  });

  app.post('/api/koto/v1/bridges', (req: Request, res: Response) => {
    const name = String(req.body?.name || '').trim();
    if (!name) {
      res.status(400).json({ error: 'Bridge name required' });
      return;
    }
    const b = {
      name,
      cidr: String(req.body?.cidr || '172.27.0.1/24'),
      stp: Boolean(req.body?.stp),
      interfaces: [],
    };
    v1Store.state.bridges.push(b);
    v1Store.save();
    res.json(b);
  });

  app.delete('/api/koto/v1/bridges/:name', (req: Request, res: Response) => {
    v1Store.state.bridges = v1Store.state.bridges.filter((b) => b.name !== req.params.name);
    v1Store.save();
    res.json({ ok: true });
  });

  app.post('/api/koto/v1/policies', (req: Request, res: Response) => {
    const name = String(req.body?.name || '').trim();
    if (!name) {
      res.status(400).json({ error: 'Policy name required' });
      return;
    }
    const p = {
      name,
      default_action: (req.body?.default_action === 'deny' ? 'deny' : 'allow') as 'allow' | 'deny',
      rules: req.body?.initial_rule ? [{ id: `pr-${Date.now().toString(36).slice(-4)}`, rule: String(req.body.initial_rule) }] : [],
      attached_networks: [],
    };
    v1Store.state.network_policies.push(p);
    v1Store.save();
    res.json(p);
  });

  app.post('/api/koto/v1/policies/:name/action', (req: Request, res: Response) => {
    const p = v1Store.state.network_policies.find((x) => x.name === req.params.name);
    if (!p) {
      res.status(404).json({ error: 'Policy not found' });
      return;
    }
    const action = String(req.body?.action || '');
    if (action === 'rule-add' && req.body?.rule) {
      const check = validateFirewallRule(String(req.body.rule));
      if (!check.valid || !check.normalized) {
        res.status(400).json({ error: check.error || 'Invalid policy rule' });
        return;
      }
      p.rules.push({ id: `pr-${Date.now().toString(36).slice(-4)}`, rule: check.normalized });
    } else if (action === 'rule-rm') {
      p.rules = p.rules.filter((r) => r.id !== String(req.body?.id || ''));
    } else if (action === 'default') {
      p.default_action = req.body?.default_action === 'deny' ? 'deny' : 'allow';
    } else if (action === 'attach' && req.body?.network) {
      const netName = String(req.body.network);
      if (!p.attached_networks.includes(netName)) p.attached_networks.push(netName);
      const net = v1Store.state.networks.find((n) => n.name === netName);
      if (net) net.policy = p.name;
    } else if (action === 'detach' && req.body?.network) {
      const netName = String(req.body.network);
      p.attached_networks = p.attached_networks.filter((n) => n !== netName);
      const net = v1Store.state.networks.find((n) => n.name === netName);
      if (net && net.policy === p.name) net.policy = null;
    }
    v1Store.save();
    res.json(p);
  });

  app.delete('/api/koto/v1/policies/:name', (req: Request, res: Response) => {
    v1Store.state.network_policies = v1Store.state.network_policies.filter((p) => p.name !== req.params.name);
    v1Store.save();
    res.json({ ok: true });
  });

  app.post('/api/koto/v1/network-groups', (req: Request, res: Response) => {
    const name = String(req.body?.name || '').trim();
    if (!name) {
      res.status(400).json({ error: 'Group name required' });
      return;
    }
    const g = { name, vms: Array.isArray(req.body?.vms) ? (req.body.vms as string[]) : [] };
    v1Store.state.network_groups.push(g);
    v1Store.save();
    res.json(g);
  });

  app.delete('/api/koto/v1/network-groups/:name', (req: Request, res: Response) => {
    v1Store.state.network_groups = v1Store.state.network_groups.filter((g) => g.name !== req.params.name);
    v1Store.save();
    res.json({ ok: true });
  });

  app.post('/api/koto/v1/ports', (req: Request, res: Response) => {
    const vmId = String(req.body?.vm_id || '');
    const hostPort = Number(req.body?.host_port);
    const guestPort = Number(req.body?.guest_port);
    if (!vmId || !hostPort || !guestPort) {
      res.status(400).json({ error: 'VM, host port, and guest port are required' });
      return;
    }
    const port = {
      id: `port-${Date.now().toString(36).slice(-4)}`,
      vm_id: vmId,
      host_port: hostPort,
      guest_port: guestPort,
      protocol: (req.body?.protocol === 'udp' ? 'udp' : 'tcp') as 'tcp' | 'udp',
      host_ip: String(req.body?.host_ip || '0.0.0.0'),
      active: true,
    };
    v1Store.state.published_ports.unshift(port);
    v1Store.save();
    res.json(port);
  });

  app.delete('/api/koto/v1/ports/:id', (req: Request, res: Response) => {
    v1Store.state.published_ports = v1Store.state.published_ports.filter((p) => p.id !== req.params.id);
    v1Store.save();
    res.json({ ok: true });
  });

  // =========================================================================
  // 6. Checkpoints & 1.19.0-dev Snapshot Restore / Prune
  // =========================================================================
  app.get('/api/koto/v1/checkpoints', (_req: Request, res: Response) => {
    res.json({ checkpoints: v1Store.state.checkpoints });
  });

  app.post('/api/koto/v1/checkpoints', (req: Request, res: Response) => {
    const vmId = String(req.body?.vm_id || '');
    const s = findServer(vmId);
    if (!s) {
      res.status(404).json({ error: 'VM not found' });
      return;
    }
    const chk = {
      id: `chk-${Date.now().toString(36).slice(-5)}`,
      vm_id: s.resource_id,
      vm_title: s.title,
      label: String(req.body?.label || `checkpoint-${s.title}`),
      mem_backend: (['File', 'Uffd', 'SharedMemfd'].includes(String(req.body?.mem_backend))
        ? String(req.body?.mem_backend)
        : 'SharedMemfd') as 'File' | 'Uffd' | 'SharedMemfd',
      size_mib: Math.round(s.memory_megabytes * 0.4),
      created_at: nowStr(),
      status: 'Ready' as const,
    };
    v1Store.state.checkpoints.unshift(chk);
    v1Store.save();
    res.json(chk);
  });

  app.post('/api/koto/v1/checkpoints/:id/restore', (req: Request, res: Response) => {
    const chk = v1Store.state.checkpoints.find((c) => c.id === req.params.id);
    if (!chk) {
      res.status(404).json({ error: 'Checkpoint not found' });
      return;
    }
    const s = findServer(chk.vm_id);
    if (s) s.status = 'Running';
    store.save();
    res.json({ ok: true, restored: chk.id });
  });

  app.get('/api/koto/v1/snapshots/:id/export', (req: Request, res: Response) => {
    const snap = store.state.snapshots.find((x) => x.name === req.params.id);
    if (!snap) {
      res.status(404).json({ error: 'Snapshot not found' });
      return;
    }
    const cfg = v1Store.state.vm_configs[snap.server];
    res.json({
      format: 'koto-snapshot-bundle/v1',
      firecracker_version: 'v1.19.0-dev',
      exported_at: nowStr(),
      snapshot: snap,
      vm_config_snapshot: cfg
        ? {
            machine_config: cfg.machine_config,
            boot_args: cfg.boot_args,
            drives: cfg.drives,
            network_interfaces: cfg.network_interfaces,
            vsock: cfg.vsock,
          }
        : null,
    });
  });

  app.post('/api/koto/v1/snapshots/:id/restore', (req: Request, res: Response) => {
    const snap = store.state.snapshots.find((x) => x.name === req.params.id);
    if (!snap) {
      res.status(404).json({ error: 'Snapshot not found' });
      return;
    }
    if (snap.status !== 'Available' || !snap.is_restorable) {
      res.status(400).json({ error: `Snapshot '${snap.name}' is not restorable (${snap.status}).` });
      return;
    }
    const driveOverrides = Array.isArray(req.body?.drive_overrides) ? (req.body.drive_overrides as string[]) : [];
    const pmemOverrides = Array.isArray(req.body?.pmem_overrides) ? (req.body.pmem_overrides as string[]) : [];
    const networkOverrides = Array.isArray(req.body?.network_overrides) ? (req.body.network_overrides as string[]) : [];
    const vsockOverride = req.body?.vsock_override ? String(req.body.vsock_override).trim() : '';

    const s = findServer(snap.server);
    if (s) {
      s.status = req.body?.resume !== false ? 'Running' : 'Paused';
      s.state_observed_at = nowStr();
      const cfg = v1Store.ensureVmConfig(s.resource_id, s.title, s.vcpus, s.memory_megabytes, s.status);
      if (['Snapshot', 'None', 'Transparent', '2M'].includes(String(req.body?.huge_pages))) {
        cfg.machine_config.huge_pages = String(req.body.huge_pages) as 'None' | '2M' | 'Snapshot' | 'Transparent';
      }
      if (req.body?.track_dirty_pages !== undefined) {
        cfg.machine_config.track_dirty_pages = Boolean(req.body.track_dirty_pages);
      }
      for (const item of driveOverrides) {
        const idx = item.indexOf('=');
        if (idx > 0) {
          const dId = item.slice(0, idx).trim();
          const dPath = item.slice(idx + 1).trim();
          const drv = cfg.drives.find((d) => d.drive_id === dId);
          if (drv && dPath) drv.path_on_host = dPath;
        }
      }
      for (const item of pmemOverrides) {
        const idx = item.indexOf('=');
        if (idx > 0) {
          const pId = item.slice(0, idx).trim();
          const pPath = item.slice(idx + 1).trim();
          const pm = cfg.pmem.find((p) => p.id === pId);
          if (pm && pPath) pm.path_on_host = pPath;
        }
      }
      for (const item of networkOverrides) {
        const idx = item.indexOf('=');
        if (idx > 0) {
          const ifId = item.slice(0, idx).trim();
          const tap = item.slice(idx + 1).trim();
          const ifc = cfg.network_interfaces.find((n) => n.iface_id === ifId);
          if (ifc && tap) ifc.host_dev_name = tap;
        }
      }
      if (vsockOverride) {
        cfg.vsock.uds_path = vsockOverride;
      }
      cfg.agent.connected = s.status === 'Running' && cfg.agent.installed;
      cfg.logs.unshift({
        ts: nowStr(),
        source: 'firecracker',
        level: 'INFO',
        message: `PUT /snapshot/load (${snap.name}) backend=${req.body?.mem_backend || 'File'} resume=${req.body?.resume !== false}`,
      });
      store.save();
      v1Store.save();
    }
    res.json({
      ok: true,
      snapshot: snap.name,
      vm: snap.server,
      compatibility: { firecracker: '1.19.0-dev', verified: true },
      flags: {
        resume: req.body?.resume !== false,
        mem_backend: req.body?.mem_backend || 'File',
        clock_realtime: Boolean(req.body?.clock_realtime),
        huge_pages: req.body?.huge_pages || 'None',
        track_dirty_pages: Boolean(req.body?.track_dirty_pages),
        drive_overrides: driveOverrides,
        pmem_overrides: pmemOverrides,
        network_overrides: networkOverrides,
        vsock_override: vsockOverride || null,
      },
    });
  });

  app.post('/api/koto/v1/snapshots/prune', (_req: Request, res: Response) => {
    const before = store.state.snapshots.length;
    store.state.snapshots = store.state.snapshots.filter((s) => s.keep);
    store.save();
    res.json({ pruned: before - store.state.snapshots.length });
  });

  // =========================================================================
  // 7. Presets & Declarative Apply / Compose
  // =========================================================================
  app.get('/api/koto/v1/presets', (_req: Request, res: Response) => {
    res.json({ presets: v1Store.state.presets });
  });

  app.post('/api/koto/v1/presets', (req: Request, res: Response) => {
    const name = String(req.body?.name || '').trim();
    if (!name) {
      res.status(400).json({ error: 'Preset name is required' });
      return;
    }
    const p = {
      name,
      cpus: Math.max(1, Number(req.body?.cpus || 2)),
      memory_mib: Math.max(128, Number(req.body?.memory_mib || 2048)),
      kernel: String(req.body?.kernel || 'vmlinux-6.6.58'),
      image: String(req.body?.image || 'ghcr.io/coffeeinit/koto-ubuntu:24.04'),
      rootfs_format: (req.body?.rootfs_format === 'squashfs' ? 'squashfs' : 'ext4') as 'ext4' | 'squashfs',
      boot_args: String(req.body?.boot_args || 'console=ttyS0 reboot=k panic=1 pci=off init=/koto-init'),
      network: String(req.body?.network || 'koto-default'),
      description: String(req.body?.description || ''),
      created_at: nowStr(),
    };
    v1Store.state.presets = v1Store.state.presets.filter((x) => x.name !== name);
    v1Store.state.presets.unshift(p);
    v1Store.save();
    res.json(p);
  });

  app.delete('/api/koto/v1/presets/:name', (req: Request, res: Response) => {
    v1Store.state.presets = v1Store.state.presets.filter((p) => p.name !== req.params.name);
    v1Store.save();
    res.json({ ok: true });
  });

  app.post('/api/koto/v1/apply', async (req: Request, res: Response) => {
    // Desired-state apply (k8s-like): upsert projects, groups, and VMs
    // in one call. Idempotent: a repeat apply updates in place.
    if (
      Array.isArray(req.body?.projects) ||
      Array.isArray(req.body?.groups) ||
      Array.isArray(req.body?.vms)
    ) {
      const summary = { projects: [] as string[], groups: [] as string[], vms: [] as string[], commands: [] as string[] };
      for (const raw of (req.body.projects ?? []) as Record<string, unknown>[]) {
        const name = String(raw.name ?? '').trim().toLowerCase().slice(0, 64);
        if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) continue;
        let project = v1Store.state.projects.find((p) => p.name === name);
        if (!project) {
          project = {
            id: `prj-${Date.now().toString(36)}-${summary.projects.length}`,
            name,
            labels: parseLabels(raw.labels),
            quota: parseProjectQuota(raw.quota),
            created_at: new Date().toISOString(),
          };
          v1Store.state.projects.push(project);
        } else {
          if (raw.labels !== undefined) project.labels = parseLabels(raw.labels);
          if (raw.quota !== undefined) project.quota = parseProjectQuota(raw.quota);
        }
        summary.projects.push(name);
      }
      for (const raw of (req.body.groups ?? []) as Record<string, unknown>[]) {
        const name = String(raw.name ?? '').trim().toLowerCase().slice(0, 64);
        if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) continue;
        const templateRaw = (raw.template ?? {}) as Record<string, unknown>;
        const template = {
          vcpus: Math.max(1, Number(templateRaw.vcpus ?? raw.vcpus ?? 2) || 2),
          memory_megabytes: Math.max(256, Number(templateRaw.memory_megabytes ?? raw.memory_megabytes ?? 4096) || 4096),
          disk_gigabytes: Math.max(1, Number(templateRaw.disk_gigabytes ?? raw.disk_gigabytes ?? 40) || 40),
          image: String(templateRaw.image ?? raw.image ?? '').slice(0, 128),
        };
        let group = v1Store.state.vm_groups.find((g) => g.name === name);
        if (!group) {
          group = {
            id: `grp-${Date.now().toString(36)}-${summary.groups.length}`,
            name,
            project: String(raw.project ?? 'default').slice(0, 64),
            region: String(raw.region ?? (clusterMode() === 'single' ? 'local' : '')).slice(0, 64),
            replicas: Math.max(0, Math.floor(Number(raw.replicas ?? 1) || 0)),
            template,
            labels: parseLabels(raw.labels),
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          };
          v1Store.state.vm_groups.push(group);
        } else {
          group.replicas = Math.max(0, Math.floor(Number(raw.replicas ?? group.replicas) || 0));
          group.template = template;
          if (raw.labels !== undefined) group.labels = parseLabels(raw.labels);
          group.updated_at = new Date().toISOString();
        }
        summary.groups.push(name);
      }
      for (const raw of (req.body.vms ?? []) as Record<string, unknown>[]) {
        const name = String(raw.name ?? '').trim();
        if (!name) continue;
        const result = await createVm(name, raw);
        summary.vms.push(name);
        const command = (result.body as { command?: { id: string } }).command;
        if (command) summary.commands.push(command.id);
      }
      recordEvent('apply', 'system', 'central', `Apply upserted ${summary.projects.length} projects, ${summary.groups.length} groups, ${summary.vms.length} VMs.`);
      v1Store.save();
      return res.json({ ok: true, applied: summary, revision: stateStore.revision() });
    }
    const action = String(req.body?.action || 'apply');
    let parsed: { name?: string; cpus?: number; memory_mib?: number; image?: string; kernel?: string } = {};
    try {
      const raw = String(req.body?.manifest || '{}').trim();
      parsed = raw.startsWith('{')
        ? JSON.parse(raw)
        : Object.fromEntries(
            raw
              .split('\n')
              .map((l) => l.trim())
              .filter((l) => l && !l.startsWith('#') && l.includes(':'))
              .map((l) => {
                const i = l.indexOf(':');
                const k = l.slice(0, i).trim();
                const val = l.slice(i + 1).trim();
                return [k, /^\d+$/.test(val) ? Number(val) : val];
              })
          );
    } catch {
      res.status(400).json({ error: 'Manifest must be valid JSON or key: value YAML.' });
      return;
    }

    const vmTitle = String(parsed.name || 'declarative-vm').trim();
    const existing = store.state.servers.find((s) => s.title === vmTitle || s.resource_id === vmTitle);

    if (action === 'diff') {
      res.json({
        diff: existing
          ? `~ vm/${vmTitle}: cpus ${existing.vcpus} -> ${parsed.cpus || existing.vcpus}, memory ${existing.memory_megabytes} -> ${parsed.memory_mib || existing.memory_megabytes}`
          : `+ create vm/${vmTitle} (${parsed.cpus || 2} vCPU, ${parsed.memory_mib || 2048} MiB, image=${parsed.image || 'ubuntu:24.04'})`,
      });
      return;
    }

    if (action === 'delete') {
      if (existing) {
        if (v1Store.state.vm_configs[existing.resource_id]?.locked) {
          res.status(409).json({ error: `VM '${vmTitle}' is locked. Unlock before deleting.` });
          return;
        }
        for (const vol of v1Store.state.volumes) {
          if (vol.attached_vm === existing.resource_id) {
            vol.attached_vm = null;
            vol.status = 'Available';
            vol.mount_point = null;
          }
        }
        for (const net of v1Store.state.networks) {
          net.allocated_ips = net.allocated_ips.filter((a) => a.vm_id !== existing.resource_id);
        }
        v1Store.state.published_ports = v1Store.state.published_ports.filter((pt) => pt.vm_id !== existing.resource_id);
        delete v1Store.state.vm_configs[existing.resource_id];
        v1Store.save();
        store.state.servers = store.state.servers.filter((s) => s.resource_id !== existing.resource_id);
        store.save();
      }
      res.json({ ok: true, message: existing ? `Deleted ${vmTitle}` : `No VM named ${vmTitle}` });
      return;
    }

    // apply
    if (existing) {
      if (parsed.cpus) existing.vcpus = Number(parsed.cpus);
      if (parsed.memory_mib) existing.memory_megabytes = Number(parsed.memory_mib);
      if (parsed.image) existing.image_title = String(parsed.image);
      store.save();
      res.json({ ok: true, message: `Updated ${vmTitle}`, resource_id: existing.resource_id });
      return;
    }

    const num = store.state.servers.length + 1;
    const id = `vm-${String(num).padStart(3, '0')}`;
    const vcpus = Number(parsed.cpus || 2);
    const memMib = Number(parsed.memory_mib || 2048);
    const created: StoredServer = {
      name: id,
      resource_id: id,
      atlas_vm_id: `koto-${id}`,
      title: vmTitle,
      team: TEAM_NAME,
      region: 'mumbai',
      status: 'Running',
      sleep_state: '',
      plan: 'plan-standard',
      plan_title: 'Declarative',
      plan_rate: 18,
      plan_currency: 'USD',
      plan_billing_cycle: 'Monthly',
      frappe_version: null,
      vcpus,
      memory_megabytes: memMib,
      disk_gigabytes: 40,
      ipv6_address: null,
      public_ipv4: null,
      ipv4: null,
      ports: [],
      published_ports: [],
      image_ref: String(parsed.image || ''),
      public_ipv6: null,
      image_offering: 'ubuntu',
      image_title: String(parsed.image || 'Ubuntu 24.04 LTS'),
      image_description: 'Created via koto apply -f',
      gateway_url: null,
      state_observed_at: nowStr(),
      creation: nowStr(),
      created_by: store.state.team.owner,
      created_by_name: 'koto apply',
      has_public_ipv6: 0,
      is_firewall_enabled: 1,
      is_termination_protected: 0,
      has_ipv4_internet: 0,
      has_wireguard_access: 0,
      sleep_after_idle_seconds: 0,
      is_idle_sleep_available: true,
      kernel_id: String(parsed.kernel || ''),
      firewall_rules: {
        inbound: [{ protocol: 'tcp', ports: '22', cidrs: ['0.0.0.0/0', '::/0'] }],
        outbound: [{ protocol: 'any', ports: '', cidrs: ['0.0.0.0/0', '::/0'] }],
      },
      firewall_rulesets: [],
      ssh_key_ids: [],
      automatic_snapshots: true,
    };
    store.state.servers.unshift(created);
    v1Store.state.vm_configs[id] = createDefaultVmConfig(id, vmTitle, vcpus, memMib, 'Running');
    store.save();
    v1Store.save();
    res.json({ ok: true, message: `Created ${vmTitle} (${id})`, resource_id: id });
  });

  // =========================================================================
  // 8. Per-VM Extended Firecracker v1.19.0-dev & Guest Agent Endpoints
  // =========================================================================
  app.get('/api/koto/v1/vms/:id/details', (req: Request, res: Response) => {
    const s = findServer(String(req.params.id));
    if (!s) {
      res.status(404).json({ error: 'VM not found' });
      return;
    }
    const cfg = v1Store.ensureVmConfig(s.resource_id, s.title, s.vcpus, s.memory_megabytes, s.status);
    const syncFields = vmSyncFields(s);
    res.json({
      vm: publicVm(s),
      config: cfg,
      kernels: v1Store.state.kernels,
      images: v1Store.state.images.map(publicImage),
      volumes: v1Store.state.volumes,
      presets: v1Store.state.presets,
      ports: syncFields.ports,
      published_ports: syncFields.published_ports,
      published_port_records: v1Store.state.published_ports.filter((p) => p.vm_id === s.resource_id),
      snapshots: store.state.snapshots.filter((sn) => sn.server === s.resource_id),
    });
  });

  app.post('/api/koto/v1/vms/:id/lifecycle', (req: Request, res: Response) => {
    const s = findServer(String(req.params.id));
    if (!s) {
      res.status(404).json({ error: 'VM not found' });
      return;
    }
    const cfg = v1Store.ensureVmConfig(s.resource_id, s.title, s.vcpus, s.memory_megabytes, s.status);
    const action = String(req.body?.action || '');

    if (action === 'pause') s.status = 'Paused';
    else if (action === 'unpause' || action === 'start') {
      s.status = 'Running';
      cfg.agent.connected = cfg.agent.installed;
    } else if (action === 'stop' || action === 'kill' || action === 'halt') {
      s.status = 'Stopped';
      cfg.agent.connected = false;
      cfg.pid = null;
    } else if (action === 'restart' || action === 'reboot') {
      s.status = 'Running';
      cfg.agent.connected = cfg.agent.installed;
    } else if (action === 'lock') cfg.locked = true;
    else if (action === 'unlock') cfg.locked = false;
    else if (action === 'restart-policy' && req.body?.policy) {
      cfg.restart_policy = req.body.policy;
    } else if (action === 'clone') {
      const num = store.state.servers.length + 1;
      const newId = `vm-${String(num).padStart(3, '0')}`;
      const newTitle = String(req.body?.new_name || `${s.title}-clone`);
      const cloned: StoredServer = {
        ...JSON.parse(JSON.stringify(s)),
        name: newId,
        resource_id: newId,
        atlas_vm_id: `koto-${newId}`,
        title: newTitle,
        status: 'Stopped',
        creation: nowStr(),
        state_observed_at: nowStr(),
      };
      store.state.servers.unshift(cloned);
      v1Store.state.vm_configs[newId] = JSON.parse(JSON.stringify(cfg));
      v1Store.state.vm_configs[newId].api_sock = `/run/koto/${newId}/firecracker.sock`;
      store.save();
      v1Store.save();
      res.json({ ok: true, cloned_id: newId });
      return;
    } else if (action === 'commit') {
      const ref = String(req.body?.image_ref || `local/${s.title}:snapshot`);
      v1Store.state.images.unshift({
        id: `img-commit-${Date.now().toString(36).slice(-4)}`,
        ref,
        tag: ref.split(':')[1] || 'latest',
        offering: s.image_offering,
        architecture: 'x86_64',
        rootfs_format: 'ext4',
        rootfs_size_mib: 0,
        compressed_size_mib: 0,
        digest: '',
        channel: 'stable',
        verified: false,
        mounted: false,
        mount_path: null,
        layers: [],
        labels: { source_vm: s.resource_id },
        annotations: {},
        created_at: nowStr(),
      });
    } else if (action === 'preset-apply' && req.body?.preset) {
      const pr = v1Store.state.presets.find((x) => x.name === String(req.body.preset));
      if (pr) {
        s.vcpus = pr.cpus;
        s.memory_megabytes = pr.memory_mib;
        s.kernel_id = pr.kernel;
        cfg.machine_config.vcpu_count = pr.cpus;
        cfg.machine_config.mem_size_mib = pr.memory_mib;
        cfg.boot_args = pr.boot_args;
      }
    } else if (action === 'fc-action' && req.body?.fc_action) {
      cfg.logs.unshift({
        ts: nowStr(),
        source: 'firecracker',
        level: 'INFO',
        message: `PUT /actions -> ${String(req.body.fc_action)}`,
      });
    }

    s.state_observed_at = nowStr();
    cfg.logs.unshift({
      ts: nowStr(),
      source: 'firecracker',
      level: 'INFO',
      message: `Lifecycle command executed: ${action}`,
    });
    store.save();
    v1Store.save();
    res.json({ ok: true, vm: s, config: cfg });
  });

  app.get('/api/koto/v1/vms/:id/config', (req: Request, res: Response) => {
    const s = findServer(String(req.params.id));
    if (!s) return void res.status(404).json({ error: 'VM not found' });
    const cfg = v1Store.ensureVmConfig(s.resource_id, s.title, s.vcpus, s.memory_megabytes, s.status);
    res.json({
      vm_id: s.resource_id,
      title: s.title,
      status: s.status,
      firecracker_version: cfg.firecracker_version,
      instance_info: {
        id: s.resource_id,
        state: s.status === 'Running' ? 'Running' : s.status === 'Paused' ? 'Paused' : 'Not started',
        vmm_version: '1.19.0-dev',
        app_name: 'Firecracker',
      },
      'machine-config': cfg.machine_config,
      'boot-source': {
        kernel_image_path: `/var/lib/koto/kernels/${s.kernel_id}`,
        boot_args: cfg.boot_args,
      },
      drives: cfg.drives,
      'network-interfaces': cfg.network_interfaces,
      vsock: cfg.vsock.enabled ? cfg.vsock : null,
      'mmds-config': {
        version: cfg.mmds.version,
        ipv4_address: cfg.mmds.ipv4_address,
        disable_host_get: cfg.mmds.disable_host_get,
      },
      balloon: cfg.balloon.enabled ? cfg.balloon : null,
      entropy: cfg.entropy.enabled ? {} : null,
      logger: cfg.logger,
    });
  });

  app.post('/api/koto/v1/vms/:id/balloon/stats', (req: Request, res: Response) => {
    const s = findServer(String(req.params.id));
    if (!s) return void res.status(404).json({ error: 'VM not found' });
    const cfg = v1Store.ensureVmConfig(s.resource_id, s.title, s.vcpus, s.memory_megabytes, s.status);
    if (!cfg.balloon.enabled) {
      res.status(400).json({ error: 'Balloon device is not enabled on this VM.' });
      return;
    }
    const targetMib = cfg.balloon.amount_mib;
    res.json({
      target_pages: Math.round((targetMib * 1024) / 4),
      actual_pages: Math.round((targetMib * 1024) / 4),
      target_mib: targetMib,
      actual_mib: targetMib,
      swap_in: 0,
      swap_out: 0,
      major_faults: 12,
      minor_faults: 1840,
      free_memory: Math.max(256, cfg.machine_config.mem_size_mib - targetMib - 512) * 1024 * 1024,
      total_memory: cfg.machine_config.mem_size_mib * 1024 * 1024,
      available_memory: Math.max(256, cfg.machine_config.mem_size_mib - targetMib - 320) * 1024 * 1024,
      hinting_active: cfg.balloon.hinting_active,
      reporting_enabled: cfg.balloon.reporting_enabled,
    });
  });

  app.post('/api/koto/v1/vms/:id/balloon/hinting/:action', (req: Request, res: Response) => {
    const s = findServer(String(req.params.id));
    if (!s) return void res.status(404).json({ error: 'VM not found' });
    const cfg = v1Store.ensureVmConfig(s.resource_id, s.title, s.vcpus, s.memory_megabytes, s.status);
    if (!cfg.balloon.enabled) {
      res.status(400).json({ error: 'Enable the balloon device before controlling hinting.' });
      return;
    }
    const act = String(req.params.action || 'status');
    if (act === 'start') {
      cfg.balloon.hinting_active = true;
      cfg.balloon.free_page_hinting_mib = Math.max(128, cfg.balloon.free_page_hinting_mib || 256);
    } else if (act === 'stop') {
      cfg.balloon.hinting_active = false;
    }
    cfg.logs.unshift({
      ts: nowStr(),
      source: 'firecracker',
      level: 'INFO',
      message: `POST /balloon/hinting/${act} -> active=${cfg.balloon.hinting_active}`,
    });
    v1Store.save();
    res.json({ ok: true, balloon: cfg.balloon });
  });

  app.put('/api/koto/v1/vms/:id/firecracker', (req: Request, res: Response) => {
    const s = findServer(String(req.params.id));
    if (!s) {
      res.status(404).json({ error: 'VM not found' });
      return;
    }
    const cfg = v1Store.ensureVmConfig(s.resource_id, s.title, s.vcpus, s.memory_megabytes, s.status);
    if (cfg.locked) {
      res.status(409).json({ error: 'VM configuration is locked. Unlock the VM first.' });
      return;
    }
    const body = (req.body || {}) as Record<string, unknown>;

    // Firecracker API runtime mutability check: machine_config, boot_args, kernel_id, vsock, enclave are pre-boot only when VM is Running
    if (s.status === 'Running') {
      const changedPreboot: string[] = [];
      if (body.machine_config && typeof body.machine_config === 'object') {
        const mc = body.machine_config as Record<string, unknown>;
        for (const key of ['vcpu_count', 'mem_size_mib', 'smt', 'cpu_template', 'huge_pages', 'track_dirty_pages', 'pcie_hotplug_ports'] as const) {
          if (mc[key] !== undefined && mc[key] !== cfg.machine_config[key]) {
            changedPreboot.push(`machine_config.${key}`);
          }
        }
      }
      if (typeof body.boot_args === 'string' && body.boot_args !== cfg.boot_args) {
        changedPreboot.push('boot_args');
      }
      if (typeof body.kernel_id === 'string' && body.kernel_id !== s.kernel_id) {
        changedPreboot.push('kernel_id');
      }
      if (body.vsock && typeof body.vsock === 'object') {
        const vs = body.vsock as Record<string, unknown>;
        for (const key of ['enabled', 'guest_cid', 'uds_path', 'dmb_size_mib'] as const) {
          if (vs[key] !== undefined && vs[key] !== cfg.vsock[key]) {
            changedPreboot.push(`vsock.${key}`);
          }
        }
      }
      if (body.enclave && typeof body.enclave === 'object') {
        const enc = body.enclave as Record<string, unknown>;
        for (const key of ['enabled', 'cpu_pool_size', 'image_path'] as const) {
          if (enc[key] !== undefined && enc[key] !== cfg.enclave[key]) {
            changedPreboot.push(`enclave.${key}`);
          }
        }
      }
      if (changedPreboot.length > 0) {
        res.status(409).json({
          error: `Cannot modify pre-boot Firecracker fields while VM is Running (${changedPreboot.join(', ')}). Stop the VM first, or update runtime-mutable devices (balloon, mmds, logger).`,
        });
        return;
      }
    }

    if (body.machine_config && typeof body.machine_config === 'object') {
      Object.assign(cfg.machine_config, body.machine_config);
      s.vcpus = cfg.machine_config.vcpu_count;
      s.memory_megabytes = cfg.machine_config.mem_size_mib;
    }
    if (typeof body.boot_args === 'string') cfg.boot_args = body.boot_args;
    if (typeof body.kernel_id === 'string') s.kernel_id = body.kernel_id;
    if (body.vsock && typeof body.vsock === 'object') Object.assign(cfg.vsock, body.vsock);
    if (body.mmds && typeof body.mmds === 'object') Object.assign(cfg.mmds, body.mmds);
    if (body.balloon && typeof body.balloon === 'object') Object.assign(cfg.balloon, body.balloon);
    if (body.entropy && typeof body.entropy === 'object') Object.assign(cfg.entropy, body.entropy);
    if (body.serial && typeof body.serial === 'object') Object.assign(cfg.serial, body.serial);
    if (body.logger && typeof body.logger === 'object') Object.assign(cfg.logger, body.logger);
    if (body.hotplug_memory && typeof body.hotplug_memory === 'object') Object.assign(cfg.hotplug_memory, body.hotplug_memory);
    if (body.enclave && typeof body.enclave === 'object') Object.assign(cfg.enclave, body.enclave);
    if (body.jailer && typeof body.jailer === 'object') Object.assign(cfg.jailer, body.jailer);
    if (body.env_vars && typeof body.env_vars === 'object') cfg.env_vars = body.env_vars as Record<string, string>;
    if (body.labels && typeof body.labels === 'object') cfg.labels = body.labels as Record<string, string>;
    if (body.annotations && typeof body.annotations === 'object') cfg.annotations = body.annotations as Record<string, string>;

    cfg.logs.unshift({
      ts: nowStr(),
      source: 'firecracker',
      level: 'INFO',
      message: 'Updated Firecracker v1.19.0-dev configuration',
    });
    store.save();
    v1Store.save();
    res.json({ ok: true, config: cfg });
  });

  // Drives (/drives/{id}) + update + resize + grow-fs + hot-unplug
  app.post('/api/koto/v1/vms/:id/drives', (req: Request, res: Response) => {
    const s = findServer(String(req.params.id));
    if (!s) return void res.status(404).json({ error: 'VM not found' });
    const cfg = v1Store.ensureVmConfig(s.resource_id, s.title);
    if (cfg.locked) return void res.status(409).json({ error: 'VM configuration is locked.' });
    const driveId = String(req.body?.drive_id || `drive-${cfg.drives.length}`);
    cfg.drives = cfg.drives.filter((d) => d.drive_id !== driveId);
    cfg.drives.push({
      drive_id: driveId,
      path_on_host: String(req.body?.path_on_host || `/var/lib/koto/drives/${driveId}.raw`),
      is_root_device: Boolean(req.body?.is_root_device),
      is_read_only: Boolean(req.body?.is_read_only),
      cache_type: req.body?.cache_type === 'Writeback' ? 'Writeback' : 'Unsafe',
      io_engine: req.body?.io_engine === 'Async' ? 'Async' : 'Sync',
      partuuid: String(req.body?.partuuid || ''),
      num_queues: Number(req.body?.num_queues || 1),
      blk_size: Number(req.body?.blk_size || 512),
      discard: req.body?.discard !== false,
      image_format: req.body?.image_format === 'Vmdk' ? 'Vmdk' : 'Raw',
      dmb_size_mib: Number(req.body?.dmb_size_mib || 0),
      size_mib: Number(req.body?.size_mib || 10240),
    });
    v1Store.save();
    res.json(cfg.drives);
  });

  app.patch('/api/koto/v1/vms/:id/drives/:driveId', (req: Request, res: Response) => {
    const s = findServer(String(req.params.id));
    if (!s) return void res.status(404).json({ error: 'VM not found' });
    const cfg = v1Store.ensureVmConfig(s.resource_id, s.title);
    if (cfg.locked) return void res.status(409).json({ error: 'VM configuration is locked.' });
    const drv = cfg.drives.find((d) => d.drive_id === req.params.driveId);
    if (!drv) return void res.status(404).json({ error: 'Drive not found' });
    const body = (req.body || {}) as Record<string, unknown>;
    if (typeof body.cache_type === 'string') drv.cache_type = body.cache_type === 'Writeback' ? 'Writeback' : 'Unsafe';
    if (typeof body.io_engine === 'string') drv.io_engine = body.io_engine === 'Async' ? 'Async' : 'Sync';
    if (typeof body.partuuid === 'string') drv.partuuid = body.partuuid;
    if (body.is_read_only !== undefined) drv.is_read_only = Boolean(body.is_read_only);
    if (body.discard !== undefined) drv.discard = Boolean(body.discard);
    if (body.num_queues !== undefined) drv.num_queues = Number(body.num_queues);
    if (body.blk_size !== undefined) drv.blk_size = Number(body.blk_size);
    if (body.dmb_size_mib !== undefined) drv.dmb_size_mib = Number(body.dmb_size_mib);
    if (body.clear_rate_limit) {
      delete drv.rate_limiter;
    } else if (body.rate_limiter && typeof body.rate_limiter === 'object') {
      const rl = body.rate_limiter as Record<string, unknown>;
      drv.rate_limiter = {
        bw_size: Number(rl.bw_size ?? drv.rate_limiter?.bw_size ?? 0),
        bw_refill: Number(rl.bw_refill ?? drv.rate_limiter?.bw_refill ?? 1000),
        ops_size: Number(rl.ops_size ?? drv.rate_limiter?.ops_size ?? 0),
        ops_refill: Number(rl.ops_refill ?? drv.rate_limiter?.ops_refill ?? 1000),
      };
    }
    cfg.logs.unshift({
      ts: nowStr(),
      source: 'firecracker',
      level: 'INFO',
      message: `PATCH /drives/${drv.drive_id} updated configuration`,
    });
    v1Store.save();
    res.json(drv);
  });

  app.post('/api/koto/v1/vms/:id/drives/:driveId/resize', (req: Request, res: Response) => {
    const s = findServer(String(req.params.id));
    if (!s) return void res.status(404).json({ error: 'VM not found' });
    const cfg = v1Store.ensureVmConfig(s.resource_id, s.title);
    if (cfg.locked) return void res.status(409).json({ error: 'VM configuration is locked.' });
    const drv = cfg.drives.find((d) => d.drive_id === req.params.driveId);
    if (!drv) return void res.status(404).json({ error: 'Drive not found' });
    const currentMib = drv.size_mib ?? (drv.is_root_device ? s.disk_gigabytes * 1024 : 10240);
    const nextMib = req.body?.size_gb ? Number(req.body.size_gb) * 1024 : Number(req.body?.size_mib || currentMib);
    if (nextMib < currentMib) {
      res.status(400).json({ error: 'Drive size can only increase.' });
      return;
    }
    drv.size_mib = nextMib;
    if (drv.is_root_device) {
      s.disk_gigabytes = Math.ceil(nextMib / 1024);
      store.save();
    }
    cfg.logs.unshift({
      ts: nowStr(),
      source: 'firecracker',
      level: 'INFO',
      message: `Resized drive ${drv.drive_id} to ${nextMib} MiB`,
    });
    v1Store.save();
    res.json({ ok: true, drive: drv });
  });

  app.post('/api/koto/v1/vms/:id/drives/:driveId/grow-fs', (req: Request, res: Response) => {
    const s = findServer(String(req.params.id));
    if (!s) return void res.status(404).json({ error: 'VM not found' });
    const cfg = v1Store.ensureVmConfig(s.resource_id, s.title, s.vcpus, s.memory_megabytes, s.status);
    const drv = cfg.drives.find((d) => d.drive_id === req.params.driveId);
    if (!drv) return void res.status(404).json({ error: 'Drive not found' });
    if (!cfg.agent.installed || !cfg.agent.connected || s.status !== 'Running') {
      res.status(503).json({
        error: `Guest agent unavailable on '${s.title}'. Start the VM and connect koto-init over vsock before running grow-fs.`,
      });
      return;
    }
    cfg.logs.unshift({
      ts: nowStr(),
      source: 'guest',
      level: 'INFO',
      message: `resize2fs/xfs_growfs completed on drive ${drv.drive_id} (${drv.size_mib || 10240} MiB)`,
    });
    v1Store.save();
    res.json({ ok: true, message: `Grew guest filesystem on ${drv.drive_id} via vsock agent`, size_mib: drv.size_mib || 10240 });
  });

  app.delete('/api/koto/v1/vms/:id/drives/:driveId', (req: Request, res: Response) => {
    const cfg = v1Store.state.vm_configs[String(req.params.id)];
    if (!cfg) return void res.status(404).json({ error: 'VM config not found' });
    if (cfg.locked) return void res.status(409).json({ error: 'VM configuration is locked.' });
    cfg.drives = cfg.drives.filter((d) => d.drive_id !== req.params.driveId);
    cfg.logs.unshift({
      ts: nowStr(),
      source: 'firecracker',
      level: 'INFO',
      message: `DELETE /drives/${req.params.driveId} (${req.query.force === 'true' ? 'forced' : 'graceful'})`,
    });
    v1Store.save();
    res.json(cfg.drives);
  });

  // Network interfaces (/network-interfaces/{id}) + hot-unplug + rate-limit
  app.post('/api/koto/v1/vms/:id/interfaces', (req: Request, res: Response) => {
    const s = findServer(String(req.params.id));
    if (!s) return void res.status(404).json({ error: 'VM not found' });
    const cfg = v1Store.ensureVmConfig(s.resource_id, s.title);
    if (cfg.locked) return void res.status(409).json({ error: 'VM configuration is locked.' });
    const ifaceId = String(req.body?.iface_id || `eth${cfg.network_interfaces.length}`);
    cfg.network_interfaces = cfg.network_interfaces.filter((n) => n.iface_id !== ifaceId);
    cfg.network_interfaces.push({
      iface_id: ifaceId,
      host_dev_name: String(req.body?.host_dev_name || `tap-${s.resource_id}-${cfg.network_interfaces.length}`),
      guest_mac: String(req.body?.guest_mac || `06:00:ac:18:00:${String(30 + cfg.network_interfaces.length).padStart(2, '0')}`),
      mtu: Number(req.body?.mtu || 1500),
      queues: Number(req.body?.queues || 1),
      dmb_size_mib: Number(req.body?.dmb_size_mib || 0),
      rx_bw: req.body?.rx_bw ? Number(req.body.rx_bw) : null,
      tx_bw: req.body?.tx_bw ? Number(req.body.tx_bw) : null,
    });
    v1Store.save();
    res.json(cfg.network_interfaces);
  });

  app.patch('/api/koto/v1/vms/:id/interfaces/:ifaceId', (req: Request, res: Response) => {
    const s = findServer(String(req.params.id));
    if (!s) return void res.status(404).json({ error: 'VM not found' });
    const cfg = v1Store.ensureVmConfig(s.resource_id, s.title);
    if (cfg.locked) return void res.status(409).json({ error: 'VM configuration is locked.' });
    const ifc = cfg.network_interfaces.find((n) => n.iface_id === req.params.ifaceId);
    if (!ifc) return void res.status(404).json({ error: 'Interface not found' });

    const body = (req.body || {}) as Record<string, unknown>;
    if (typeof body.guest_mac === 'string' && body.guest_mac.trim()) {
      ifc.guest_mac = body.guest_mac.trim();
    }
    if (body.mtu !== undefined) {
      ifc.mtu = Math.max(576, Number(body.mtu));
    }
    if (body.clear_rate_limit) {
      ifc.rx_bw = null;
      ifc.tx_bw = null;
    } else {
      // Section 9 rule: changing one direction leaves the other direction unchanged
      const hasRx = body.rx_bw !== undefined;
      const hasTx = body.tx_bw !== undefined;
      if (hasRx) ifc.rx_bw = body.rx_bw === null || body.rx_bw === '' ? null : Number(body.rx_bw);
      if (hasTx) ifc.tx_bw = body.tx_bw === null || body.tx_bw === '' ? null : Number(body.tx_bw);
    }
    cfg.logs.unshift({
      ts: nowStr(),
      source: 'firecracker',
      level: 'INFO',
      message: `PATCH /network-interfaces/${ifc.iface_id} rx_bw=${ifc.rx_bw ?? 'unlimited'} tx_bw=${ifc.tx_bw ?? 'unlimited'}`,
    });
    v1Store.save();
    res.json(ifc);
  });

  app.delete('/api/koto/v1/vms/:id/interfaces/:ifaceId', (req: Request, res: Response) => {
    const cfg = v1Store.state.vm_configs[String(req.params.id)];
    if (!cfg) return void res.status(404).json({ error: 'VM config not found' });
    if (cfg.locked) return void res.status(409).json({ error: 'VM configuration is locked.' });
    cfg.network_interfaces = cfg.network_interfaces.filter((n) => n.iface_id !== req.params.ifaceId);
    cfg.logs.unshift({
      ts: nowStr(),
      source: 'firecracker',
      level: 'INFO',
      message: `DELETE /network-interfaces/${req.params.ifaceId} (${req.query.force === 'true' ? 'forced' : 'graceful'})`,
    });
    v1Store.save();
    res.json(cfg.network_interfaces);
  });

  // Pmem (/pmem/{id}) & Device Passthrough (/device-passthrough/{id})
  app.post('/api/koto/v1/vms/:id/pmem', (req: Request, res: Response) => {
    const cfg = v1Store.state.vm_configs[String(req.params.id)];
    if (!cfg) return void res.status(404).json({ error: 'VM config not found' });
    const id = String(req.body?.id || `pmem-${cfg.pmem.length}`);
    cfg.pmem.push({
      id,
      path_on_host: String(req.body?.path_on_host || `/var/lib/koto/pmem/${id}.img`),
      root_device: Boolean(req.body?.root_device),
      read_only: Boolean(req.body?.read_only),
    });
    v1Store.save();
    res.json(cfg.pmem);
  });

  app.delete('/api/koto/v1/vms/:id/pmem/:pmemId', (req: Request, res: Response) => {
    const cfg = v1Store.state.vm_configs[String(req.params.id)];
    if (!cfg) return void res.status(404).json({ error: 'VM config not found' });
    cfg.pmem = cfg.pmem.filter((p) => p.id !== req.params.pmemId);
    v1Store.save();
    res.json(cfg.pmem);
  });

  app.post('/api/koto/v1/vms/:id/passthrough', (req: Request, res: Response) => {
    const cfg = v1Store.state.vm_configs[String(req.params.id)];
    if (!cfg) return void res.status(404).json({ error: 'VM config not found' });
    const id = String(req.body?.id || `pci-${cfg.device_passthrough.length}`);
    cfg.device_passthrough.push({
      id,
      sbdf: String(req.body?.sbdf || '0000:01:00.0'),
      dmb_size_mib: Number(req.body?.dmb_size_mib || 0),
    });
    v1Store.save();
    res.json(cfg.device_passthrough);
  });

  app.delete('/api/koto/v1/vms/:id/passthrough/:devId', (req: Request, res: Response) => {
    const cfg = v1Store.state.vm_configs[String(req.params.id)];
    if (!cfg) return void res.status(404).json({ error: 'VM config not found' });
    cfg.device_passthrough = cfg.device_passthrough.filter((d) => d.id !== req.params.devId);
    v1Store.save();
    res.json(cfg.device_passthrough);
  });

  // Guest Agent (exec, cp, top, install, restart) & Firecracker Raw API
  app.post('/api/koto/v1/vms/:id/agent', (req: Request, res: Response) => {
    const s = findServer(String(req.params.id));
    if (!s) return void res.status(404).json({ error: 'VM not found' });
    const cfg = v1Store.ensureVmConfig(s.resource_id, s.title, s.vcpus, s.memory_megabytes, s.status);
    const action = String(req.body?.action || '');

    if (action === 'install') {
      cfg.agent.installed = true;
      cfg.agent.connected = s.status === 'Running';
      v1Store.save();
      res.json({ ok: true, agent: cfg.agent });
      return;
    }
    if (action === 'toggle-disconnect') {
      cfg.agent.connected = !cfg.agent.connected;
      v1Store.save();
      res.json({ ok: true, agent: cfg.agent });
      return;
    }
    if (action === 'restart') {
      cfg.agent.connected = cfg.agent.installed && s.status === 'Running';
      cfg.agent.uptime_seconds = 1;
      v1Store.save();
      res.json({ ok: true, agent: cfg.agent });
      return;
    }

    // Strict v1 spec Section 25 rule: return clear error if agent unavailable
    if (!cfg.agent.installed || !cfg.agent.connected || s.status !== 'Running') {
      res.status(503).json({
        error: `Guest agent unavailable on '${s.title}' (${s.status}). Firecracker does not provide a guest shell without koto-init vsock agent running.`,
      });
      return;
    }

    if (action === 'exec') {
      const cmd = String(req.body?.command || 'uname -a').trim();
      let output = '';
      if (cmd.startsWith('uname')) output = `Linux ${s.title} 6.6.58-fc #1 SMP PREEMPT_DYNAMIC x86_64 GNU/Linux`;
      else if (cmd.startsWith('ip')) output = `1: lo: <LOOPBACK,UP>\n2: eth0: inet ${s.public_ipv4 || '172.24.0.10'}/24`;
      else if (cmd.startsWith('df')) output = `/dev/vda   40G   11G   29G  28% /`;
      else if (cmd.startsWith('ps')) output = `PID   USER     TIME  COMMAND\n1     root     0:01  /koto-init --vsock-port 5000\n94    root     0:04  /usr/local/bin/app`;
      else output = `[vsock cid=${cfg.vsock.guest_cid}:5000] exit 0\nexecuted: ${cmd}`;
      cfg.logs.unshift({ ts: nowStr(), source: 'guest', level: 'INFO', message: `koto vm exec: ${cmd}` });
      v1Store.save();
      res.json({ ok: true, stdout: output, exit_code: 0 });
      return;
    }

    if (action === 'cp') {
      const src = String(req.body?.source || '');
      const dst = String(req.body?.destination || '');
      cfg.logs.unshift({ ts: nowStr(), source: 'guest', level: 'INFO', message: `koto vm cp ${src} -> ${dst}` });
      v1Store.save();
      res.json({ ok: true, message: `Transferred ${src} -> ${dst} over vsock` });
      return;
    }

    if (action === 'top') {
      res.json({
        ok: true,
        processes: [
          { pid: 1, user: 'root', cpu: '0.1%', mem: '4.2M', command: '/koto-init --vsock-port 5000' },
          { pid: 52, user: 'root', cpu: '0.3%', mem: '12.4M', command: 'systemd-journald' },
          { pid: 94, user: 'app', cpu: '2.4%', mem: '148.0M', command: '/usr/local/bin/server' },
        ],
      });
      return;
    }

    res.json({ ok: true });
  });

  app.post('/api/koto/v1/vms/:id/api-raw', (req: Request, res: Response) => {
    const s = findServer(String(req.params.id));
    if (!s) return void res.status(404).json({ error: 'VM not found' });
    const cfg = v1Store.ensureVmConfig(s.resource_id, s.title);
    const method = String(req.body?.method || 'GET').toUpperCase();
    const apiPath = String(req.body?.path || '/');
    if (method !== 'GET' && !req.body?.allow_write) {
      res.status(400).json({ error: 'Write operations require --allow-write confirmation.' });
      return;
    }
    if (method === 'GET' && apiPath === '/mmds' && cfg.mmds.disable_host_get) {
      res.status(403).json({
        error: 'GET /mmds blocked: mmds-config has disable_host_get enabled (--disable-host-get).',
      });
      return;
    }
    let responsePayload: unknown = { status: 'ok', api_socket: cfg.api_sock };
    if (apiPath === '/' || apiPath === '/instance-info') {
      responsePayload = {
        id: s.resource_id,
        state: s.status === 'Running' ? 'Running' : s.status === 'Paused' ? 'Paused' : 'Not started',
        vmm_version: '1.19.0-dev',
        app_name: 'Firecracker',
      };
    } else if (apiPath === '/version') {
      responsePayload = { firecracker_version: '1.19.0-dev' };
    } else if (apiPath === '/machine-config') {
      responsePayload = cfg.machine_config;
    } else if (apiPath === '/balloon') {
      responsePayload = cfg.balloon;
    } else if (apiPath === '/balloon/statistics') {
      responsePayload = {
        target_mib: cfg.balloon.amount_mib,
        actual_mib: cfg.balloon.amount_mib,
        hinting_active: cfg.balloon.hinting_active,
        reporting_enabled: cfg.balloon.reporting_enabled,
      };
    } else if (apiPath === '/mmds') {
      responsePayload = cfg.mmds.data;
    } else if (apiPath === '/vm/config') {
      responsePayload = cfg;
    }
    res.json({ ok: true, method, path: apiPath, status_code: 200, response: responsePayload });
  });


  // =========================================================================
  // 9. Deepen partials: direct verbs for wait, rename, attach, cp, stats,
  // top, image build/save/load/search/history/manifest, commit, compose,
  // port-forward, debug, supervisor, guest agent, metrics, node logs.
  // =========================================================================
  function ingestMetricList(
    series: Record<string, ReturnType<typeof normalizeMetricSample>[]>,
    raw: unknown,
    source: string,
    keyOf: (item: Record<string, unknown>) => string,
  ) {
    const items: Record<string, unknown>[] = Array.isArray(raw)
      ? (raw as Record<string, unknown>[])
      : raw && typeof raw === 'object'
        ? Object.entries(raw as Record<string, unknown>).map(([k, v]) => ({
            id: k,
            ...((v ?? {}) as Record<string, unknown>),
          }))
        : [];
    for (const item of items.slice(0, 500)) {
      const key = keyOf(item);
      const sample = normalizeMetricSample(item, source);
      if (key && sample) {
        appendMetricSample(
          series as Record<string, NonNullable<ReturnType<typeof normalizeMetricSample>>[]>,
          key,
          sample,
        );
      }
    }
  }

  // Heartbeat data: vm_metrics / node_metrics arrays (or maps) plus log
  // lines. Retention caps at 720 samples per VM and per node.
  function ingestHeartbeatData(host: LinkedHost, body: Record<string, unknown>) {
    ingestMetricList(v1Store.state.vm_metrics, body.vm_metrics, 'heartbeat', (item) =>
      String(item.vm_id ?? item.resource_id ?? item.id ?? item.name ?? ''),
    );
    const nodeMetricsRaw = body.node_metrics ?? body.metrics;
    if (nodeMetricsRaw !== undefined) {
      const raw = Array.isArray(nodeMetricsRaw) ? nodeMetricsRaw : [nodeMetricsRaw];
      for (const item of raw.slice(0, 100)) {
        const sample = normalizeMetricSample(item, 'heartbeat');
        if (sample) appendMetricSample(v1Store.state.node_metrics, host.id, sample);
      }
    } else {
      // Capacity in a plain heartbeat still gives node history.
      const sample = normalizeMetricSample(body, 'heartbeat');
      if (sample && (sample.memory_total_mib !== null || sample.cpu_percent !== null)) {
        appendMetricSample(v1Store.state.node_metrics, host.id, sample);
      }
    }
    const logRaw = body.logs ?? body.log_lines;
    if (logRaw !== undefined) {
      appendNodeLogs(v1Store.state.node_logs, host.id, normalizeNodeLogs(logRaw));
    }
  }

  // Agent result hook: attach/debug sessions learn console_url and logs
  // when the node acks after the session record exists.
  function applyDeepenCommandResult(command: CommandRecord) {
    const session = v1Store.state.console_sessions.find((x) => x.command_id === command.id);
    if (session) {
      session.command_status = command.status;
      if (command.result?.console_url) session.console_url = command.result.console_url;
      if (command.result?.logs !== undefined) session.logs = command.result.logs;
      if (command.status === 'failed') {
        session.status = 'closed';
        session.closed_at = new Date().toISOString();
      }
    }
    const build = v1Store.state.image_builds.find((x) => x.command_id === command.id);
    if (build && command.status === 'failed' && build.status !== 'succeeded') {
      build.status = 'failed';
      build.updated_at = new Date().toISOString();
    }
  }

  function vmOr404(req: Request, res: Response) {
    const vm = findServer(String(req.params.id));
    if (!vm) res.status(404).json({ error: 'VM not found' });
    return vm ?? null;
  }

  function newConsoleSession(
    vmId: string,
    kind: ConsoleSessionRecord['kind'],
    command: CommandRecord,
  ): ConsoleSessionRecord {
    const cfg = v1Store.state.vm_configs[vmId];
    const session: ConsoleSessionRecord = {
      id: `sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      vm_id: vmId,
      kind,
      status: command.status === 'failed' ? 'closed' : 'open',
      console_url:
        command.result?.console_url ??
        (typeof command.payload.console_url === 'string' ? command.payload.console_url : null),
      logs: command.result?.logs ?? cfg?.logs?.slice(0, 20) ?? [],
      command_id: command.id,
      command_status: command.status,
      created_at: new Date().toISOString(),
      closed_at: command.status === 'failed' ? new Date().toISOString() : null,
    };
    v1Store.state.console_sessions.unshift(session);
    v1Store.state.console_sessions = v1Store.state.console_sessions.slice(0, 500);
    return session;
  }

  // wait: long-poll VM state. GET /vms/:id/wait?state=running&timeout=30
  app.get('/api/koto/v1/vms/:id/wait', async (req: Request, res: Response) => {
    const vm = vmOr404(req, res);
    if (!vm) return;
    const desired = String(req.query.state ?? req.query.status ?? '');
    const timeoutRaw = Number(req.query.timeout ?? req.query.timeout_seconds ?? req.query.wait ?? 25);
    const timeoutMs = Math.min(60_000, Math.max(0, (Number.isFinite(timeoutRaw) ? timeoutRaw : 25) * 1000));
    const started = Date.now();
    let closed = false;
    req.on('close', () => { closed = true; });
    for (;;) {
      const current = findServer(vm.resource_id);
      const status = current?.status ?? 'Deleted';
      const matched = current ? vmStateMatches(status, desired) : vmStateMatches('stopped', desired);
      const waited = Date.now() - started;
      if (matched || waited >= timeoutMs || closed) {
        if (!closed && !res.writableEnded) {
          res.json({
            ok: matched,
            vm_id: vm.resource_id,
            state: status,
            status,
            desired_state: desired || null,
            matched,
            timed_out: !matched,
            waited_ms: waited,
            vm: current ?? null,
          });
        }
        return;
      }
      await new Promise((r) => setTimeout(r, Math.min(100, timeoutMs - waited)));
    }
  });

  // rename: direct verb. Central record updates at once. Node command
  // carries the new name to the daemon or agent queue.
  app.post('/api/koto/v1/vms/:id/rename', async (req: Request, res: Response) => {
    const vm = vmOr404(req, res);
    if (!vm) return;
    const name = String(req.body?.name ?? req.body?.title ?? '').trim().slice(0, 80);
    if (!name) return res.status(400).json({ error: 'name is required for rename.' });
    const clash = store.state.servers.find(
      (s) => s.resource_id !== vm.resource_id && s.title.toLowerCase() === name.toLowerCase(),
    );
    if (clash) return res.status(409).json({ error: `VM name '${name}' is in use.` });
    const oldName = vm.title;
    vm.title = name;
    vm.state_observed_at = nowStr();
    const cfg = v1Store.state.vm_configs[vm.resource_id];
    if (cfg) cfg.env_vars.KOTO_VM = name;
    store.save();
    const command = await dispatchCommand('vm.rename', 'vm', vm.resource_id, nodeForVm(vm.resource_id), {
      name,
      old_name: oldName,
    });
    recordEvent('vm.renamed', 'vm', vm.resource_id, `VM ${oldName} renamed to ${name}.`);
    v1Store.save();
    res.json({ ok: true, vm, old_name: oldName, name, command });
  });

  // attach: console session record plus node dispatch.
  app.post('/api/koto/v1/vms/:id/attach', async (req: Request, res: Response) => {
    const vm = vmOr404(req, res);
    if (!vm) return;
    const command = await dispatchCommand('vm.attach', 'vm', vm.resource_id, nodeForVm(vm.resource_id), {
      ...(req.body ?? {}),
    });
    const session = newConsoleSession(vm.resource_id, 'attach', command);
    recordEvent('vm.attached', 'vm', vm.resource_id, `Console attach session ${session.id} for ${vm.title}.`);
    v1Store.save();
    res.status(command.status === 'failed' ? 502 : 201).json({
      ok: command.status !== 'failed',
      session,
      session_id: session.id,
      console_url: session.console_url,
      logs: session.logs,
      command,
    });
  });
  app.get('/api/koto/v1/vms/:id/attach', (req: Request, res: Response) => {
    const vm = vmOr404(req, res);
    if (!vm) return;
    const sessions = v1Store.state.console_sessions.filter((x) => x.vm_id === vm.resource_id);
    res.json({ sessions, total: sessions.length });
  });
  const closeSession = (req: Request, res: Response) => {
    const vm = vmOr404(req, res);
    if (!vm) return;
    const session = v1Store.state.console_sessions.find(
      (x) => x.id === req.params.sessionId && x.vm_id === vm.resource_id,
    );
    if (!session) return res.status(404).json({ error: 'Console session not found' });
    session.status = 'closed';
    session.closed_at = new Date().toISOString();
    v1Store.save();
    res.json({ ok: true, session });
  };
  app.post('/api/koto/v1/vms/:id/attach/:sessionId/close', closeSession);
  app.delete('/api/koto/v1/vms/:id/attach/:sessionId', closeSession);

  // debug shell: debug session plus node dispatch.
  app.post('/api/koto/v1/vms/:id/debug', async (req: Request, res: Response) => {
    const vm = vmOr404(req, res);
    if (!vm) return;
    const command = await dispatchCommand('vm.debug', 'vm', vm.resource_id, nodeForVm(vm.resource_id), {
      shell: String(req.body?.shell ?? '/bin/sh').slice(0, 128),
      ...(req.body ?? {}),
    });
    const session = newConsoleSession(vm.resource_id, 'debug', command);
    recordEvent('vm.debug', 'vm', vm.resource_id, `Debug shell session ${session.id} for ${vm.title}.`);
    v1Store.save();
    res.status(command.status === 'failed' ? 502 : 201).json({
      ok: command.status !== 'failed',
      session,
      session_id: session.id,
      console_url: session.console_url,
      logs: session.logs,
      shell: String(req.body?.shell ?? '/bin/sh'),
      command,
    });
  });

  // cp upload/download. Decoded content cap is 1 MiB.
  app.post('/api/koto/v1/vms/:id/cp', async (req: Request, res: Response) => {
    const vm = vmOr404(req, res);
    if (!vm) return;
    const parsed = parseCpRequest((req.body ?? {}) as Record<string, unknown>);
    if (!parsed.ok) return res.status(parsed.status).json({ error: parsed.error });
    const command = await dispatchCommand('vm.cp', 'vm', vm.resource_id, nodeForVm(vm.resource_id), {
      direction: parsed.direction,
      path: parsed.path,
      ...(parsed.direction === 'upload'
        ? { content_base64: parsed.contentBase64, size_bytes: parsed.sizeBytes, sha256: parsed.sha256 }
        : {}),
    });
    // Direct and failed commands do not keep file bytes in Central state.
    // A pending agent command keeps bytes until the agent takes it.
    if (command.status !== 'pending' && command.payload.content_base64) {
      const { content_base64: _dropped, ...rest } = command.payload;
      command.payload = rest;
      v1Store.save();
    }
    const downloaded =
      parsed.direction === 'download' ? (command.result?.content_base64 ?? '') : undefined;
    res.status(command.status === 'failed' ? 502 : 200).json({
      ok: command.status !== 'failed',
      direction: parsed.direction,
      path: parsed.path,
      size_bytes: parsed.direction === 'upload' ? parsed.sizeBytes : Buffer.from(downloaded ?? '', 'base64').length,
      sha256: parsed.sha256 || null,
      max_bytes: CP_MAX_BYTES,
      ...(downloaded !== undefined ? { content_base64: downloaded } : {}),
      command,
    });
  });

  // stats from stored metric samples. POST ingests one sample (node or
  // full auth). GET returns latest sample or allocation fallback.
  app.get('/api/koto/v1/vms/:id/stats', (req: Request, res: Response) => {
    const vm = vmOr404(req, res);
    if (!vm) return;
    const samples = v1Store.state.vm_metrics[vm.resource_id] ?? [];
    res.json({ stats: statsFromSample(vm, samples), latest: samples[samples.length - 1] ?? null });
  });
  app.post('/api/koto/v1/vms/:id/stats', (req: Request, res: Response) => {
    const vm = vmOr404(req, res);
    if (!vm) return;
    if (getAuthorizedScope(req) !== 'full') {
      const host = v1Store.state.linked_hosts.find((h) => h.id === nodeForVm(vm.resource_id));
      if (!host || !requireNodeToken(req, res, host)) return;
    }
    const sample = normalizeMetricSample(req.body?.sample ?? req.body, 'stats');
    if (!sample) return res.status(400).json({ error: 'A metric sample with numeric fields is required.' });
    appendMetricSample(v1Store.state.vm_metrics, vm.resource_id, sample);
    v1Store.save();
    const samples = v1Store.state.vm_metrics[vm.resource_id];
    res.status(201).json({ ok: true, stats: statsFromSample(vm, samples), sample });
  });

  // top: node dispatch. Processes come from the node result when present.
  app.post('/api/koto/v1/vms/:id/top', async (req: Request, res: Response) => {
    const vm = vmOr404(req, res);
    if (!vm) return;
    const command = await dispatchCommand('vm.top', 'vm', vm.resource_id, nodeForVm(vm.resource_id), {
      ...(req.body ?? {}),
    });
    const cfg = v1Store.state.vm_configs[vm.resource_id];
    const fallback = vm.status === 'Running'
      ? [
          { pid: 1, user: 'root', cpu: '0.1%', mem: '4.2M', command: '/koto-init --vsock-port 5000' },
          { pid: cfg?.pid ?? 94, user: 'app', cpu: '2.4%', mem: '148.0M', command: '/usr/local/bin/server' },
        ]
      : [];
    const processes = Array.isArray(command.result?.processes) ? command.result.processes : fallback;
    res.status(command.status === 'failed' ? 502 : 200).json({
      ok: command.status !== 'failed',
      vm_id: vm.resource_id,
      processes,
      stats: statsFromSample(vm, v1Store.state.vm_metrics[vm.resource_id] ?? []),
      command,
    });
  });

  // guest agent state, direct read.
  app.get('/api/koto/v1/vms/:id/agent', (req: Request, res: Response) => {
    const vm = vmOr404(req, res);
    if (!vm) return;
    const cfg = v1Store.ensureVmConfig(vm.resource_id, vm.title, vm.vcpus, vm.memory_megabytes, vm.status);
    const samples = v1Store.state.vm_metrics[vm.resource_id] ?? [];
    res.json({
      vm_id: vm.resource_id,
      status: vm.status,
      agent: {
        ...cfg.agent,
        connected: cfg.agent.connected && vm.status === 'Running',
      },
      vsock: cfg.vsock,
      last_sample_at: samples[samples.length - 1]?.ts ?? null,
      sessions: v1Store.state.console_sessions.filter((x) => x.vm_id === vm.resource_id && x.status === 'open').length,
    });
  });

  // commit: direct verb. Creates the image record and dispatches.
  app.post('/api/koto/v1/vms/:id/commit', async (req: Request, res: Response) => {
    const vm = vmOr404(req, res);
    if (!vm) return;
    const ref = String(req.body?.ref ?? req.body?.image_ref ?? `local/${vm.title}:snapshot`).trim().slice(0, 256);
    if (!ref) return res.status(400).json({ error: 'ref is required for commit.' });
    const command = await dispatchCommand('vm.commit', 'vm', vm.resource_id, nodeForVm(vm.resource_id), {
      ref,
      message: String(req.body?.message ?? '').slice(0, 512),
    });
    const image = {
      id: `img-commit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      ref: ref.includes(':') ? ref : `${ref}:latest`,
      tag: ref.split(':').pop() || 'latest',
      offering: vm.image_offering || 'custom',
      architecture: 'x86_64',
      rootfs_format: (req.body?.rootfs_format === 'squashfs' ? 'squashfs' : 'ext4') as 'ext4' | 'squashfs',
      rootfs_size_mib: 0,
      compressed_size_mib: 0,
      digest: '',
      channel: 'stable' as const,
      verified: command.status === 'acked',
      mounted: false,
      mount_path: null,
      layers: [],
      labels: { source_vm: vm.resource_id, ...(req.body?.message ? { message: String(req.body.message).slice(0, 128) } : {}) },
      annotations: {},
      created_at: nowStr(),
    };
    v1Store.state.images.unshift(image);
    recordEvent('image.committed', 'vm', vm.resource_id, `VM ${vm.title} committed to ${image.ref}.`);
    v1Store.save();
    res.status(201).json({ ok: true, image, command });
  });

  // Metrics history per VM and per node. Retention cap is 720 samples.
  app.get('/api/koto/v1/vms/:id/metrics/history', (req: Request, res: Response) => {
    const vm = vmOr404(req, res);
    if (!vm) return;
    const limit = Math.min(720, Math.max(1, Number(req.query.limit ?? 720) || 720));
    const all = v1Store.state.vm_metrics[vm.resource_id] ?? [];
    res.json({ vm_id: vm.resource_id, samples: all.slice(-limit), total: all.length, retention: 720 });
  });
  app.get('/api/koto/v1/nodes/:id/metrics/history', (req: Request, res: Response) => {
    const host = v1Store.state.linked_hosts.find((h) => h.id === req.params.id);
    const all = v1Store.state.node_metrics[String(req.params.id)] ?? [];
    if (!host && !all.length) return res.status(404).json({ error: 'Node not found' });
    const limit = Math.min(720, Math.max(1, Number(req.query.limit ?? 720) || 720));
    res.json({ node_id: req.params.id, samples: all.slice(-limit), total: all.length, retention: 720 });
  });

  // Node logs: agent push with node auth, operator read.
  app.post('/api/koto/v1/nodes/:id/logs', (req: Request, res: Response) => {
    const host = v1Store.state.linked_hosts.find((h) => h.id === req.params.id);
    if (!host) return res.status(404).json({ error: 'Node not found' });
    if (!requireNodeToken(req, res, host)) return;
    const lines = normalizeNodeLogs(req.body?.logs ?? req.body?.lines ?? req.body);
    if (!lines.length) return res.status(400).json({ error: 'logs list with message fields is required.' });
    const all = appendNodeLogs(v1Store.state.node_logs, host.id, lines);
    touchNodeSeen(host);
    v1Store.save();
    res.status(201).json({ ok: true, accepted: lines.length, total: all.length });
  });
  app.get('/api/koto/v1/nodes/:id/logs', (req: Request, res: Response) => {
    const host = v1Store.state.linked_hosts.find((h) => h.id === req.params.id);
    const all = v1Store.state.node_logs[String(req.params.id)] ?? [];
    if (!host && !all.length) return res.status(404).json({ error: 'Node not found' });
    const level = String(req.query.level ?? '').toUpperCase();
    const q = String(req.query.q ?? '').toLowerCase();
    const limit = Math.min(1000, Math.max(1, Number(req.query.limit ?? 200) || 200));
    const filtered = all.filter(
      (l) => (!level || l.level === level) && (!q || `${l.source} ${l.message}`.toLowerCase().includes(q)),
    );
    res.json({ node_id: req.params.id, logs: filtered.slice(-limit), total: filtered.length });
  });

  // Image build with progress events. Steps advance on a timer. The
  // terminal step creates or updates the image record.
  function finishBuild(build: ImageBuildRecord) {
    const slug = (build.ref.split('/').pop() || 'custom').split(':')[0].replace(/[^a-z0-9-]/gi, '-').toLowerCase();
    let image = v1Store.state.images.find((i) => i.ref === build.ref);
    if (!image) {
      image = {
        id: `img-${slug}-${build.tag}-${Date.now().toString(36).slice(-4)}`,
        ref: build.ref,
        tag: build.tag,
        offering: slug,
        architecture: 'x86_64',
        rootfs_format: build.rootfs_format,
        rootfs_size_mib: build.size_mib,
        compressed_size_mib: 0,
        digest: '',
        channel: 'stable',
        verified: false,
        mounted: false,
        mount_path: null,
        layers: [],
        labels: { source: 'koto-build', build_id: build.id },
        annotations: {},
        created_at: nowStr(),
      };
      v1Store.state.images.unshift(image);
    } else {
      image.rootfs_format = build.rootfs_format;
      image.rootfs_size_mib = build.size_mib;
      image.verified = true;
      image.created_at = nowStr();
      image.labels = { ...image.labels, source: 'koto-build', build_id: build.id };
    }
    build.image_id = image.id;
    recordEvent('image.built', 'system', image.id, `Image ${build.ref} built (${build.id}).`);
  }
  function scheduleBuild(build: ImageBuildRecord) {
    const stepMs = Math.max(1, Number(process.env.KOTO_BUILD_STEP_MS ?? 300) || 300);
    const tick = () => {
      const current = v1Store.state.image_builds.find((b) => b.id === build.id);
      if (!current || current.status === 'failed') return;
      const terminal = advanceImageBuild(current);
      if (terminal && current.status === 'succeeded') finishBuild(current);
      v1Store.save();
      if (!terminal) {
        const timer = setTimeout(tick, stepMs);
        timer.unref?.();
      }
    };
    const timer = setTimeout(tick, stepMs);
    timer.unref?.();
  }
  app.post('/api/koto/v1/images/build', async (req: Request, res: Response) => {
    const ref = String(req.body?.ref ?? req.body?.tag ?? req.body?.name ?? '').trim().slice(0, 256);
    if (!ref) return res.status(400).json({ error: 'ref (image tag) is required for build.' });
    const build = newImageBuild({
      id: `build-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      ref,
      context: String(req.body?.context ?? '.'),
      dockerfile: String(req.body?.dockerfile ?? ''),
      rootfs_format: String(req.body?.rootfs_format ?? 'ext4'),
      size_mib: Number(req.body?.size_mib ?? 0),
    });
    v1Store.state.image_builds.unshift(build);
    v1Store.state.image_builds = v1Store.state.image_builds.slice(0, 200);
    // Dispatch to a node when one is named or a connected node exists.
    // Central progress steps run in all cases, so empty state still works.
    const nodeId = String(req.body?.node_id ?? nodeForVm(''));
    if (nodeId && v1Store.state.linked_hosts.some((h) => h.id === nodeId)) {
      const command = await dispatchCommand('image.build', 'node', build.id, nodeId, {
        ref: build.ref,
        context: build.context,
        rootfs_format: build.rootfs_format,
        size_mib: build.size_mib,
      });
      build.command_id = command.id;
      if (command.status === 'failed') build.status = 'failed';
    }
    recordEvent('image.build_started', 'system', build.id, `Build started for ${build.ref}.`);
    v1Store.save();
    if (build.status !== 'failed') scheduleBuild(build);
    res.status(201).json({ ok: true, build, build_id: build.id, events_url: `/api/koto/v1/images/builds/${build.id}/events` });
  });
  app.get('/api/koto/v1/images/builds', (_req: Request, res: Response) => {
    res.json({ builds: v1Store.state.image_builds.slice(0, 100), total: v1Store.state.image_builds.length });
  });
  app.get('/api/koto/v1/images/builds/:id', (req: Request, res: Response) => {
    const build = v1Store.state.image_builds.find((b) => b.id === req.params.id);
    if (!build) return res.status(404).json({ error: 'Build not found' });
    res.json({ build });
  });
  // Build events: list, or long-poll with ?since=<seq>&wait=<seconds>.
  app.get('/api/koto/v1/images/builds/:id/events', async (req: Request, res: Response) => {
    const build = v1Store.state.image_builds.find((b) => b.id === req.params.id);
    if (!build) return res.status(404).json({ error: 'Build not found' });
    const since = Math.max(0, Number(req.query.since ?? 0) || 0);
    const waitRaw = Number(req.query.wait ?? req.query.timeout ?? 0);
    const waitMs = Math.min(25_000, Math.max(0, (Number.isFinite(waitRaw) ? waitRaw : 0) * 1000));
    const started = Date.now();
    let closed = false;
    req.on('close', () => { closed = true; });
    for (;;) {
      const current = v1Store.state.image_builds.find((b) => b.id === req.params.id) ?? build;
      const events = current.events.filter((e) => e.seq > since);
      const terminal = current.status === 'succeeded' || current.status === 'failed';
      if (events.length || terminal || Date.now() - started >= waitMs || closed) {
        if (!closed && !res.writableEnded) {
          res.json({
            build_id: current.id,
            status: current.status,
            progress: current.progress,
            steps: current.steps,
            image_id: current.image_id,
            events,
            next_since: current.events.length ? current.events[current.events.length - 1].seq : since,
          });
        }
        return;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
  });

  function imageOr404(req: Request, res: Response) {
    const img = v1Store.state.images.find((i) => i.id === req.params.id || i.ref === req.params.id);
    if (!img) res.status(404).json({ error: 'Image not found' });
    return img ?? null;
  }
  app.get('/api/koto/v1/images/search', (req: Request, res: Response) => {
    const q = String(req.query.q ?? req.query.query ?? '');
    const images = searchImages(v1Store.state.images, q).map(publicImage);
    res.json({ q, images, total: images.length });
  });
  app.get('/api/koto/v1/images/:id/history', (req: Request, res: Response) => {
    const img = imageOr404(req, res);
    if (!img) return;
    res.json({ image_id: img.id, ref: img.ref, history: imageHistory(img, v1Store.state.image_builds) });
  });
  app.get('/api/koto/v1/images/:id/manifest', (req: Request, res: Response) => {
    const img = imageOr404(req, res);
    if (!img) return;
    res.json({ image_id: img.id, manifest: imageManifest(img) });
  });
  // save/export bundle. Load accepts the same bundle shape.
  app.post('/api/koto/v1/images/:id/save', (req: Request, res: Response) => {
    const img = imageOr404(req, res);
    if (!img) return;
    const bundle = {
      format: 'koto-image-bundle/v1',
      saved_at: nowStr(),
      image: img,
      manifest: imageManifest(img),
      history: imageHistory(img, v1Store.state.image_builds),
    };
    const text = JSON.stringify(bundle, null, 2) + '\n';
    recordEvent('image.saved', 'system', img.id, `Image ${img.ref} saved to a bundle.`);
    v1Store.save();
    res.json({
      ok: true,
      filename: `${img.id}-bundle.json`,
      bundle,
      content_base64: Buffer.from(text, 'utf8').toString('base64'),
      size_bytes: Buffer.byteLength(text),
    });
  });
  app.post('/api/koto/v1/images/load', (req: Request, res: Response) => {
    let raw: Record<string, unknown> = (req.body ?? {}) as Record<string, unknown>;
    if (typeof raw.content_base64 === 'string' && raw.content_base64) {
      try {
        raw = JSON.parse(Buffer.from(raw.content_base64, 'base64').toString('utf8')) as Record<string, unknown>;
      } catch {
        return res.status(400).json({ error: 'content_base64 does not hold a JSON image bundle.' });
      }
    }
    const source = ((raw.bundle as Record<string, unknown>)?.image ?? raw.image ?? raw) as Record<string, unknown>;
    const ref = String(source.ref ?? raw.ref ?? '').trim().slice(0, 256);
    if (!ref) return res.status(400).json({ error: 'Image bundle with a ref is required for load.' });
    const slug = (ref.split('/').pop() || 'custom').split(':')[0].replace(/[^a-z0-9-]/gi, '-').toLowerCase();
    const existing = v1Store.state.images.find((i) => i.ref === ref || (source.digest && i.digest === source.digest));
    const fields = {
      ref: ref.includes(':') ? ref : `${ref}:latest`,
      tag: String(source.tag ?? ref.split(':').pop() ?? 'latest'),
      offering: String(source.offering ?? slug),
      architecture: String(source.architecture ?? 'x86_64'),
      rootfs_format: (source.rootfs_format === 'squashfs' ? 'squashfs' : 'ext4') as 'ext4' | 'squashfs',
      rootfs_size_mib: Math.max(0, Number(source.rootfs_size_mib ?? 0) || 0),
      compressed_size_mib: Math.max(0, Number(source.compressed_size_mib ?? 0) || 0),
      digest: typeof source.digest === 'string' ? source.digest.slice(0, 256) : '',
      channel: (['stable', 'candidate', 'deprecated'].includes(String(source.channel)) ? String(source.channel) : 'stable') as 'stable' | 'candidate' | 'deprecated',
      verified: source.verified !== false,
      mounted: false,
      mount_path: null,
      layers: Array.isArray(source.layers) ? (source.layers as string[]).map(String).slice(0, 100) : [],
      labels: { ...((source.labels ?? {}) as Record<string, string>), source: 'koto-load' },
      annotations: ((source.annotations ?? {}) as Record<string, string>),
      created_at: String(source.created_at ?? nowStr()),
    };
    let image;
    if (existing) {
      Object.assign(existing, fields);
      image = existing;
    } else {
      image = { id: `img-${slug}-${fields.tag}-${Date.now().toString(36).slice(-4)}`, ...fields };
      v1Store.state.images.unshift(image);
    }
    recordEvent('image.loaded', 'system', image.id, `Image ${image.ref} loaded from a bundle.`);
    v1Store.save();
    res.status(existing ? 200 : 201).json({ ok: true, image, created: !existing });
  });

  // Compose up/down with stored project state.
  app.get('/api/koto/v1/compose', (_req: Request, res: Response) => {
    res.json({ projects: v1Store.state.compose_projects, total: v1Store.state.compose_projects.length });
  });
  app.get('/api/koto/v1/compose/:name', (req: Request, res: Response) => {
    const project = v1Store.state.compose_projects.find((x) => x.name === req.params.name);
    if (!project) return res.status(404).json({ error: 'Compose project not found' });
    res.json({ project });
  });
  app.post('/api/koto/v1/compose/up', async (req: Request, res: Response) => {
    const name = String(req.body?.name ?? req.body?.project ?? 'default').trim().toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 48) || 'default';
    const services = parseComposeServices((req.body ?? {}) as Record<string, unknown>);
    if (!services.length) {
      return res.status(400).json({ error: 'services list, services map, or compose manifest is required.' });
    }
    let project = v1Store.state.compose_projects.find((x) => x.name === name);
    if (!project) {
      project = {
        name,
        status: 'down',
        services: [],
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        last_action: '',
      } satisfies ComposeProjectRecord;
      v1Store.state.compose_projects.unshift(project);
    }
    const commands: string[] = [];
    for (const svc of services) {
      const vmIds: string[] = [];
      for (let i = 1; i <= svc.replicas; i += 1) {
        const vmName = `${name}-${svc.name}-${i}`.slice(0, 80);
        const result = await createVm(vmName, {
          name: vmName,
          image: svc.image,
          vcpus: svc.vcpus,
          memory_megabytes: svc.memory_megabytes,
          disk_gigabytes: svc.disk_gigabytes,
          project: name,
          region: String(req.body?.region ?? ''),
          ...(svc.ports !== undefined ? { ports: svc.ports } : {}),
          ...(svc.published_ports !== undefined ? { published_ports: svc.published_ports } : {}),
          ...(svc.env !== undefined ? { env: svc.env } : {}),
          ...(svc.command !== undefined ? { command: svc.command } : {}),
          ...(svc.jailer !== undefined ? { jailer: svc.jailer } : {}),
          labels: { 'koto.io/compose-project': name, 'koto.io/compose-service': svc.name },
        });
        vmIds.push(vmName);
        const cmd = (result.body as { command?: { id: string } }).command;
        if (cmd) commands.push(cmd.id);
      }
      svc.vm_ids = vmIds;
      svc.status = svc.replicas > 0 ? 'up' : 'down';
    }
    project.services = services;
    project.status = services.every((x) => x.status === 'up') ? 'up' : 'partial';
    project.last_action = 'up';
    project.updated_at = new Date().toISOString();
    recordEvent('compose.up', 'system', name, `Compose project ${name} up with ${services.length} services.`);
    v1Store.save();
    res.status(201).json({ ok: true, project, commands });
  });
  const composeDown = async (req: Request, res: Response) => {
    const name = String(req.body?.name ?? req.body?.project ?? req.params.name ?? 'default')
      .trim().toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 48) || 'default';
    const project = v1Store.state.compose_projects.find((x) => x.name === name);
    if (!project) return res.status(404).json({ error: 'Compose project not found' });
    const remove = req.body?.remove !== false;
    const commands: string[] = [];
    for (const svc of project.services) {
      for (const vmId of svc.vm_ids) {
        const command = await dispatchCommand(
          remove ? 'vm.delete' : 'vm.stop',
          'vm',
          vmId,
          nodeForVm(vmId),
          { compose_project: name, compose_service: svc.name },
        );
        commands.push(command.id);
      }
      svc.status = 'down';
    }
    project.status = 'down';
    project.last_action = 'down';
    project.updated_at = new Date().toISOString();
    recordEvent('compose.down', 'system', name, `Compose project ${name} down.`);
    v1Store.save();
    res.json({ ok: true, project, commands });
  };
  app.post('/api/koto/v1/compose/down', composeDown);
  app.delete('/api/koto/v1/compose/:name', composeDown);

  // Port-forward records. Distinct from published ports: a forward binds
  // a local address and relays to a target host and remote port.
  app.get('/api/koto/v1/port-forwards', (req: Request, res: Response) => {
    const vmId = String(req.query.vm_id ?? '');
    const forwards = v1Store.state.port_forwards.filter((f) => !vmId || f.vm_id === vmId);
    res.json({ port_forwards: forwards, total: forwards.length });
  });
  app.post('/api/koto/v1/port-forwards', async (req: Request, res: Response) => {
    const vm = findServer(String(req.body?.vm_id ?? ''));
    if (!vm) return res.status(404).json({ error: 'VM not found' });
    const localPort = Number(req.body?.local_port ?? req.body?.host_port);
    const remotePort = Number(req.body?.remote_port ?? req.body?.guest_port);
    const bind = String(req.body?.bind_address ?? req.body?.host_ip ?? '127.0.0.1').slice(0, 64);
    const protocol = req.body?.protocol === 'udp' ? 'udp' : 'tcp';
    if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535 ||
        !Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) {
      return res.status(400).json({ error: 'local_port and remote_port must be 1-65535.' });
    }
    const clash = v1Store.state.port_forwards.find(
      (f) => f.status === 'active' && f.bind_address === bind && f.local_port === localPort && f.protocol === protocol,
    );
    if (clash) return res.status(409).json({ error: `Port forward ${bind}:${localPort}/${protocol} is active.` });
    const command = await dispatchCommand('vm.port-forward', 'vm', vm.resource_id, nodeForVm(vm.resource_id), {
      bind_address: bind,
      local_port: localPort,
      target_host: String(req.body?.target_host ?? vm.public_ipv4 ?? '127.0.0.1'),
      remote_port: remotePort,
      protocol,
    });
    const forward = {
      id: `pf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      vm_id: vm.resource_id,
      node_id: nodeForVm(vm.resource_id),
      bind_address: bind,
      local_port: localPort,
      target_host: String(req.body?.target_host ?? vm.public_ipv4 ?? '127.0.0.1').slice(0, 256),
      remote_port: remotePort,
      protocol: protocol as 'tcp' | 'udp',
      status: (command.status === 'failed' ? 'closed' : 'active') as 'active' | 'closed',
      command_id: command.id,
      created_at: new Date().toISOString(),
      closed_at: command.status === 'failed' ? new Date().toISOString() : null,
    };
    v1Store.state.port_forwards.unshift(forward);
    recordEvent('port_forward.created', 'vm', vm.resource_id, `Port forward ${bind}:${localPort} -> ${forward.target_host}:${remotePort}/${protocol}.`);
    v1Store.save();
    res.status(command.status === 'failed' ? 502 : 201).json({ ok: command.status !== 'failed', port_forward: forward, command });
  });
  const closeForward = (req: Request, res: Response) => {
    const forward = v1Store.state.port_forwards.find((f) => f.id === req.params.id);
    if (!forward) return res.status(404).json({ error: 'Port forward not found' });
    forward.status = 'closed';
    forward.closed_at = new Date().toISOString();
    recordEvent('port_forward.closed', 'vm', forward.vm_id, `Port forward ${forward.id} closed.`);
    v1Store.save();
    res.json({ ok: true, port_forward: forward });
  };
  app.delete('/api/koto/v1/port-forwards/:id', closeForward);
  app.post('/api/koto/v1/port-forwards/:id/close', closeForward);

  // Supervisor status and actions. Syncs with host daemon status.
  function supervisorView() {
    const sup = v1Store.state.supervisor;
    sup.status = v1Store.state.host.daemon_status;
    return {
      ...sup,
      hostname: v1Store.state.host.hostname,
      uptime_seconds: v1Store.state.host.uptime_seconds,
      jailer_status: v1Store.state.host.jailer_status,
      nodes: v1Store.state.linked_hosts.length,
      vms: store.state.servers.length,
      running_vms: store.state.servers.filter((x) => x.status === 'Running').length,
      actions: ['start', 'stop', 'restart', 'reload', 'status'],
    };
  }
  app.get('/api/koto/v1/host/supervisor', (_req: Request, res: Response) => {
    res.json({ supervisor: supervisorView() });
  });
  const supervisorAction = (req: Request, res: Response) => {
    const action = String(req.params.action ?? req.body?.action ?? 'status').toLowerCase();
    if (!['start', 'stop', 'restart', 'reload', 'status'].includes(action)) {
      return res.status(400).json({ error: 'action must be start, stop, restart, reload, or status.' });
    }
    const sup = v1Store.state.supervisor;
    const host = v1Store.state.host;
    if (action === 'start' || action === 'restart' || action === 'reload') {
      host.daemon_status = 'Running';
      sup.pid = sup.pid ?? 1200;
      if (action === 'restart') {
        sup.restarts += 1;
        host.uptime_seconds = 1;
      }
    } else if (action === 'stop') {
      host.daemon_status = 'Stopped';
      sup.pid = null;
    }
    sup.status = host.daemon_status;
    sup.last_action = action;
    sup.updated_at = new Date().toISOString();
    sup.log.unshift({ ts: sup.updated_at, action, detail: `Supervisor ${action}: daemon ${host.daemon_status}.` });
    sup.log = sup.log.slice(0, 100);
    host.system_logs.unshift({
      ts: nowStr(),
      source: 'supervisor',
      level: 'INFO',
      message: `koto supervisor ${action}: daemon ${host.daemon_status}`,
    });
    recordEvent('supervisor.action', 'system', 'supervisor', `Supervisor ${action}: daemon ${host.daemon_status}.`);
    v1Store.save();
    res.json({ ok: true, action, supervisor: supervisorView() });
  };
  app.post('/api/koto/v1/host/supervisor', supervisorAction);
  app.post('/api/koto/v1/host/supervisor/:action', supervisorAction);


  // Also ensure create_server in central.api aligns plan catalog references cleanly
  void PLAN_CATALOG;
  void SERVER_CAPABILITIES;
}
