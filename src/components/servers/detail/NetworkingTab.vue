<script setup lang="ts">
import {
	Badge,
	Button,
	Dialog,
	Skeleton,
	TextInput,
} from 'frappe-ui'
import { computed, onMounted, ref, watch } from 'vue'
import { kotoApi } from '@/api/kotoV1'
import SettingsSection from '@/components/common/SettingsSection.vue'
import {
	publishedPorts,
	realIpv4,
	realIpv6,
} from '@/components/servers/detail/vmNetwork'
import { useServerHostnames } from '@/composables/useServerHostnames'
import type { VirtualMachineRow } from '@/composables/useServers'
import { errorToast, successToast } from '@/lib/feedback'
import type { ServerOverview } from '@/types/servers'

interface VmIface {
	iface_id: string
	host_dev_name: string
	guest_mac: string
	mtu: number
	queues: number
	dmb_size_mib: number
	rx_bw: number | null
	tx_bw: number | null
}

interface PublishedPort {
	id: string
	host_ip: string
	host_port: number
	guest_port: number
	protocol: string
	active: boolean
}

interface Props {
	server: VirtualMachineRow
	overview: ServerOverview
	/** The viewer holds server:network on this server. */
	canManageNetwork: boolean
}

const props = defineProps<Props>()
const emit = defineEmits<{ changed: [] }>()

const { hostnames, loading, error } = useServerHostnames(
	computed(() => props.server),
)

const ifaces = ref<VmIface[]>([])
const ports = ref<PublishedPort[]>([])
const detailsVm = ref<any>(null)
const loadError = ref('')

/** Real addresses only; a placeholder/documentation address reads as none. */
const ipv4 = computed(
	() =>
		realIpv4(detailsVm.value) ??
		realIpv4(props.server) ??
		realIpv4(props.overview.server),
)
const ipv6 = computed(
	() =>
		realIpv6(detailsVm.value) ??
		realIpv6(props.server) ??
		realIpv6(props.overview.server),
)
const portViews = computed(() =>
	publishedPorts(detailsVm.value, props.server, props.overview.server, ports.value),
)
const ifaceDialog = ref(false)
const newIfaceId = ref('eth1')
const newHostDev = ref('')
const newMtu = ref('1500')
const newQueues = ref('1')
const newRxBw = ref('')
const newTxBw = ref('')

// Edit Rate-Limit / MAC dialog
const editIface = ref<VmIface | null>(null)
const editMac = ref('')
const editRxBw = ref('')
const editTxBw = ref('')

async function loadFcNet() {
	try {
		const res = await kotoApi<{
			vm: any
			config: { network_interfaces: VmIface[] }
			ports: PublishedPort[]
		}>(`/vms/${encodeURIComponent(props.server.resource_id)}/details`)
		detailsVm.value = res.vm ?? null
		ifaces.value = res.config?.network_interfaces ?? []
		ports.value = res.ports ?? []
		loadError.value = ''
	} catch (e) {
		loadError.value =
			e instanceof Error ? e.message : 'Could not load network details'
	}
}

onMounted(loadFcNet)
watch(() => props.server.resource_id, loadFcNet)

async function addIface() {
	try {
		await kotoApi(`/vms/${encodeURIComponent(props.server.resource_id)}/interfaces`, {
			method: 'POST',
			body: {
				iface_id: newIfaceId.value.trim(),
				host_dev_name: newHostDev.value.trim() || undefined,
				mtu: Number(newMtu.value || 1500),
				queues: Number(newQueues.value || 1),
				rx_bw: newRxBw.value ? Number(newRxBw.value) : null,
				tx_bw: newTxBw.value ? Number(newTxBw.value) : null,
			},
		})
		ifaceDialog.value = false
		await loadFcNet()
		emit('changed')
		successToast('Firecracker network interface attached')
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to attach interface')
	}
}

async function detachIface(id: string, force: boolean) {
	try {
		await kotoApi(`/vms/${encodeURIComponent(props.server.resource_id)}/interfaces/${encodeURIComponent(id)}?force=${force}`, {
			method: 'DELETE',
		})
		await loadFcNet()
		emit('changed')
		successToast(force ? `Force hot-unplugged ${id}` : `Detached ${id}`)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to detach interface')
	}
}

function openEditIface(ifc: VmIface) {
	editIface.value = ifc
	editMac.value = ifc.guest_mac
	editRxBw.value = ifc.rx_bw != null ? String(ifc.rx_bw) : ''
	editTxBw.value = ifc.tx_bw != null ? String(ifc.tx_bw) : ''
}

