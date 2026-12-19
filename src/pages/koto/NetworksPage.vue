<script setup lang="ts">
import {
	Alert,
	Badge,
	Button,
	Dialog,
	ScrollArea,
	Select,
	Skeleton,
	Switch,
	TabList,
	Tabs,
	TabTrigger,
	TextInput,
} from 'frappe-ui'
import { computed, onMounted, ref } from 'vue'
import { kotoApi } from '@/api/kotoV1'
import { errorToast, successToast } from '@/lib/feedback'

interface VirtualNetwork {
	name: string
	subnet: string
	bridge: string
	gateway: string
	nat_enabled: boolean
	dns_enabled: boolean
	policy: string | null
	allocated_ips: { ip: string; vm_id: string | null; mac: string }[]
	routes: { id: string; destination: string; via: string }[]
	firewall_rules: { id: string; rule: string }[]
}

interface TapDevice {
	name: string
	host_dev: string
	bridge: string
	attached_vm: string | null
	status: 'UP' | 'DOWN'
}

interface BridgeRow {
	name: string
	cidr: string
	stp: boolean
	interfaces: string[]
}

interface PolicyRow {
	name: string
	default_action: 'allow' | 'deny'
	rules: { id: string; rule: string }[]
	attached_networks: string[]
}

interface GroupRow {
	name: string
	vms: string[]
}

interface PortRow {
	id: string
	vm_id: string
	host_port: number
	guest_port: number
	protocol: 'tcp' | 'udp'
	host_ip: string
	active: boolean
}

interface ForwardRow {
	id: string
	vm_id: string
	bind_address: string
	local_port: number
	target_host: string
	remote_port: number
	protocol: 'tcp' | 'udp'
	status: 'active' | 'closed'
}
interface NetworkingPayload {
	port_forwards?: ForwardRow[]
	networks: VirtualNetwork[]
	tap_devices: TapDevice[]
	bridges: BridgeRow[]
	policies: PolicyRow[]
	groups: GroupRow[]
	ports: PortRow[]
	vms: { resource_id: string; title: string; status: string }[]
}

const TABS = [
	{ label: 'Virtual Networks', value: 'networks', iconLeft: 'lucide-network' },
	{ label: 'TAP & Bridges', value: 'taps', iconLeft: 'lucide-cable' },
	{ label: 'Policies & Groups', value: 'policies', iconLeft: 'lucide-shield-check' },
	{ label: 'Published Ports', value: 'ports', iconLeft: 'lucide-arrow-left-right' },
]

const activeTab = ref('networks')
const data = ref<NetworkingPayload | null>(null)
const loading = ref(true)
const error = ref('')

// Create Network Dialog
const netOpen = ref(false)
const netName = ref('')
const netSubnet = ref('172.26.0.0/24')
const netBridge = ref('')

// Network action inputs keyed by network name
const routeDrafts = ref<Record<string, string>>({})
const fwDrafts = ref<Record<string, string>>({})
const connectVmDraft = ref<Record<string, string>>({})
const policyRuleDrafts = ref<Record<string, string>>({})
const policyNetDraft = ref<Record<string, string>>({})

// Create TAP / Bridge
const tapName = ref('')
const tapBridge = ref('br-koto0')
const bridgeName = ref('')
const bridgeCidr = ref('172.27.0.1/24')

// Create Policy / Group
const policyName = ref('')
const policyDefault = ref<'allow' | 'deny'>('deny')
const groupName = ref('')
const groupVmId = ref('')

