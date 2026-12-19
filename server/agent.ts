// Outbound agent channel. A node behind NAT cannot take inbound calls
// from Central, so the node agent dials out: it joins with a one-time
// join token, trades it for a long-life node token, long-polls Central
// for queued commands, and posts one result per command.
//
// Tokens at rest: Central stores SHA-256 hashes only. The join token
// shows one time at create. The node token shows one time at join.

import crypto from 'crypto';
import type { CommandRecord } from './cluster.ts';

export const JOIN_TOKEN_TTL_MS = 15 * 60 * 1000;
export const AGENT_POLL_MAX_WAIT_MS = 25_000;
// A poll, heartbeat, or result inside this window means the agent is up
// and the queue is the preferred transport. It matches the Connected
// heartbeat window in nodes.ts.
export const AGENT_SEEN_FRESH_MS = 90_000;
// Sync cadence contract. No 1 second sync loop: the agent holds a
// heartbeat lease, syncs VMs on change, and does one full sync per
// minute as a repair pass. Command delivery is a long-poll, not a poll
// loop.
export const HEARTBEAT_INTERVAL_SECONDS = 10;
export const HEARTBEAT_LEASE_SECONDS = 30;
export const VM_SYNC_FULL_INTERVAL_SECONDS = 60;
export const AGENT_POLL_WAIT_SECONDS = 25;

export function syncPolicy() {
  return {
    heartbeat_interval_seconds: HEARTBEAT_INTERVAL_SECONDS,
    heartbeat_lease_seconds: HEARTBEAT_LEASE_SECONDS,
    vm_sync_on_change: true,
    vm_sync_full_interval_seconds: VM_SYNC_FULL_INTERVAL_SECONDS,
    command_poll_wait_seconds: AGENT_POLL_WAIT_SECONDS,
  };
}

