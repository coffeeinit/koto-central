import { type Express, type NextFunction, type Request, type Response } from 'express';
import {
  getAuthorizedIdentity,
  isSafeHttpUrl,
  requireCookieOriginProtection,
} from './kotoAuth.ts';
import {
  createDefaultVmConfig,
  generateOpaqueToken,
  maskToken,
  v1Store,
} from './kotoV1Store.ts';
import { PLAN_CATALOG, SERVER_CAPABILITIES, store, TEAM_NAME, type StoredServer } from './store.ts';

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
  if (!getAuthorizedIdentity(req)) {
    res.status(401).json({ error: 'Authentication required (Koto URL + secret or Central bearer token).' });
    return;
  }
  next();
}

export function registerKotoV1Routes(app: Express) {
  // Secure all /api/koto/v1/* endpoints (session + CSRF origin protection)
  app.use('/api/koto/v1', requireAuth, requireCookieOriginProtection);

  // =========================================================================
  // 1. Bidirectional Pairing: Central URL + Central Tokens <-> Host URL + Token
  // =========================================================================
  app.get('/api/koto/v1/pairing', (req: Request, res: Response) => {
    const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
    const hostHeader = (req.headers['x-forwarded-host'] as string) || req.get('host') || '127.0.0.1:3000';
    const detectedUrl = `${proto}://${hostHeader}`;
    res.json({
      detected_central_url: detectedUrl,
      central_url: v1Store.state.central_url_override || detectedUrl,
      central_url_override: v1Store.state.central_url_override,
      tokens: v1Store.state.central_tokens.map((t) => ({
        ...t,
        // token is returned for tokens managed by user so copy-once / active display works cleanly in pairing hub
      })),
      hosts: v1Store.state.linked_hosts,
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
    const transport: 'http' | 'https' | 'wireguard' = check.parsed.hostname.startsWith('fd')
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
      transport,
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
    res.json(host);
  });

  app.post('/api/koto/v1/pairing/hosts/:id/rotate-token', (req: Request, res: Response) => {
    const h = v1Store.state.linked_hosts.find((x) => x.id === req.params.id);
    if (!h) {
      res.status(404).json({ error: 'Host not found' });
      return;
    }
    h.token = generateOpaqueToken('koto_ht');
    h.token_preview = maskToken(h.token);
    v1Store.save();
    res.json(h);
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
    res.json(h);
  });

  app.delete('/api/koto/v1/pairing/hosts/:id', (req: Request, res: Response) => {
    v1Store.state.linked_hosts = v1Store.state.linked_hosts.filter((x) => x.id !== req.params.id);
    v1Store.save();
    res.json({ ok: true });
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
    res.json({
      images: v1Store.state.images.map((img) => ({
        ...img,
        instances: store.state.servers.filter((s) =>
          s.image_title.toLowerCase().includes(img.offering.toLowerCase())
        ).length,
      })),
      kernels: v1Store.state.kernels,
      registries: v1Store.state.registries,
      build_cache: v1Store.state.build_cache,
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
      rootfs_size_mib: Number(req.body?.size_mib || 256),
      compressed_size_mib: 92,
      digest: `sha256:${Math.random().toString(16).slice(2, 14)}${Math.random().toString(16).slice(2, 14)}`,
      channel: 'candidate' as const,
      verified: true,
      mounted: false,
      mount_path: null,
      layers: ['sha256:oci-base-layer', 'sha256:koto-rootfs-convert'],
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

  app.post('/api/koto/v1/groups', (req: Request, res: Response) => {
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

  app.delete('/api/koto/v1/groups/:name', (req: Request, res: Response) => {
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

  app.post('/api/koto/v1/apply', (req: Request, res: Response) => {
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
      ipv6_address: `fdaa:0:1::${20 + num}`,
      public_ipv4: `203.0.113.${20 + num}`,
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
      has_ipv4_internet: 1,
      has_wireguard_access: 1,
      sleep_after_idle_seconds: 0,
      is_idle_sleep_available: true,
      kernel_id: String(parsed.kernel || 'vmlinux-6.6.58'),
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
    res.json({
      vm: s,
      config: cfg,
      kernels: v1Store.state.kernels,
      images: v1Store.state.images,
      volumes: v1Store.state.volumes,
      presets: v1Store.state.presets,
      ports: v1Store.state.published_ports.filter((p) => p.vm_id === s.resource_id),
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
        rootfs_size_mib: 512,
        compressed_size_mib: 210,
        digest: `sha256:commit${Date.now().toString(16)}`,
        channel: 'candidate',
        verified: true,
        mounted: false,
        mount_path: null,
        layers: ['sha256:committed-rootfs'],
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

  // Also ensure create_server in central.api aligns plan catalog references cleanly
  void PLAN_CATALOG;
  void SERVER_CAPABILITIES;
}
