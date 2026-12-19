// Kubernetes-like cluster model for Central v2: mode, projects, labels,
// quotas, desired state, events, and commands.
import { parseLabels } from './nodes.ts';

export type ClusterMode = 'single' | 'multi';

export interface ProjectRecord {
  id: string;
  name: string;
  labels: Record<string, string>;
  quota: { max_vms: number; max_vcpus: number; max_memory_megabytes: number; max_disk_gigabytes: number };
  created_at: string;
}

export interface VmGroupRecord {
  id: string;
  name: string;
  project: string;
  region: string;
  replicas: number;
  template: { vcpus: number; memory_megabytes: number; disk_gigabytes: number; image: string };
  labels: Record<string, string>;
  created_at: string;
  updated_at: string;
}

export interface EventRecord {
  id: string;
  ts: string;
  kind: string;
  subject_type: 'node' | 'vm' | 'project' | 'command' | 'system';
  subject_id: string;
  message: string;
  level: 'info' | 'warn' | 'error';
}

export type CommandStatus = 'pending' | 'sent' | 'acked' | 'failed';
export interface CommandRecord {
  id: string;
  ts: string;
  updated_at: string;
  action: string;
  target_type: 'vm' | 'node' | 'project' | 'token' | 'image';
  target_id: string;
  node_id: string;
  status: CommandStatus;
  detail: string;
  payload: Record<string, unknown>;
  // How the command reached the node: the outbound agent queue, or a
  // direct Central-to-node call. Absent on commands from before the
  // agent channel; those all went direct.
  transport?: 'agent' | 'direct';
  result?: {
    ok: boolean;
    detail: string;
    console_url?: string;
    logs?: unknown;
    stdout?: string;
    stderr?: string;
    exit_code?: number | null;
    data?: unknown;
    // Node result extras for top/cp/stats/attach style commands.
    processes?: unknown;
    stats?: unknown;
    content_base64?: string;
    [key: string]: unknown;
  };
}

export function resolveMode(
  stored: string | undefined,
  env: string | undefined,
): ClusterMode {
  if (env === 'single' || env === 'multi') return env;
  return stored === 'single' ? 'single' : 'multi';
}

// Label selector: "app=web,tier!=cache,ssd" — equality, inequality, exists.
export function matchesSelector(
  labels: Record<string, string> | undefined,
  selector: string,
): boolean {
  if (!selector.trim()) return true;
  const bag = labels ?? {};
  return selector.split(',').every((part) => {
    const term = part.trim();
    if (!term) return true;
    const ne = term.indexOf('!=');
    if (ne > 0) return bag[term.slice(0, ne).trim()] !== term.slice(ne + 2).trim();
    const eq = term.indexOf('=');
    if (eq > 0) return bag[term.slice(0, eq).trim()] === term.slice(eq + 1).trim();
    return term in bag;
  });
}

export interface QuotaUse {
  vms: number;
  vcpus: number;
  memory_megabytes: number;
  disk_gigabytes: number;
}

export function quotaError(
  project: ProjectRecord,
  use: QuotaUse,
  add: QuotaUse,
): string | null {
  const q = project.quota;
  if (q.max_vms > 0 && use.vms + add.vms > q.max_vms)
    return `Project ${project.name} VM quota exceeded (${q.max_vms}).`;
  if (q.max_vcpus > 0 && use.vcpus + add.vcpus > q.max_vcpus)
    return `Project ${project.name} vCPU quota exceeded (${q.max_vcpus}).`;
  if (q.max_memory_megabytes > 0 && use.memory_megabytes + add.memory_megabytes > q.max_memory_megabytes)
    return `Project ${project.name} memory quota exceeded.`;
  if (q.max_disk_gigabytes > 0 && use.disk_gigabytes + add.disk_gigabytes > q.max_disk_gigabytes)
    return `Project ${project.name} disk quota exceeded.`;
  return null;
}

export interface ReconcilePlan {
  group_id: string;
  desired: number;
  actual: number;
  running: number;
  pending_actions: { action: 'create' | 'delete' | 'start'; count: number; reason: string }[];
  status: 'Synced' | 'Drifted';
}

export function reconcileGroup(
  group: VmGroupRecord,
  actual: { status: string }[],
): ReconcilePlan {
  const running = actual.filter((vm) => vm.status === 'Running').length;
  const actions: ReconcilePlan['pending_actions'] = [];
  if (actual.length < group.replicas) {
    actions.push({
      action: 'create',
      count: group.replicas - actual.length,
      reason: 'Actual VM count is below desired replicas.',
    });
  } else if (actual.length > group.replicas) {
    actions.push({
      action: 'delete',
      count: actual.length - group.replicas,
      reason: 'Actual VM count is above desired replicas.',
    });
  }
  const stopped = actual.length - running;
  if (stopped > 0 && actual.length <= group.replicas) {
    actions.push({ action: 'start', count: stopped, reason: 'Desired VMs are not running.' });
  }
  return {
    group_id: group.id,
    desired: group.replicas,
    actual: actual.length,
    running,
    pending_actions: actions,
    status: actions.length ? 'Drifted' : 'Synced',
  };
}

export const DESTRUCTIVE_ACTIONS = new Set([
  'vm.delete',
  'vm.restore',
  'node.remove',
  'node.drain',
  'project.delete',
  'token.revoke',
]);

export function commandGate(
  action: string,
  confirm: unknown,
): { ok: true } | { ok: false; error: string } {
  if (DESTRUCTIVE_ACTIONS.has(action) && confirm !== true) {
    return { ok: false, error: `Action ${action} needs confirm=true.` };
  }
  return { ok: true };
}

const TRANSITIONS: Record<CommandStatus, CommandStatus[]> = {
  pending: ['sent', 'failed'],
  sent: ['acked', 'failed'],
  acked: [],
  failed: ['pending'],
};

export function canTransition(from: CommandStatus, to: CommandStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function parseProjectQuota(raw: unknown): ProjectRecord['quota'] {
  const body = (raw ?? {}) as Record<string, unknown>;
  const num = (v: unknown) => Math.max(0, Number(v) || 0);
  return {
    max_vms: num(body.max_vms),
    max_vcpus: num(body.max_vcpus),
    max_memory_megabytes: num(body.max_memory_megabytes),
    max_disk_gigabytes: num(body.max_disk_gigabytes),
  };
}

export { parseLabels };

// UI poll phase for a command. Stored status stays pending, sent,
// acked, or failed. Phase names the same steps for display code:
// queued (pending) -> sent -> done (acked) or failed.
export type CommandPhase = 'queued' | 'sent' | 'done' | 'failed';
export function commandPhase(status: CommandStatus): CommandPhase {
  if (status === 'pending') return 'queued';
  if (status === 'acked') return 'done';
  return status;
}
export function commandIsDone(status: CommandStatus): boolean {
  return status === 'acked' || status === 'failed';
}
