import express, { type Request, type Response } from 'express';
import http from 'http';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import {
  adminAuthState,
  authRateLimit,
  clearSessionCookie,
  getAuthorizedIdentity,
  getAuthorizedScope,
  getSessionFromRequest,
  hashSecret,
  isAuthConfigured,
  isSafeHttpUrl,
  isScopeAllowed,
  isSetupAvailable,
  requireCookieOriginProtection,
  setSessionCookie,
  verifyAdminLogin,
  verifyKotoSecret,
} from './server/kotoAuth.ts';
import { registerKotoV1Routes } from './server/kotoV1Routes.ts';
import { v1Store } from './server/kotoV1Store.ts';
import {
  ALL_CAPABILITIES,
  buildMetrics,
  IMAGES_BY_OFFERING,
  KERNELS,
  OFFERINGS,
  PLAN_CATALOG,
  REGIONS,
  SERVER_CAPABILITIES,
  store,
  TEAM_NAME,
  type FirewallRules,
  type StoredServer,
} from './server/store.ts';

function currentUser(req: Request): string | null {
  return getAuthorizedIdentity(req);
}

function mergedParams(req: Request): Record<string, unknown> {
  const data: Record<string, unknown> = { ...req.query };
  if (req.body && typeof req.body === 'object') {
    Object.assign(data, req.body);
  }
  return data;
}

function toServerRow(s: StoredServer) {
  return {
    name: s.name,
    resource_id: s.resource_id,
    atlas_vm_id: s.atlas_vm_id,
    title: s.title,
    region: s.region,
    status: s.status,
    sleep_state: s.sleep_state,
    plan: s.plan,
    plan_title: s.plan_title,
    frappe_version: s.frappe_version,
    vcpus: s.vcpus,
    memory_megabytes: s.memory_megabytes,
    disk_gigabytes: s.disk_gigabytes,
    ipv6_address: s.ipv6_address,
    public_ipv4: s.public_ipv4,
    public_ipv6: s.public_ipv6,
    image_offering: s.image_offering,
    image_title: s.image_title,
    image_description: s.image_description,
    gateway_url: s.gateway_url,
    state_observed_at: s.state_observed_at,
    creation: s.creation,
    created_by: s.created_by,
    created_by_name: s.created_by_name,
    has_wireguard_access: s.has_wireguard_access,
    is_idle_sleep_available: s.is_idle_sleep_available,
    capabilities: [...SERVER_CAPABILITIES],
  };
}

function findServer(id: string): StoredServer | undefined {
  return store.state.servers.find((s) => s.resource_id === id || s.name === id);
}

