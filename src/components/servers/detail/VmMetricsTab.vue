<script setup lang="ts">
import { Alert, Badge, Button, Skeleton } from 'frappe-ui'
import { computed, onMounted, ref } from 'vue'
import { kotoApi } from '@/api/kotoV1'
import { useCentralWatch } from '@/composables/useCentralWatch'

const props = defineProps<{ resourceId: string }>()
const data = ref<any>(null)
const stats = ref<any>(null)
const samples = ref<any[]>([])
const error = ref('')
const loading = ref(true)

async function load() {
	loading.value = true
	try {
		const id = encodeURIComponent(props.resourceId)
		const [vm, st, hist] = await Promise.all([
			kotoApi(`/vms/${id}`),
			kotoApi<any>(`/vms/${id}/stats`).catch(() => null),
			kotoApi<any>(`/vms/${id}/metrics/history?limit=720`).catch(() => ({ samples: [] })),
		])
		data.value = vm
		stats.value = st?.stats ?? null
		samples.value = hist?.samples ?? []
		error.value = ''
	} catch (e) {
		error.value = e instanceof Error ? e.message : 'Metrics failed'
	} finally {
		loading.value = false
	}
}
onMounted(load)
useCentralWatch(load)
function pct(used: number, total: number) {
	return total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0
}
function points(key: string, scale: (v: number, s: any) => number) {
	const rows = samples.value.filter((s) => s[key] != null)
	if (rows.length < 2) return ''
	return rows
		.map((s, i) => {
			const x = (i / (rows.length - 1)) * 560 + 20
			const y = 110 - Math.min(100, Math.max(0, scale(Number(s[key]), s))) * 0.9
			return `${x.toFixed(1)},${y.toFixed(1)}`
		})
		.join(' ')
}
const cpuPoints = computed(() => points('cpu_percent', (v) => v))
const memPoints = computed(() =>
	points('memory_used_mib', (v, s) => (s.memory_total_mib ? (v / s.memory_total_mib) * 100 : 0)),
)
</script>

<template>
	<div>
		<div class="mb-3 flex items-center justify-between">
			<h2 class="text-base-medium text-ink-gray-8">Metrics</h2>
			<Button size="sm" label="Refresh" :loading="loading" @click="load" />
		</div>
		<Alert v-if="error" theme="red" title="Could not load metrics" :description="error" />
		<Skeleton v-else-if="loading && !data" class="h-32 rounded-6" />
		<div v-else-if="data" class="space-y-4">
			<div class="grid gap-3 sm:grid-cols-4">
				<div class="rounded-6 border border-outline-gray-1 p-4">
					<p class="text-p-sm text-ink-gray-6">Status</p>
					<Badge class="mt-1" variant="subtle" :theme="data.vm.status === 'Running' ? 'green' : 'gray'" :label="data.vm.status" />
					<p class="mt-1 text-p-xs text-ink-gray-5">Health {{ data.vm.health || 'Unknown' }}</p>
				</div>
				<div class="rounded-6 border border-outline-gray-1 p-4">
					<p class="text-p-sm text-ink-gray-6">CPU (stats)</p>
					<p class="mt-1 text-xl font-semibold text-ink-gray-9">
						{{ stats?.cpu_percent != null ? stats.cpu_percent + '%' : data.vm.vcpus + ' vCPU' }}
					</p>
					<p class="mt-1 text-p-xs text-ink-gray-5">Source {{ stats?.source || 'allocation' }}</p>
				</div>
				<div class="rounded-6 border border-outline-gray-1 p-4">
					<p class="text-p-sm text-ink-gray-6">Memory</p>
					<p class="mt-1 text-xl font-semibold text-ink-gray-9">
						{{ stats?.memory_used_mib != null ? stats.memory_used_mib + ' / ' : '' }}{{ data.vm.memory_megabytes }} MiB
					</p>
				</div>
				<div class="rounded-6 border border-outline-gray-1 p-4">
					<p class="text-p-sm text-ink-gray-6">Disk</p>
					<p class="mt-1 text-xl font-semibold text-ink-gray-9">{{ data.vm.disk_gigabytes }} GiB</p>
					<p class="mt-1 text-p-xs text-ink-gray-5">{{ samples.length }} samples stored</p>
				</div>
			</div>

			<div class="rounded-6 border border-outline-gray-1 p-4">
				<p class="text-base-medium text-ink-gray-8">History (CPU % and memory %)</p>
				<svg v-if="cpuPoints || memPoints" viewBox="0 0 600 130" class="mt-2 w-full" role="img" aria-label="VM metrics history chart">
					<line x1="20" y1="110" x2="580" y2="110" stroke="currentColor" opacity="0.2" />
					<line x1="20" y1="20" x2="580" y2="20" stroke="currentColor" opacity="0.1" />
					<polyline v-if="cpuPoints" :points="cpuPoints" fill="none" stroke="#2563eb" stroke-width="2" />
					<polyline v-if="memPoints" :points="memPoints" fill="none" stroke="#16a34a" stroke-width="2" />
				</svg>
				<p v-else class="mt-2 text-p-sm text-ink-gray-6">
					No metric samples yet. Node heartbeat vm_metrics data fills this chart.
				</p>
				<p class="mt-1 text-p-xs text-ink-gray-5">
					<span class="text-ink-blue-6">CPU %</span> · <span class="text-ink-green-6">Memory %</span>
					<span v-if="stats?.sampled_at"> · last sample {{ stats.sampled_at }}</span>
				</p>
			</div>

			<div v-if="data.node" class="rounded-6 border border-outline-gray-1 p-4">
				<p class="text-base-medium text-ink-gray-8">
					Node {{ data.node.name }} · {{ data.node.transport }} · {{ data.node.status }}
				</p>
				<div class="mt-3 space-y-2">
					<div
						v-for="bar in [
							{ label: 'CPU allocated', used: data.node.vcpus, total: data.node.capacity.cpu_cores },
							{ label: 'RAM allocated', used: data.node.memory_megabytes, total: data.node.capacity.memory_total_mib },
							{ label: 'Disk allocated', used: data.node.disk_gigabytes, total: data.node.capacity.disk_total_gib },
						]"
						:key="bar.label"
					>
						<div class="flex justify-between text-p-xs text-ink-gray-6">
							<span>{{ bar.label }}</span><span>{{ bar.used }} / {{ bar.total || '?' }} · {{ pct(bar.used, bar.total) }}%</span>
						</div>
						<div class="h-1.5 overflow-hidden rounded-full bg-surface-gray-3">
							<div class="h-full rounded-full bg-ink-gray-7" :style="{ width: pct(bar.used, bar.total) + '%' }" />
						</div>
					</div>
				</div>
				<p class="mt-2 text-p-xs text-ink-gray-5">
					Last seen {{ data.node.last_seen_at || 'never' }} · revision {{ data.revision }}
				</p>
			</div>
			<p v-else class="text-p-sm text-ink-gray-6">No node metrics yet. The VM has no linked node.</p>
		</div>
	</div>
</template>