// Publish Port Dialog
const portOpen = ref(false)
const portVmId = ref('')
const hostPort = ref('8443')
const guestPort = ref('443')
const portProto = ref<'tcp' | 'udp'>('tcp')
const forwards = ref<ForwardRow[]>([])
const fwdLocal = ref('18080')
const fwdRemote = ref('80')
const fwdBind = ref('127.0.0.1')
async function loadForwards() {
	try {
		const res = await kotoApi<{ port_forwards: ForwardRow[] }>('/port-forwards')
		forwards.value = res.port_forwards ?? []
	} catch {
		forwards.value = []
	}
}
async function createForward() {
	try {
		await kotoApi('/port-forwards', {
			method: 'POST',
			body: { vm_id: portVmId.value, bind_address: fwdBind.value, local_port: Number(fwdLocal.value), remote_port: Number(fwdRemote.value), protocol: portProto.value },
		})
		await loadForwards()
		successToast('Port forward active')
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Port forward failed')
	}
}
async function closeForward(id: string) {
	try {
		await kotoApi(`/port-forwards/${encodeURIComponent(id)}`, { method: 'DELETE' })
		await loadForwards()
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Close failed')
	}
}

async function load() {
	loading.value = true
	error.value = ''
	try {
		data.value = await kotoApi<NetworkingPayload>('/networking')
		forwards.value = data.value.port_forwards ?? forwards.value
		void loadForwards()
		if (!portVmId.value && data.value.vms.length) {
			portVmId.value = data.value.vms[0].resource_id
			groupVmId.value = data.value.vms[0].resource_id
		}
	} catch (e) {
		error.value = e instanceof Error ? e.message : 'Failed to load networking state'
	} finally {
		loading.value = false
	}
}

onMounted(load)

const vmOptions = computed(() =>
	(data.value?.vms || []).map((v) => ({
		label: `${v.title} (${v.resource_id})`,
		value: v.resource_id,
	})),
)

const networkOptions = computed(() =>
	(data.value?.networks || []).map((n) => ({
		label: `${n.name} (${n.subnet})`,
		value: n.name,
	})),
)

async function postJson(path: string, body: Record<string, unknown>, msg: string) {
	try {
		await kotoApi(path, { method: 'POST', body })
		await load()
		successToast(msg)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Operation failed')
	}
}

async function delPath(path: string, msg: string) {
	try {
		await kotoApi(path, { method: 'DELETE' })
		await load()
		successToast(msg)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Delete failed')
	}
}

async function createNetwork() {
	await postJson(
		'/networks',
		{
			name: netName.value.trim(),
			subnet: netSubnet.value.trim(),
			bridge: netBridge.value.trim() || undefined,
		},
		`Created network ${netName.value.trim()}`,
	)
	netOpen.value = false
	netName.value = ''
	netBridge.value = ''
}

async function createPort() {
	await postJson(
		'/ports',
		{
			vm_id: portVmId.value,
			host_port: Number(hostPort.value),
			guest_port: Number(guestPort.value),
			protocol: portProto.value,
		},
		`Published port ${hostPort.value} -> ${guestPort.value}/${portProto.value}`,
	)
	portOpen.value = false
}
</script>

