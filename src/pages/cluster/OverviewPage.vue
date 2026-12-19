<script setup lang="ts">
import { Alert, Badge, Button, ScrollArea, Skeleton } from 'frappe-ui'
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { kotoApi } from '@/api/kotoV1'
import { useCentralWatch } from '@/composables/useCentralWatch'

const router = useRouter()
const data = ref<any>(null)
const loading = ref(true)
const error = ref('')
async function load() {
	loading.value = true
	try {
		data.value = await kotoApi('/overview')
	} catch (e) {
		error.value = e instanceof Error ? e.message : 'Failed to load overview'
	} finally {
		loading.value = false
	}
}
onMounted(load)
useCentralWatch(load)
function pct(used: number, total: number) {
	return total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0
}
</script>

<template>
	<ScrollArea class="h-full">
		<div class="mx-auto w-full max-w-6xl p-4 md:p-6">
			<div class="mb-4 flex items-end justify-between gap-3">
				<div>
					<h1 class="text-xl font-semibold text-ink-gray-9">Overview</h1>
					<p class="mt-1 text-p-sm text-ink-gray-6">
						{{ data?.mode === 'single' ? 'Single-node mode' : 'Multi-node mode' }} · Central control plane · store {{ data?.store || 'sqlite' }} · revision {{ data?.revision ?? 0 }}
					</p>
				</div>
				<Button label="Refresh" icon-left="lucide-refresh-cw" :loading="loading" @click="load" />
			</div>
			<Alert v-if="error" theme="red" title="Could not load overview" :description="error" />
			<div v-else-if="loading" class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
				<Skeleton v-for="i in 4" :key="i" class="h-24 rounded-6" />
			</div>
			<template v-else-if="data">
				<div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
					<button class="rounded-6 border border-outline-gray-1 p-4 text-left hover:bg-surface-gray-1" @click="router.push('/servers')">
						<p class="text-p-sm text-ink-gray-6">Nodes</p>
						<p class="mt-1 text-2xl font-semibold text-ink-gray-9">{{ data.nodes }}</p>
						<p class="text-p-sm text-ink-gray-6">{{ data.connected_nodes }} connected</p>
					</button>
					<button class="rounded-6 border border-outline-gray-1 p-4 text-left hover:bg-surface-gray-1" @click="router.push('/vms')">
						<p class="text-p-sm text-ink-gray-6">Virtual Machines</p>
						<p class="mt-1 text-2xl font-semibold text-ink-gray-9">{{ data.vms }}</p>
						<p class="text-p-sm text-ink-gray-6">{{ data.running_vms }} running</p>
					</button>
					<button class="rounded-6 border border-outline-gray-1 p-4 text-left hover:bg-surface-gray-1" @click="router.push('/projects')">
						<p class="text-p-sm text-ink-gray-6">Projects</p>
						<p class="mt-1 text-2xl font-semibold text-ink-gray-9">{{ data.projects }}</p>
						<p class="text-p-sm text-ink-gray-6">Namespaces with quotas</p>
					</button>
					<div class="rounded-6 border border-outline-gray-1 p-4">
						<p class="text-p-sm text-ink-gray-6">Capacity</p>
						<div class="mt-2 space-y-2 text-p-xs text-ink-gray-6">
							<div v-for="bar in [
								{ label: 'CPU', used: data.capacity.allocated_vcpus, total: data.capacity.cpu_cores },
								{ label: 'RAM', used: data.capacity.allocated_memory_megabytes, total: data.capacity.memory_total_mib },
								{ label: 'Disk', used: data.capacity.allocated_disk_gigabytes, total: data.capacity.disk_total_gib },
							]" :key="bar.label">
								<div class="flex justify-between"><span>{{ bar.label }}</span><span>{{ pct(bar.used, bar.total) }}%</span></div>
								<div class="h-1.5 overflow-hidden rounded-full bg-surface-gray-3">
									<div class="h-full rounded-full bg-ink-gray-7" :style="{ width: pct(bar.used, bar.total) + '%' }" />
								</div>
							</div>
						</div>
					</div>
				</div>
				<h2 class="mb-2 mt-6 text-base-medium text-ink-gray-8">Recent events</h2>
				<div class="overflow-hidden rounded-6 border border-outline-gray-1">
					<div v-for="event in data.events" :key="event.id" class="flex gap-3 border-b border-outline-gray-1 px-4 py-3 last:border-b-0">
						<Badge :theme="event.level === 'error' ? 'red' : event.level === 'warn' ? 'orange' : 'gray'" variant="subtle" size="sm" :label="event.kind" />
						<span class="flex-1 text-p-sm text-ink-gray-7">{{ event.message }}</span>
						<span class="text-p-xs text-ink-gray-5">{{ event.ts }}</span>
					</div>
					<p v-if="!data.events.length" class="px-4 py-6 text-p-sm text-ink-gray-6">No events yet.</p>
				</div>
			</template>
		</div>
	</ScrollArea>
</template>
