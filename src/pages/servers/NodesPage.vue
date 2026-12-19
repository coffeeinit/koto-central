<script setup lang="ts">
import { Alert, Badge, Button, Dialog, ScrollArea, Select, Skeleton, TextInput } from 'frappe-ui'
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { kotoApi, type NodeSummary, type RegionSummary } from '@/api/kotoV1'
import { useCentralWatch } from '@/composables/useCentralWatch'
import EmptyState from '@/components/common/EmptyState.vue'

// Nodes are machines. One region holds many nodes and one node holds many
// VMs, so this page lists nodes grouped by region. The VM list lives on
// its own page (/vms) as a flat paginated list.
const router = useRouter()
const nodes = ref<NodeSummary[]>([])
const regions = ref<RegionSummary[]>([])
const loading = ref(true)
const error = ref('')
const query = ref('')
const regionFilter = ref('')
const mode = ref<'single' | 'multi'>('multi')
const commandNote = ref('')
const confirmTarget = ref<{ node: NodeSummary; action: string } | null>(null)
const detailNode = ref<NodeSummary | null>(null)
const nodeSamples = ref<any[]>([])
const nodeLogs = ref<any[]>([])
const detailError = ref('')
async function openNodeDetail(node: NodeSummary) {
	detailNode.value = node
	detailError.value = ''
	try {
		const [hist, logs] = await Promise.all([
			kotoApi<any>(`/nodes/${encodeURIComponent(node.id)}/metrics/history?limit=720`),
			kotoApi<any>(`/nodes/${encodeURIComponent(node.id)}/logs?limit=100`),
		])
		nodeSamples.value = hist.samples ?? []
		nodeLogs.value = logs.logs ?? []
	} catch (e) {
		nodeSamples.value = []
		nodeLogs.value = []
		detailError.value = e instanceof Error ? e.message : 'Node detail failed'
	}
}
function nodePoints(key: string, scale: (v: number, s: any) => number) {
	const rows = nodeSamples.value.filter((x) => x[key] != null)
	if (rows.length < 2) return ''
	return rows.map((x, i) => `${((i / (rows.length - 1)) * 560 + 20).toFixed(1)},${(110 - Math.min(100, Math.max(0, scale(Number(x[key]), x))) * 0.9).toFixed(1)}`).join(' ')
}
async function nodeCommand(node: NodeSummary, action: string, confirm = false) {
	try {
		const data = await kotoApi<any>('/commands', {
			method: 'POST',
			body: { action, target_id: node.id, confirm },
		})
		commandNote.value = data.command
			? `${action} ${data.command.status}: ${data.command.detail}`
			: `${action} done for ${node.name}.`
		await load()
	} catch (e) {
		commandNote.value = e instanceof Error ? e.message : 'Node command failed'
	} finally {
		confirmTarget.value = null
	}
}

async function load() {
	loading.value = true
	error.value = ''
	try {
		const [data, modeData] = await Promise.all([
			kotoApi<{ nodes: NodeSummary[]; regions: RegionSummary[] }>('/nodes'),
			kotoApi<{ mode: 'single' | 'multi' }>('/cluster/mode'),
		])
		nodes.value = data.nodes
		regions.value = data.regions
		mode.value = modeData.mode
	} catch (e) {
		error.value = e instanceof Error ? e.message : 'Failed to load nodes'
	} finally {
		loading.value = false
	}
}
onMounted(load)
useCentralWatch(load)

const visible = computed(() =>
	nodes.value.filter(
		(node) =>
			(!regionFilter.value || node.region === regionFilter.value) &&
			`${node.name} ${node.region} ${node.region_display_name} ${node.url}`
				.toLowerCase()
				.includes(query.value.toLowerCase()),
	),
)
const grouped = computed(() => {
	const groups = new Map<string, NodeSummary[]>()
	for (const node of visible.value) {
		const key = mode.value === 'single' ? 'Local node' : node.region_display_name || node.region || 'No region'
		groups.set(key, [...(groups.get(key) ?? []), node])
	}
	return [...groups.entries()]
})
const totalVms = computed(() => nodes.value.reduce((sum, n) => sum + n.vm_count, 0))
const runningVms = computed(() => nodes.value.reduce((sum, n) => sum + n.running_count, 0))

