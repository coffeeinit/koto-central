<script setup lang="ts">
import { Alert, Badge, Button, Dialog, ScrollArea, Skeleton, TabList, Tabs, TabTrigger } from 'frappe-ui'
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { kotoApi, type NodeSummary } from '@/api/kotoV1'
import { useBreadcrumbs } from '@/composables/useBreadcrumbs'
import { useCentralWatch } from '@/composables/useCentralWatch'
import EmptyState from '@/components/common/EmptyState.vue'
import VmsPage from '@/pages/servers/VmsPage.vue'

// Node detail: one machine, its capacity, VMs, metrics, logs, events.
// Data sources: GET /nodes (summary+capacity), /nodes/:id/metrics/history,
// /nodes/:id/logs, /events?subject=<node id>. Actions post /commands.
const route = useRoute()
const router = useRouter()
const { setBreadcrumbs } = useBreadcrumbs()
const nodeId = computed(() => String(route.params.id || ''))
const node = ref<NodeSummary | null>(null)
const loading = ref(true)
const error = ref('')
const samples = ref<any[]>([])
const logs = ref<any[]>([])
const events = ref<any[]>([])
const commandNote = ref('')
const confirmAction = ref('')

const TABS = [
	{ value: 'overview', label: 'Overview' },
	{ value: 'vms', label: 'VMs' },
	{ value: 'metrics', label: 'Metrics' },
	{ value: 'logs', label: 'Logs' },
	{ value: 'events', label: 'Events' },
	{ value: 'settings', label: 'Settings' },
]
const activeTab = computed({
	get: () => String(route.params.tab || 'overview'),
	set: (tab: string) =>
		router.replace({ params: { ...route.params, tab: tab === 'overview' ? '' : tab } }),
})

async function load() {
	loading.value = true
	error.value = ''
	try {
		const data = await kotoApi<{ nodes: NodeSummary[] }>('/nodes')
		node.value = data.nodes.find((n) => n.id === nodeId.value) ?? null
		if (node.value) {
			setBreadcrumbs([
				{ label: 'Nodes', route: { path: '/nodes' } },
				{ label: node.value.name },
			])
		}
		const [hist, logData, eventData] = await Promise.all([
			kotoApi<any>(`/nodes/${encodeURIComponent(nodeId.value)}/metrics/history?limit=720`).catch(() => ({ samples: [] })),
			kotoApi<any>(`/nodes/${encodeURIComponent(nodeId.value)}/logs?limit=200`).catch(() => ({ logs: [] })),
			kotoApi<any>(`/events?subject=${encodeURIComponent(nodeId.value)}&limit=100`).catch(() => ({ events: [] })),
		])
		samples.value = hist.samples ?? []
		logs.value = logData.logs ?? []
		events.value = eventData.events ?? []
	} catch (e) {
		error.value = e instanceof Error ? e.message : 'Failed to load node'
	} finally {
		loading.value = false
	}
}
onMounted(load)
useCentralWatch(load)
watch(nodeId, load)

async function nodeCommand(action: string, confirm = false) {
	try {
		const data = await kotoApi<any>('/commands', {
			method: 'POST',
			body: { action, target_id: nodeId.value, confirm },
		})
		commandNote.value = data.command
			? `${action} ${data.command.status}: ${data.command.detail}`
			: `${action} done.`
		if (action === 'node.remove') router.push('/nodes')
		else await load()
	} catch (e) {
		commandNote.value = e instanceof Error ? e.message : 'Node command failed'
	} finally {
		confirmAction.value = ''
	}
}

function statusTheme(status: string) {
	return status === 'Connected' ? 'green' : status === 'Pending' || status === 'Stale' ? 'orange' : 'red'
}
function formatMemory(mib: number) {
	return mib >= 1024 ? `${(mib / 1024).toFixed(1)} GiB` : `${mib} MiB`
}
function percent(used: number, total: number) {
	return total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0
}
const bars = computed(() => {
	const n = node.value
	if (!n?.capacity) return []
	return [
		{ label: 'CPU allocated to VMs', used: `${n.vcpus} vCPU`, total: `${n.capacity.cpu_cores} cores`, pct: percent(n.vcpus, n.capacity.cpu_cores) },
		{ label: 'RAM used on node', used: formatMemory(n.capacity.memory_used_mib), total: formatMemory(n.capacity.memory_total_mib), pct: percent(n.capacity.memory_used_mib, n.capacity.memory_total_mib) },
		{ label: 'RAM allocated to VMs', used: formatMemory(n.memory_megabytes), total: formatMemory(n.capacity.memory_total_mib), pct: percent(n.memory_megabytes, n.capacity.memory_total_mib) },
		{ label: 'Disk used on node', used: `${n.capacity.disk_used_gib} GiB`, total: `${n.capacity.disk_total_gib} GiB`, pct: percent(n.capacity.disk_used_gib, n.capacity.disk_total_gib) },
	]
})
function points(key: string, scale: (v: number, s: any) => number) {
	const rows = samples.value.filter((x) => x[key] != null)
	if (rows.length < 2) return ''
	return rows
		.map((x, i) => `${((i / (rows.length - 1)) * 560 + 20).toFixed(1)},${(110 - Math.min(100, Math.max(0, scale(Number(x[key]), x))) * 0.9).toFixed(1)}`)
		.join(' ')
}
</script>

