import { kotoApi } from '@/api/kotoV1'

/**
 * One Central command record, as returned by POST /vms/:id/logs,
 * POST /vms/:id/exec and GET /commands.
 *
 * status moves pending -> sent -> acked | failed. The node result lands in
 * `result` (mirrored into `payload` for logs/console_url by Central):
 *   result: { ok, detail, logs?, stdout?, stderr?, exit_code?, ... }
 */
export interface VmCommand {
	id: string
	action: string
	target_id: string
	status: string
	detail?: string
	ts?: string
	updated_at?: string
	payload?: Record<string, unknown> | null
	result?: Record<string, unknown> | null
}

const TERMINAL = new Set([
	'acked',
	'done',
	'completed',
	'succeeded',
	'success',
	'failed',
	'error',
	'cancelled',
	'canceled',
])
const FAILED = new Set(['failed', 'error', 'cancelled', 'canceled'])

export function isTerminalCommand(command: VmCommand | null): boolean {
	return !!command && TERMINAL.has(command.status)
}

export function isFailedCommand(command: VmCommand | null): boolean {
	return !!command && FAILED.has(command.status)
}

export function commandStatusLabel(status: string): string {
	switch (status) {
		case 'pending':
			return 'Queued'
		case 'sent':
			return 'Sent to node'
		case 'acked':
		case 'done':
		case 'completed':
		case 'succeeded':
		case 'success':
			return 'Done'
		case 'failed':
		case 'error':
			return 'Failed'
		case 'cancelled':
		case 'canceled':
			return 'Cancelled'
		default:
			return status || 'Unknown'
	}
}

export function commandStatusTheme(
	status: string,
): 'green' | 'red' | 'orange' | 'blue' | 'gray' {
	if (FAILED.has(status)) return 'red'
	if (TERMINAL.has(status)) return 'green'
	if (status === 'sent') return 'blue'
	if (status === 'pending') return 'orange'
	return 'gray'
}

/** Read a result field from `result` first, then the mirrored `payload`. */
export function commandResultValue(
	command: VmCommand | null,
	keys: string[],
): unknown {
	if (!command) return undefined
	for (const key of keys) {
		if (command.result?.[key] !== undefined) return command.result[key]
	}
	for (const key of keys) {
		if (command.payload?.[key] !== undefined) return command.payload[key]
	}
	return undefined
}

export function commandResultText(
	command: VmCommand | null,
	keys: string[],
): string | null {
	const value = commandResultValue(command, keys)
	return typeof value === 'string' ? value : null
}

function asCommand(data: any, action: string, targetId: string): VmCommand {
	if (data?.command?.id) return data.command as VmCommand
	if (data?.id && data?.status) return data as VmCommand
	// A direct (non-queued) response body: treat it as the finished result.
	return {
		id: '',
		action,
		target_id: targetId,
		status: 'acked',
		detail: typeof data?.detail === 'string' ? data.detail : '',
		result: data && typeof data === 'object' ? data : {},
	}
}

/**
 * Dispatch a VM command. Central answers a failed dispatch with HTTP 502
 * and the command record in the body, which kotoApi turns into a thrown
 * error; recover that record from GET /commands so the caller can show the
 * real failure detail instead of "Request failed (502)".
 */
export async function dispatchVmCommand(
	path: string,
	body: Record<string, unknown>,
	action: string,
	targetId: string,
): Promise<VmCommand> {
	const startedAt = Date.now()
	try {
		const data = await kotoApi<any>(path, { method: 'POST', body })
		return asCommand(data, action, targetId)
	} catch (error) {
		const recovered = await latestCommand(action, targetId, startedAt - 10_000)
		if (recovered) return recovered
		throw error
	}
}

async function latestCommand(
	action: string,
	targetId: string,
	sinceMs: number,
): Promise<VmCommand | null> {
	try {
		const data = await kotoApi<{ commands: VmCommand[] }>('/commands')
		return (
			data.commands?.find(
				(command) =>
					command.action === action &&
					command.target_id === targetId &&
					(!command.ts || Date.parse(command.ts) >= sinceMs),
			) ?? null
		)
	} catch {
		return null
	}
}

export interface PollOptions {
	timeoutMs?: number
	intervalMs?: number
	onUpdate?: (command: VmCommand) => void
	isCancelled?: () => boolean
}

/**
 * Poll GET /commands (the only command read route) until the command is
 * done, failed, or the timeout passes. Returns the last record seen;
 * `timedOut` says it was still pending/sent at the deadline.
 */
export async function pollVmCommand(
	initial: VmCommand,
	options: PollOptions = {},
): Promise<{ command: VmCommand; timedOut: boolean }> {
	const timeoutMs = options.timeoutMs ?? 60_000
	const intervalMs = options.intervalMs ?? 1_000
	let command = initial
	options.onUpdate?.(command)
	if (isTerminalCommand(command) || !command.id) {
		return { command, timedOut: false }
	}
	const deadline = Date.now() + timeoutMs
	while (Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, intervalMs))
		if (options.isCancelled?.()) return { command, timedOut: false }
		try {
			const data = await kotoApi<{ commands: VmCommand[] }>('/commands')
			const next = data.commands?.find((entry) => entry.id === command.id)
			if (next) {
				command = next
				options.onUpdate?.(command)
				if (isTerminalCommand(command)) {
					return { command, timedOut: false }
				}
			}
		} catch {
			// A failed poll is not a failed command; keep waiting.
		}
	}
	return { command, timedOut: !isTerminalCommand(command) }
}