function statusTheme(status: NodeSummary['status']) {
	return status === 'Connected' ? 'green' : status === 'Pending' || status === 'Stale' ? 'orange' : 'red'
}
function openVms(node: NodeSummary) {
	router.push({ path: '/vms', query: { node: node.id } })
}
function formatMemory(mib: number) {
	return mib >= 1024 ? `${(mib / 1024).toFixed(1)} GiB` : `${mib} MiB`
}
function lastSeen(node: NodeSummary) {
	const seen = node.last_seen_at || node.last_heartbeat_at
	if (!seen) return 'Never seen'
	const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(seen)) / 1000))
	if (seconds < 60) return `Last seen ${seconds}s ago`
	if (seconds < 3600) return `Last seen ${Math.floor(seconds / 60)}m ago`
	return `Last seen ${Math.floor(seconds / 3600)}h ago`
}
function capacityPercent(used: number, total: number) {
	return total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0
}

// Add node by IP. Central probes the node daemon on join.
const addOpen = ref(false)
const adding = ref(false)
const addError = ref('')
const generatedToken = ref('')
const form = ref({ name: '', ip: '', port: '8080', region: '', token: '', labels: '' })
const regionOptions = computed(() => [
	...new Set([...regions.value.map((r) => r.region), 'mumbai', 'frankfurt', 'singapore', 'virginia']),
].map((region) => ({ label: region, value: region })))
async function addNode() {
	adding.value = true
	addError.value = ''
	generatedToken.value = ''
	try {
		const data = await kotoApi<{ reachable: boolean; token?: string }>('/nodes', {
			method: 'POST',
			body: { ...form.value, port: Number(form.value.port) || 8080 },
		})
		if (data.token) generatedToken.value = data.token
		await load()
		if (!data.token) addOpen.value = false
	} catch (e) {
		addError.value = e instanceof Error ? e.message : 'Failed to add node'
	} finally {
		adding.value = false
	}
}
// Agent join: admin creates a one-time join token. The join command
// shows one time with a copy button. The agent trades the token for a
// long-life node token and dials out, so NAT nodes need no inbound port.
const joinOpen = ref(false)
const joinBusy = ref(false)
const joinError = ref('')
const joinCommand = ref('')
const joinExpires = ref('')
const joinCopied = ref(false)
async function createJoinToken() {
	joinBusy.value = true
	joinError.value = ''
	joinCopied.value = false
	try {
		const data = await kotoApi<{ join_command: string; expires_at: string }>(
			'/agent/join-tokens',
			{ method: 'POST', body: {} },
		)
		joinCommand.value = data.join_command
		joinExpires.value = data.expires_at
	} catch (e) {
		joinError.value = e instanceof Error ? e.message : 'Failed to create join token'
	} finally {
		joinBusy.value = false
	}
}
async function copyJoinCommand() {
	try {
		await navigator.clipboard.writeText(joinCommand.value)
		joinCopied.value = true
	} catch {
		joinError.value = 'Clipboard unavailable. Copy the command by hand.'
	}
}
</script>

