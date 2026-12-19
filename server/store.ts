import { CENTRAL_STATE_KEY, stateStore } from './stateStore.ts';

export interface FirewallRule {
  protocol: 'any' | 'tcp' | 'udp' | 'icmp';
  ports: string;
  cidrs: string[];
}

export interface FirewallRules {
  inbound: FirewallRule[];
  outbound: FirewallRule[];
}

export interface VmPortRecord {
  host: number;
  guest: number;
  protocol: 'tcp' | 'udp';
  host_ip?: string;
  // Aliases for older UI code. host/guest stay the canonical names.
  host_port: number;
  guest_port: number;
}

export interface StoredServer {
  name: string;
  resource_id: string;
  atlas_vm_id: string;
  title: string;
  team: string;
  region: string;
  node_id?: string;
  project?: string;
  group_id?: string;
  labels?: Record<string, string>;
  health?: 'Healthy' | 'Unhealthy' | 'Unknown';
  status: 'Running' | 'Stopped' | 'Paused';
  sleep_state: string;
  plan: string;
  plan_title: string;
  plan_rate: number;
  plan_currency: string;
  plan_billing_cycle: 'Monthly' | 'Annual';
  frappe_version: string | null;
  vcpus: number;
  memory_megabytes: number;
  disk_gigabytes: number;
  ipv6_address: string | null;
  public_ipv4: string | null;
  // Agent sync fields. ipv4 mirrors public_ipv4; ports holds the
  // structured form and published_ports the "8080->80/tcp" strings.
  ipv4?: string | null;
  ports?: VmPortRecord[];
  published_ports?: string[];
  image_ref?: string;
  public_ipv6: string | null;
  image_offering: string;
  image_title: string;
  image_description: string;
  gateway_url: string | null;
  state_observed_at: string;
  creation: string;
  created_by: string;
  created_by_name: string;
  has_public_ipv6: 0 | 1;
  is_firewall_enabled: 0 | 1;
  is_termination_protected: 0 | 1;
  has_ipv4_internet: 0 | 1;
  has_wireguard_access: 0 | 1;
  sleep_after_idle_seconds: number;
  is_idle_sleep_available: boolean;
  kernel_id: string;
  firewall_rules: FirewallRules;
  firewall_rulesets: string[];
  ssh_key_ids: string[];
  automatic_snapshots: boolean;
}

export interface StoredSnapshot {
  name: string;
  title: string;
  server: string;
  server_title: string;
  region: string;
  snapshot_type: 'Automatic' | 'Manual' | 'Terminate';
  status: 'Pending' | 'Available' | 'Failed';
  size_mib: number;
  size_gib: number;
  creation: string;
  expires_at: string | null;
  is_free: boolean;
  is_billed: boolean;
  monthly_cost: number | null;
  is_restorable: boolean;
  image_offering: string | null;
  atlas_image_id: string | null;
  error_detail: string | null;
  keep: boolean;
}

export interface StoredSSHKey {
  name: string;
  title: string;
  public_key: string;
  fingerprint: string;
  last_sync_error: string | null;
}

export interface StoredRuleset {
  name: string;
  title: string;
  rules: FirewallRules;
  last_sync_error: string | null;
}

export interface StoredWireGuardDevice {
  name: string;
  title: string;
  region: string;
  status: 'Active' | 'Removing';
  added_by: string;
  added_by_name: string;
  public_key: string;
  address: string;
  allowed_ips: string;
  endpoint: string;
  gateway_public_key: string;
  creation: string;
  can_delete: boolean;
}

export interface StoredActivity {
  id: string;
  event: string;
  category: 'action' | 'configuration' | 'snapshot' | 'site' | 'team' | 'member' | 'access';
  occurred_at: string;
  actor: { label: string; kind: 'user' | 'system'; image: string | null };
  sentence: string;
  initiator: null;
  resource: { type: string; name: string; label: string };
  status: string | null;
  details: { label: string; from: string | null; to: string | null }[];
  error: string | null;
}