export interface JoinTokenRecord {
  id: string;
  label: string;
  token_hash: string;
  created_at: string;
  expires_at: string;
  used_at: string | null;
  used_by_node_id: string | null;
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function tokenMatchesHash(token: string, storedHash: string | undefined | null): boolean {
  if (!token || !storedHash) return false;
  const presented = Buffer.from(hashToken(token), 'utf8');
  const stored = Buffer.from(storedHash, 'utf8');
  return presented.length === stored.length && crypto.timingSafeEqual(presented, stored);
}

export function createJoinToken(
  label: string,
  now = Date.now(),
): { token: string; record: JoinTokenRecord } {
  const token = `koto_join_${crypto.randomBytes(24).toString('base64url')}`;
  const record: JoinTokenRecord = {
    id: `join-${now.toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
    label: label.slice(0, 80),
    token_hash: hashToken(token),
    created_at: new Date(now).toISOString(),
    expires_at: new Date(now + JOIN_TOKEN_TTL_MS).toISOString(),
    used_at: null,
    used_by_node_id: null,
  };
  return { token, record };
}

export type ConsumeJoinTokenResult =
  | { ok: true; record: JoinTokenRecord }
  | { ok: false; status: 401 | 410; error: string };

// Trade a join token for a node identity. The token works one time and
// dies at expiry. A failed trade does not mark the token used, so a
// clock or copy error does not burn a fresh token; a successful trade
// marks it used before the caller creates the node.
export function consumeJoinToken(
  records: JoinTokenRecord[],
  presented: string,
  now = Date.now(),
): ConsumeJoinTokenResult {
  const token = presented.trim();
  if (!token) return { ok: false, status: 401, error: 'Join token is required.' };
  const record = records.find((r) => tokenMatchesHash(token, r.token_hash));
  if (!record) return { ok: false, status: 401, error: 'Join token is invalid.' };
  if (record.used_at) return { ok: false, status: 401, error: 'Join token was already used.' };
  if (Date.parse(record.expires_at) <= now) {
    return { ok: false, status: 410, error: 'Join token has expired. Create a new join token.' };
  }
  record.used_at = new Date(now).toISOString();
  return { ok: true, record };
}

// Drop join records that can never work again and are old enough that
// no audit view needs them. Keeps state small.
export function pruneJoinTokens(records: JoinTokenRecord[], now = Date.now()): JoinTokenRecord[] {
  const cutoff = now - 24 * 60 * 60 * 1000;
  return records.filter((r) => Date.parse(r.expires_at) > cutoff);
}

export type NodeTransport = 'agent' | 'direct';

// Stored transport values from the direct era (http, https, wireguard)
// all mean Central dials the node. Only 'agent' means the node dials out.
export function nodeTransport(stored: string | undefined | null): NodeTransport {
  return stored === 'agent' ? 'agent' : 'direct';
}

export function agentSeenFresh(
  lastSeenAt: string | null | undefined,
  now = Date.now(),
): boolean {
  if (!lastSeenAt) return false;
  const seen = Date.parse(lastSeenAt);
  return Number.isFinite(seen) && now - seen <= AGENT_SEEN_FRESH_MS;
}

// Long-poll waiters, one set per node. Dispatch notifies the node set.
// A waiter resolves on notify, on timeout, or on client disconnect.
export class CommandWaiters {
  private waiters = new Map<string, Set<() => void>>();

  wait(nodeId: string, timeoutMs: number, signal?: AbortSignal): Promise<void> {
    if (timeoutMs <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.waiters.get(nodeId)?.delete(finish);
        signal?.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      timer.unref?.();
      if (!this.waiters.has(nodeId)) this.waiters.set(nodeId, new Set());
      this.waiters.get(nodeId)!.add(finish);
      signal?.addEventListener('abort', finish, { once: true });
    });
  }

  notify(nodeId: string): void {
    const set = this.waiters.get(nodeId);
    if (!set) return;
    for (const finish of [...set]) finish();
  }

  waiterCount(nodeId: string): number {
    return this.waiters.get(nodeId)?.size ?? 0;
  }
}

// Take queued commands for one node and mark each one sent. Delivery is
// the pending -> sent transition. A command leaves the queue at delivery,
// so a second poll does not redeliver it.
export function takeQueuedCommands(
  commands: CommandRecord[],
  nodeId: string,
  now = Date.now(),
): CommandRecord[] {
  const queued = commands
    .filter((c) => c.node_id === nodeId && c.status === 'pending')
    .sort((a, b) => a.ts.localeCompare(b.ts));
  for (const command of queued) {
    command.status = 'sent';
    command.updated_at = new Date(now).toISOString();
  }
  return queued;
}

export interface CommandResultBody {
  ok?: unknown;
  detail?: unknown;
  console_url?: unknown;
  logs?: unknown;
  processes?: unknown;
  stats?: unknown;
  content_base64?: unknown;
  [key: string]: unknown;
}

// Apply an agent result. Only a sent command can ack or fail, so the
// transition order pending -> sent -> acked/failed always holds. A
// repeat result for a finished command is a conflict, not a rewrite.
export function applyCommandResult(
  command: CommandRecord,
  body: CommandResultBody,
  now = Date.now(),
): { ok: true } | { ok: false; status: 409; error: string } {
  if (command.status !== 'sent') {
    return {
      ok: false,
      status: 409,
      error: `Command ${command.id} is ${command.status}. Only a sent command can ack or fail.`,
    };
  }
  const success = body.ok === true;
  const detail =
    typeof body.detail === 'string' && body.detail.trim()
      ? body.detail.slice(0, 2000)
      : success
        ? 'Agent acked the command.'
        : 'Agent reported command failure.';
  command.status = success ? 'acked' : 'failed';
  command.detail = detail;
  const result: NonNullable<CommandRecord['result']> = { ok: success, detail };
  if (typeof body.console_url === 'string' && body.console_url) {
    result.console_url = body.console_url.slice(0, 2048);
    command.payload = { ...command.payload, console_url: result.console_url };
  }
  if (body.logs !== undefined) {
    const logs =
      typeof body.logs === 'string' ? body.logs.slice(0, 65_536) : body.logs;
    result.logs = logs;
    command.payload = { ...command.payload, logs };
  }
  for (const key of ['processes', 'stats'] as const) {
    if (body[key] !== undefined) result[key] = body[key];
  }
  if (typeof body.content_base64 === 'string') {
    result.content_base64 = body.content_base64.slice(0, 1_500_000);
  }
  command.result = result;
  command.updated_at = new Date(now).toISOString();
  return { ok: true };
}