<template>
	<ScrollArea class="h-full">
		<div class="mx-auto w-full max-w-6xl p-4 md:p-6">
			<div class="mb-4 flex flex-wrap items-end justify-between gap-3">
				<div>
					<h1 class="text-xl font-semibold text-ink-gray-9">Nodes</h1>
					<p class="mt-1 text-p-sm text-ink-gray-6">
						{{ nodes.length }} machines in {{ regions.length }} regions ·
						{{ totalVms }} VMs · {{ runningVms }} running
					</p>
				</div>
				<div class="flex gap-2">
					<Button label="Refresh" icon-left="lucide-refresh-cw" :loading="loading" @click="load" />
					<Button v-if="mode === 'multi'" label="Add node by IP" icon-left="lucide-plus" @click="addOpen = true" />
					<Button v-if="mode === 'multi'" label="Agent join token" icon-left="lucide-key-round" @click="joinOpen = true; joinCommand = ''" />
					<Button variant="solid" label="View all VMs" icon-left="lucide-list" @click="router.push('/vms')" />
				</div>
			</div>

			<Alert v-if="error" theme="red" title="Could not load nodes" :description="error" class="mb-4" />

			<!-- Region map summary: one card per region, click to filter nodes. -->
			<div v-if="mode === 'multi' && regions.length" class="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
				<button
					v-for="region in regions"
					:key="region.region"
					class="rounded-6 border p-4 text-left transition-colors"
					:class="
						regionFilter === region.region
							? 'border-outline-gray-3 bg-surface-gray-2'
							: 'border-outline-gray-1 bg-surface-base hover:bg-surface-gray-1'
					"
					@click="regionFilter = regionFilter === region.region ? '' : region.region"
				>
					<div class="flex items-center gap-2">
						<span class="lucide-map-pin size-4 text-ink-gray-5" />
						<span class="text-base-medium text-ink-gray-8">{{ region.display_name }}</span>
						<Badge v-if="region.country_code" theme="gray" variant="subtle" size="sm" :label="region.country_code" />
					</div>
					<p class="mt-2 text-p-sm text-ink-gray-6">
						{{ region.node_count }} nodes · {{ region.vm_count }} VMs ·
						{{ region.running_count }} running
					</p>
					<p v-if="region.latitude != null" class="mt-1 text-p-xs text-ink-gray-5">
						{{ region.latitude.toFixed(2) }}, {{ region.longitude?.toFixed(2) }}
					</p>
				</button>
			</div>

			<TextInput v-model="query" placeholder="Search nodes by name, region, or URL" class="mb-4 max-w-md" />

			<div v-if="loading" class="space-y-2">
				<Skeleton v-for="i in 4" :key="i" class="h-16 rounded-6" />
			</div>
			<EmptyState
				v-else-if="!visible.length"
				icon="lucide-server"
				title="No nodes yet"
				description="Add a node by IP address, or create an agent join token for a node behind NAT."
			/>
			<div v-else class="space-y-6">
				<section v-for="[regionName, group] in grouped" :key="regionName">
					<h2 class="mb-2 text-base-medium text-ink-gray-8">
						{{ regionName }}
						<span class="text-p-sm font-normal text-ink-gray-5">· {{ group.length }} nodes</span>
					</h2>
					<div class="overflow-hidden rounded-6 border border-outline-gray-1">
						<button
							v-for="node in group"
							:key="node.id"
							class="flex w-full items-center gap-3 border-b border-outline-gray-1 bg-surface-base px-4 py-3 text-left last:border-b-0 hover:bg-surface-gray-1"
							@click="openVms(node)"
						>
							<span class="grid size-9 shrink-0 place-items-center rounded-6 bg-surface-gray-2 text-ink-gray-6">
								<span class="lucide-server size-4" />
							</span>
							<span class="min-w-0 flex-1">
								<span class="flex items-center gap-2">
									<span class="truncate text-base-medium text-ink-gray-8">{{ node.name }}</span>
									<Badge :theme="statusTheme(node.status)" variant="subtle" size="sm" :label="node.status" />
									<Badge :theme="node.transport === 'agent' ? 'blue' : 'gray'" variant="subtle" size="sm" :label="node.transport === 'agent' ? 'Agent' : 'Direct'" />
									<Badge v-if="node.kvm_available" theme="gray" variant="subtle" size="sm" label="KVM" />
										<Badge v-if="node.cordoned" theme="orange" variant="subtle" size="sm" :label="node.draining ? 'Draining' : 'Cordoned'" />
								</span>
								<span class="mt-0.5 block truncate text-p-sm text-ink-gray-6">
									{{ node.ip ? `${node.ip}:${node.port ?? ''}` : node.url || 'No linked host' }} ·
									{{ lastSeen(node) }} · {{ node.arch || 'arch unknown' }} ·
									Firecracker {{ node.firecracker_version || '—' }}
								</span>
							</span>
							<span class="hidden text-right text-p-sm text-ink-gray-6 md:block">
								<span class="block text-base-medium text-ink-gray-8">
									{{ node.vm_count }} VMs · {{ node.running_count }} running
								</span>
								<span>{{ node.vcpus }} vCPU · {{ formatMemory(node.memory_megabytes) }} · {{ node.disk_gigabytes }} GiB</span>
							</span>
							<span v-if="node.capacity?.cpu_cores" class="hidden w-40 shrink-0 space-y-1.5 lg:block">
								<span v-for="bar in [
									{ label: 'CPU', used: node.vcpus, total: node.capacity.cpu_cores },
									{ label: 'RAM', used: Math.max(node.memory_megabytes, node.capacity.memory_used_mib), total: node.capacity.memory_total_mib },
									{ label: 'Disk', used: Math.max(node.disk_gigabytes, node.capacity.disk_used_gib), total: node.capacity.disk_total_gib },
								]" :key="bar.label" class="block">
									<span class="flex justify-between text-p-xs text-ink-gray-5">
										<span>{{ bar.label }}</span><span>{{ capacityPercent(bar.used, bar.total) }}%</span>
									</span>
									<span class="block h-1.5 overflow-hidden rounded-full bg-surface-gray-3">
										<span class="block h-full rounded-full bg-ink-gray-7" :style="{ width: capacityPercent(bar.used, bar.total) + '%' }" />
									</span>
								</span>
								<span v-if="Object.keys(node.labels ?? {}).length" class="flex flex-wrap gap-1 pt-1">
									<Badge v-for="(value, key) in node.labels" :key="key" theme="gray" variant="subtle" size="sm" :label="`${key}=${value}`" />
								</span>
							</span>
							<span class="flex shrink-0 gap-1" @click.stop>
								<Button size="sm" label="Metrics / Logs" @click="openNodeDetail(node)" />
								<Button size="sm" :label="node.cordoned ? 'Uncordon' : 'Cordon'" @click="nodeCommand(node, node.cordoned ? 'node.uncordon' : 'node.cordon')" />
								<Button size="sm" label="Drain" @click="confirmTarget = { node, action: 'node.drain' }" />
								<Button v-if="mode === 'multi'" size="sm" label="Remove" @click="confirmTarget = { node, action: 'node.remove' }" />
							</span>
							<span class="lucide-chevron-right size-4 shrink-0 text-ink-gray-4" />
						</button>
					</div>
				</section>
			</div>
		</div>

		<div v-if="detailNode" class="mt-4 space-y-3 rounded-6 border border-outline-gray-1 p-4">
			<div class="flex flex-wrap items-center justify-between gap-2">
				<p class="text-base-medium text-ink-gray-8">{{ detailNode.name }} metrics and logs</p>
				<Button size="sm" variant="ghost" label="Close" @click="detailNode = null" />
			</div>
			<Alert v-if="detailError" theme="red" title="Node detail" :description="detailError" />
			<svg v-if="nodePoints('cpu_percent', (v) => v) || nodePoints('memory_used_mib', (v, s) => s.memory_total_mib ? (v / s.memory_total_mib) * 100 : 0)" viewBox="0 0 600 130" class="w-full" role="img" aria-label="Node metrics history chart">
				<line x1="20" y1="110" x2="580" y2="110" stroke="currentColor" opacity="0.2" />
				<polyline v-if="nodePoints('cpu_percent', (v) => v)" :points="nodePoints('cpu_percent', (v) => v)" fill="none" stroke="#2563eb" stroke-width="2" />
				<polyline v-if="nodePoints('memory_used_mib', (v, s) => s.memory_total_mib ? (v / s.memory_total_mib) * 100 : 0)" :points="nodePoints('memory_used_mib', (v, s) => s.memory_total_mib ? (v / s.memory_total_mib) * 100 : 0)" fill="none" stroke="#16a34a" stroke-width="2" />
			</svg>
			<p v-else class="text-p-sm text-ink-gray-6">No metric samples yet. Node heartbeat node_metrics data fills this chart. {{ nodeSamples.length }} samples stored.</p>
			<div class="max-h-56 overflow-y-auto rounded-5 bg-surface-gray-1 p-3 font-mono text-xs">
				<p v-for="(l, i) in nodeLogs" :key="i" class="py-0.5">{{ l.ts }} [{{ l.source }}] {{ l.level }}: {{ l.message }}</p>
				<p v-if="!nodeLogs.length" class="text-ink-gray-5">No node logs yet. The agent pushes lines to the node logs route.</p>
			</div>
		</div>
		<Alert v-if="commandNote" theme="gray" title="Node command" :description="commandNote" class="mt-4" />
		<Dialog :model-value="!!confirmTarget" :options="{ title: 'Confirm node action', size: 'sm' }" @update:model-value="(v: boolean) => !v && (confirmTarget = null)">
			<template #body-content>
				<p class="text-p-sm text-ink-gray-7">
					Run {{ confirmTarget?.action }} on {{ confirmTarget?.node.name }}? This action needs confirm.
				</p>
			</template>
			<template #actions>
				<div class="flex justify-end gap-2">
					<Button label="Cancel" @click="confirmTarget = null" />
					<Button variant="solid" theme="red" label="Confirm" @click="confirmTarget && nodeCommand(confirmTarget.node, confirmTarget.action, true)" />
				</div>
			</template>
		</Dialog>
		<Dialog v-model="addOpen" :options="{ title: 'Add node by IP', size: 'md' }">
			<template #body-content>
				<div class="space-y-4">
					<p class="text-p-sm text-ink-gray-6">
						Central probes the koto daemon at this address. The node then sends
						heartbeat and VM data to Central.
					</p>
					<Alert v-if="addError" theme="red" title="Could not add node" :description="addError" />
					<Alert
						v-if="generatedToken"
						theme="green"
						title="Node added. Save this node token now."
						:description="generatedToken"
					/>
					<div>
						<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Name</label>
						<TextInput v-model="form.name" placeholder="blr-node-01" />
					</div>
					<div class="grid gap-3 sm:grid-cols-3">
						<div class="sm:col-span-2">
							<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">IP address or hostname</label>
							<TextInput v-model="form.ip" placeholder="10.0.3.14" />
						</div>
						<div>
							<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Port</label>
							<TextInput v-model="form.port" placeholder="8080" />
						</div>
					</div>
					<div class="grid gap-3 sm:grid-cols-2">
						<div>
							<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Region</label>
							<Select v-model="form.region" :options="regionOptions" />
						</div>
						<div>
							<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Labels</label>
							<TextInput v-model="form.labels" placeholder="pool=general, ssd=true" />
						</div>
					</div>
					<div>
						<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Node token (optional)</label>
						<TextInput v-model="form.token" type="password" placeholder="Leave blank to generate one" />
					</div>
				</div>
			</template>
			<template #actions>
				<div class="flex justify-end gap-2">
					<Button label="Cancel" @click="addOpen = false" />
					<Button variant="solid" label="Add node" :loading="adding" @click="addNode" />
				</div>
			</template>
		</Dialog>
		<Dialog v-model="joinOpen" :options="{ title: 'Agent join token', size: 'md' }">
			<template #body-content>
				<div class="space-y-4">
					<p class="text-p-sm text-ink-gray-6">
						Create a one-time join token, then run the join command on the
						node. The token works one time and expires in 15 minutes. The
						agent dials out to Central, so the node needs no inbound port.
					</p>
					<Alert v-if="joinError" theme="red" title="Join token failed" :description="joinError" />
					<div v-if="joinCommand" class="space-y-2">
						<p class="text-p-sm-medium text-ink-gray-7">
							Join command. It shows one time. Expires {{ joinExpires }}.
						</p>
						<pre class="overflow-x-auto rounded-6 bg-surface-gray-2 px-3 py-2 font-mono text-xs text-ink-gray-9">{{ joinCommand }}</pre>
						<Button
							size="sm"
							:label="joinCopied ? 'Copied' : 'Copy join command'"
							icon-left="lucide-copy"
							@click="copyJoinCommand"
						/>
					</div>
				</div>
			</template>
			<template #actions>
				<div class="flex justify-end gap-2">
					<Button label="Close" @click="joinOpen = false" />
					<Button
						variant="solid"
						:label="joinCommand ? 'Create another token' : 'Create join token'"
						:loading="joinBusy"
						@click="createJoinToken"
					/>
				</div>
			</template>
		</Dialog>
	</ScrollArea>
</template>