<template>
	<ScrollArea class="h-full">
		<div class="mx-auto w-full max-w-5xl px-3 pb-10 pt-3 md:px-4 md:pt-4 lg:pt-8">
			<Teleport defer to="#header-actions">
				<Button
					variant="outline"
					icon-left="lucide-arrow-left-right"
					label="Publish Port"
					@click="portOpen = true"
				/>
				<Button
					variant="solid"
					icon-left="lucide-plus"
					label="Create Network"
					@click="netOpen = true"
				/>
			</Teleport>

			<div class="mb-5 space-y-1">
				<h1 class="text-xl-semibold text-ink-gray-9">Networking, TAP & Policies</h1>
				<p class="text-p-sm text-ink-gray-6">
					Manage virtual networks, NAT/DNS toggles, static IPs, routes, egress firewall rules, TAP devices, bridges, security policies, groups, and host-to-guest published ports.
				</p>
			</div>

			<Tabs v-model="activeTab" class="mb-6">
				<TabList variant="browser-tab" size="md">
					<TabTrigger
						v-for="tab in TABS"
						:key="tab.value"
						:value="tab.value"
						:label="tab.label"
						:icon-left="tab.iconLeft"
					/>
				</TabList>
			</Tabs>

			<div v-if="loading && !data" class="space-y-3">
				<Skeleton class="h-32 rounded-6" />
				<Skeleton class="h-32 rounded-6" />
			</div>

			<Alert
				v-else-if="error && !data"
				theme="red"
				title="Could not load networking state"
				:description="error"
				:primary-action="{ label: 'Retry', onClick: load }"
			/>

			<template v-else-if="data">
				<!-- Tab 1: Virtual Networks -->
				<div v-if="activeTab === 'networks'" class="space-y-4">
					<div
						v-for="net in data.networks"
						:key="net.name"
						class="rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-4"
					>
						<div class="flex flex-wrap items-start justify-between gap-3">
							<div class="space-y-1">
								<div class="flex flex-wrap items-center gap-2">
									<span class="font-mono text-base-semibold text-ink-gray-9">{{ net.name }}</span>
									<Badge :label="net.subnet" theme="blue" />
									<span class="font-mono text-xs text-ink-gray-6">bridge {{ net.bridge }} · gw {{ net.gateway }}</span>
									<Badge v-if="net.policy" :label="`policy: ${net.policy}`" theme="gray" />
								</div>
							</div>

							<div class="flex flex-wrap items-center gap-4">
								<Switch
									:model-value="net.nat_enabled"
									label="NAT"
									@update:model-value="postJson(`/networks/${encodeURIComponent(net.name)}/action`, { action: 'nat', enabled: $event }, `NAT ${$event ? 'enabled' : 'disabled'}`)"
								/>
								<Switch
									:model-value="net.dns_enabled"
									label="DNS"
									@update:model-value="postJson(`/networks/${encodeURIComponent(net.name)}/action`, { action: 'dns', enabled: $event }, `DNS ${$event ? 'enabled' : 'disabled'}`)"
								/>
								<Button
									size="sm"
									variant="ghost"
									theme="red"
									icon="lucide-trash-2"
									aria-label="Delete network"
									@click="delPath(`/networks/${encodeURIComponent(net.name)}`, `Removed network ${net.name}`)"
								/>
							</div>
						</div>

						<!-- Connect VM & Allocated IPs -->
						<div class="grid gap-4 md:grid-cols-2">
							<div class="space-y-2 rounded-4 border border-outline-gray-1 bg-surface-gray-1/50 p-3">
								<div class="flex items-center justify-between">
									<span class="text-p-xs-medium text-ink-gray-7">Connected VMs & IP Leases</span>
									<Button
										size="sm"
										variant="ghost"
										label="+ Alloc IP"
										@click="postJson(`/networks/${encodeURIComponent(net.name)}/action`, { action: 'ip-alloc' }, 'IP allocated')"
									/>
								</div>
								<ul class="space-y-1.5 text-xs">
									<li
										v-for="lease in net.allocated_ips"
										:key="lease.ip"
										class="flex items-center justify-between rounded-4 bg-surface-base px-2.5 py-1.5 border border-outline-gray-1"
									>
										<span class="font-mono text-ink-gray-9">{{ lease.ip }} · {{ lease.vm_id || 'reserved' }}</span>
										<Button
											size="sm"
											variant="ghost"
											theme="red"
											label="Release"
											@click="postJson(`/networks/${encodeURIComponent(net.name)}/action`, lease.vm_id ? { action: 'disconnect', vm_id: lease.vm_id } : { action: 'ip-release', ip: lease.ip }, 'IP released')"
										/>
									</li>
								</ul>
								<div v-if="vmOptions.length" class="flex gap-2 pt-1">
									<Select v-model="connectVmDraft[net.name]" class="flex-1" :options="vmOptions" placeholder="Select VM…" />
									<Button
										size="sm"
										label="Connect VM"
										:disabled="!connectVmDraft[net.name]"
										@click="postJson(`/networks/${encodeURIComponent(net.name)}/action`, { action: 'connect', vm_id: connectVmDraft[net.name] }, 'VM connected to network')"
									/>
								</div>
							</div>

							<!-- Routes & Firewall Rules -->
							<div class="space-y-3 rounded-4 border border-outline-gray-1 bg-surface-gray-1/50 p-3">
								<div>
									<p class="mb-1.5 text-p-xs-medium text-ink-gray-7">Routes & Firewall Rules</p>
									<div class="space-y-1 text-xs font-mono">
										<div
											v-for="r in net.routes"
											:key="r.id"
											class="flex items-center justify-between rounded-4 bg-surface-base px-2.5 py-1 border border-outline-gray-1"
										>
											<span>route {{ r.destination }} via {{ r.via }}</span>
											<button type="button" class="text-ink-red-6" @click="postJson(`/networks/${encodeURIComponent(net.name)}/action`, { action: 'route-rm', id: r.id }, 'Route removed')">×</button>
										</div>
										<div
											v-for="fw in net.firewall_rules"
											:key="fw.id"
											class="flex items-center justify-between rounded-4 bg-surface-base px-2.5 py-1 border border-outline-gray-1"
										>
											<span>fw {{ fw.rule }}</span>
											<button type="button" class="text-ink-red-6" @click="postJson(`/networks/${encodeURIComponent(net.name)}/action`, { action: 'fw-rm', id: fw.id }, 'Rule removed')">×</button>
										</div>
									</div>
								</div>
								<div class="grid gap-2 sm:grid-cols-[1fr_auto]">
									<TextInput v-model="routeDrafts[net.name]" placeholder="CIDR e.g. 10.20.0.0/16" />
									<Button
										size="sm"
										label="Add Route"
										:disabled="!routeDrafts[net.name]?.trim()"
										@click="postJson(`/networks/${encodeURIComponent(net.name)}/action`, { action: 'route-add', destination: routeDrafts[net.name]?.trim() }, 'Route added'); routeDrafts[net.name] = ''"
									/>
								</div>
								<div class="grid gap-2 sm:grid-cols-[1fr_auto]">
									<TextInput v-model="fwDrafts[net.name]" placeholder="allow tcp 443 to 0.0.0.0/0" />
									<Button
										size="sm"
										label="Add FW Rule"
										:disabled="!fwDrafts[net.name]?.trim()"
										@click="postJson(`/networks/${encodeURIComponent(net.name)}/action`, { action: 'fw-add', rule: fwDrafts[net.name]?.trim() }, 'Firewall rule added'); fwDrafts[net.name] = ''"
									/>
								</div>
							</div>
						</div>
					</div>
				</div>

				<!-- Tab 2: TAP & Bridges -->
				<div v-else-if="activeTab === 'taps'" class="grid gap-4 md:grid-cols-2">
					<div class="rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-3">
						<h3 class="text-base-semibold text-ink-gray-9">TAP Devices (koto network tap)</h3>
						<div class="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
							<TextInput v-model="tapName" placeholder="tap-custom-0" />
							<TextInput v-model="tapBridge" placeholder="br-koto0" />
							<Button
								size="sm"
								variant="solid"
								label="Create"
								:disabled="!tapName.trim()"
								@click="postJson('/taps', { name: tapName.trim(), bridge: tapBridge.trim() }, 'TAP device created'); tapName = ''"
							/>
						</div>
						<ul class="divide-y divide-outline-gray-1">
							<li v-for="t in data.tap_devices" :key="t.name" class="flex items-center justify-between py-2 text-xs">
								<div>
									<span class="font-mono font-semibold text-ink-gray-9">{{ t.name }}</span>
									<span class="ml-2 text-ink-gray-5">bridge {{ t.bridge }} · {{ t.attached_vm || 'unassigned' }}</span>
								</div>
								<div class="flex items-center gap-2">
									<Badge :label="t.status" :theme="t.status === 'UP' ? 'green' : 'gray'" />
									<Button size="sm" variant="ghost" theme="red" icon="lucide-trash-2" @click="delPath(`/taps/${encodeURIComponent(t.name)}`, 'TAP deleted')" />
								</div>
							</li>
						</ul>
					</div>

					<div class="rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-3">
						<h3 class="text-base-semibold text-ink-gray-9">Linux Bridges (koto network bridge)</h3>
						<div class="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
							<TextInput v-model="bridgeName" placeholder="br-koto2" />
							<TextInput v-model="bridgeCidr" placeholder="172.27.0.1/24" />
							<Button
								size="sm"
								variant="solid"
								label="Create"
								:disabled="!bridgeName.trim()"
								@click="postJson('/bridges', { name: bridgeName.trim(), cidr: bridgeCidr.trim() }, 'Bridge created'); bridgeName = ''"
							/>
						</div>
						<ul class="divide-y divide-outline-gray-1">
							<li v-for="b in data.bridges" :key="b.name" class="flex items-center justify-between py-2 text-xs">
								<div>
									<span class="font-mono font-semibold text-ink-gray-9">{{ b.name }}</span>
									<span class="ml-2 font-mono text-ink-gray-5">{{ b.cidr }}</span>
								</div>
								<Button size="sm" variant="ghost" theme="red" icon="lucide-trash-2" @click="delPath(`/bridges/${encodeURIComponent(b.name)}`, 'Bridge deleted')" />
							</li>
						</ul>
					</div>
				</div>

				<!-- Tab 3: Policies & Groups -->
				<div v-else-if="activeTab === 'policies'" class="space-y-4">
					<div class="rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-3">
						<h3 class="text-base-semibold text-ink-gray-9">Network Policies (koto network policy)</h3>
						<div class="grid gap-2 sm:grid-cols-[1fr_160px_auto]">
							<TextInput v-model="policyName" placeholder="zero-trust-db" />
							<Select
								v-model="policyDefault"
								:options="[
									{ label: 'Default Deny', value: 'deny' },
									{ label: 'Default Allow', value: 'allow' },
								]"
							/>
							<Button
								size="sm"
								variant="solid"
								label="Create Policy"
								:disabled="!policyName.trim()"
								@click="postJson('/policies', { name: policyName.trim(), default_action: policyDefault }, 'Policy created'); policyName = ''"
							/>
						</div>

						<div class="space-y-3 pt-2">
							<div
								v-for="pol in data.policies"
								:key="pol.name"
								class="rounded-4 border border-outline-gray-1 bg-surface-gray-1/40 p-3 space-y-2.5"
							>
								<div class="flex flex-wrap items-center justify-between gap-2">
									<div class="flex items-center gap-2">
										<span class="font-mono text-sm font-semibold text-ink-gray-9">{{ pol.name }}</span>
										<Badge :label="`default: ${pol.default_action}`" :theme="pol.default_action === 'deny' ? 'orange' : 'green'" />
										<span v-if="pol.attached_networks.length" class="text-p-xs text-ink-gray-6">
											attached: {{ pol.attached_networks.join(', ') }}
										</span>
									</div>
									<Button
										size="sm"
										variant="ghost"
										theme="red"
										icon="lucide-trash-2"
										@click="delPath(`/policies/${encodeURIComponent(pol.name)}`, 'Policy deleted')"
									/>
								</div>
								<div class="flex flex-wrap gap-1.5">
									<span
										v-for="r in pol.rules"
										:key="r.id"
										class="inline-flex items-center gap-1.5 rounded-4 border border-outline-gray-2 bg-surface-base px-2 py-1 font-mono text-xs"
									>
										{{ r.rule }}
										<button type="button" class="text-ink-red-6" @click="postJson(`/policies/${encodeURIComponent(pol.name)}/action`, { action: 'rule-rm', id: r.id }, 'Rule removed')">×</button>
									</span>
								</div>
								<div class="grid gap-2 md:grid-cols-2">
									<div class="flex gap-2">
										<TextInput v-model="policyRuleDrafts[pol.name]" class="flex-1" placeholder="allow tcp 5432 to 172.24.0.0/24" />
										<Button
											size="sm"
											label="Add Rule"
											:disabled="!policyRuleDrafts[pol.name]?.trim()"
											@click="postJson(`/policies/${encodeURIComponent(pol.name)}/action`, { action: 'rule-add', rule: policyRuleDrafts[pol.name]?.trim() }, 'Rule added'); policyRuleDrafts[pol.name] = ''"
										/>
									</div>
									<div v-if="networkOptions.length" class="flex gap-2">
										<Select v-model="policyNetDraft[pol.name]" class="flex-1" :options="networkOptions" placeholder="Select network…" />
										<Button
											size="sm"
											label="Attach"
											:disabled="!policyNetDraft[pol.name]"
											@click="postJson(`/policies/${encodeURIComponent(pol.name)}/action`, { action: 'attach', network: policyNetDraft[pol.name] }, 'Policy attached')"
										/>
									</div>
								</div>
							</div>
						</div>
					</div>

					<div class="rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-3">
						<h3 class="text-base-semibold text-ink-gray-9">Network Groups (koto network group)</h3>
						<div class="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
							<TextInput v-model="groupName" placeholder="backend-workers" />
							<Select v-model="groupVmId" :options="vmOptions" />
							<Button
								size="sm"
								variant="solid"
								label="Create Group"
								:disabled="!groupName.trim()"
								@click="postJson('/network-groups', { name: groupName.trim(), vms: groupVmId ? [groupVmId] : [] }, 'Network group created'); groupName = ''"
							/>
						</div>
						<ul class="divide-y divide-outline-gray-1">
							<li v-for="g in data.groups" :key="g.name" class="flex items-center justify-between py-2 text-sm">
								<div>
									<span class="font-mono font-semibold text-ink-gray-9">{{ g.name }}</span>
									<span class="ml-2 font-mono text-xs text-ink-gray-6">VMs: {{ g.vms.join(', ') || 'none' }}</span>
								</div>
								<Button size="sm" variant="ghost" theme="red" icon="lucide-trash-2" @click="delPath(`/network-groups/${encodeURIComponent(g.name)}`, 'Group removed')" />
							</li>
						</ul>
					</div>
				</div>

				<!-- Tab 4: Published Ports -->
				<div v-else-if="activeTab === 'ports'" class="rounded-5 border border-outline-gray-1 bg-surface-base overflow-hidden">
					<table class="w-full text-left text-p-sm">
						<thead class="border-b border-outline-gray-1 bg-surface-gray-1 text-p-xs-medium text-ink-gray-5">
							<tr>
								<th class="px-3.5 py-2.5">VM</th>
								<th class="px-3.5 py-2.5">Host -> Guest</th>
								<th class="px-3.5 py-2.5">Protocol</th>
								<th class="px-3.5 py-2.5">Status</th>
								<th class="px-3.5 py-2.5 text-right">Actions</th>
							</tr>
						</thead>
						<tbody class="divide-y divide-outline-gray-1">
							<tr v-for="p in data.ports" :key="p.id">
								<td class="px-3.5 py-2.5 font-mono text-xs text-ink-gray-9">{{ p.vm_id }}</td>
								<td class="px-3.5 py-2.5 font-mono text-xs text-ink-gray-8">{{ p.host_ip }}:{{ p.host_port }} -> {{ p.guest_port }}</td>
								<td class="px-3.5 py-2.5 font-mono text-xs uppercase text-ink-gray-6">{{ p.protocol }}</td>
								<td class="px-3.5 py-2.5">
									<Badge :label="p.active ? 'Listening' : 'Inactive'" :theme="p.active ? 'green' : 'gray'" />
								</td>
								<td class="px-3.5 py-2.5 text-right">
									<Button
										size="sm"
										variant="ghost"
										theme="red"
										icon="lucide-trash-2"
										@click="delPath(`/ports/${encodeURIComponent(p.id)}`, 'Port rule removed')"
									/>
								</td>
							</tr>
						</tbody>
					</table>
				<div class="space-y-3 border-t border-outline-gray-1 p-4">
					<p class="text-base-medium text-ink-gray-8">Port forwards</p>
					<p class="text-p-xs text-ink-gray-6">A forward binds a local address and relays to the VM. It is distinct from a published port.</p>
					<div class="grid gap-2 sm:grid-cols-[1fr_1fr_1fr_1fr_auto]">
						<Select v-model="portVmId" :options="vmOptions" />
						<TextInput v-model="fwdBind" placeholder="127.0.0.1" />
						<TextInput v-model="fwdLocal" placeholder="Local port" />
						<TextInput v-model="fwdRemote" placeholder="Remote port" />
						<Button size="sm" variant="solid" label="Forward" @click="createForward" />
					</div>
					<ul v-if="forwards.length" class="space-y-1 font-mono text-xs text-ink-gray-7">
						<li v-for="f in forwards" :key="f.id" class="flex flex-wrap items-center gap-2">
							<span>{{ f.bind_address }}:{{ f.local_port }} -&gt; {{ f.target_host }}:{{ f.remote_port }}/{{ f.protocol }} · {{ f.vm_id }} · {{ f.status }}</span>
							<Button v-if="f.status === 'active'" size="sm" variant="ghost" theme="red" label="Close" @click="closeForward(f.id)" />
						</li>
					</ul>
					<p v-else class="text-p-sm text-ink-gray-6">No port forwards yet.</p>
				</div>
				</div>
			</template>
		</div>

		<!-- Create Network Dialog -->
		<Dialog v-model="netOpen" :options="{ title: 'Create Virtual Network', size: 'md' }">
			<template #body-content>
				<div class="space-y-3">
					<div>
						<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Network name</label>
						<TextInput v-model="netName" placeholder="app-mesh" />
					</div>
					<div>
						<label class="mb-1 block text-p-sm-medium text-ink-gray-7">CIDR subnet</label>
						<TextInput v-model="netSubnet" placeholder="172.26.0.0/24" />
					</div>
					<div>
						<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Bridge device (optional)</label>
						<TextInput v-model="netBridge" placeholder="br-app" />
					</div>
				</div>
			</template>
			<template #actions>
				<div class="flex justify-end gap-2">
					<Button label="Cancel" @click="netOpen = false" />
					<Button variant="solid" label="Create Network" @click="createNetwork" />
				</div>
			</template>
		</Dialog>

		<!-- Publish Port Dialog -->
		<Dialog v-model="portOpen" :options="{ title: 'Publish Host Port to VM', size: 'md' }">
			<template #body-content>
				<div class="space-y-3">
					<div>
						<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Virtual Machine</label>
						<Select v-model="portVmId" :options="vmOptions" />
					</div>
					<div class="grid gap-3 sm:grid-cols-3">
						<div>
							<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Host port</label>
							<TextInput v-model="hostPort" />
						</div>
						<div>
							<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Guest port</label>
							<TextInput v-model="guestPort" />
						</div>
						<div>
							<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Protocol</label>
							<Select v-model="portProto" :options="[{ label: 'TCP', value: 'tcp' }, { label: 'UDP', value: 'udp' }]" />
						</div>
					</div>
				</div>
			</template>
			<template #actions>
				<div class="flex justify-end gap-2">
					<Button label="Cancel" @click="portOpen = false" />
					<Button variant="solid" label="Publish Port" @click="createPort" />
				</div>
			</template>
		</Dialog>
	</ScrollArea>
</template>