function dispatchCentralMethod(
  methodName: string,
  p: Record<string, unknown>,
  email: string
): { status?: number; body: unknown; exc?: string } {
  const profile = store.state.users[email] || {
    user: email,
    full_name: email.split('@')[0],
    user_image: null,
    email,
  };

  // --- Identity & Teams ---
  if (methodName === 'central.api.identity.my_teams') {
    return { body: [store.state.team] };
  }
  if (methodName === 'central.api.identity.my_profile') {
    return { body: profile };
  }
  if (methodName === 'central.api.identity.my_capabilities') {
    return { body: ALL_CAPABILITIES };
  }
  if (methodName === 'central.api.identity.my_invitations') {
    return { body: [] };
  }
  if (methodName === 'central.api.teams.list_team_members') {
    return { body: store.state.members };
  }
  if (methodName === 'central.api.teams.list_team_roles') {
    return {
      body: [
        { name: 'Owner', role_name: 'Owner', is_system: 1, team: null, capabilities: ALL_CAPABILITIES },
        {
          name: 'Operator',
          role_name: 'Operator',
          is_system: 1,
          team: null,
          capabilities: [
            'server:view',
            'server:create',
            'server:power',
            'server:network',
            'server:snapshot',
            'server:console',
          ],
        },
        { name: 'Viewer', role_name: 'Viewer', is_system: 1, team: null, capabilities: ['server:view', 'cluster:view'] },
      ],
    };
  }
  if (methodName === 'central.api.teams.rename_team') {
    store.state.team.label = String(p.label || store.state.team.label);
    store.save();
    return { body: store.state.team };
  }

  // --- Regions & Fleet ---
  if (methodName === 'central.api.servers.list_instances') {
    return { body: REGIONS };
  }
  if (methodName === 'central.api.servers.registry') {
    return {
      body: {
        team: String(p.team || TEAM_NAME),
        servers: store.state.servers.map(toServerRow),
        sites: [],
        creations: [],
      },
    };
  }
  if (methodName === 'central.api.servers.refresh_servers') {
    return {
      body: {
        synced: store.state.servers.map((s) => s.resource_id),
        stale: [],
      },
    };
  }

  // --- Server Overview & Metrics ---
  if (methodName === 'central.api.servers.server_overview') {
    const s = findServer(String(p.resource_id || ''));
    if (!s) return { status: 404, body: null, exc: 'Server not found' };
    const region = REGIONS.find((r) => r.region === s.region);
    const sshKeys = store.state.sshKeys
      .filter((k) => s.ssh_key_ids.includes(k.name))
      .map((k) => ({ name: k.name, title: k.title, fingerprint: k.fingerprint }));

    return {
      body: {
        server: {
          ...toServerRow(s),
          plan_title: s.plan_title,
          plan_rate: s.plan_rate,
          plan_currency: s.plan_currency,
          plan_billing_cycle: s.plan_billing_cycle,
          team_name: store.state.team.label,
          ssh_command: s.public_ipv4 ? `ssh root@${s.public_ipv4}` : `koto vm exec ${s.title} -- /bin/sh`,
          ssh_keys: sshKeys,
          application: null,
          documentation_url: null,
          has_public_ipv6: s.has_public_ipv6,
          is_firewall_enabled: s.is_firewall_enabled,
          is_termination_protected: s.is_termination_protected,
          has_ipv4_internet: s.has_ipv4_internet,
          has_wireguard_access: s.has_wireguard_access,
          firewall_rules: s.firewall_rules,
          firewall_rulesets: s.firewall_rulesets,
          operator_links: null,
          region_details: {
            display_name: region?.display_name ?? s.region,
            provider: region?.provider ?? 'Self-Managed',
            country_code: region?.country_code ?? 'IN',
            has_wireguard_gateway: region?.has_wireguard_gateway ?? 1,
          },
        },
      },
    };
  }

  if (methodName === 'central.api.servers.server_metrics') {
    const s = findServer(String(p.resource_id || ''));
    if (!s) return { status: 404, body: null, exc: 'Server not found' };
    return { body: buildMetrics(s, String(p.period || '1h')) };
  }

  if (methodName === 'central.api.servers.get_kernel_state') {
    const s = findServer(String(p.resource_id || ''));
    return { body: { kernel_id: s?.kernel_id ?? KERNELS[0].id, kernels: KERNELS } };
  }
  if (methodName === 'central.api.servers.change_kernel') {
    const s = findServer(String(p.resource_id || ''));
    if (!s) return { status: 404, body: null, exc: 'Server not found' };
    const cfg = v1Store.state.vm_configs[s.resource_id];
    if (cfg?.locked) {
      return { status: 409, body: null, exc: 'VM configuration is locked. Unlock the VM before changing its kernel.' };
    }
    if (p.kernel_id) {
      s.kernel_id = String(p.kernel_id);
      if (cfg) {
        cfg.logs.unshift({
          ts: new Date().toISOString().replace('T', ' ').slice(0, 19),
          source: 'firecracker',
          level: 'INFO',
          message: `Kernel switched to ${s.kernel_id}`,
        });
        v1Store.save();
      }
      store.save();
    }
    return { body: { kernel_id: s.kernel_id ?? null } };
  }
  if (methodName === 'central.api.servers.get_idle_sleep') {
    const s = findServer(String(p.resource_id || ''));
    return { body: { sleep_after_idle_seconds: s?.sleep_after_idle_seconds ?? 0 } };
  }
  if (methodName === 'central.api.servers.set_idle_sleep') {
    const s = findServer(String(p.resource_id || ''));
    if (s) {
      s.sleep_after_idle_seconds = Number(p.sleep_after_idle_seconds || 0);
      store.save();
    }
    return { body: { sleep_after_idle_seconds: s?.sleep_after_idle_seconds ?? 0 } };
  }
  if (methodName === 'central.api.servers.get_rescue_state') {
    return { body: { is_rescue_mode_enabled: false, is_in_rescue_mode: false } };
  }
  if (methodName === 'central.api.servers.server_hostnames') {
    return { body: [] };
  }
  if (methodName === 'central.api.servers.public_ipv4_pricing') {
    return { body: { rate: 2, currency: 'USD' } };
  }

  // --- Images & Plans ---
  if (methodName === 'central.api.images.list_offerings') {
    return { body: OFFERINGS };
  }
  if (methodName === 'central.api.images.list_images') {
    const offering = String(p.offering || 'ubuntu');
    const items = IMAGES_BY_OFFERING[offering] || IMAGES_BY_OFFERING.ubuntu;
    return { body: { items, next_offset: null } };
  }
  if (methodName === 'central.api.images.list_apps') {
    return { body: [] };
  }
  if (
    methodName === 'central.api.images.eligible_plans' ||
    methodName === 'central.billing.api.dashboard.catalog.get_eligible_plans'
  ) {
    const cluster = String(p.region || p.cluster || 'mumbai');
    const grouped: Record<string, unknown[]> = { General: [], Compute: [], Memory: [] };
    for (const plan of PLAN_CATALOG) {
      grouped[plan.sub_category].push({ ...plan, cluster });
    }
    return {
      body: {
        ...(p.image_id ? { image_id: String(p.image_id) } : {}),
        team: String(p.team || TEAM_NAME),
        cluster,
        currency: 'USD',
        tier: 'Verified',
        max_spend: 500,
        current_spend: 72,
        available: 428,
        spend_limit_enforced: false,
        included_transfer_gb: 1000,
        plans: grouped,
        rate_card: {
          Compute: { rate: 6, unit: 'vCPU' },
          Memory: { rate: 2, unit: 'GB' },
          Disk: { rate: 0.1, unit: 'GB' },
        },
        profiles: [
          { sub_category: 'General', ram_ratio: 2, vcpu_steps: [1, 2, 4, 8], disk_steps: [20, 40, 80, 160], disk_min: 20, disk_max: 160 },
          { sub_category: 'Compute', ram_ratio: 1, vcpu_steps: [2, 4, 8, 16], disk_steps: [20, 40, 80, 160], disk_min: 20, disk_max: 160 },
          { sub_category: 'Memory', ram_ratio: 4, vcpu_steps: [2, 4, 8], disk_steps: [40, 80, 160, 320], disk_min: 40, disk_max: 320 },
        ],
        capacity: { gated: false, available: true, unmeasured: false, largest_vm: null },
      },
    };
  }

  // --- Server Create & Power Commands ---
  if (
    methodName === 'central.api.servers.create_server' ||
    methodName === 'central.api.servers.create_composed_server'
  ) {
    const num =
      Math.max(
        0,
        ...store.state.servers.map((s) => {
          const m = /^vm-(\d+)$/.exec(s.resource_id);
          return m ? parseInt(m[1], 10) : 0;
        })
      ) + 1;
    const id = `vm-${String(num).padStart(3, '0')}`;
    const title = String(p.title || `koto-vm-${num}`).trim();
    const region = String(p.region || 'mumbai');
    const planId = String(p.plan || (methodName.endsWith('create_composed_server') ? 'custom' : 'plan-standard'));
    const planObj = PLAN_CATALOG.find((pl) => pl.plan === planId);
    const includes = Array.isArray(p.includes)
      ? (p.includes as Array<{ resource_type?: string; quantity?: number }>)
      : [];
    const incVal = (type: string) => includes.find((i) => i.resource_type === type)?.quantity;
    const vcpus = Number(incVal('Compute') ?? p.vcpus ?? planObj?.includes.find((i) => i.resource_type === 'Compute')?.quantity ?? 2);
    const memGb = Number(incVal('Memory') ?? p.memory_gb ?? planObj?.includes.find((i) => i.resource_type === 'Memory')?.quantity ?? 4);
    const diskGb = Number(incVal('Disk') ?? p.disk_gb ?? planObj?.includes.find((i) => i.resource_type === 'Disk')?.quantity ?? 40);
    const computedRate = planObj?.rate ?? Number((vcpus * 6 + memGb * 2 + diskGb * 0.1).toFixed(2));
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
    const fromSnap = p.snapshot ? store.state.snapshots.find((sn) => sn.name === String(p.snapshot)) : undefined;
    const offering = fromSnap?.image_offering || String(p.offering || 'ubuntu');
    const catalogImg = (IMAGES_BY_OFFERING[offering] || []).find((img) => img.name === String(p.image_id || ''));
    const imageTitle = fromSnap
      ? `Snapshot: ${fromSnap.title}`
      : catalogImg?.title || String(p.image_id || 'Ubuntu 24.04 LTS');
    const ipv4 = p.has_public_ipv4 ? `203.0.113.${20 + num}` : null;

    const created: StoredServer = {
      name: id,
      resource_id: id,
      atlas_vm_id: `koto-${id}`,
      title,
      team: TEAM_NAME,
      region,
      status: 'Running',
      sleep_state: '',
      plan: planId,
      plan_title: planObj?.title ?? (p.sub_category ? `Custom (${String(p.sub_category)})` : 'Custom'),
      plan_rate: computedRate,
      plan_currency: 'USD',
      plan_billing_cycle: 'Monthly',
      frappe_version: null,
      vcpus,
      memory_megabytes: memGb * 1024,
      disk_gigabytes: diskGb,
      ipv6_address: `fdaa:0:1::${10 + num}`,
      public_ipv4: ipv4,
      public_ipv6: p.has_public_ipv6 ? `2001:db8:1::${10 + num}` : null,
      image_offering: offering,
      image_title: imageTitle,
      image_description: fromSnap
        ? `Restored from snapshot ${fromSnap.name} · Firecracker v1.19.0-dev`
        : 'Koto Firecracker v1.19.0-dev microVM',
      gateway_url: null,
      state_observed_at: now,
      creation: now,
      created_by: email,
      created_by_name: profile.full_name,
      has_public_ipv6: p.has_public_ipv6 ? 1 : 0,
      is_firewall_enabled: p.is_firewall_enabled === false ? 0 : 1,
      is_termination_protected: 0,
      has_ipv4_internet: p.has_public_ipv4 ? 1 : 0,
      has_wireguard_access: 1,
      sleep_after_idle_seconds: 0,
      is_idle_sleep_available: true,
      kernel_id: 'vmlinux-6.6.58',
      firewall_rules: {
        inbound: [{ protocol: 'tcp', ports: '22', cidrs: ['0.0.0.0/0', '::/0'] }],
        outbound: [{ protocol: 'any', ports: '', cidrs: ['0.0.0.0/0', '::/0'] }],
      },
      firewall_rulesets: [],
      ssh_key_ids: Array.isArray(p.ssh_key_ids) ? (p.ssh_key_ids as string[]) : [],
      automatic_snapshots: true,
    };

    store.state.servers.unshift(created);
    const cfg = v1Store.ensureVmConfig(created.resource_id, created.title, created.vcpus, created.memory_megabytes, created.status);
    if (cfg.drives[0]) {
      cfg.drives[0].size_mib = diskGb * 1024;
    }
    store.save();
    v1Store.save();
    store.addActivity({
      event: 'server.created',
      category: 'action',
      actor: { label: profile.full_name, kind: 'user', image: null },
      sentence: '{actor} created {resource}',
      initiator: null,
      resource: { type: 'Server', name: created.resource_id, label: created.title },
      status: 'Succeeded',
      details: [{ label: 'Region', from: null, to: region }],
      error: null,
    });
    void notifyKotoHost('/v1/vms/create', {
      resource_id: created.resource_id,
      title: created.title,
      region,
      vcpus,
      memory_mib: created.memory_megabytes,
      disk_gb: diskGb,
      kernel_id: created.kernel_id,
      image_id: p.image_id,
    });

    return {
      body: {
        action: `act-${Date.now()}`,
        status: 'Succeeded',
        resource_id: created.resource_id,
        title: created.title,
        error: null,
      },
    };
  }

  if (
    methodName === 'central.api.servers.start_server' ||
    methodName === 'central.api.servers.stop_server' ||
    methodName === 'central.api.servers.restart_server'
  ) {
    const s = findServer(String(p.resource_id || ''));
    if (!s) return { status: 404, body: null, exc: 'Server not found' };
    const isStop = methodName.endsWith('stop_server');
    const isRestart = methodName.endsWith('restart_server');
    s.status = isStop ? 'Stopped' : 'Running';
    s.state_observed_at = new Date().toISOString().replace('T', ' ').slice(0, 19);
    const cfg = v1Store.ensureVmConfig(s.resource_id, s.title, s.vcpus, s.memory_megabytes, s.status);
    cfg.agent.connected = !isStop && cfg.agent.installed;
    cfg.pid = isStop ? null : (cfg.pid || 14200 + (parseInt(s.resource_id.replace(/\D/g, '') || '1', 10) || 1));
    cfg.logs.unshift({
      ts: s.state_observed_at,
      source: 'firecracker',
      level: 'INFO',
      message: `Lifecycle action: ${isStop ? 'stop' : isRestart ? 'restart' : 'start'}`,
    });
    v1Store.save();
    store.addActivity({
      event: methodName.split('.').pop() || 'server.power',
      category: 'action',
      actor: { label: profile.full_name, kind: 'user', image: null },
      sentence: `{actor} ${isStop ? 'stopped' : isRestart ? 'restarted' : 'started'} {resource}`,
      initiator: null,
      resource: { type: 'Server', name: s.resource_id, label: s.title },
      status: 'Succeeded',
      details: [],
      error: null,
    });
    const op = isStop ? 'stop' : isRestart ? 'restart' : 'start';
    void notifyKotoHost(`/v1/vms/${s.resource_id}/${op}`, { resource_id: s.resource_id, title: s.title });
    return { body: { status: 'Succeeded' } };
  }

  if (methodName === 'central.api.servers.rename_server') {
    const s = findServer(String(p.resource_id || ''));
    if (!s) return { status: 404, body: null, exc: 'Server not found' };
    const cfg = v1Store.state.vm_configs[s.resource_id];
    if (cfg?.locked) {
      return { status: 409, body: null, exc: 'VM configuration is locked. Unlock before renaming.' };
    }
    const old = s.title;
    s.title = String(p.title || s.title);
    store.save();
    store.addActivity({
      event: 'server.renamed',
      category: 'configuration',
      actor: { label: profile.full_name, kind: 'user', image: null },
      sentence: '{actor} renamed {resource}',
      initiator: null,
      resource: { type: 'Server', name: s.resource_id, label: s.title },
      status: 'Succeeded',
      details: [{ label: 'Title', from: old, to: s.title }],
      error: null,
    });
    return { body: { title: s.title } };
  }

  if (methodName === 'central.api.servers.resize_server') {
    const s = findServer(String(p.resource_id || ''));
    if (!s) return { status: 404, body: null, exc: 'Server not found' };
    const cfg = v1Store.ensureVmConfig(s.resource_id, s.title, s.vcpus, s.memory_megabytes, s.status);
    if (cfg.locked) {
      return { status: 409, body: null, exc: 'VM configuration is locked. Unlock the VM before resizing.' };
    }
    const planObj = PLAN_CATALOG.find((pl) => pl.plan === String(p.plan || ''));
    const nextDiskGb = planObj
      ? (planObj.includes.find((i) => i.resource_type === 'Disk')?.quantity ?? s.disk_gigabytes)
      : Number(p.disk_gb ?? p.disk_gigabytes ?? s.disk_gigabytes);
    if (nextDiskGb < s.disk_gigabytes) {
      return { status: 400, body: null, exc: 'Disk size can only increase.' };
    }
    if (planObj) {
      s.plan = planObj.plan;
      s.plan_title = planObj.title;
      s.plan_rate = planObj.rate;
      s.vcpus = planObj.includes.find((i) => i.resource_type === 'Compute')?.quantity ?? s.vcpus;
      s.memory_megabytes =
        (planObj.includes.find((i) => i.resource_type === 'Memory')?.quantity ?? 4) * 1024;
      s.disk_gigabytes = nextDiskGb;
    } else {
      if (p.vcpus) s.vcpus = Math.max(1, Number(p.vcpus));
      if (p.memory_megabytes) s.memory_megabytes = Math.max(128, Number(p.memory_megabytes));
      else if (p.memory_gb) s.memory_megabytes = Math.max(128, Number(p.memory_gb) * 1024);
      s.disk_gigabytes = nextDiskGb;
    }
    cfg.machine_config.vcpu_count = s.vcpus;
    cfg.machine_config.mem_size_mib = s.memory_megabytes;
    if (cfg.drives[0]) cfg.drives[0].size_mib = s.disk_gigabytes * 1024;
    cfg.logs.unshift({
      ts: new Date().toISOString().replace('T', ' ').slice(0, 19),
      source: 'firecracker',
      level: 'INFO',
      message: `Resized VM (${s.vcpus} vCPU, ${s.memory_megabytes} MiB RAM, ${s.disk_gigabytes} GiB disk)`,
    });
    store.save();
    v1Store.save();
    void notifyKotoHost(`/v1/vms/${s.resource_id}/resize`, {
      resource_id: s.resource_id,
      vcpus: s.vcpus,
      memory_mib: s.memory_megabytes,
      disk_gb: s.disk_gigabytes,
    });
    return { body: { status: 'Succeeded' } };
  }

  if (methodName === 'central.api.servers.terminate_server') {
    const s = findServer(String(p.resource_id || ''));
    if (!s) return { status: 404, body: null, exc: 'Server not found' };
    if (s.is_termination_protected) {
      return { status: 400, body: null, exc: 'Termination protection is enabled on this server.' };
    }
    if (v1Store.state.vm_configs[s.resource_id]?.locked) {
      return { status: 409, body: null, exc: 'VM configuration is locked. Unlock before deleting.' };
    }
    // Section 8 rule: Persistent volumes MUST survive VM removal (detach cleanly)
    for (const vol of v1Store.state.volumes) {
      if (vol.attached_vm === s.resource_id) {
        vol.attached_vm = null;
        vol.status = 'Available';
        vol.mount_point = null;
      }
    }
    for (const net of v1Store.state.networks) {
      net.allocated_ips = net.allocated_ips.filter((a) => a.vm_id !== s.resource_id);
    }
    v1Store.state.published_ports = v1Store.state.published_ports.filter((pt) => pt.vm_id !== s.resource_id);
    delete v1Store.state.vm_configs[s.resource_id];
    v1Store.save();
    store.state.servers = store.state.servers.filter((row) => row.resource_id !== s.resource_id);
    store.save();
    void notifyKotoHost(`/v1/vms/${s.resource_id}/terminate`, { resource_id: s.resource_id });
    return { body: { status: 'Succeeded' } };
  }

  if (methodName === 'central.api.servers.set_termination_protection') {
    const s = findServer(String(p.resource_id || ''));
    if (s) {
      s.is_termination_protected = p.enabled ? 1 : 0;
      store.save();
    }
    return { body: { is_termination_protected: s?.is_termination_protected ?? 0 } };
  }

  if (methodName === 'central.api.servers.set_server_public_ip') {
    const s = findServer(String(p.resource_id || ''));
    if (s) {
      const attach = Boolean(p.is_attached);
      if (Number(p.version) === 4) {
        s.public_ipv4 = attach ? s.public_ipv4 || `203.0.113.${Math.floor(Math.random() * 100) + 30}` : null;
      } else {
        s.has_public_ipv6 = attach ? 1 : 0;
        s.public_ipv6 = attach ? s.public_ipv6 || '2001:db8:1::99' : null;
      }
      store.save();
    }
    return { body: { is_pending: false } };
  }

  if (methodName === 'central.api.servers.set_server_ipv4_internet') {
    const s = findServer(String(p.resource_id || ''));
    if (s) {
      s.has_ipv4_internet = p.enabled ? 1 : 0;
      store.save();
    }
    return { body: null };
  }

  if (methodName === 'central.api.servers.set_server_wireguard_access') {
    const s = findServer(String(p.resource_id || ''));
    if (s) {
      s.has_wireguard_access = p.enabled ? 1 : 0;
      store.save();
    }
    return { body: null };
  }

  if (methodName === 'central.api.servers.update_server_firewall') {
    const ids = Array.isArray(p.resource_ids) ? (p.resource_ids as string[]) : [];
    const fw = (p.firewall || {}) as Partial<FirewallRules & { enabled: boolean }>;
    const results: Record<string, string | null> = {};
    for (const id of ids) {
      const s = findServer(id);
      if (s) {
        if (typeof fw.enabled === 'boolean') s.is_firewall_enabled = fw.enabled ? 1 : 0;
        if (fw.inbound) s.firewall_rules.inbound = fw.inbound;
        if (fw.outbound) s.firewall_rules.outbound = fw.outbound;
      }
      results[id] = null;
    }
    store.save();
    return { body: results };
  }

  if (methodName === 'central.api.servers.open_console') {
    const id = String(p.resource_id || '');
    return { body: { url: `/console/${encodeURIComponent(id)}` } };
  }

  // --- Firewall Rulesets ---
  if (methodName === 'central.api.firewall_rulesets.list_firewall_rulesets') {
    return {
      body: store.state.firewallRulesets.map((rs) => ({
        ...rs,
        server_count: store.state.servers.filter((s) => s.firewall_rulesets.includes(rs.name)).length,
      })),
    };
  }
  if (methodName === 'central.api.firewall_rulesets.save_firewall_ruleset') {
    const name = String(p.name || `rs-${Date.now()}`);
    const idx = store.state.firewallRulesets.findIndex((r) => r.name === name);
    const next = {
      name,
      title: String(p.title || 'Custom ruleset'),
      rules: (p.rules || { inbound: [], outbound: [] }) as FirewallRules,
      last_sync_error: null,
    };
    if (idx >= 0) store.state.firewallRulesets[idx] = next;
    else store.state.firewallRulesets.push(next);
    store.save();
    return { body: next };
  }
  if (methodName === 'central.api.firewall_rulesets.delete_firewall_ruleset') {
    const name = String(p.name || '');
    store.state.firewallRulesets = store.state.firewallRulesets.filter((r) => r.name !== name);
    for (const s of store.state.servers) {
      s.firewall_rulesets = s.firewall_rulesets.filter((r) => r !== name);
    }
    store.save();
    return { body: null };
  }
  if (methodName === 'central.api.firewall_rulesets.set_server_firewall_rulesets') {
    const s = findServer(String(p.resource_id || ''));
    if (s) {
      s.firewall_rulesets = Array.isArray(p.rulesets) ? (p.rulesets as string[]) : [];
      store.save();
    }
    return { body: null };
  }

  // --- SSH Keys ---
  if (methodName === 'central.api.ssh_keys.list_team_ssh_keys') {
    return {
      body: store.state.sshKeys.map((k) => ({
        ...k,
        server_count: store.state.servers.filter((s) => s.ssh_key_ids.includes(k.name)).length,
      })),
    };
  }
  if (methodName === 'central.api.ssh_keys.create_team_ssh_key') {
    const key = {
      name: `ssh-${Date.now().toString().slice(-4)}`,
      title: String(p.title || 'key'),
      public_key: String(p.public_key || ''),
      fingerprint: `SHA256:${Buffer.from(String(p.public_key || 'key')).toString('base64').slice(0, 32)}`,
      last_sync_error: null,
    };
    store.state.sshKeys.unshift(key);
    store.save();
    return { body: { ...key, server_count: 0 } };
  }
  if (methodName === 'central.api.ssh_keys.rotate_team_ssh_key') {
    const key = store.state.sshKeys.find((k) => k.name === String(p.name || ''));
    if (key) {
      key.public_key = String(p.public_key || key.public_key);
      key.fingerprint = `SHA256:${Buffer.from(key.public_key).toString('base64').slice(0, 32)}`;
      store.save();
    }
    return { body: null };
  }
  if (methodName === 'central.api.ssh_keys.delete_team_ssh_key') {
    const name = String(p.name || '');
    store.state.sshKeys = store.state.sshKeys.filter((k) => k.name !== name);
    store.save();
    return { body: null };
  }
  if (methodName === 'central.api.ssh_keys.set_server_ssh_keys') {
    const s = findServer(String(p.resource_id || ''));
    if (s) {
      s.ssh_key_ids = Array.isArray(p.ssh_key_ids) ? (p.ssh_key_ids as string[]) : [];
      store.save();
    }
    return { body: null };
  }

  // --- WireGuard ---
  if (methodName === 'central.api.wireguard.list_wireguard_devices') {
    return {
      body: {
        devices: store.state.wireguardDevices,
        regions: REGIONS.map((r) => ({ name: r.region, display_name: r.display_name })),
        servers: store.state.servers.map((s) => ({
          resource_id: s.resource_id,
          title: s.title,
          region: s.region,
          ipv6_address: s.ipv6_address,
          has_wireguard_access: s.has_wireguard_access,
          is_blocked_by_firewall: false,
        })),
      },
    };
  }
  if (methodName === 'central.api.wireguard.create_wireguard_device') {
    const region = String(p.region || 'mumbai');
    const dev = {
      name: `wg-${Date.now().toString().slice(-4)}`,
      title: String(p.title || 'device'),
      region,
      status: 'Active' as const,
      added_by: email,
      added_by_name: profile.full_name,
      public_key: String(p.public_key || ''),
      address: `fdac:100::${10 + store.state.wireguardDevices.length}/128`,
      allowed_ips: 'fdaa::/16\nfdac::/16',
      endpoint: '203.0.113.1:51820',
      gateway_public_key: 'kotoGatewayPubKeyMumbai001234567890abcdef=',
      creation: new Date().toISOString().replace('T', ' ').slice(0, 19),
      can_delete: true,
    };
    store.state.wireguardDevices.unshift(dev);
    store.save();
    return { body: dev };
  }
  if (methodName === 'central.api.wireguard.delete_wireguard_device') {
    store.state.wireguardDevices = store.state.wireguardDevices.filter((d) => d.name !== String(p.name || ''));
    store.save();
    return { body: { is_removed: true } };
  }

  // --- Snapshots ---
  if (methodName === 'central.api.snapshots.list_snapshots') {
    const resourceId = p.resource_id ? String(p.resource_id) : null;
    const server = resourceId ? findServer(resourceId) : undefined;
    const rows = (resourceId
      ? store.state.snapshots.filter((sn) => sn.server === resourceId)
      : store.state.snapshots
    ).map((sn) => ({
      ...sn,
      capabilities: [...SERVER_CAPABILITIES],
    }));

    return {
      body: {
        snapshots: rows,
        currency: 'USD',
        free_per_server: 2,
        daily_retention_hours: 48,
        rates: { mumbai: 0.05, frankfurt: 0.05, singapore: 0.05, virginia: 0.05 },
        ...(server
          ? {
              server: {
                resource_id: server.resource_id,
                automatic: server.automatic_snapshots,
                region_automatic: true,
              },
            }
          : {}),
      },
    };
  }
  if (methodName === 'central.api.snapshots.snapshot_pricing') {
    return { body: { rate_per_gib: 0.05, currency: 'USD', free_per_server: 2, daily_retention_hours: 48 } };
  }
  if (methodName === 'central.api.snapshots.take_snapshot') {
    const s = findServer(String(p.resource_id || ''));
    if (!s) return { status: 404, body: null, exc: 'Server not found' };
    const snap = {
      name: `snap-${Date.now().toString().slice(-5)}`,
      title: String(p.title || `${s.title}-${Date.now().toString().slice(-4)}`),
      server: s.resource_id,
      server_title: s.title,
      region: s.region,
      snapshot_type: 'Manual' as const,
      status: 'Available' as const,
      size_mib: Math.round(s.memory_megabytes * 0.35 + 256),
      size_gib: Number(((s.memory_megabytes * 0.35 + 256) / 1024).toFixed(1)),
      creation: new Date().toISOString().replace('T', ' ').slice(0, 19),
      expires_at: null,
      is_free: true,
      is_billed: false,
      monthly_cost: null,
      is_restorable: true,
      image_offering: s.image_offering,
      atlas_image_id: 'img-ubuntu-24.04-x86_64',
      error_detail: null,
      keep: true,
    };
    store.state.snapshots.unshift(snap);
    store.save();
    void notifyKotoHost(`/v1/vms/${s.resource_id}/snapshots`, {
      resource_id: s.resource_id,
      snapshot_id: snap.name,
      title: snap.title,
    });
    return { body: snap };
  }
  if (methodName === 'central.api.snapshots.keep_snapshot') {
    const sn = store.state.snapshots.find((x) => x.name === String(p.name || ''));
    if (sn) {
      sn.keep = true;
      sn.expires_at = null;
      store.save();
    }
    return { body: sn };
  }
  if (methodName === 'central.api.snapshots.delete_snapshots') {
    const names = Array.isArray(p.names) ? (p.names as string[]) : [];
    store.state.snapshots = store.state.snapshots.filter((x) => !names.includes(x.name));
    store.save();
    return { body: { deleted: names, failed: {} } };
  }
  if (methodName === 'central.api.snapshots.set_automatic_snapshots') {
    const s = findServer(String(p.resource_id || ''));
    if (s) {
      s.automatic_snapshots = Boolean(p.enabled);
      store.save();
    }
    return {
      body: {
        resource_id: s?.resource_id ?? String(p.resource_id || ''),
        automatic: s?.automatic_snapshots ?? false,
        region_automatic: true,
      },
    };
  }

  // --- Activity ---
  if (methodName === 'central.api.activity.server_activity') {
    const id = String(p.resource_id || '');
    return {
      body: {
        events: store.state.activity.filter((a) => a.resource.name === id),
        next_cursor: null,
      },
    };
  }
  if (methodName === 'central.api.activity.team_activity') {
    return { body: { events: store.state.activity, next_cursor: null } };
  }

  // --- Notifications & Billing defaults ---
  if (methodName.endsWith('list_notifications')) {
    return { body: { items: [], unread: 0, has_next_page: false } };
  }
  if (methodName === 'central.notification.api.notification_badge') {
    return { body: { unread: 0 } };
  }
  if (methodName === 'central.billing.api.dashboard.get_billing_profile') {
    return {
      body: {
        complete: true,
        missing: [],
        currency: 'USD',
        currency_locked: false,
        supported_currencies: ['USD', 'INR', 'EUR'],
        payment_method_required: false,
        welcome_credit: null,
        legal_name: 'Acme Labs',
        address_line1: '100 Main Street',
        city: 'Bengaluru',
        country: 'India',
      },
    };
  }
  if (methodName === 'central.billing.api.dashboard.get_team_overview') {
    return {
      body: {
        currency: 'USD',
        current_spend: 72,
        credit_balance: 100,
        next_invoice_date: '2027-01-01',
      },
    };
  }
  if (
    methodName.startsWith('central.billing.api.dashboard.list_') ||
    methodName === 'central.api.support.list_tickets' ||
    methodName === 'central.api.servers.creations'
  ) {
    return { body: [] };
  }

  return { body: null };
}

