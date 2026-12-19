import { describe, expect, test } from 'bun:test';
import {
  emptyCapacity,
  nodeStatusFromHeartbeat,
  isPhantomLocalNode,
  parseLabels,
  pickNode,
  prunePhantomLocalNodes,
  validateNodeAddress,
  type SchedulableNode,
} from './nodes.ts';
import { isScopeAllowed } from './kotoAuth.ts';

describe('node join validation', () => {
  test('accepts a private node IP with a port', () => {
    const result = validateNodeAddress('10.0.3.14', 8080);
    expect(result.valid).toBe(true);
    if (result.valid) expect(result.url).toBe('http://10.0.3.14:8080');
  });
  test('accepts a hostname and a pasted URL', () => {
    expect(validateNodeAddress('blr-01.koto.internal', '').valid).toBe(true);
    const pasted = validateNodeAddress('http://192.168.1.20:9090/', '');
    expect(pasted.valid).toBe(true);
    if (pasted.valid) expect(pasted.port).toBe(9090);
  });
  test('blocks metadata, link-local, and bad input', () => {
    expect(validateNodeAddress('169.254.169.254', 80).valid).toBe(false);
    expect(validateNodeAddress('metadata.google.internal', 80).valid).toBe(false);
    expect(validateNodeAddress('0.0.0.0', 8080).valid).toBe(false);
    expect(validateNodeAddress('bad host!', 8080).valid).toBe(false);
    expect(validateNodeAddress('10.0.0.1', 70000).valid).toBe(false);
    expect(validateNodeAddress('', 8080).valid).toBe(false);
  });
  test('parses labels from form text and objects', () => {
    expect(parseLabels('pool=general, ssd=true')).toEqual({ pool: 'general', ssd: 'true' });
    expect(parseLabels({ zone: 'a' })).toEqual({ zone: 'a' });
  });
});

describe('heartbeat status', () => {
  const now = Date.parse('2026-12-19T10:00:00Z');
  const at = (secondsAgo: number) =>
    new Date(now - secondsAgo * 1000).toISOString();
  test('fresh heartbeat is Connected', () => {
    expect(nodeStatusFromHeartbeat(at(10), 'Pending', now)).toBe('Connected');
  });
  test('old heartbeat is Stale, then Unreachable', () => {
    expect(nodeStatusFromHeartbeat(at(120), 'Connected', now)).toBe('Stale');
    expect(nodeStatusFromHeartbeat(at(600), 'Connected', now)).toBe('Unreachable');
  });
  test('no heartbeat keeps stored status', () => {
    expect(nodeStatusFromHeartbeat(null, 'Pending', now)).toBe('Pending');
    expect(nodeStatusFromHeartbeat(null, 'Unreachable', now)).toBe('Unreachable');
  });
});

function node(partial: Partial<SchedulableNode>): SchedulableNode {
  return {
    id: 'node-1',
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

describe('scheduler', () => {
  const request = { region: 'mumbai', vcpus: 4, memory_megabytes: 8192, disk_gigabytes: 40 };
  test('picks the least allocated connected node in the region', () => {
    const busy = node({
      id: 'busy',
      name: 'blr-01',
      allocated: { vcpus: 24, memory_megabytes: 49152, disk_gigabytes: 800 },
    });
    const free = node({ id: 'free', name: 'blr-02' });
    const otherRegion = node({ id: 'fra', name: 'fra-01', region: 'frankfurt' });
    const result = pickNode([busy, free, otherRegion], request);
    expect('node' in result && result.node.id).toBe('free');
  });
  test('rejects with a reason when no node fits', () => {
    const full = node({
      allocated: { vcpus: 32, memory_megabytes: 65536, disk_gigabytes: 1000 },
    });
    const result = pickNode([full], request);
    expect('error' in result && result.error).toContain('enough free capacity');
  });
  test('rejects stale nodes and empty capacity reports', () => {
    expect('error' in pickNode([node({ status: 'Stale' })], request)).toBe(true);
    expect('error' in pickNode([node({ capacity: emptyCapacity() })], request)).toBe(true);
    expect('error' in pickNode([], request)).toBe(true);
  });
});

describe('node daemon scope', () => {
  test('sync scope can send heartbeat and VM sync only', () => {
    expect(isScopeAllowed('sync', 'POST', '/api/koto/v1/nodes/node-1/heartbeat')).toBe(true);
    expect(isScopeAllowed('sync', 'POST', '/api/koto/v1/nodes/node-1/vms')).toBe(true);
    expect(isScopeAllowed('sync', 'POST', '/api/koto/v1/nodes')).toBe(false);
    expect(isScopeAllowed('sync', 'POST', '/api/koto/v1/schedule')).toBe(false);
    expect(isScopeAllowed('read', 'POST', '/api/koto/v1/nodes/node-1/heartbeat')).toBe(false);
  });
});

describe('phantom local node cleanup', () => {
  const phantom = {
    id: 'node-local',
    name: 'local-node',
    url: 'http://127.0.0.1:8080',
    ip: '127.0.0.1',
    port: 8080,
    status: 'Pending',
    last_seen_at: null,
    last_heartbeat_at: null,
    last_sync_at: null,
  };
  test('never-seen default local node is phantom', () => {
    expect(isPhantomLocalNode(phantom)).toBe(true);
    const result = prunePhantomLocalNodes([phantom], []);
    expect(result.hosts.length).toBe(0);
    expect(result.removed.length).toBe(1);
  });
  test('heartbeat or VMs keep the record', () => {
    expect(
      isPhantomLocalNode({ ...phantom, last_heartbeat_at: '2026-12-19T10:00:00Z' }),
    ).toBe(false);
    expect(
      isPhantomLocalNode({ ...phantom, last_seen_at: '2026-12-19T10:00:00Z' }),
    ).toBe(false);
    expect(isPhantomLocalNode(phantom, ['node-local'])).toBe(false);
  });
  test('real joined nodes stay untouched', () => {
    const joined = {
      id: 'node-abc',
      name: 'agent-01',
      url: '',
      ip: '',
      status: 'Connected',
      last_seen_at: '2026-12-19T10:00:00Z',
      last_heartbeat_at: '2026-12-19T10:00:00Z',
      last_sync_at: null,
    };
    const localReal = { ...phantom, name: 'my-local-node' };
    const result = prunePhantomLocalNodes([phantom, joined, localReal], []);
    expect(result.hosts.map((h) => h.id)).toEqual(['node-abc', 'node-local']);
    expect(result.removed.length).toBe(1);
  });
});