async function saveEditIface(clearRl = false) {
	if (!editIface.value) return
	try {
		const body: Record<string, unknown> = { guest_mac: editMac.value.trim() }
		if (clearRl) {
			body.clear_rate_limit = true
		} else {
			if (editRxBw.value.trim() !== '') body.rx_bw = Number(editRxBw.value)
			if (editTxBw.value.trim() !== '') body.tx_bw = Number(editTxBw.value)
		}
		await kotoApi(
			`/vms/${encodeURIComponent(props.server.resource_id)}/interfaces/${encodeURIComponent(editIface.value.iface_id)}`,
			{ method: 'PATCH', body },
		)
		editIface.value = null
		await loadFcNet()
		emit('changed')
		successToast(clearRl ? 'Rate limit cleared' : 'Interface updated')
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to update interface')
	}
}
</script>

<template>
	<div class="divide-y divide-outline-gray-1">
		<SettingsSection
			title="Addresses"
			description="Addresses Central has on record for this VM."
		>
			<p v-if="loadError" class="text-p-sm text-ink-red-6">{{ loadError }}</p>
			<dl class="space-y-2 text-p-sm">
				<div class="flex flex-wrap items-baseline gap-x-3">
					<dt class="w-24 shrink-0 text-ink-gray-6">IPv4</dt>
					<dd v-if="ipv4" class="font-mono text-ink-gray-9">{{ ipv4 }}</dd>
					<dd v-else class="text-ink-gray-5">No IPv4 address reported for this VM.</dd>
				</div>
				<div v-if="ipv6" class="flex flex-wrap items-baseline gap-x-3">
					<dt class="w-24 shrink-0 text-ink-gray-6">IPv6</dt>
					<dd class="font-mono text-ink-gray-9">{{ ipv6 }}</dd>
				</div>
			</dl>
		</SettingsSection>

		<SettingsSection
			title="Firecracker Network Interfaces (/network-interfaces/{id})"
			description="TAP interfaces, MAC addresses, MTU, queues, rate limiters, and hot-unplug controls."
		>
			<template v-if="canManageNetwork" #actions>
				<Button size="sm" variant="outline" icon-left="lucide-plus" label="Add Interface" @click="ifaceDialog = true" />
			</template>

			<div v-if="ifaces.length" class="overflow-x-auto rounded-5 border border-outline-gray-1">
				<table class="w-full text-left text-p-sm">
					<thead class="border-b border-outline-gray-1 bg-surface-gray-1 text-p-xs-medium text-ink-gray-5">
						<tr>
							<th class="px-3.5 py-2">Interface</th>
							<th class="px-3.5 py-2">TAP Device</th>
							<th class="px-3.5 py-2">Guest MAC</th>
							<th class="px-3.5 py-2">MTU / Queues / Rate Limit</th>
							<th class="px-3.5 py-2 text-right">Actions</th>
						</tr>
					</thead>
					<tbody class="divide-y divide-outline-gray-1">
						<tr v-for="ifc in ifaces" :key="ifc.iface_id">
							<td class="px-3.5 py-2 font-mono text-xs font-semibold text-ink-gray-9">{{ ifc.iface_id }}</td>
							<td class="px-3.5 py-2 font-mono text-xs text-ink-gray-7">{{ ifc.host_dev_name }}</td>
							<td class="px-3.5 py-2 font-mono text-xs text-ink-gray-7">{{ ifc.guest_mac }}</td>
							<td class="px-3.5 py-2 font-mono text-xs text-ink-gray-6">
								mtu={{ ifc.mtu }} · q={{ ifc.queues }}
								<span v-if="ifc.rx_bw || ifc.tx_bw"> · rx={{ ifc.rx_bw || '∞' }} tx={{ ifc.tx_bw || '∞' }}</span>
							</td>
							<td class="px-3.5 py-2 text-right">
								<div v-if="canManageNetwork" class="flex justify-end gap-1">
									<Button size="sm" variant="ghost" label="Rate Limit / MAC" @click="openEditIface(ifc)" />
									<Button size="sm" variant="ghost" label="Detach" @click="detachIface(ifc.iface_id, false)" />
									<Button size="sm" variant="ghost" theme="red" label="Force Unplug" @click="detachIface(ifc.iface_id, true)" />
								</div>
							</td>
						</tr>
					</tbody>
				</table>
			</div>
			<p v-else class="text-p-sm text-ink-gray-5">No Firecracker network interfaces attached.</p>
		</SettingsSection>

		<SettingsSection
			title="Published Host Ports"
			description="Forwarded host ports targeting this VM (koto port publish)."
		>
			<template #actions>
				<Button size="sm" variant="outline" label="Manage Networks & Ports" route="/networks" />
			</template>
			<div v-if="portViews.length" class="flex flex-wrap gap-2">
				<Badge
					v-for="p in portViews"
					:key="p.key"
					:label="p.label"
					:theme="p.active ? 'green' : 'gray'"
				/>
			</div>
			<p v-else class="text-p-sm text-ink-gray-5">No published ports on this VM.</p>
		</SettingsSection>

		<SettingsSection
			title="Domains"
			help="Custom hostnames pointing to this VM."
		>
			<div v-if="loading" class="space-y-2" aria-busy="true">
				<Skeleton class="h-9 rounded-4" />
				<Skeleton class="h-9 w-2/3 rounded-4" />
			</div>

			<p v-else-if="error" class="text-p-sm text-ink-gray-5">{{ error }}</p>

			<p v-else-if="!hostnames.length" class="text-p-sm text-ink-gray-5">
				No custom domain points to this VM.
			</p>

			<ul v-else class="divide-y divide-outline-gray-1">
				<li
					v-for="entry in hostnames"
					:key="entry.hostname"
					class="flex items-center gap-3 py-2 first:pt-0 last:pb-0"
				>
					<span
						class="lucide-globe size-4 shrink-0 text-ink-gray-5"
						aria-hidden="true"
					/>

					<span class="min-w-0 flex-1 truncate text-sm text-ink-gray-8">
						{{ entry.hostname }}
					</span>

					<Badge :label="entry.kind" />

					<Button
						variant="ghost"
						icon="lucide-arrow-up-right"
						:label="`Open ${entry.hostname}`"
						tooltip="Open"
						:href="`https://${entry.hostname}`"
					/>
				</li>
			</ul>
		</SettingsSection>

		<Dialog v-model="ifaceDialog" title="Attach Firecracker Network Interface" size="md">
			<template #default>
				<div class="space-y-3">
					<div class="grid gap-3 sm:grid-cols-2">
						<div>
							<label class="mb-1 block text-p-xs-medium text-ink-gray-6">Interface ID</label>
							<TextInput v-model="newIfaceId" placeholder="eth1" />
						</div>
						<div>
							<label class="mb-1 block text-p-xs-medium text-ink-gray-6">Host TAP device (optional)</label>
							<TextInput v-model="newHostDev" placeholder="tap-vm-1" />
						</div>
					</div>
					<div class="grid gap-3 sm:grid-cols-2">
						<div>
							<label class="mb-1 block text-p-xs-medium text-ink-gray-6">MTU</label>
							<TextInput v-model="newMtu" />
						</div>
						<div>
							<label class="mb-1 block text-p-xs-medium text-ink-gray-6">Queues</label>
							<TextInput v-model="newQueues" />
						</div>
					</div>
					<div class="grid gap-3 sm:grid-cols-2">
						<div>
							<label class="mb-1 block text-p-xs-medium text-ink-gray-6">RX bandwidth (bytes/s, optional)</label>
							<TextInput v-model="newRxBw" placeholder="unlimited" />
						</div>
						<div>
							<label class="mb-1 block text-p-xs-medium text-ink-gray-6">TX bandwidth (bytes/s, optional)</label>
							<TextInput v-model="newTxBw" placeholder="unlimited" />
						</div>
					</div>
				</div>
			</template>
			<template #actions>
				<div class="flex justify-end gap-2">
					<Button label="Cancel" @click="ifaceDialog = false" />
					<Button variant="solid" label="Attach Interface" @click="addIface" />
				</div>
			</template>
		</Dialog>

		<!-- Edit Rate Limit / MAC Dialog -->
		<Dialog
			:model-value="!!editIface"
			:title="`Edit Interface: ${editIface?.iface_id || ''}`" size="md"
			@update:model-value="(v: boolean) => !v && (editIface = null)"
		>
			<template #default>
				<div class="space-y-3">
					<div>
						<label class="mb-1 block text-p-xs-medium text-ink-gray-6">Guest MAC (koto vm network-interface mac set)</label>
						<TextInput v-model="editMac" class="font-mono text-xs" />
					</div>
					<div class="grid gap-3 sm:grid-cols-2">
						<div>
							<label class="mb-1 block text-p-xs-medium text-ink-gray-6">RX bandwidth (bytes/s, optional)</label>
							<TextInput v-model="editRxBw" placeholder="leave blank to keep unchanged" />
						</div>
						<div>
							<label class="mb-1 block text-p-xs-medium text-ink-gray-6">TX bandwidth (bytes/s, optional)</label>
							<TextInput v-model="editTxBw" placeholder="leave blank to keep unchanged" />
						</div>
					</div>
				</div>
			</template>
			<template #actions>
				<div class="flex w-full justify-between gap-2">
					<Button variant="ghost" theme="red" label="Clear Rate Limit" @click="saveEditIface(true)" />
					<div class="flex gap-2">
						<Button label="Cancel" @click="editIface = null" />
						<Button variant="solid" label="Save Interface" @click="saveEditIface(false)" />
					</div>
				</div>
			</template>
		</Dialog>
	</div>
</template>