<template>
	<ScrollArea class="h-full">
		<div class="mx-auto w-full max-w-6xl p-4 md:p-6">
			<div v-if="loading" class="space-y-3">
				<Skeleton class="h-10 w-72 rounded-6" />
				<Skeleton class="h-40 rounded-6" />
			</div>
			<Alert v-else-if="error" theme="red" title="Could not load node" :description="error" />
			<EmptyState
				v-else-if="!node"
				icon="lucide-server-off"
				title="Node not found"
				description="It may have been removed from Central."
			>
				<template #action>
					<Button label="Back to nodes" route="/nodes" />
				</template>
			</EmptyState>
			<template v-else>
				<div class="flex flex-wrap items-center gap-2">
					<h1 class="text-xl font-semibold text-ink-gray-9">{{ node.name }}</h1>
					<Badge :theme="statusTheme(node.status)" variant="subtle" size="sm" :label="node.status" />
					<Badge :theme="node.transport === 'agent' ? 'blue' : 'gray'" variant="subtle" size="sm" :label="node.transport === 'agent' ? 'Agent' : 'Direct'" />
					<Badge v-if="node.kvm_available" theme="gray" variant="subtle" size="sm" label="KVM" />
					<Badge v-if="node.cordoned" theme="orange" variant="subtle" size="sm" :label="node.draining ? 'Draining' : 'Cordoned'" />
				</div>
				<p class="mt-1 text-p-sm text-ink-gray-6">
					{{ node.region_display_name || node.region }} · {{ node.arch || 'arch unknown' }} ·
					Firecracker {{ node.firecracker_version || '—' }} · Kernel {{ node.kernel_version || '—' }} ·
					Last seen {{ node.last_seen_at || node.last_heartbeat_at || 'never' }}
				</p>

				<Tabs v-model="activeTab" class="mt-4">
					<TabList variant="browser-tab" size="md">
						<TabTrigger v-for="tab in TABS" :key="tab.value" :value="tab.value" :label="tab.label" />
					</TabList>
				</Tabs>

				<div v-if="activeTab === 'overview'" class="mt-6 space-y-6">
					<div class="grid gap-3 sm:grid-cols-3">
						<div class="rounded-6 border border-outline-gray-1 p-4">
							<p class="text-p-sm text-ink-gray-6">VMs</p>
							<p class="mt-1 text-lg font-semibold text-ink-gray-9">{{ node.vm_count }}</p>
							<p class="text-p-sm text-ink-gray-6">{{ node.running_count }} running · {{ node.stopped_count }} stopped</p>
						</div>
						<div class="rounded-6 border border-outline-gray-1 p-4">
							<p class="text-p-sm text-ink-gray-6">Capacity</p>
							<p class="mt-1 text-lg font-semibold text-ink-gray-9">
								{{ node.capacity?.cpu_cores ?? '—' }} cores · {{ node.capacity ? formatMemory(node.capacity.memory_total_mib) : '—' }}
							</p>
							<p class="text-p-sm text-ink-gray-6">
								Disk {{ node.capacity?.disk_total_gib ?? '—' }} GiB total
							</p>
						</div>
						<div class="rounded-6 border border-outline-gray-1 p-4">
							<p class="text-p-sm text-ink-gray-6">Labels</p>
							<div class="mt-2 flex flex-wrap gap-1">
								<Badge v-for="(value, key) in node.labels" :key="key" theme="gray" variant="subtle" size="sm" :label="`${key}=${value}`" />
								<span v-if="!Object.keys(node.labels ?? {}).length" class="text-p-sm text-ink-gray-5">No labels</span>
							</div>
						</div>
					</div>
					<div class="space-y-3 rounded-6 border border-outline-gray-1 p-4">
						<div v-for="bar in bars" :key="bar.label">
							<div class="flex justify-between text-p-sm text-ink-gray-6">
								<span>{{ bar.label }}</span>
								<span>{{ bar.used }} / {{ bar.total }} · {{ bar.pct }}%</span>
							</div>
							<div class="mt-1 h-2 overflow-hidden rounded-full bg-surface-gray-3">
								<div class="h-full rounded-full bg-ink-gray-7" :style="{ width: bar.pct + '%' }" />
							</div>
						</div>
						<p class="text-p-xs text-ink-gray-5">
							Allocated values sum VM sizes on this node. Used values come from node heartbeat.
						</p>
					</div>
				</div>

				<VmsPage v-else-if="activeTab === 'vms'" :node-id="node.id" embedded class="mt-2" />

				<div v-else-if="activeTab === 'metrics'" class="mt-6">
					<svg
						v-if="points('cpu_percent', (v) => v) || points('memory_used_mib', (v, s) => (s.memory_total_mib ? (v / s.memory_total_mib) * 100 : 0))"
						viewBox="0 0 600 130"
						class="w-full"
						role="img"
						aria-label="Node metrics history chart"
					>
						<line x1="20" y1="110" x2="580" y2="110" stroke="currentColor" opacity="0.2" />
						<polyline v-if="points('cpu_percent', (v) => v)" :points="points('cpu_percent', (v) => v)" fill="none" stroke="#2563eb" stroke-width="2" />
						<polyline
							v-if="points('memory_used_mib', (v, s) => (s.memory_total_mib ? (v / s.memory_total_mib) * 100 : 0))"
							:points="points('memory_used_mib', (v, s) => (s.memory_total_mib ? (v / s.memory_total_mib) * 100 : 0))"
							fill="none"
							stroke="#16a34a"
							stroke-width="2"
						/>
					</svg>
					<p v-else class="text-p-sm text-ink-gray-6">
						No metric samples yet. Node heartbeat fills this chart. {{ samples.length }} samples stored.
					</p>
					<p class="mt-2 text-p-xs text-ink-gray-5">Blue: CPU percent. Green: RAM used percent.</p>
				</div>

				<div v-else-if="activeTab === 'logs'" class="mt-6 max-h-[32rem] overflow-y-auto rounded-6 bg-surface-gray-1 p-3 font-mono text-xs">
					<p v-for="(l, i) in logs" :key="i" class="py-0.5">{{ l.ts }} [{{ l.source }}] {{ l.level }}: {{ l.message }}</p>
					<p v-if="!logs.length" class="text-ink-gray-5">No node logs yet. The agent pushes lines to the node logs route.</p>
				</div>

				<div v-else-if="activeTab === 'events'" class="mt-6 overflow-hidden rounded-6 border border-outline-gray-1">
					<div v-for="e in events" :key="e.id" class="border-b border-outline-gray-1 px-4 py-3 last:border-b-0">
						<p class="text-p-sm text-ink-gray-8">{{ e.message || e.kind }}</p>
						<p class="text-p-xs text-ink-gray-5">{{ e.kind }} · {{ e.created_at || e.ts || '' }}</p>
					</div>
					<p v-if="!events.length" class="px-4 py-6 text-p-sm text-ink-gray-6">No events for this node yet.</p>
				</div>

				<div v-else-if="activeTab === 'settings'" class="mt-6 space-y-4">
					<div class="flex flex-wrap gap-2">
						<Button :label="node.cordoned ? 'Uncordon node' : 'Cordon node'" @click="nodeCommand(node.cordoned ? 'node.uncordon' : 'node.cordon')" />
						<Button label="Drain node" @click="confirmAction = 'node.drain'" />
						<Button theme="red" label="Remove node" @click="confirmAction = 'node.remove'" />
					</div>
					<p class="text-p-sm text-ink-gray-6">
						Cordon blocks new VM placement. Drain moves work off the node. Remove deletes the node record from Central.
					</p>
				</div>

				<Alert v-if="commandNote" theme="gray" title="Node command" :description="commandNote" class="mt-4" />
				<Dialog :model-value="!!confirmAction" :options="{ title: 'Confirm node action', size: 'sm' }" @update:model-value="(v: boolean) => !v && (confirmAction = '')">
					<template #body-content>
						<p class="text-p-sm text-ink-gray-7">Run {{ confirmAction }} on {{ node.name }}? This action needs confirm.</p>
					</template>
					<template #actions>
						<div class="flex justify-end gap-2">
							<Button label="Cancel" @click="confirmAction = ''" />
							<Button variant="solid" theme="red" label="Confirm" @click="nodeCommand(confirmAction, true)" />
						</div>
					</template>
				</Dialog>
			</template>
		</div>
	</ScrollArea>
</template>