const KOTO_HOST_URL = (process.env.KOTO_HOST_URL || '').replace(/\/+$/, '');
const KOTO_HOST_TOKEN = process.env.KOTO_HOST_TOKEN || '';
const KOTO_CLI_TOKEN = process.env.KOTO_CLI_TOKEN || '';

async function notifyKotoHost(endpoint: string, payload: Record<string, unknown>) {
  const targets: Array<{ url: string; token: string }> = [];
  if (KOTO_HOST_URL) {
    targets.push({ url: KOTO_HOST_URL, token: KOTO_HOST_TOKEN });
  }
  for (const host of v1Store.state.linked_hosts) {
    if (host.status === 'Connected' && host.url && host.url !== KOTO_HOST_URL) {
      targets.push({ url: host.url, token: host.token });
    }
  }
  for (const t of targets) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1500);
      await fetch(`${t.url}${endpoint}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(t.token ? { Authorization: `Bearer ${t.token}` } : {}),
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      clearTimeout(timer);
    } catch {
      // Ignore unreachable host in standalone dev mode
    }
  }
}

function checkCliToken(req: Request): boolean {
  return Boolean(getAuthorizedIdentity(req));
}

function detectCentralUrl(req: Request): string {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.get('host') || '127.0.0.1:3000').split(',')[0].trim();
  return `${proto}://${host}`;
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true }));

  app.get('/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      service: 'koto-central-test-server',
      koto_host_bridge: Boolean(KOTO_HOST_URL),
    });
  });

  // Redirect root '/' to '/dashboard/' where the official koto-central Vue router lives
  app.get('/', (_req: Request, res: Response) => {
    res.redirect('/dashboard/');
  });

  // Bridge endpoints so `coffeeinit/koto` CLI (local or remote) can inspect or push live VM state
  app.post('/api/koto/v1/sync', requireCookieOriginProtection, (req: Request, res: Response) => {
    const scope = getAuthorizedScope(req);
    if (!scope || !checkCliToken(req)) {
      res.status(401).json({ error: 'Unauthorized: invalid bearer token' });
      return;
    }
    if (!isScopeAllowed(scope, req.method, req.path)) {
      res.status(403).json({ error: `Token scope '${scope}' cannot sync VM state.` });
      return;
    }
    const body = (req.body || {}) as {
      region?: string;
      vms?: Array<{
        id?: string;
        name?: string;
        title?: string;
        status?: 'Running' | 'Stopped' | 'Paused';
        vcpus?: number;
        memory_mib?: number;
        disk_gb?: number;
        ipv4?: string | null;
        ipv6?: string | null;
        kernel_id?: string;
        image?: string;
      }>;
    };
    const region = String(body.region || 'mumbai');
    const incoming = Array.isArray(body.vms) ? body.vms : [];
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19);

    for (const vm of incoming) {
      const resourceId = String(vm.id || vm.name || '').trim();
      if (!resourceId) continue;
      const existing = findServer(resourceId);
      if (existing) {
        if (vm.title) existing.title = vm.title;
        if (vm.status) existing.status = vm.status;
        if (vm.vcpus) existing.vcpus = vm.vcpus;
        if (vm.memory_mib) existing.memory_megabytes = vm.memory_mib;
        if (vm.disk_gb) existing.disk_gigabytes = vm.disk_gb;
        if (vm.ipv4 !== undefined) existing.public_ipv4 = vm.ipv4;
        if (vm.ipv6 !== undefined) existing.ipv6_address = vm.ipv6;
        if (vm.kernel_id) existing.kernel_id = vm.kernel_id;
        if (vm.image) existing.image_title = vm.image;
        existing.region = region;
        existing.state_observed_at = now;
      } else {
        store.state.servers.unshift({
          name: resourceId,
          resource_id: resourceId,
          atlas_vm_id: `koto-${resourceId}`,
          title: vm.title || vm.name || resourceId,
          team: TEAM_NAME,
          region,
          status: vm.status || 'Running',
          sleep_state: '',
          plan: 'plan-standard',
          plan_title: 'Synced (CLI)',
          plan_rate: 0,
          plan_currency: 'USD',
          plan_billing_cycle: 'Monthly',
          frappe_version: null,
          vcpus: vm.vcpus || 2,
          memory_megabytes: vm.memory_mib || 2048,
          disk_gigabytes: vm.disk_gb || 20,
          ipv6_address: vm.ipv6 || 'fdaa:0:1::50',
          public_ipv4: vm.ipv4 ?? null,
          public_ipv6: null,
          image_offering: 'ubuntu',
          image_title: vm.image || 'Ubuntu 24.04 LTS',
          image_description: 'Synced from coffeeinit/koto CLI',
          gateway_url: null,
          state_observed_at: now,
          creation: now,
          created_by: store.state.team.owner,
          created_by_name: 'Koto CLI',
          has_public_ipv6: 0,
          is_firewall_enabled: 1,
          is_termination_protected: 0,
          has_ipv4_internet: vm.ipv4 ? 1 : 0,
          has_wireguard_access: 1,
          sleep_after_idle_seconds: 0,
          is_idle_sleep_available: true,
          kernel_id: vm.kernel_id || 'vmlinux-6.6.58',
          firewall_rules: {
            inbound: [{ protocol: 'tcp', ports: '22', cidrs: ['0.0.0.0/0', '::/0'] }],
            outbound: [{ protocol: 'any', ports: '', cidrs: ['0.0.0.0/0', '::/0'] }],
          },
          firewall_rulesets: [],
          ssh_key_ids: [],
          automatic_snapshots: true,
        });
      }
    }
    store.save();
    res.json({ ok: true, synced: incoming.length, region });
  });

  // Register full Koto CLI v1 management & pairing endpoints
  registerKotoV1Routes(app);

  // Interactive test web console for "Open Console" button
  app.get('/console/:id', (req: Request, res: Response) => {
    if (!getAuthorizedIdentity(req)) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const s = findServer(String(req.params.id));
    const escapeHtml = (value: string) =>
      value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
    const title = escapeHtml(s?.title || String(req.params.id));
    res.setHeader('Content-Type', 'text/html');
    res.send(`<!doctype html>
<html><head><title>Koto Console — ${title}</title>
<style>body{margin:0;background:#0f172a;color:#e2e8f0;font-family:ui-monospace,monospace;padding:20px}
.hdr{border-bottom:1px solid #1e293b;padding-bottom:12px;margin-bottom:16px;font-size:13px;color:#94a3b8}
#out{white-space:pre-wrap;font-size:13px;line-height:1.5;min-height:260px}
form{display:flex;gap:8px;margin-top:12px}
input{flex:1;background:#020617;border:1px solid #334155;color:#f8fafc;padding:8px 10px;border-radius:6px;font-family:inherit}
button{background:#2563eb;color:#fff;border:0;padding:8px 14px;border-radius:6px;cursor:pointer}</style></head>
<body>
<div class="hdr">Connected to koto-init guest agent (${title} · Firecracker v1.19.0-dev vsock)</div>
<div id="out">Linux ${title} 6.6.58-fc #1 SMP PREEMPT_DYNAMIC x86_64 GNU/Linux\nType a command (uname -a, ps aux, df -h, ip addr)...\n</div>
<form id="f"><input id="c" autofocus placeholder="koto vm exec ${title} -- ..." /><button>Run</button></form>
<script>
const out = document.getElementById('out');
document.getElementById('f').onsubmit = (e) => {
  e.preventDefault();
  const cmd = document.getElementById('c').value.trim();
  if (!cmd) return;
  out.textContent += '\\n$ ' + cmd + '\\n';
  if (cmd.startsWith('uname')) out.textContent += 'Linux ${title} 6.6.58-fc #1 SMP x86_64 GNU/Linux\\n';
  else if (cmd.startsWith('ip')) out.textContent += 'eth0: inet ${escapeHtml(s?.public_ipv4 || '172.24.0.10/24')}\\n';
  else if (cmd.startsWith('ps')) out.textContent += 'PID 1 /koto-init --vsock-port 5000\\nPID 94 /usr/local/bin/app\\n';
  else out.textContent += '[koto-init] executed: ' + cmd + '\\n';
  document.getElementById('c').value = '';
};
</script></body></html>`);
  });

  // --- Koto Cloud URL + Secret Auth routes (no email login) ---
  app.get('/api/koto/auth/session', (req: Request, res: Response) => {
    const session = getSessionFromRequest(req);
    const detectedUrl = detectCentralUrl(req);
    res.json({
      signed_in: Boolean(session),
      user: session?.user ?? null,
      url: session?.url || v1Store.state.auth_url || v1Store.state.central_url_override || detectedUrl,
      detected_url: detectedUrl,
      configured: isAuthConfigured(),
      setup_available: isSetupAvailable(),
      username: adminAuthState().username,
      must_change_password: adminAuthState().must_change_password,
      default_credentials: adminAuthState().default_credentials,
      auth_source: adminAuthState().source,
      csrf_token: session ? 'koto-session' : null,
    });
  });

  // First setup is replaced by default admin login. This route stays
  // as a clear 410 so old clients get a useful error, not a dead end.
  app.post('/api/koto/auth/setup', (_req: Request, res: Response) => {
    res.status(410).json({
      error: 'Setup is not needed. Sign in as admin and change the password.',
    });
  });

  app.post('/api/koto/auth/login', authRateLimit, (req: Request, res: Response) => {
    const rawUrl = String(req.body?.url || detectCentralUrl(req)).trim();
    const check = isSafeHttpUrl(rawUrl);
    if (!check.valid || !check.normalized) {
      res.status(400).json({ error: check.reason || 'Valid Koto URL is required.' });
      return;
    }
    const username = String(req.body?.username ?? '').trim();
    const password = String(req.body?.password ?? '');
    const secret = String(req.body?.secret ?? '').trim();
    let userId = '';
    if (username || password) {
      if (!verifyAdminLogin(username, password)) {
        res.status(401).json({ error: 'Invalid username or password.' });
        return;
      }
      userId = adminAuthState().username;
    } else if (secret) {
      // Token sign-in stays for CLI pairing payloads.
      const verified = verifyKotoSecret(secret);
      if (!verified.valid) {
        res.status(401).json({ error: 'Invalid token.' });
        return;
      }
      userId = adminAuthState().username;
    } else {
      res.status(400).json({ error: 'Username and password are required.' });
      return;
    }
    v1Store.state.auth_url = check.normalized;
    v1Store.save();
    if (!store.state.users[userId]) {
      store.state.users[userId] = {
        user: userId,
        full_name: 'Koto Admin',
        user_image: null,
        email: '',
      };
      store.save();
    }
    setSessionCookie(req, res, userId, check.normalized);
    const state = adminAuthState();
    res.json({
      ok: true,
      user: userId,
      url: check.normalized,
      must_change_password: state.must_change_password,
      default_credentials: state.default_credentials,
    });
  });

  app.post(
    '/api/koto/auth/change-password',
    requireCookieOriginProtection,
    (req: Request, res: Response) => {
      const session = getSessionFromRequest(req);
      const bearerScope = getAuthorizedScope(req);
      if (!session && bearerScope !== 'full') {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      const state = adminAuthState();
      if (state.source === 'env') {
        res.status(409).json({
          error: 'Password comes from KOTO_ADMIN_PASSWORD. Change it in the environment.',
        });
        return;
      }
      const current = String(req.body?.current_password ?? '');
      const next = String(req.body?.new_password ?? '');
      if (!verifyAdminLogin(state.username, current)) {
        res.status(401).json({ error: 'Current password is wrong.' });
        return;
      }
      if (next.length < 8) {
        res.status(400).json({ error: 'New password needs 8 characters or more.' });
        return;
      }
      if (next === 'admin') {
        res.status(400).json({ error: 'New password must differ from the default.' });
        return;
      }
      v1Store.state.auth_secret_hash = hashSecret(next);
      v1Store.save();
      res.json({ ok: true, must_change_password: false });
    },
  );

  app.post('/api/koto/auth/logout', requireCookieOriginProtection, (req: Request, res: Response) => {
    clearSessionCookie(req, res);
    res.json({ ok: true, message: null });
  });

  app.all('/api/method/logout', requireCookieOriginProtection, (req: Request, res: Response) => {
    clearSessionCookie(req, res);
    res.json({ message: null });
  });

  // --- Unified v1 (/api/method/...) & v2 (/api/v2/method/...) dispatcher ---
  app.all('/api/method/:methodPath', requireCookieOriginProtection, (req: Request, res: Response) => {
    const email = currentUser(req);
    if (!email) {
      res.status(403).json({ exc: 'Not signed in' });
      return;
    }
    const raw = String(req.params.methodPath || '');
    const methodName = raw.startsWith('central.') ? raw : `central.api.${raw}`;
    const result = dispatchCentralMethod(methodName, mergedParams(req), email);
    if (result.exc) {
      res.status(result.status || 400).json({ exc: result.exc });
      return;
    }
    res.json({ message: result.body });
  });

  app.all('/api/v2/method/:methodPath', requireCookieOriginProtection, (req: Request, res: Response) => {
    const email = currentUser(req);
    if (!email) {
      res.status(403).json({ exc: 'Not signed in' });
      return;
    }
    const raw = String(req.params.methodPath || '');
    const methodName = raw.startsWith('central.') ? raw : `central.api.${raw}`;
    const result = dispatchCentralMethod(methodName, mergedParams(req), email);
    if (result.exc) {
      res.status(result.status || 400).json({ exc: result.exc });
      return;
    }
    res.json({ data: result.body });
  });

  const httpServer = http.createServer(app);

  // --- Vite dev middleware or production static serving ---
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use('/dashboard', express.static(distDir));
    app.use('/', express.static(distDir));
    app.get('/dashboard/*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`Koto Central UI + test backend running on http://0.0.0.0:${port}/dashboard/`);
  });
}

startServer();