export interface CentralTestState {
  codes: Record<string, string>;
  users: Record<string, { user: string; full_name: string; user_image: string | null; email: string }>;
  team: {
    name: string;
    label: string;
    logo: string | null;
    owner: string;
    role: string;
    members: number;
    created: string;
    onboarding: string[];
    status: 'Active' | 'Suspended';
  };
  members: {
    user: string;
    full_name: string;
    user_image: string | null;
    roles: { role: string; resource_type: '*' | 'Server' | 'Site'; resource_name: string | null }[];
    status: 'Active' | 'Suspended';
    is_owner: boolean;
  }[];
  servers: StoredServer[];
  snapshots: StoredSnapshot[];
  sshKeys: StoredSSHKey[];
  firewallRulesets: StoredRuleset[];
  wireguardDevices: StoredWireGuardDevice[];
  activity: StoredActivity[];
}

// Sample data loads only with KOTO_CENTRAL_SEED=1. Empty state is default.
export const SEED_ENABLED = process.env.KOTO_CENTRAL_SEED === '1';
export const TEAM_NAME = 'acme-labs';
export const TEAM_LABEL = 'Acme Labs';

export const SERVER_CAPABILITIES = [
  'server:view',
  'server:power',
  'server:network',
  'server:resize',
  'server:snapshot',
  'server:terminate',
  'server:console',
] as const;

export const ALL_CAPABILITIES = [
  'server:view',
  'server:create',
  'server:power',
  'server:network',
  'server:resize',
  'server:terminate',
  'server:snapshot',
  'server:ssh-key',
  'server:wireguard',
  'server:console',
  'cluster:view',
  'billing:view',
  'billing:manage',
  'service:view',
  'service:manage',
  'team:manage_members',
  'team:edit',
  'team:delete',
];

export const REGIONS = [
  {
    name: 'mumbai',
    region: 'mumbai',
    display_name: 'Mumbai',
    provider: 'Self-Managed',
    country_code: 'IN',
    latitude: 19.076,
    longitude: 72.8777,
    status: 'Active',
    reachable: 1,
    has_wireguard_gateway: 1,
  },
  {
    name: 'frankfurt',
    region: 'frankfurt',
    display_name: 'Frankfurt',
    provider: 'Hetzner',
    country_code: 'DE',
    latitude: 50.1109,
    longitude: 8.6821,
    status: 'Active',
    reachable: 1,
    has_wireguard_gateway: 1,
  },
  {
    name: 'singapore',
    region: 'singapore',
    display_name: 'Singapore',
    provider: 'DigitalOcean',
    country_code: 'SG',
    latitude: 1.3521,
    longitude: 103.8198,
    status: 'Active',
    reachable: 1,
    has_wireguard_gateway: 1,
  },
  {
    name: 'virginia',
    region: 'virginia',
    display_name: 'Virginia',
    provider: 'AWS',
    country_code: 'US',
    latitude: 38.9586,
    longitude: -77.357,
    status: 'Active',
    reachable: 1,
    has_wireguard_gateway: 1,
  },
];

export const KERNELS = [
  { id: 'vmlinux-6.6.58', title: 'Linux 6.6.58 LTS (Firecracker v1.19.0-dev)' },
  { id: 'vmlinux-6.1.102', title: 'Linux 6.1.102 LTS (Firecracker)' },
  { id: 'vmlinux-6.12.4', title: 'Linux 6.12.4 (Koto Mainline)' },
];

export const OFFERINGS = [
  { name: 'ubuntu', title: 'Ubuntu', logo: null, description: 'Ubuntu Linux rootfs for Koto Firecracker microVMs' },
  { name: 'alpine', title: 'Alpine Linux', logo: null, description: 'Minimal musl rootfs with /koto-init guest agent' },
  { name: 'debian', title: 'Debian', logo: null, description: 'Debian 12 Bookworm slim microVM image' },
];

