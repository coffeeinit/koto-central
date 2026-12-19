import { describe, expect, test } from 'bun:test';
import {
  canTransition,
  commandGate,
  matchesSelector,
  quotaError,
  reconcileGroup,
  resolveMode,
  type ProjectRecord,
  type VmGroupRecord,
} from './cluster.ts';
import { pickNode, type SchedulableNode } from './nodes.ts';

describe('cluster mode', () => {
  test('env override wins over stored mode', () => {
    expect(resolveMode('multi', 'single')).toBe('single');
    expect(resolveMode('single', 'multi')).toBe('multi');
    expect(resolveMode('single', undefined)).toBe('single');
    expect(resolveMode(undefined, undefined)).toBe('multi');
    expect(resolveMode('bogus', 'bogus')).toBe('multi');
  });
});

describe('label selector', () => {
  const labels = { app: 'web', tier: 'frontend', ssd: 'true' };
  test('equality, inequality, and exists terms', () => {
    expect(matchesSelector(labels, 'app=web')).toBe(true);
    expect(matchesSelector(labels, 'app=api')).toBe(false);
    expect(matchesSelector(labels, 'tier!=cache,ssd')).toBe(true);
    expect(matchesSelector(labels, 'gpu')).toBe(false);
    expect(matchesSelector(labels, '')).toBe(true);
    expect(matchesSelector(undefined, 'app=web')).toBe(false);
  });
});

const project: ProjectRecord = {
  id: 'prj-1',
  name: 'web',
  labels: {},
  quota: { max_vms: 2, max_vcpus: 8, max_memory_megabytes: 16384, max_disk_gigabytes: 200 },
  created_at: '2026-12-19T00:00:00Z',
};

describe('project quota', () => {
  test('rejects work past quota', () => {
    const use = { vms: 2, vcpus: 4, memory_megabytes: 8192, disk_gigabytes: 80 };
    const add = { vms: 1, vcpus: 2, memory_megabytes: 4096, disk_gigabytes: 40 };
    expect(quotaError(project, use, add)).toContain('VM quota');
  });
  test('allows work inside quota and zero means no limit', () => {
    const use = { vms: 0, vcpus: 0, memory_megabytes: 0, disk_gigabytes: 0 };
    const add = { vms: 1, vcpus: 2, memory_megabytes: 4096, disk_gigabytes: 40 };
    expect(quotaError(project, use, add)).toBeNull();
    const open = { ...project, quota: { max_vms: 0, max_vcpus: 0, max_memory_megabytes: 0, max_disk_gigabytes: 0 } };
    expect(quotaError(open, { vms: 99, vcpus: 99, memory_megabytes: 99, disk_gigabytes: 99 }, add)).toBeNull();
  });
});

const group: VmGroupRecord = {
  id: 'grp-1',
  name: 'web',
  project: 'default',
  region: 'mumbai',
  replicas: 3,
  template: { vcpus: 2, memory_megabytes: 4096, disk_gigabytes: 40, image: 'ubuntu-24.04' },
  labels: {},
  created_at: '2026-12-19T00:00:00Z',
  updated_at: '2026-12-19T00:00:00Z',
};

describe('reconcile', () => {
  test('diff plans create and start actions', () => {
    const plan = reconcileGroup(group, [{ status: 'Running' }, { status: 'Stopped' }]);
    expect(plan.desired).toBe(3);
    expect(plan.actual).toBe(2);
    expect(plan.status).toBe('Drifted');
    expect(plan.pending_actions.map((a) => a.action)).toEqual(['create', 'start']);
  });
  test('synced group has no actions', () => {
    const plan = reconcileGroup(group, [
      { status: 'Running' },
      { status: 'Running' },
      { status: 'Running' },
    ]);
    expect(plan.status).toBe('Synced');
    expect(plan.pending_actions).toEqual([]);
  });
  test('extra VMs plan delete', () => {
    const plan = reconcileGroup({ ...group, replicas: 1 }, [
      { status: 'Running' },
      { status: 'Running' },
    ]);
    expect(plan.pending_actions[0]).toMatchObject({ action: 'delete', count: 1 });
  });
});

function node(partial: Partial<SchedulableNode>): SchedulableNode {
  return {
    id: 'n1',
    name: 'blr-01',
    region: 'mumbai',
    status: 'Connected',
    capacity: {
      cpu_cores: 32,
      memory_total_mib: 65536,
      memory_used_mib: 0,
      disk_total_gib: 1000,
      disk_used_gib: 0,
    },
    allocated: { vcpus: 0, memory_megabytes: 0, disk_gigabytes: 0 },
    ...partial,
  };
}

describe('cordon scheduler skip', () => {
  test('scheduler skips cordoned nodes', () => {
    const request = { region: 'mumbai', vcpus: 2, memory_megabytes: 4096, disk_gigabytes: 40 };
    const cordoned = node({ id: 'c', name: 'blr-01', cordoned: true });
    const open = node({ id: 'o', name: 'blr-02' });
    const result = pickNode([cordoned, open], request);
    expect('node' in result && result.node.id).toBe('o');
    expect('error' in pickNode([cordoned], request)).toBe(true);
  });
});

describe('command gate and status', () => {
  test('destructive actions need confirm=true', () => {
    expect(commandGate('vm.delete', undefined).ok).toBe(false);
    expect(commandGate('vm.delete', true).ok).toBe(true);
    expect(commandGate('node.drain', false).ok).toBe(false);
    expect(commandGate('vm.start', undefined).ok).toBe(true);
  });
  test('status transitions follow pending, sent, acked or failed', () => {
    expect(canTransition('pending', 'sent')).toBe(true);
    expect(canTransition('sent', 'acked')).toBe(true);
    expect(canTransition('sent', 'failed')).toBe(true);
    expect(canTransition('acked', 'sent')).toBe(false);
    expect(canTransition('pending', 'acked')).toBe(false);
  });
});
