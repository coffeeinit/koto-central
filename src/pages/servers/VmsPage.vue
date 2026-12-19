<script setup lang="ts">
import { Alert, Badge, Button, Dialog, ScrollArea, Select, Skeleton, TextInput } from 'frappe-ui'
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { kotoApi, type NodeSummary, type VmSummary } from '@/api/kotoV1'
import { useCentralWatch } from '@/composables/useCentralWatch'
import EmptyState from '@/components/common/EmptyState.vue'
import RowActionsMenu from '@/components/common/RowActionsMenu.vue'
import {
	publishedPorts,
	realIpv4,
	realIpv6,
} from '@/components/servers/detail/vmNetwork'
import type { DropdownOptions } from 'frappe-ui'

const props = defineProps<{ nodeId?: string; embedded?: boolean }>()

// VMs are a flat list only. One node holds many VMs, so a map or card grid
// does not scale. Search, node/region/status filters, and pagination keep
// the list usable at fleet size.
const route = useRoute()
const router = useRouter()
const vms = ref<VmSummary[]>([])
const nodes = ref<NodeSummary[]>([])
const total = ref(0)
const loading = ref(true)
const error = ref('')
const query = ref('')
const nodeFilter = ref(props.nodeId || (typeof route.query.node === 'string' ? route.query.node : ''))
const regionFilter = ref(typeof route.query.region === 'string' ? route.query.region : '')
const statusFilter = ref('')
const page = ref(0)
const pageSize = 50
const selector = ref('')
const commandBusy = ref('')
const commandNote = ref('')
const deleteTarget = ref<VmSummary | null>(null)
async function runCommand(vm: VmSummary, action: string, confirm = false) {
	commandBusy.value = `${vm.resource_id}:${action}`
	commandNote.value = ''
	try {
		const data = await kotoApi<any>('/commands', {
			method: 'POST',
			body: { action, target_id: vm.resource_id, confirm },
		})
		commandNote.value = `${action} ${data.command.status}: ${data.command.detail}`
		if (action === 'vm.console' && data.command.payload?.console_url) {
			window.open(data.command.payload.console_url, '_blank')
		}
		await load()
	} catch (e) {
		commandNote.value = e instanceof Error ? e.message : 'Command failed'
	} finally {
		commandBusy.value = ''
		deleteTarget.value = null
	}
}

const nodeOptions = computed(() => [
	{ label: 'All nodes', value: '' },
	...nodes.value.map((n) => ({ label: `${n.name} (${n.vm_count})`, value: n.id })),
])
const regionOptions = computed(() => [
	{ label: 'All regions', value: '' },
	...[...new Set(nodes.value.map((n) => n.region).filter(Boolean))].map((r) => ({
		label: r,
		value: r,
	})),
])
const statusOptions = [
	{ label: 'All statuses', value: '' },
	{ label: 'Running', value: 'Running' },
	{ label: 'Stopped', value: 'Stopped' },
	{ label: 'Paused', value: 'Paused' },
]
const showEphemeral = ref(false)
function isEphemeral(vm: VmSummary) {
	return vm.labels?.['koto.ephemeral'] === 'true' || /^(koto-builder|koto-test)-/.test(vm.resource_id)
}
const ephemeralCount = computed(() => vms.value.filter(isEphemeral).length)
const visibleVms = computed(() => (showEphemeral.value ? vms.value : vms.value.filter((vm) => !isEphemeral(vm))))
const pageCount = computed(() => Math.max(1, Math.ceil(visibleVms.value.length / pageSize)))
const pagedVms = computed(() => visibleVms.value.slice(page.value * pageSize, (page.value + 1) * pageSize))
function rowActions(vm: VmSummary): DropdownOptions {
	return [
		{ label: 'Restart', icon: 'lucide-rotate-cw', onClick: () => runCommand(vm, 'vm.restart') },
		{ label: vm.status === 'Paused' ? 'Unpause' : 'Pause', icon: 'lucide-pause', onClick: () => runCommand(vm, vm.status === 'Paused' ? 'vm.unpause' : 'vm.pause') },
		{ label: 'Logs', icon: 'lucide-scroll-text', onClick: () => router.push(`/vms/${vm.resource_id}/logs`) },
		{ label: 'Console', icon: 'lucide-terminal', onClick: () => router.push(`/vms/${vm.resource_id}/console`) },
		{ label: 'Delete', icon: 'lucide-trash-2', theme: 'red', onClick: () => (deleteTarget.value = vm) },
	]
}