export const IMAGES_BY_OFFERING: Record<string, { id: string; title: string; architecture: string; rootfs_size_mib: number; created_at: number; tags: Record<string, string> }[]> = {
  ubuntu: [
    {
      id: 'img-ubuntu-24.04-x86_64',
      title: 'Ubuntu 24.04 LTS',
      architecture: 'x86_64',
      rootfs_size_mib: 512,
      created_at: 1791500000,
      tags: { os_version: 'Ubuntu 24.04 LTS', has_site: '0' },
    },
    {
      id: 'img-ubuntu-22.04-x86_64',
      title: 'Ubuntu 22.04 LTS',
      architecture: 'x86_64',
      rootfs_size_mib: 480,
      created_at: 1791000000,
      tags: { os_version: 'Ubuntu 22.04 LTS', has_site: '0' },
    },
  ],
  alpine: [
    {
      id: 'img-alpine-3.20-x86_64',
      title: 'Alpine Linux 3.20 + koto-init',
      architecture: 'x86_64',
      rootfs_size_mib: 48,
      created_at: 1792000000,
      tags: { os_version: 'Alpine 3.20', has_site: '0' },
    },
  ],
  debian: [
    {
      id: 'img-debian-12-x86_64',
      title: 'Debian 12 Bookworm',
      architecture: 'x86_64',
      rootfs_size_mib: 320,
      created_at: 1791600000,
      tags: { os_version: 'Debian 12', has_site: '0' },
    },
  ],
};

export const PLAN_CATALOG = [
  {
    plan: 'plan-small',
    title: 'Small',
    sub_category: 'General',
    billing_cycle: 'Monthly' as const,
    currency: 'USD',
    rate: 9,
    includes: [
      { resource_type: 'Compute' as const, quantity: 2, unit: 'vCPU' },
      { resource_type: 'Memory' as const, quantity: 2, unit: 'GB' },
      { resource_type: 'Disk' as const, quantity: 20, unit: 'GB' },
      { resource_type: 'Transfer' as const, quantity: 1000, unit: 'GB' },
    ],
  },
  {
    plan: 'plan-standard',
    title: 'Standard',
    sub_category: 'General',
    billing_cycle: 'Monthly' as const,
    currency: 'USD',
    rate: 18,
    includes: [
      { resource_type: 'Compute' as const, quantity: 2, unit: 'vCPU' },
      { resource_type: 'Memory' as const, quantity: 4, unit: 'GB' },
      { resource_type: 'Disk' as const, quantity: 40, unit: 'GB' },
      { resource_type: 'Transfer' as const, quantity: 2000, unit: 'GB' },
    ],
  },
  {
    plan: 'plan-large',
    title: 'Large',
    sub_category: 'Memory',
    billing_cycle: 'Monthly' as const,
    currency: 'USD',
    rate: 54,
    includes: [
      { resource_type: 'Compute' as const, quantity: 4, unit: 'vCPU' },
      { resource_type: 'Memory' as const, quantity: 16, unit: 'GB' },
      { resource_type: 'Disk' as const, quantity: 120, unit: 'GB' },
      { resource_type: 'Transfer' as const, quantity: 4000, unit: 'GB' },
    ],
  },
  {
    plan: 'plan-compute-8',
    title: 'Compute 8',
    sub_category: 'Compute',
    billing_cycle: 'Monthly' as const,
    currency: 'USD',
    rate: 48,
    includes: [
      { resource_type: 'Compute' as const, quantity: 8, unit: 'vCPU' },
      { resource_type: 'Memory' as const, quantity: 8, unit: 'GB' },
      { resource_type: 'Disk' as const, quantity: 80, unit: 'GB' },
      { resource_type: 'Transfer' as const, quantity: 4000, unit: 'GB' },
    ],
  },
];


const DEFAULT_FIREWALL: FirewallRules = {
  inbound: [
    { protocol: 'any', ports: '', cidrs: ['fdaa::/16'] },
    { protocol: 'icmp', ports: '', cidrs: ['0.0.0.0/0', '::/0'] },
    { protocol: 'tcp', ports: '22', cidrs: ['0.0.0.0/0', '::/0'] },
    { protocol: 'tcp', ports: '443', cidrs: ['0.0.0.0/0', '::/0'] },
  ],
  outbound: [{ protocol: 'any', ports: '', cidrs: ['0.0.0.0/0', '::/0'] }],
};

