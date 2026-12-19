import crypto from 'crypto';
import { stateStore, V1_STATE_KEY } from './stateStore.ts';
import type { NodeCapacity } from './nodes.ts';
import type { ClusterMode, CommandRecord, EventRecord, ProjectRecord, VmGroupRecord } from './cluster.ts';
import type { JoinTokenRecord } from './agent.ts';
import {
  defaultSupervisor,
  type ComposeProjectRecord,
  type ConsoleSessionRecord,
  type ImageBuildRecord,
  type MetricSample,
  type NodeLogRecord,
  type PortForwardRecord,
  type SupervisorRecord,
} from './deepen.ts';

export interface CentralTokenRecord {
  id: string;
  label: string;
  token: string;
  token_preview: string;
  scope: 'full' | 'sync' | 'read';
  created_at: string;
  last_used_at: string | null;
}

export interface LinkedHostRecord {
  id: string;
  name: string;
  url: string;
  // Direct nodes keep the daemon token Central sends. Agent nodes keep
  // no plaintext: token is '' and token_hash holds the SHA-256 hash of
  // the long-life node token the agent presents to Central.
  token: string;
  token_hash?: string;
  token_preview: string;
  mode: 'local' | 'remote';
  // 'agent' = node dials out and long-polls. 'direct' (and legacy
  // http/https/wireguard values) = Central dials the node IP.
  transport: 'http' | 'https' | 'wireguard' | 'agent' | 'direct';
  last_seen_at?: string | null;
  link?: string;
  status: 'Connected' | 'Stale' | 'Unreachable' | 'Pending';
  region?: string;
  ip?: string;
  port?: number;
  labels?: Record<string, string>;
  capacity?: NodeCapacity;
  last_heartbeat_at?: string | null;
  cordoned?: boolean;
  draining?: boolean;
  firecracker_version: string;
  kernel_version: string;
  arch: string;
  kvm_available: boolean;
  last_sync_at: string | null;
  last_check_error: string | null;
}