async function loadNodes() {
	try {
		const data = await kotoApi<{ nodes: NodeSummary[] }>('/nodes')
		nodes.value = data.nodes
	} catch {
		nodes.value = []
	}
}

async function load() {
	loading.value = true
	error.value = ''
	const params = new URLSearchParams({ limit: '500', offset: '0' })
	if (query.value) params.set('q', query.value)
	if (nodeFilter.value) params.set('node', nodeFilter.value)
	if (regionFilter.value) params.set('region', regionFilter.value)
	if (statusFilter.value) params.set('status', statusFilter.value)
	if (selector.value) params.set('selector', selector.value)
	try {
		const data = await kotoApi<{ vms: VmSummary[]; total: number }>(`/vms?${params}`)
		vms.value = data.vms
		total.value = data.total
	} catch (e) {
		error.value = e instanceof Error ? e.message : 'Failed to load VMs'
	} finally {
		loading.value = false
	}
}

let searchTimer: ReturnType<typeof setTimeout> | undefined
watch(query, () => {
	clearTimeout(searchTimer)
	searchTimer = setTimeout(() => {
		page.value = 0
		load()
	}, 250)
})
watch([nodeFilter, regionFilter, statusFilter, selector, showEphemeral], () => {
	page.value = 0
	load()
})
useCentralWatch(load)
onMounted(async () => {
	await loadNodes()
	await load()
})

function statusTheme(status: string) {
	return status === 'Running' ? 'green' : status === 'Paused' ? 'orange' : 'gray'
}
function formatMemory(mib: number) {
	return mib >= 1024 ? `${(mib / 1024).toFixed(1)} GiB` : `${mib} MiB`
}
function openVm(vm: VmSummary) {
	router.push(`/vms/${vm.resource_id}`)
}
function vmIp(vm: VmSummary) {
	return realIpv4(vm) ?? realIpv6(vm) ?? '—'
}
function vmPorts(vm: VmSummary) {
	const ports = publishedPorts(vm)
	return ports.length ? ports.map((port) => port.label).join(', ') : '—'
}
</script>