function createEmptyState(): CentralTestState {
  return {
    codes: {},
    users: {},
    team: {
      name: TEAM_NAME,
      label: TEAM_LABEL,
      logo: null,
      owner: '',
      role: 'Owner',
      members: 0,
      created: new Date().toISOString().slice(0, 10),
      onboarding: [],
      status: 'Active',
    },
    members: [],
    servers: [],
    snapshots: [],
    sshKeys: [],
    firewallRulesets: [],
    wireguardDevices: [],
    activity: [],
  };
}

function createSeedState(): CentralTestState {
  const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
  return {
    codes: {},
    users: {
      'jana@example.com': {
        user: 'jana@example.com',
        full_name: 'Jana',
        user_image: null,
        email: 'jana@example.com',
      },
    },
    team: {
      name: TEAM_NAME,
      label: TEAM_LABEL,
      logo: null,
      owner: 'jana@example.com',
      role: 'Owner',
      members: 2,
      created: '2026-10-01',
      onboarding: [],
      status: 'Active',
    },
    members: [
      {
        user: 'jana@example.com',
        full_name: 'Jana',
        user_image: null,
        roles: [{ role: 'Owner', resource_type: '*', resource_name: null }],
        status: 'Active',
        is_owner: true,
      },
      {
        user: 'niko@example.com',
        full_name: 'Niko',
        user_image: null,
        roles: [{ role: 'Operator', resource_type: '*', resource_name: null }],
        status: 'Active',
        is_owner: false,
      },
    ],
    sshKeys: [
      {
        name: 'ssh-001',
        title: 'jana-macbook-ed25519',
        public_key: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKotoCentralKeyJana01 jana@example.com',
        fingerprint: 'SHA256:9xK2mPzR8wQ3nV7vB1tL6dH4sF0cJ5eY2',
        last_sync_error: null,
      },
    ],
    firewallRulesets: [
      {
        name: 'rs-web-server',
        title: 'Web server',
        rules: JSON.parse(JSON.stringify(DEFAULT_FIREWALL)),
        last_sync_error: null,
      },
    ],
    wireguardDevices: [
      {
        name: 'wg-001',
        title: 'jana-laptop',
        region: 'mumbai',
        status: 'Active',
        added_by: 'jana@example.com',
        added_by_name: 'Jana',
        public_key: 'xT7kL9pQ2vB4nM8rW1zC6yH3sF5dJ0gA9eU2iO4mK8Q=',
        address: 'fdac:100::2/128',
        allowed_ips: 'fdaa::/16\nfdac::/16',
        endpoint: '',
        gateway_public_key: 'kotoGatewayPubKeyMumbai001234567890abcdef=',
        creation: '2026-10-15 12:00:00',
        can_delete: true,
      },
    ],
    servers: [
      {
        name: 'vm-001',
        resource_id: 'vm-001',
        atlas_vm_id: 'koto-vm-001',
        title: 'app-blr-01',
        team: TEAM_NAME,
        region: 'mumbai',
        status: 'Running',
        sleep_state: '',
        plan: 'plan-standard',
        plan_title: 'Standard',
        plan_rate: 18,
        plan_currency: 'USD',
        plan_billing_cycle: 'Monthly',
        frappe_version: null,
        vcpus: 2,
        memory_megabytes: 4096,
        disk_gigabytes: 40,
        ipv6_address: 'fdaa:0:1::10',
        public_ipv4: null,
        public_ipv6: '2001:db8:1::10',
        image_offering: 'ubuntu',
        image_title: 'Ubuntu 24.04 LTS',
        image_description: 'Ubuntu 24.04 LTS · x86_64 · Koto Firecracker v1.19.0-dev',
        gateway_url: null,
        state_observed_at: now,
        creation: '2026-10-12 09:14:00',
        created_by: 'jana@example.com',
        created_by_name: 'Jana',
        has_public_ipv6: 1,
        is_firewall_enabled: 1,
        is_termination_protected: 0,
        has_ipv4_internet: 1,
        has_wireguard_access: 1,
        sleep_after_idle_seconds: 0,
        is_idle_sleep_available: true,
        kernel_id: 'vmlinux-6.6.58',
        firewall_rules: JSON.parse(JSON.stringify(DEFAULT_FIREWALL)),
        firewall_rulesets: ['rs-web-server'],
        ssh_key_ids: ['ssh-001'],
        automatic_snapshots: true,
      },
      {
        name: 'vm-002',
        resource_id: 'vm-002',
        atlas_vm_id: 'koto-vm-002',
        title: 'db-blr-01',
        team: TEAM_NAME,
        region: 'mumbai',
        status: 'Running',
        sleep_state: '',
        plan: 'plan-large',
        plan_title: 'Large',
        plan_rate: 54,
        plan_currency: 'USD',
        plan_billing_cycle: 'Monthly',
        frappe_version: null,
        vcpus: 4,
        memory_megabytes: 16384,
        disk_gigabytes: 120,
        ipv6_address: 'fdaa:0:1::11',
        public_ipv4: null,
        public_ipv6: null,
        image_offering: 'debian',
        image_title: 'Debian 12 Bookworm',
        image_description: 'Debian 12 Bookworm · x86_64 · Koto Firecracker v1.19.0-dev',
        gateway_url: null,
        state_observed_at: now,
        creation: '2026-10-14 11:02:00',
        created_by: 'jana@example.com',
        created_by_name: 'Jana',
        has_public_ipv6: 0,
        is_firewall_enabled: 1,
        is_termination_protected: 1,
        has_ipv4_internet: 0,
        has_wireguard_access: 1,
        sleep_after_idle_seconds: 0,
        is_idle_sleep_available: true,
        kernel_id: 'vmlinux-6.6.58',
        firewall_rules: JSON.parse(JSON.stringify(DEFAULT_FIREWALL)),
        firewall_rulesets: [],
        ssh_key_ids: ['ssh-001'],
        automatic_snapshots: true,
      },
      {
        name: 'vm-003',
        resource_id: 'vm-003',
        atlas_vm_id: 'koto-vm-003',
        title: 'worker-fra-01',
        team: TEAM_NAME,
        region: 'frankfurt',
        status: 'Stopped',
        sleep_state: '',
        plan: 'plan-small',
        plan_title: 'Small',
        plan_rate: 9,
        plan_currency: 'USD',
        plan_billing_cycle: 'Monthly',
        frappe_version: null,
        vcpus: 2,
        memory_megabytes: 2048,
        disk_gigabytes: 20,
        ipv6_address: 'fdaa:0:2::14',
        public_ipv4: null,
        public_ipv6: null,
        image_offering: 'alpine',
        image_title: 'Alpine Linux 3.20 + koto-init',
        image_description: 'Alpine Linux 3.20 · x86_64 · Koto Firecracker v1.19.0-dev',
        gateway_url: null,
        state_observed_at: now,
        creation: '2026-11-28 16:40:00',
        created_by: 'niko@example.com',
        created_by_name: 'Niko',
        has_public_ipv6: 0,
        is_firewall_enabled: 1,
        is_termination_protected: 0,
        has_ipv4_internet: 1,
        has_wireguard_access: 0,
        sleep_after_idle_seconds: 1800,
        is_idle_sleep_available: true,
        kernel_id: 'vmlinux-6.1.102',
        firewall_rules: JSON.parse(JSON.stringify(DEFAULT_FIREWALL)),
        firewall_rulesets: ['rs-web-server'],
        ssh_key_ids: ['ssh-001'],
        automatic_snapshots: false,
      },
    ],
    snapshots: [
      {
        name: 'snap-001',
        title: 'app-blr-01-pre-deploy',
        server: 'vm-001',
        server_title: 'app-blr-01',
        region: 'mumbai',
        snapshot_type: 'Manual',
        status: 'Available',
        size_mib: 1420,
        size_gib: 1.4,
        creation: '2026-12-10 04:15:00',
        expires_at: null,
        is_free: true,
        is_billed: false,
        monthly_cost: null,
        is_restorable: true,
        image_offering: 'ubuntu',
        atlas_image_id: 'img-ubuntu-24.04-x86_64',
        error_detail: null,
        keep: true,
      },
    ],
    activity: [
      {
        id: 'act-1',
        event: 'server.created',
        category: 'action',
        occurred_at: '2026-10-12 09:14:00',
        actor: { label: 'Jana', kind: 'user', image: null },
        sentence: '{actor} created {resource}',
        initiator: null,
        resource: { type: 'Server', name: 'vm-001', label: 'app-blr-01' },
        status: 'Succeeded',
        details: [
          { label: 'Region', from: null, to: 'Mumbai' },
          { label: 'Plan', from: null, to: 'Standard (2 vCPU / 4 GB)' },
        ],
        error: null,
      },
      {
        id: 'act-2',
        event: 'snapshot.created',
        category: 'snapshot',
        occurred_at: '2026-12-10 04:15:00',
        actor: { label: 'Jana', kind: 'user', image: null },
        sentence: '{actor} took a snapshot of {resource}',
        initiator: null,
        resource: { type: 'Server', name: 'vm-001', label: 'app-blr-01' },
        status: 'Succeeded',
        details: [{ label: 'Snapshot', from: null, to: 'app-blr-01-pre-deploy' }],
        error: null,
      },
    ],
  };
}

