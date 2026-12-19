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
	// Full token shows one time only, in the create response.
	token?: string
	token_preview: string
	scope: 'full' | 'sync' | 'read'
	created_at: string
	last_used_at: string | null
}

export interface LinkedHost {
	id: string
	name: string
	url: string
	token?: string
	token_preview: string
	mode: 'local' | 'remote'
	transport: 'agent' | 'direct' | 'http' | 'https' | 'wireguard'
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

export interface NodeSummary {
	id: string
	name: string
	url: string
	mode: 'local' | 'remote'
	transport: 'agent' | 'direct'
	link?: string
	last_seen_at: string | null
	status: 'Connected' | 'Stale' | 'Unreachable' | 'Pending'
	region: string
	ip: string
	port: number | null
	labels: Record<string, string>
	capacity: {
		cpu_cores: number
		memory_total_mib: number
		memory_used_mib: number
		disk_total_gib: number
		disk_used_gib: number
	}
	last_heartbeat_at: string | null
	cordoned: boolean
	draining: boolean
	region_display_name: string
	country_code: string | null
	latitude: number | null
	longitude: number | null
	arch: string
	kvm_available: boolean
	firecracker_version: string
	kernel_version: string
	last_sync_at: string | null
	last_check_error: string | null
	vm_count: number
	running_count: number
	stopped_count: number
	vcpus: number
	memory_megabytes: number
	disk_gigabytes: number
}

export interface RegionSummary {
	region: string
	display_name: string
	country_code: string | null
	latitude: number | null
	longitude: number | null
	node_count: number
	vm_count: number
	running_count: number
}

export interface VmSummary {
	resource_id: string
	name: string
	title: string
	status: string
	region: string
	node_id: string
	node_name: string
	vcpus: number
	memory_megabytes: number
	disk_gigabytes: number
	public_ipv4: string | null
	public_ipv6: string | null
	ipv6_address: string | null
	image_title: string
	image_offering: string
	creation: string
	state_observed_at: string
	project: string
	group_id: string
	labels: Record<string, string>
	health: string
}