export interface DoctorCheck {
  id: string;
  label: string;
  command: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

export interface HostSystemState {
  initialized: boolean;
  daemon_status: 'Running' | 'Stopped';
  hostname: string;
  arch: string;
  host_kernel: string;
  kvm_available: boolean;
  firecracker_version: string;
  firecracker_bin: string;
  jailer_bin: string;
  jailer_status: 'Active' | 'Idle' | 'Disabled';
  state_dir: string;
  uptime_seconds: number;
  cpu_cores: number;
  memory_total_mib: number;
  memory_used_mib: number;
  disk_usage: {
    images_mib: number;
    volumes_mib: number;
    snapshots_mib: number;
    logs_mib: number;
    build_cache_mib: number;
  };
  doctor_checks: DoctorCheck[];
  cpu_templates: { name: string; description: string; supported: boolean }[];
  system_logs: { ts: string; source: string; level: 'INFO' | 'WARN' | 'ERROR'; message: string }[];
}

export interface OciImageRecord {
  id: string;
  ref: string;
  tag: string;
  offering: string;
  architecture: string;
  rootfs_format: 'ext4' | 'squashfs';
  rootfs_size_mib: number;
  compressed_size_mib: number;
  digest: string;
  channel: 'stable' | 'candidate' | 'deprecated';
  verified: boolean;
  mounted: boolean;
  mount_path: string | null;
  layers: string[];
  labels: Record<string, string>;
  annotations: Record<string, string>;
  created_at: string;
  // Agent-synced image fields. Central-created records leave these
  // unset; the images API fills null defaults for the UI.
  name?: string;
  registry?: string;
  size_bytes?: number;
  node_id?: string | null;
  node_name?: string | null;
  agent_image_id?: string;
  source?: 'agent-sync' | 'central';
  synced_at?: string | null;
  created?: string;
}

export interface KernelRecord {
  name: string;
  version: string;
  arch: string;
  path: string;
  default_boot_args: string;
  size_mib: number;
  created_at: string;
}

export interface RegistryRecord {
  name: string;
  url: string;
  authenticated: boolean;
  username: string | null;
  is_default: boolean;
  created_at: string;
}

export interface VolumeRecord {
  name: string;
  size_gb: number;
  used_gb: number;
  format: 'ext4' | 'xfs' | 'raw';
  status: 'In-Use' | 'Available';
  attached_vm: string | null;
  mount_point: string | null;
  path: string;
  snapshots: { id: string; label: string; created_at: string; size_gb: number }[];
  backups: { id: string; created_at: string; size_gb: number }[];
  created_at: string;
}

export interface VirtualNetworkRecord {
  name: string;
  subnet: string;
  bridge: string;
  gateway: string;
  nat_enabled: boolean;
  dns_enabled: boolean;
  policy: string | null;
  allocated_ips: { ip: string; vm_id: string | null; mac: string }[];
  routes: { id: string; destination: string; via: string }[];
  firewall_rules: { id: string; rule: string }[];
}

export interface TapDeviceRecord {
  name: string;
  host_dev: string;
  bridge: string;
  attached_vm: string | null;
  status: 'UP' | 'DOWN';
}

export interface BridgeRecord {
  name: string;
  cidr: string;
  stp: boolean;
  interfaces: string[];
}

export interface NetworkPolicyRecord {
  name: string;
  default_action: 'allow' | 'deny';
  rules: { id: string; rule: string }[];
  attached_networks: string[];
}

export interface NetworkGroupRecord {
  name: string;
  vms: string[];
}

export interface PublishedPortRecord {
  id: string;
  vm_id: string;
  host_port: number;
  guest_port: number;
  protocol: 'tcp' | 'udp';
  host_ip: string;
  active: boolean;
}

export interface CheckpointRecord {
  id: string;
  vm_id: string;
  vm_title: string;
  label: string;
  mem_backend: 'File' | 'Uffd' | 'SharedMemfd';
  size_mib: number;
  created_at: string;
  status: 'Ready' | 'Restoring';
}

export interface PresetRecord {
  name: string;
  cpus: number;
  memory_mib: number;
  kernel: string;
  image: string;
  rootfs_format: 'ext4' | 'squashfs';
  boot_args: string;
  network: string;
  description: string;
  created_at: string;
}

export interface VmDriveConfig {
  drive_id: string;
  path_on_host: string;
  is_root_device: boolean;
  is_read_only: boolean;
  cache_type: 'Unsafe' | 'Writeback';
  io_engine: 'Sync' | 'Async';
  partuuid: string;
  num_queues: number;
  blk_size: number;
  discard: boolean;
  image_format: 'Raw' | 'Vmdk';
  dmb_size_mib: number;
  size_mib?: number;
  rate_limiter?: { bw_size: number; bw_refill: number; ops_size: number; ops_refill: number };
}

export interface VmNetIfaceConfig {
  iface_id: string;
  host_dev_name: string;
  guest_mac: string;
  mtu: number;
  queues: number;
  dmb_size_mib: number;
  rx_bw: number | null;
  tx_bw: number | null;
}

export interface VmExtendedConfig {
  locked: boolean;
  restart_policy: 'always' | 'on-failure' | 'never';
  firecracker_version: string;
  api_sock: string;
  pid: number | null;
  boot_args: string;
  machine_config: {
    vcpu_count: number;
    mem_size_mib: number;
    smt: boolean;
    cpu_template: 'None' | 'C3' | 'T2' | 'T2S' | 'T2CL' | 'T2A' | 'V1N1';
    huge_pages: 'None' | '2M' | 'Snapshot' | 'Transparent';
    track_dirty_pages: boolean;
    pcie_hotplug_ports: number;
  };
  drives: VmDriveConfig[];
  network_interfaces: VmNetIfaceConfig[];
  vsock: {
    enabled: boolean;
    vsock_id: string;
    guest_cid: number;
    uds_path: string;
    dmb_size_mib: number;
  };
  mmds: {
    enabled: boolean;
    version: 'V1' | 'V2';
    ipv4_address: string;
    disable_host_get: boolean;
    data: Record<string, unknown>;
  };
  balloon: {
    enabled: boolean;
    amount_mib: number;
    deflate_on_oom: boolean;
    stats_polling_interval_s: number;
    hinting_active: boolean;
    reporting_enabled: boolean;
    free_page_hinting_mib: number;
  };
  entropy: { enabled: boolean };
  serial: { enabled: boolean; output_path: string; rate_size: number; rate_refill_ms: number };
  logger: { level: 'Error' | 'Warning' | 'Info' | 'Debug' };
  hotplug_memory: { enabled: boolean; total_size_mib: number; block_size_mib: number };
  enclave: { enabled: boolean; cpu_pool_size: number; image_path: string };
  pmem: { id: string; path_on_host: string; root_device: boolean; read_only: boolean; bw_size?: number }[];
  device_passthrough: { id: string; sbdf: string; dmb_size_mib: number }[];
  jailer: {
    enabled: boolean;
    uid: number;
    gid: number;
    chroot_base: string;
    netns: string;
    seccomp_level: '2 (strict)' | '1 (basic)' | '0 (disabled)';
    cgroups: string[];
  };
  agent: {
    installed: boolean;
    connected: boolean;
    version: string;
    vsock_port: number;
    uptime_seconds: number;
  };
  env_vars: Record<string, string>;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  logs: { ts: string; source: 'firecracker' | 'guest' | 'serial' | 'jailer'; level: string; message: string }[];
}

export interface KotoV1State {
  auth_url: string;
  auth_secret_hash: string;
  central_url_override: string;
  central_tokens: CentralTokenRecord[];
  linked_hosts: LinkedHostRecord[];
  host: HostSystemState;
  images: OciImageRecord[];
  kernels: KernelRecord[];
  registries: RegistryRecord[];
  build_cache: { total_mib: number; entries: number; last_pruned: string | null };
  volumes: VolumeRecord[];
  networks: VirtualNetworkRecord[];
  tap_devices: TapDeviceRecord[];
  bridges: BridgeRecord[];
  network_policies: NetworkPolicyRecord[];
  network_groups: NetworkGroupRecord[];
  published_ports: PublishedPortRecord[];
  checkpoints: CheckpointRecord[];
  presets: PresetRecord[];
  vm_configs: Record<string, VmExtendedConfig>;
  mode: ClusterMode;
  projects: ProjectRecord[];
  vm_groups: VmGroupRecord[];
  events: EventRecord[];
  commands: CommandRecord[];
  join_tokens: JoinTokenRecord[];
  // Deepen-partials records. All default to empty for old state files.
  console_sessions: ConsoleSessionRecord[];
  image_builds: ImageBuildRecord[];
  compose_projects: ComposeProjectRecord[];
  port_forwards: PortForwardRecord[];
  vm_metrics: Record<string, MetricSample[]>;
  node_metrics: Record<string, MetricSample[]>;
  node_logs: Record<string, NodeLogRecord[]>;
  supervisor: SupervisorRecord;
}


export function generateOpaqueToken(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(24).toString('base64url')}`;
}

export function maskToken(token: string): string {
  if (!token || token.length < 12) return '••••';
  return `${token.slice(0, 10)}••••${token.slice(-4)}`;
}

export function createDefaultVmConfig(
  resourceId: string,
  title: string,
  vcpus = 2,
  memMib = 4096,
  status: string = 'Running'
): VmExtendedConfig {
  const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const num = parseInt(resourceId.replace(/\D/g, '') || '1', 10) || 1;
  return {
    locked: false,
    restart_policy: 'on-failure',
    firecracker_version: 'v1.19.0-dev',
    api_sock: `/run/koto/${resourceId}/firecracker.sock`,
    pid: status === 'Running' ? 14200 + num : null,
    boot_args: 'console=ttyS0 reboot=k panic=1 pci=off init=/koto-init',
    machine_config: {
      vcpu_count: vcpus,
      mem_size_mib: memMib,
      smt: false,
      cpu_template: 'None',
      huge_pages: 'None',
      track_dirty_pages: false,
      pcie_hotplug_ports: 2,
    },
    drives: [
      {
        drive_id: 'rootfs',
        path_on_host: `/var/lib/koto/vms/${resourceId}/rootfs.ext4`,
        is_root_device: true,
        is_read_only: false,
        cache_type: 'Unsafe',
        io_engine: 'Sync',
        partuuid: '',
        num_queues: 1,
        blk_size: 512,
        discard: true,
        image_format: 'Raw',
        dmb_size_mib: 0,
        size_mib: 40960,
      },
    ],
    network_interfaces: [
      {
        iface_id: 'eth0',
        host_dev_name: `tap-${resourceId}-0`,
        guest_mac: `06:00:ac:18:00:${String(10 + num).padStart(2, '0')}`,
        mtu: 1500,
        queues: 1,
        dmb_size_mib: 0,
        rx_bw: null,
        tx_bw: null,
      },
    ],
    vsock: {
      enabled: true,
      vsock_id: 'vsock0',
      guest_cid: 100 + num,
      uds_path: `/run/koto/${resourceId}/v.sock`,
      dmb_size_mib: 0,
    },
    mmds: {
      enabled: true,
      version: 'V2',
      ipv4_address: '169.254.169.254',
      disable_host_get: false,
      data: {
        latest: {
          meta: { vm_id: resourceId, hostname: title, region: 'local-host' },
        },
      },
    },
    balloon: {
      enabled: false,
      amount_mib: 0,
      deflate_on_oom: true,
      stats_polling_interval_s: 5,
      hinting_active: false,
      reporting_enabled: false,
      free_page_hinting_mib: 0,
    },
    entropy: { enabled: true },
    serial: {
      enabled: true,
      output_path: `/var/log/koto/${resourceId}/serial.log`,
      rate_size: 16384,
      rate_refill_ms: 100,
    },
    logger: { level: 'Info' },
    hotplug_memory: { enabled: false, total_size_mib: 0, block_size_mib: 128 },
    enclave: { enabled: false, cpu_pool_size: 0, image_path: '' },
    pmem: [],
    device_passthrough: [],
    jailer: {
      enabled: true,
      uid: 1000 + num,
      gid: 1000 + num,
      chroot_base: `/srv/jailer/firecracker/${resourceId}`,
      netns: `/var/run/netns/koto-${resourceId}`,
      seccomp_level: '2 (strict)',
      cgroups: ['cpu.max=200000 100000', `memory.max=${memMib}M`],
    },
    agent: {
      installed: true,
      connected: status === 'Running',
      version: 'koto-init/1.0.0',
      vsock_port: 5000,
      uptime_seconds: status === 'Running' ? 8420 + num * 120 : 0,
    },
    env_vars: { KOTO_VM: title, KOTO_RUNTIME: 'firecracker-1.19.0-dev' },
    labels: { env: 'v1', runtime: 'firecracker' },
    annotations: { 'koto.dev/spec-version': 'v1' },
    logs: [
      { ts: now, source: 'firecracker', level: 'INFO', message: `Firecracker v1.19.0-dev API socket ready at /run/koto/${resourceId}/firecracker.sock` },
      { ts: now, source: 'jailer', level: 'INFO', message: `Jailer chroot initialized (uid=${1000 + num}, seccomp=2)` },
      { ts: now, source: 'serial', level: 'INFO', message: `[    0.142] /koto-init started; vsock guest agent listening on CID ${100 + num}:5000` },
      { ts: now, source: 'guest', level: 'INFO', message: `Health check passed for ${title}` },
    ],
  };
}

// Empty state is the default. Sample hosts, tokens, and VMs load
// only with KOTO_CENTRAL_SEED=1. Seed state holds no image rows;
// images come from agent sync.
function createV1EmptyState(): KotoV1State {
  const seed = createV1SeedState();
  return {
    ...seed,
    central_tokens: [],
    linked_hosts: [],
    host: {
      ...seed.host,
      initialized: false,
      daemon_status: 'Stopped',
      hostname: '',
      uptime_seconds: 0,
      cpu_cores: 0,
      memory_total_mib: 0,
      memory_used_mib: 0,
      disk_usage: { images_mib: 0, volumes_mib: 0, snapshots_mib: 0, logs_mib: 0, build_cache_mib: 0 },
      doctor_checks: [],
      system_logs: [],
    },
    images: [],
    kernels: [],
    registries: [],
    build_cache: { total_mib: 0, entries: 0, last_pruned: null },
    volumes: [],
    networks: [],
    tap_devices: [],
    bridges: [],
    network_policies: [],
    network_groups: [],
    published_ports: [],
    checkpoints: [],
    presets: [],
    vm_configs: {},
    mode: 'multi',
    projects: [],
    vm_groups: [],
    events: [],
    commands: [],
    join_tokens: [],
    console_sessions: [],
    image_builds: [],
    compose_projects: [],
    port_forwards: [],
    vm_metrics: {},
    node_metrics: {},
    node_logs: {},
    supervisor: defaultSupervisor(),
  };
}

function createV1SeedState(): KotoV1State {
  const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const initialCentralToken = generateOpaqueToken('koto_ct');
  const initialHostToken = generateOpaqueToken('koto_ht');

  return {
    auth_url: '',
    auth_secret_hash: '',
    central_url_override: '',
    central_tokens: [
      {
        id: 'tok-cli-default',
        label: 'Local koto CLI',
        token: initialCentralToken,
        token_preview: maskToken(initialCentralToken),
        scope: 'full',
        created_at: now,
        last_used_at: now,
      },
    ],
    linked_hosts: [
      {
        id: 'host-local',
        name: 'local-kvm-host',
        url: 'http://127.0.0.1:8080',
        token: initialHostToken,
        token_preview: maskToken(initialHostToken),
        mode: 'local',
        transport: 'http',
        status: 'Connected',
        firecracker_version: 'v1.19.0-dev',
        kernel_version: '6.8.0-49-generic',
        arch: 'x86_64',
        kvm_available: true,
        last_sync_at: now,
        last_check_error: null,
      },
    ],
    host: {
      initialized: true,
      daemon_status: 'Running',
      hostname: 'koto-host-01',
      arch: 'x86_64',
      host_kernel: '6.8.0-49-generic',
      kvm_available: true,
      firecracker_version: 'v1.19.0-dev',
      firecracker_bin: '/usr/local/bin/firecracker',
      jailer_bin: '/usr/local/bin/jailer',
      jailer_status: 'Active',
      state_dir: '/var/lib/koto',
      uptime_seconds: 172400,
      cpu_cores: 16,
      memory_total_mib: 65536,
      memory_used_mib: 22528,
      disk_usage: {
        images_mib: 0,
        volumes_mib: 40960,
        snapshots_mib: 1420,
        logs_mib: 94,
        build_cache_mib: 312,
      },
      doctor_checks: [
        { id: 'kvm', label: 'KVM device (/dev/kvm)', command: 'koto doctor', status: 'pass', detail: 'Read/write access verified on /dev/kvm' },
        { id: 'fc', label: 'Firecracker binary', command: 'koto firecracker version', status: 'pass', detail: 'v1.19.0-dev matched Swagger contract' },
        { id: 'jailer', label: 'Jailer binary & cgroups v2', command: 'koto jailer verify', status: 'pass', detail: '/usr/local/bin/jailer ready with unified cgroups v2' },
        { id: 'net', label: 'TAP & Linux bridge support', command: 'koto network bridge ls', status: 'pass', detail: 'iproute2 + /dev/net/tun + nftables active' },
        { id: 'state', label: 'State directories (/var/lib/koto)', command: 'koto init', status: 'pass', detail: 'Runtime sockets, images, and volume store writable' },
      ],
      cpu_templates: [
        { name: 'C3', description: 'Intel Cascade Lake compatibility profile', supported: true },
        { name: 'T2', description: 'General Intel microVM portability template', supported: true },
        { name: 'T2CL', description: 'Cascade Lake TSX/AVX baseline', supported: true },
        { name: 'T2S', description: 'Skylake/Cascade security mitigation template', supported: true },
        { name: 'T2A', description: 'AMD Milan/Rome cross-generation template', supported: true },
        { name: 'V1N1', description: 'ARM Neoverse N1 profile (aarch64 hosts)', supported: false },
      ],
      system_logs: [
        { ts: now, source: 'kotod', level: 'INFO', message: 'Koto system daemon listening on 127.0.0.1:8080 (Firecracker v1.19.0-dev)' },
        { ts: now, source: 'recovery', level: 'INFO', message: 'Recovered 2 running VMs; cleared 0 stale API sockets' },
        { ts: now, source: 'network', level: 'INFO', message: 'Bridge br-koto0 (172.24.0.1/24) NAT masquerade active' },
      ],
    },
    images: [],
    kernels: [
      {
        name: 'vmlinux-6.6.58',
        version: '6.6.58-fc',
        arch: 'x86_64',
        path: '/var/lib/koto/kernels/vmlinux-6.6.58',
        default_boot_args: 'console=ttyS0 reboot=k panic=1 pci=off init=/koto-init',
        size_mib: 38,
        created_at: '2026-10-01 09:00:00',
      },
      {
        name: 'vmlinux-6.1.102',
        version: '6.1.102-fc',
        arch: 'x86_64',
        path: '/var/lib/koto/kernels/vmlinux-6.1.102',
        default_boot_args: 'console=ttyS0 reboot=k panic=1 pci=off init=/koto-init',
        size_mib: 35,
        created_at: '2026-10-01 09:00:00',
      },
      {
        name: 'vmlinux-6.12.4',
        version: '6.12.4-koto',
        arch: 'x86_64',
        path: '/var/lib/koto/kernels/vmlinux-6.12.4',
        default_boot_args: 'console=ttyS0 reboot=k panic=1 init=/koto-init',
        size_mib: 41,
        created_at: '2026-12-01 11:30:00',
      },
    ],
    registries: [
      {
        name: 'ghcr',
        url: 'https://ghcr.io',
        authenticated: true,
        username: 'coffeeinit',
        is_default: true,
        created_at: '2026-10-01 09:00:00',
      },
      {
        name: 'dockerhub',
        url: 'https://registry-1.docker.io',
        authenticated: false,
        username: null,
        is_default: false,
        created_at: '2026-10-05 12:15:00',
      },
    ],
    build_cache: { total_mib: 312, entries: 7, last_pruned: '2026-12-01 03:00:00' },
    volumes: [
      {
        name: 'pg-data-blr',
        size_gb: 50,
        used_gb: 18.4,
        format: 'ext4',
        status: 'In-Use',
        attached_vm: 'vm-002',
        mount_point: '/var/lib/postgresql/data',
        path: '/var/lib/koto/volumes/pg-data-blr.ext4',
        snapshots: [{ id: 'vsnap-001', label: 'nightly-pg', created_at: '2026-12-10 02:00:00', size_gb: 18.4 }],
        backups: [{ id: 'vbkp-001', created_at: '2026-12-09 02:00:00', size_gb: 11.2 }],
        created_at: '2026-10-14 11:00:00',
      },
      {
        name: 'app-uploads',
        size_gb: 20,
        used_gb: 4.1,
        format: 'ext4',
        status: 'Available',
        attached_vm: null,
        mount_point: null,
        path: '/var/lib/koto/volumes/app-uploads.ext4',
        snapshots: [],
        backups: [],
        created_at: '2026-11-20 15:10:00',
      },
    ],
    networks: [
      {
        name: 'koto-default',
        subnet: '172.24.0.0/24',
        bridge: 'br-koto0',
        gateway: '172.24.0.1',
        nat_enabled: true,
        dns_enabled: true,
        policy: 'default-egress',
        allocated_ips: [
          { ip: '172.24.0.10', vm_id: 'vm-001', mac: '06:00:ac:18:00:11' },
          { ip: '172.24.0.11', vm_id: 'vm-002', mac: '06:00:ac:18:00:12' },
        ],
        routes: [{ id: 'rt-1', destination: '0.0.0.0/0', via: '172.24.0.1' }],
        firewall_rules: [
          { id: 'fw-1', rule: 'allow tcp 443 to 172.24.0.0/24' },
          { id: 'fw-2', rule: 'allow tcp 5432 to 172.24.0.0/24' },
        ],
      },
      {
        name: 'isolated-db',
        subnet: '172.25.0.0/24',
        bridge: 'br-koto1',
        gateway: '172.25.0.1',
        nat_enabled: false,
        dns_enabled: true,
        policy: 'strict-isolated',
        allocated_ips: [{ ip: '172.25.0.20', vm_id: 'vm-003', mac: '06:00:ac:18:00:13' }],
        routes: [],
        firewall_rules: [{ id: 'fw-3', rule: 'deny tcp 80 to 172.25.0.0/24' }],
      },
    ],
    tap_devices: [
      { name: 'tap-vm-001-0', host_dev: 'tap-vm-001-0', bridge: 'br-koto0', attached_vm: 'vm-001', status: 'UP' },
      { name: 'tap-vm-002-0', host_dev: 'tap-vm-002-0', bridge: 'br-koto0', attached_vm: 'vm-002', status: 'UP' },
      { name: 'tap-vm-003-0', host_dev: 'tap-vm-003-0', bridge: 'br-koto1', attached_vm: 'vm-003', status: 'DOWN' },
    ],
    bridges: [
      { name: 'br-koto0', cidr: '172.24.0.1/24', stp: false, interfaces: ['tap-vm-001-0', 'tap-vm-002-0'] },
      { name: 'br-koto1', cidr: '172.25.0.1/24', stp: false, interfaces: ['tap-vm-003-0'] },
    ],
    network_policies: [
      {
        name: 'default-egress',
        default_action: 'allow',
        rules: [{ id: 'pr-1', rule: 'deny tcp 25 to 172.24.0.0/24' }],
        attached_networks: ['koto-default'],
      },
      {
        name: 'strict-isolated',
        default_action: 'deny',
        rules: [{ id: 'pr-2', rule: 'allow tcp 5432 to 172.25.0.0/24' }],
        attached_networks: ['isolated-db'],
      },
    ],
    network_groups: [{ name: 'web-tier', vms: ['vm-001', 'vm-002'] }],
    published_ports: [],
    checkpoints: [
      {
        id: 'chk-001',
        vm_id: 'vm-001',
        vm_title: 'app-blr-01',
        label: 'warm-boot-sharedmem',
        mem_backend: 'SharedMemfd',
        size_mib: 1240,
        created_at: '2026-12-11 08:30:00',
        status: 'Ready',
      },
    ],
    presets: [
      {
        name: 'micro-alpine',
        cpus: 1,
        memory_mib: 512,
        kernel: 'vmlinux-6.6.58',
        image: 'ghcr.io/coffeeinit/koto-alpine:3.20',
        rootfs_format: 'squashfs',
        boot_args: 'console=ttyS0 reboot=k panic=1 pci=off init=/koto-init',
        network: 'koto-default',
        description: 'Fast ephemeral worker microVM with squashfs rootfs.',
        created_at: '2026-10-12 09:00:00',
      },
      {
        name: 'web-standard',
        cpus: 2,
        memory_mib: 4096,
        kernel: 'vmlinux-6.6.58',
        image: 'ghcr.io/coffeeinit/koto-ubuntu:24.04',
        rootfs_format: 'ext4',
        boot_args: 'console=ttyS0 reboot=k panic=1 pci=off init=/koto-init',
        network: 'koto-default',
        description: 'Balanced application microVM with writable ext4 rootfs.',
        created_at: '2026-10-12 09:05:00',
      },
    ],
    vm_configs: {
      'vm-001': createDefaultVmConfig('vm-001', 'app-blr-01', 2, 4096, 'Running'),
      'vm-002': createDefaultVmConfig('vm-002', 'db-blr-01', 4, 16384, 'Running'),
      'vm-003': createDefaultVmConfig('vm-003', 'worker-fra-01', 2, 2048, 'Stopped'),
    },
    mode: 'multi',
    projects: [],
    vm_groups: [],
    events: [],
    commands: [],
    join_tokens: [],
    console_sessions: [],
    image_builds: [],
    compose_projects: [],
    port_forwards: [],
    vm_metrics: {},
    node_metrics: {},
    node_logs: {},
    supervisor: { ...defaultSupervisor(), status: 'Running', pid: 1200 },
  };
}

// --- Agent-synced images -------------------------------------------------
// The agent sends top-level images [{name, registry, tag, ref,
// size_bytes, digest, id, created}] in join, heartbeat, and VM sync.
// Central stores them per node. A new list replaces that node list;
// central-created records and other nodes stay untouched.
export const SEED_IMAGE_IDS = new Set([
  'img-ubuntu-24.04-x86_64',
  'img-alpine-3.20-x86_64',
  'img-debian-12-x86_64',
]);

// Drop fake seed image rows from persisted state. A synced record with
// the same id and a node_id is real data and stays.
export function pruneSeedImages(images: OciImageRecord[]): OciImageRecord[] {
  return images.filter((img) => !(SEED_IMAGE_IDS.has(img.id) && !img.node_id));
}

function syncedImageRef(raw: Record<string, unknown>): string {
  const ref = typeof raw.ref === 'string' ? raw.ref.trim() : '';
  if (ref) return ref.slice(0, 512);
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name) return '';
  const registry = typeof raw.registry === 'string' ? raw.registry.trim().replace(/\/+$/, '') : '';
  const tag = typeof raw.tag === 'string' && raw.tag.trim() ? raw.tag.trim() : 'latest';
  const base = registry && !name.startsWith(`${registry}/`) ? `${registry}/${name}` : name;
  return (base.includes(':') ? base : `${base}:${tag}`).slice(0, 512);
}

export function replaceNodeSyncedImages(
  images: OciImageRecord[],
  host: { id: string; name: string },
  raw: unknown,
  now = new Date().toISOString(),
): OciImageRecord[] | null {
  if (!Array.isArray(raw)) return null;
  const byRef = new Map<string, OciImageRecord>();
  for (const item of raw.slice(0, 2000)) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const ref = syncedImageRef(r);
    if (!ref) continue;
    const name =
      (typeof r.name === 'string' && r.name.trim()) ||
      ref.split('/').pop()?.split(':')[0] ||
      ref;
    const tag =
      (typeof r.tag === 'string' && r.tag.trim()) || ref.split(':').pop() || 'latest';
    const sizeBytes = Math.max(0, Math.trunc(Number(r.size_bytes ?? r.size ?? 0) || 0));
    const sizeMib = sizeBytes
      ? Math.round(sizeBytes / (1024 * 1024))
      : Math.max(0, Number(r.rootfs_size_mib ?? 0) || 0);
    const created =
      (typeof r.created === 'string' && r.created) ||
      (typeof r.created_at === 'string' && r.created_at) ||
      now;
    const existing = images.find(
      (img) => img.node_id === host.id && img.ref === ref,
    );
    const record: OciImageRecord = {
      id:
        existing?.id ??
        `img-sync-${crypto.createHash('sha256').update(`${host.id}|${ref}`).digest('hex').slice(0, 16)}`,
      ref,
      tag: String(tag).slice(0, 128),
      offering: String(name).split('/').pop()!.slice(0, 128),
      architecture: String(r.architecture ?? r.arch ?? '').slice(0, 32),
      rootfs_format: r.rootfs_format === 'squashfs' ? 'squashfs' : 'ext4',
      rootfs_size_mib: sizeMib,
      compressed_size_mib: Math.max(0, Number(r.compressed_size_mib ?? 0) || 0),
      digest: typeof r.digest === 'string' ? r.digest.slice(0, 256) : '',
      channel: existing?.channel ?? 'stable',
      verified: existing?.verified ?? false,
      mounted: existing?.mounted ?? false,
      mount_path: existing?.mount_path ?? null,
      layers: Array.isArray(r.layers) ? r.layers.map(String).slice(0, 100) : (existing?.layers ?? []),
      labels: { ...(existing?.labels ?? {}), source: 'agent-sync' },
      annotations: existing?.annotations ?? {},
      created_at: String(created).slice(0, 64),
      name: String(name).slice(0, 256),
      registry: typeof r.registry === 'string' ? r.registry.slice(0, 256) : '',
      size_bytes: sizeBytes,
      node_id: host.id,
      node_name: host.name,
      agent_image_id: typeof r.id === 'string' ? r.id.slice(0, 256) : '',
      source: 'agent-sync',
      synced_at: now,
      created: String(created).slice(0, 64),
    };
    byRef.set(ref, record);
  }
  const kept = images.filter(
    (img) => !(img.source === 'agent-sync' && img.node_id === host.id),
  );
  return [...byRef.values(), ...kept];
}

class KotoV1Store {
  state: KotoV1State;

  constructor() {
    this.state = this.load();
  }

  private load(): KotoV1State {
    const parsed = stateStore.load<KotoV1State>(V1_STATE_KEY);
    if (parsed && parsed.host && Array.isArray(parsed.images)) {
      parsed.mode = parsed.mode === 'single' ? 'single' : 'multi';
      parsed.projects ??= [];
      parsed.vm_groups ??= [];
      parsed.events ??= [];
      parsed.commands ??= [];
      parsed.join_tokens ??= [];
      parsed.console_sessions ??= [];
      parsed.image_builds ??= [];
      parsed.compose_projects ??= [];
      parsed.port_forwards ??= [];
      parsed.vm_metrics ??= {};
      parsed.node_metrics ??= {};
      parsed.node_logs ??= {};
      parsed.supervisor ??= defaultSupervisor();
      if (process.env.KOTO_CENTRAL_SEED !== '1') {
        const pruned = pruneSeedImages(parsed.images);
        if (pruned.length !== parsed.images.length) {
          parsed.images = pruned;
          stateStore.save(V1_STATE_KEY, parsed);
        }
      }
      return parsed;
    }
    const fresh = process.env.KOTO_CENTRAL_SEED === '1' ? createV1SeedState() : createV1EmptyState();
    this.save(fresh);
    return fresh;
  }

  save(next?: KotoV1State) {
    if (next) this.state = next;
    stateStore.save(V1_STATE_KEY, this.state);
  }

  ensureVmConfig(resourceId: string, title: string, vcpus = 2, memMib = 4096, status = 'Running'): VmExtendedConfig {
    if (!this.state.vm_configs[resourceId]) {
      this.state.vm_configs[resourceId] = createDefaultVmConfig(resourceId, title, vcpus, memMib, status);
      this.save();
    }
    return this.state.vm_configs[resourceId];
  }
}

export const v1Store = new KotoV1Store();
