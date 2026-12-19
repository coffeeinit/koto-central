/**
 * Real VM network facts from API records. Sources may carry the address as
 * `ipv4`, `ip` or `public_ipv4`, and published ports as structured
 * `ports: [{ host, guest, protocol }]` / `[{ host_port, guest_port, ... }]`
 * or as `published_ports: ["8080->80/tcp"]`.
 *
 * Documentation ranges (TEST-NET-1/2/3, 2001:db8::/32) are never real
 * addresses, so a record still carrying a seeded placeholder reads as
 * "no address" instead of showing a fake public IP.
 */

const DOCUMENTATION_IPV4 = [/^192\.0\.2\./, /^198\.51\.100\./, /^203\.0\.113\./]

function cleanAddress(value: unknown): string | null {
	if (typeof value !== 'string') return null
	const address = value.trim()
	if (!address || address === '0.0.0.0' || address === '::') return null
	return address
}

export function realIpv4(source: any): string | null {
	if (!source || typeof source !== 'object') return null
	for (const key of ['ipv4', 'ip', 'public_ipv4']) {
		const address = cleanAddress(source[key])
		if (address && !DOCUMENTATION_IPV4.some((range) => range.test(address))) {
			return address
		}
	}
	return null
}

export function realIpv6(source: any): string | null {
	if (!source || typeof source !== 'object') return null
	for (const key of ['public_ipv6', 'ipv6']) {
		const address = cleanAddress(source[key])
		if (address && !/^2001:db8:/i.test(address)) return address
	}
	return null
}

export interface PublishedPortView {
	key: string
	/** e.g. "8080->80/tcp", or "127.0.0.1:15432->5432/tcp" when bound. */
	label: string
	host: number
	guest: number
	protocol: string
	active: boolean
}

function portNumber(value: unknown): number | null {
	const port = Number(value)
	return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null
}

function normalizePort(entry: unknown): PublishedPortView | null {
	if (typeof entry === 'string') {
		const match = entry
			.trim()
			.match(/^(?:([\d.]+):)?(\d+)\s*(?:->|:)\s*(\d+)(?:\/(tcp|udp))?$/i)
		if (!match) return null
		const host = portNumber(match[2])
		const guest = portNumber(match[3])
		if (!host || !guest) return null
		const protocol = (match[4] || 'tcp').toLowerCase()
		const bind = match[1] && match[1] !== '0.0.0.0' ? `${match[1]}:` : ''
		return {
			key: `${bind}${host}->${guest}/${protocol}`,
			label: `${bind}${host}->${guest}/${protocol}`,
			host,
			guest,
			protocol,
			active: true,
		}
	}
	if (!entry || typeof entry !== 'object') return null
	const record = entry as Record<string, unknown>
	const host = portNumber(
		record.host_port ?? record.host ?? record.published ?? record.external,
	)
	const guest = portNumber(
		record.guest_port ??
			record.guest ??
			record.target ??
			record.internal ??
			record.container,
	)
	if (!host || !guest) return null
	const protocol = String(record.protocol || 'tcp').toLowerCase()
	const hostIp = cleanAddress(record.host_ip)
	const bind = hostIp && hostIp !== '0.0.0.0' ? `${hostIp}:` : ''
	return {
		key: `${bind}${host}->${guest}/${protocol}`,
		label: `${bind}${host}->${guest}/${protocol}`,
		host,
		guest,
		protocol,
		active: record.active !== false,
	}
}

/**
 * Merge published ports from any mix of VM records and raw port lists,
 * de-duplicated by label. Empty array means the VM truly has none.
 */
export function publishedPorts(...sources: any[]): PublishedPortView[] {
	const byKey = new Map<string, PublishedPortView>()
	for (const source of sources) {
		if (!source) continue
		const lists = Array.isArray(source)
			? [source]
			: [source.ports, source.published_ports]
		for (const list of lists) {
			if (!Array.isArray(list)) continue
			for (const entry of list) {
				const port = normalizePort(entry)
				if (port && !byKey.has(port.key)) byKey.set(port.key, port)
			}
		}
	}
	return [...byKey.values()].sort((a, b) => a.host - b.host)
}