<template>
	<ScrollArea class="h-full">
		<div class="mx-auto w-full max-w-6xl p-4 md:p-6">
			<div v-if="!embedded" class="mb-4 flex flex-wrap items-end justify-between gap-3">
				<div>
					<h1 class="text-xl font-semibold text-ink-gray-9">Virtual Machines</h1>
					<p class="mt-1 text-p-sm text-ink-gray-6">
						{{ total }} VMs across {{ nodes.length }} nodes. List view only.
					</p>
				</div>
				<div class="flex gap-2">
					<Button label="Nodes" icon-left="lucide-server" @click="router.push('/nodes')" />
					<Button variant="solid" label="New VM" icon-left="lucide-plus" @click="router.push('/vms/new')" />
				</div>
			</div>

			<Alert v-if="error" theme="red" title="Could not load VMs" :description="error" class="mb-4" />

			<div class="mb-4 flex flex-wrap gap-2">
				<TextInput v-model="query" placeholder="Search VM, node, or region" class="w-full max-w-sm" />
				<TextInput v-model="selector" placeholder="Label selector: app=web" class="w-52" @keyup.enter="load" />
				<Select v-model="nodeFilter" :options="nodeOptions" class="w-52" />
				<Select v-model="regionFilter" :options="regionOptions" class="w-44" />
				<Select v-model="statusFilter" :options="statusOptions" class="w-44" />
				<label v-if="ephemeralCount" class="flex items-center gap-2 text-p-sm text-ink-gray-7">
					<input v-model="showEphemeral" type="checkbox" />
					Show builder/test VMs ({{ ephemeralCount }})
				</label>
			</div>

			<div v-if="loading" class="space-y-2">
				<Skeleton v-for="i in 6" :key="i" class="h-12 rounded-6" />
			</div>
			<EmptyState
				v-else-if="!visibleVms.length"
				icon="lucide-server"
				title="No VMs found"
				description="No VMs match the current search and filters."
			/>
			<div v-else class="overflow-x-auto rounded-6 border border-outline-gray-1">
				<table class="w-full min-w-[920px] border-collapse">
					<thead>
						<tr class="bg-surface-gray-1 text-left text-p-sm text-ink-gray-6">
							<th class="px-4 py-2.5 font-medium">VM</th>
							<th class="px-4 py-2.5 font-medium">Node</th>
							<th class="px-4 py-2.5 font-medium">Region</th>
							<th class="px-4 py-2.5 font-medium">Status</th>
							<th class="px-4 py-2.5 font-medium">Size</th>
							<th class="px-4 py-2.5 font-medium">IP</th>
							<th class="px-4 py-2.5 font-medium">Ports</th>
							<th class="px-4 py-2.5 font-medium">Image</th>
							<th class="px-4 py-2.5 font-medium">Actions</th>
						</tr>
					</thead>
					<tbody>
						<tr
							v-for="vm in pagedVms"
							:key="vm.resource_id"
							class="cursor-pointer border-t border-outline-gray-1 bg-surface-base hover:bg-surface-gray-1"
							@click="openVm(vm)"
						>
							<td class="px-4 py-3">
								<span class="block text-base-medium text-ink-gray-8">{{ vm.title || vm.name }}</span>
								<span class="block text-p-xs text-ink-gray-5">{{ vm.resource_id }}</span>
							</td>
							<td class="px-4 py-3 text-p-sm text-ink-gray-7">{{ vm.node_name || '—' }}</td>
							<td class="px-4 py-3 text-p-sm text-ink-gray-7">{{ vm.region }}</td>
							<td class="px-4 py-3">
								<Badge :theme="statusTheme(vm.status)" variant="subtle" size="sm" :label="vm.status" />
							</td>
							<td class="px-4 py-3 text-p-sm text-ink-gray-7">
								{{ vm.vcpus }} vCPU · {{ formatMemory(vm.memory_megabytes) }}<template v-if="vm.disk_gigabytes"> · {{ vm.disk_gigabytes }} GiB disk</template>
							</td>
							<td class="px-4 py-3 font-mono text-p-xs text-ink-gray-6">
								{{ vmIp(vm) }}
							</td>
							<td class="px-4 py-3 font-mono text-p-xs text-ink-gray-6">
								{{ vmPorts(vm) }}
							</td>
							<td class="px-4 py-3 text-p-sm text-ink-gray-7">{{ vm.image_title || vm.image_offering }}</td>
							<td class="px-4 py-3" @click.stop>
								<div class="flex items-center gap-1 whitespace-nowrap">
									<Button v-if="vm.status !== 'Running'" size="sm" label="Start" @click="runCommand(vm, 'vm.start')" />
									<Button v-else size="sm" label="Stop" @click="runCommand(vm, 'vm.stop')" />
									<RowActionsMenu :options="rowActions(vm)" label="VM actions" />
								</div>
							</td>
						</tr>
					</tbody>
				</table>
			</div>

			<div v-if="pageCount > 1" class="mt-4 flex items-center justify-between">
				<p class="text-p-sm text-ink-gray-6">Page {{ page + 1 }} of {{ pageCount }}</p>
				<div class="flex gap-2">
					<Button label="Previous" :disabled="page === 0" @click="page--" />
					<Button label="Next" :disabled="page + 1 >= pageCount" @click="page++" />
				</div>
			</div>
			<Alert v-if="commandNote" theme="gray" title="Command" :description="commandNote" class="mt-4" />
			<Dialog :model-value="!!deleteTarget" title="Delete VM" size="sm" @update:model-value="(v: boolean) => !v && (deleteTarget = null)">
				<template #default>
					<p class="text-p-sm text-ink-gray-7">Delete VM {{ deleteTarget?.title || deleteTarget?.name }}? This action needs confirm.</p>
				</template>
				<template #actions>
					<div class="flex justify-end gap-2">
						<Button label="Cancel" @click="deleteTarget = null" />
						<Button variant="solid" theme="red" label="Delete VM" @click="deleteTarget && runCommand(deleteTarget, 'vm.delete', true)" />
					</div>
				</template>
			</Dialog>
		</div>
	</ScrollArea>
</template>
