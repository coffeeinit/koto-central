export interface UserProfile {
  email: string;
  full_name: string;
  user_image: string | null;
}

export interface Team {
  name: string;
  label: string;
  logo: string | null;
  owner: string;
  role: string;
  members: number;
  created: string;
  status: 'Active';
}

export interface TeamMember {
  name: string;
  email: string;
  full_name: string;
  role: 'Owner' | 'Admin' | 'Operator' | 'Viewer';
  joined_at: string;
  status: 'Active' | 'Invited';
}

export interface RegionHost {
  name: string;
  display_name: string;
  country_code: string;
  latitude: number;
  longitude: number;
  status: 'Active' | 'Maintenance';
  reachable: 0 | 1;
  architecture: 'x86_64' | 'arm64';
  host_kernel: string;
  firecracker_version: string;
  kvm_available: boolean;
  jailer_available: boolean;
  nftables_available: boolean;
  total_vcpus: number;
  used_vcpus: number;
  total_memory_mib: number;
  used_memory_mib: number;
  total_disk_gib: number;
  used_disk_gib: number;
  has_wireguard_gateway: 0 | 1;
}

export interface KernelImage {
  id: string;
  title: string;
  version: string;
  architecture: 'x86_64' | 'arm64';
  path: string;
  sha256: string;
  default_boot_args: string;
  size_mib: number;
  fc_compatible: string;
}

export interface RootfsImage {
  id: string;
  title: string;
  offering: string;
  oci_ref: string;
  format: 'squashfs' | 'ext4';
  compression: 'zstd' | 'gzip' | 'none';
  architecture: 'x86_64' | 'arm64';
  rootfs_size_mib: number;
  koto_yml_source: string;
  created_at: number;
  tags: Record<string, string>;
  default_cmd: string;
  exposed_ports: number[];
}

export interface PortMapping {
  id: string;
  host_port: number;
  guest_port: number;
  protocol: 'tcp' | 'udp';
  host_ip: string;
}

export interface FirewallRule {
  id: string;
  action: 'allow' | 'deny';
  protocol: 'tcp' | 'udp';
  port: string;
  destination_cidr: string;
  comment?: string;
}

export interface FirewallRuleset {
  name: string;
  title: string;
  description: string;
  egress_mode: 'nat' | 'none' | 'restricted';
  rules: FirewallRule[];
  updated_at: string;
}

export interface MicroVMDrive {
  drive_id: string;
  path_on_host: string;
  is_root_device: boolean;
  is_read_only: boolean;
  partuuid?: string;
  io_engine: 'Sync' | 'Async';
  num_queues: number;
  image_format: 'Raw' | 'Vmdk';
  size_mib: number;
  cache_type: 'Unsafe' | 'Writeback';
  rate_limit_bps?: number;
  volume_name?: string;
}

export interface MicroVM {
  name: string;
  resource_id: string;
  title: string;
  team: string;
  region: string;
  status: 'Running' | 'Stopped' | 'Paused' | 'Provisioning';
  plan: string;
  vcpus: number;
  memory_megabytes: number;
  disk_gigabytes: number;
  has_site: 0 | 1;
  public_ipv4: string;
  has_public_ipv6: 0 | 1;
  is_firewall_enabled: 0 | 1;
  is_termination_protected: 0 | 1;
  has_ipv4_internet: 0 | 1;
  has_wireguard_access: 0 | 1;
  sleep_after_idle_seconds: number;
  creation: string;
  created_by: string;
  firecracker_version: string;
  pid: number | null;
  api_socket: string;
  vsock_socket: string;
  vsock_cid: number;
  guest_agent_status: 'Connected' | 'Unavailable' | 'Stopped';
  guest_agent_version: string;
  cpu_template: 'None' | 'C3' | 'T2' | 'T2S' | 'T2CL' | 'T2A' | 'V1N1';
  smt: boolean;
  track_dirty_pages: boolean;
  huge_pages: 'None' | '2M';
  kernel_id: string;
  boot_args: string;
  image_id: string;
  tap_device: string;
  bridge: string;
  guest_ip: string;
  mac_address: string;
  egress_mode: 'nat' | 'none' | 'restricted';
  localhost_isolation: boolean;
  ports: PortMapping[];
  firewall_rules: FirewallRule[];
  firewall_rulesets: string[];
  drives: MicroVMDrive[];
  balloon: {
    amount_mib: number;
    deflate_on_oom: boolean;
    stats_polling_interval_s: number;
    hinting_enabled: boolean;
  };
  mmds: {
    enabled: boolean;
    version: 'V1' | 'V2';
    disable_host_get: boolean;
    metadata: Record<string, unknown>;
  };
  jailer: {
    enabled: boolean;
    uid: number;
    gid: number;
    new_pid_ns: boolean;
    seccomp_level: 0 | 1 | 2;
    cgroup_version: 'v2';
  };
  enclave: {
    enabled: boolean;
    cpu_pool?: string;
  };
  pmem_devices: {
    id: string;
    path_on_host: string;
    root_device: boolean;
    read_only: boolean;
  }[];
  ssh_keys: { name: string; title: string; fingerprint: string }[];
  labels: Record<string, string>;
}

export interface Snapshot {
  name: string;
  title: string;
  vm_id: string;
  vm_title: string;
  region: string;
  status: 'Ready' | 'Creating';
  size_mib: number;
  mem_backend: 'File' | 'Uffd' | 'SharedMemfd';
  firecracker_version: string;
  kernel_id: string;
  keep: boolean;
  created_at: string;
}

export interface Volume {
  name: string;
  title: string;
  region: string;
  size_gib: number;
  format: 'ext4' | 'squashfs' | 'raw';
  attached_vm_id: string | null;
  attached_vm_title: string | null;
  mount_point: string;
  created_at: string;
}

export interface SSHKey {
  name: string;
  title: string;
  public_key: string;
  fingerprint: string;
  created_at: string;
  synced_regions: string[];
}

export interface WireGuardDevice {
  name: string;
  label: string;
  public_key: string;
  assigned_ipv4: string;
  region: string;
  created_at: string;
}

export interface ActivityEvent {
  id: string;
  timestamp: string;
  actor: string;
  target_type: 'vm' | 'snapshot' | 'volume' | 'network' | 'team' | 'ssh_key';
  target_id: string;
  target_title: string;
  action: string;
  koto_command: string;
  status: 'success' | 'error';
}

export interface MetricPoint {
  time: number;
  is_up: boolean;
  cpu_percent: number | null;
  memory_bytes: number;
  disk_used_bytes: number;
  disk_total_bytes: number;
  disk_read_bytes_per_second: number;
  disk_write_bytes_per_second: number;
  received_bytes_per_second: number | null;
  sent_bytes_per_second: number | null;
}

export interface ActionStatus {
  action: string;
  status: 'Queued' | 'Dispatching' | 'In Progress' | 'Succeeded' | 'Failed';
  stage_label: string;
  resource_id: string | null;
  title: string;
  error: null | { message: string };
}

export interface GuestProcess {
  pid: number;
  ppid: number;
  user: string;
  cpu_pct: number;
  mem_mib: number;
  state: string;
  cmd: string;
}

export interface PlanPreset {
  plan: string;
  title: string;
  sub_category: 'General' | 'Compute' | 'Memory';
  vcpus: number;
  memory_megabytes: number;
  disk_gigabytes: number;
  hourly_rate_usd: number;
  monthly_rate_usd: number;
}
