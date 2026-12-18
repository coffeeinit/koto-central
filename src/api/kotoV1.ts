export async function kotoApi<T = any>(
	path: string,
	options: {
		method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
		body?: unknown
	} = {},
): Promise<T> {
	const res = await fetch(`/api/koto/v1${path}`, {
		method: options.method || 'GET',
		credentials: 'include',
		headers: {
			'Content-Type': 'application/json',
		},
		...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
	})
	const data = await res.json().catch(() => ({}))
	if (!res.ok) {
		throw new Error(data.error || data.exc || `Request failed (${res.status})`)
	}
	return data as T
}

export interface CentralToken {
	id: string
	label: string
	token: string
	token_preview: string
	scope: 'full' | 'sync' | 'read'
	created_at: string
	last_used_at: string | null
}

export interface LinkedHost {
	id: string
	name: string
	url: string
	token: string
	token_preview: string
	mode: 'local' | 'remote'
	transport: 'http' | 'https' | 'wireguard'
	status: 'Connected' | 'Unreachable' | 'Pending'
	firecracker_version: string
	kernel_version: string
	arch: string
	kvm_available: boolean
	last_sync_at: string | null
	last_check_error: string | null
}

export interface PairingState {
	detected_central_url: string
	central_url: string
	central_url_override: string
	tokens: CentralToken[]
	hosts: LinkedHost[]
}