class Store {
  state: CentralTestState;

  constructor() {
    this.state = this.load();
  }

  private load(): CentralTestState {
    const parsed = stateStore.load<CentralTestState>(CENTRAL_STATE_KEY);
    if (parsed && Array.isArray(parsed.servers)) return parsed;
    const fresh = SEED_ENABLED ? createSeedState() : createEmptyState();
    this.save(fresh);
    return fresh;
  }

  save(next?: CentralTestState) {
    if (next) this.state = next;
    stateStore.save(CENTRAL_STATE_KEY, this.state);
  }

  addActivity(entry: Omit<StoredActivity, 'id' | 'occurred_at'>) {
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
    this.state.activity.unshift({
      id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      occurred_at: now,
      ...entry,
    });
    this.save();
  }
}

export const store = new Store();

export function buildMetrics(server: StoredServer, period: string) {
  const now = Math.floor(Date.now() / 1000);
  const spans: Record<string, number> = {
    '1h': 3600,
    '6h': 21600,
    '24h': 86400,
    '7d': 604800,
    '30d': 2592000,
  };
  const span = spans[period] || 3600;
  const count = 30;
  const step = Math.floor(span / count);
  const seed = server.resource_id.split('').reduce((a, c) => a + c.charCodeAt(0), 0);
  const totalMem = server.memory_megabytes * 1024 * 1024;
  const totalDisk = server.disk_gigabytes * 1024 * 1024 * 1024;
  const isUp = server.status === 'Running';

  const points = [];
  for (let i = 0; i < count; i++) {
    const t = now - (count - 1 - i) * step;
    if (!isUp) {
      points.push({
        time: t,
        is_up: false,
        cpu_percent: null,
        memory_bytes: 0,
        disk_used_bytes: Math.round(totalDisk * 0.28),
        disk_total_bytes: totalDisk,
        disk_read_bytes_per_second: 0,
        disk_write_bytes_per_second: 0,
        received_bytes_per_second: null,
        sent_bytes_per_second: null,
      });
      continue;
    }
    const wave = Math.sin((i + seed) * 0.45) * 0.5 + 0.5;
    const micro = Math.cos((i * 1.2 + seed) * 0.65) * 0.5 + 0.5;
    points.push({
      time: t,
      is_up: true,
      cpu_percent: Number((18 + wave * 26 + micro * 8).toFixed(1)),
      memory_bytes: Math.round(totalMem * (0.42 + wave * 0.14)),
      disk_used_bytes: Math.round(totalDisk * 0.34),
      disk_total_bytes: totalDisk,
      disk_read_bytes_per_second: Math.round(900000 * wave + 120000),
      disk_write_bytes_per_second: Math.round(620000 * micro + 80000),
      received_bytes_per_second: Math.round(350000 * wave + 60000),
      sent_bytes_per_second: Math.round(540000 * micro + 90000),
    });
  }
  return {
    available: true,
    sample_interval_seconds: step,
    points,
  };
}
