<script setup lang="ts">
import {
	Alert,
	Badge,
	Button,
	Select,
	Skeleton,
	Switch,
	Textarea,
	TextInput,
} from 'frappe-ui'
import { computed, onMounted, ref, watch } from 'vue'
import { kotoApi } from '@/api/kotoV1'
import SettingsSection from '@/components/common/SettingsSection.vue'
import { errorToast, successToast } from '@/lib/feedback'

interface VmExtendedConfig {
	locked: boolean
	restart_policy: 'always' | 'on-failure' | 'never'
	firecracker_version: string
	api_sock: string
	pid: number | null
	boot_args: string
	machine_config: {
		vcpu_count: number
		mem_size_mib: number
		smt: boolean
		cpu_template: 'None' | 'C3' | 'T2' | 'T2S' | 'T2CL' | 'T2A' | 'V1N1'
		huge_pages: 'None' | '2M' | 'Snapshot' | 'Transparent'
		track_dirty_pages: boolean
		pcie_hotplug_ports: number
	}
	vsock: {
		enabled: boolean
		vsock_id: string
		guest_cid: number
		uds_path: string
		dmb_size_mib: number
	}
	mmds: {
		enabled: boolean
		version: 'V1' | 'V2'
		ipv4_address: string
		disable_host_get: boolean
		data: Record<string, unknown>
	}
	balloon: {
		enabled: boolean
		amount_mib: number
		deflate_on_oom: boolean
		stats_polling_interval_s: number
		hinting_active: boolean
		reporting_enabled: boolean
	}
	entropy: { enabled: boolean }
	serial: { enabled: boolean; output_path: string; rate_size: number; rate_refill_ms: number }
	logger: { level: 'Error' | 'Warning' | 'Info' | 'Debug' }
	hotplug_memory: { enabled: boolean; total_size_mib: number; block_size_mib: number }
	enclave: { enabled: boolean; cpu_pool_size: number; image_path: string }
	pmem: { id: string; path_on_host: string; root_device: boolean; read_only: boolean }[]
	device_passthrough: { id: string; sbdf: string; dmb_size_mib: number }[]
}

interface VmDetailsPayload {
	vm: { resource_id: string; title: string; status: string; kernel_id: string }
	config: VmExtendedConfig
	kernels: { name: string; version: string }[]
}

interface Props {
	resourceId: string
}

const props = defineProps<Props>()
const emit = defineEmits<{ changed: [] }>()

const data = ref<VmDetailsPayload | null>(null)
const loading = ref(true)
const error = ref('')
const saving = ref(false)

// Form drafts
const vcpuCount = ref('2')
const memMib = ref('4096')
const smt = ref(false)
const cpuTemplate = ref<'None' | 'C3' | 'T2' | 'T2S' | 'T2CL' | 'T2A' | 'V1N1'>('None')
const hugePages = ref<'None' | '2M' | 'Snapshot' | 'Transparent'>('None')
const trackDirty = ref(false)
const pcieHotplugPorts = ref('2')

const kernelId = ref('vmlinux-6.6.58')
const bootArgs = ref('')

const balloonEnabled = ref(false)
const balloonMib = ref('0')
const balloonDeflate = ref(true)
const balloonHinting = ref(false)
const balloonReporting = ref(false)
const balloonStats = ref<Record<string, unknown> | null>(null)

const hotplugEnabled = ref(false)
const hotplugTotalMib = ref('0')
const hotplugBlockMib = ref('128')

const vsockEnabled = ref(true)
const vsockCid = ref('101')
const vsockUds = ref('')
const vsockDmb = ref('0')

const mmdsEnabled = ref(true)
const mmdsVersion = ref<'V1' | 'V2'>('V2')
const mmdsDisableHostGet = ref(false)
const mmdsJson = ref('{}')

const entropyEnabled = ref(true)
const serialEnabled = ref(true)
const loggerLevel = ref<'Error' | 'Warning' | 'Info' | 'Debug'>('Info')

const enclaveEnabled = ref(false)
const enclaveCpus = ref('2')
const enclaveImage = ref('/var/lib/koto/enclaves/nitro.eif')

// Pmem & Passthrough drafts
const pmemId = ref('pmem-0')
const pmemPath = ref('/var/lib/koto/pmem/data.img')
const devId = ref('gpu-0')
const devSbdf = ref('0000:01:00.0')
const devDmb = ref('0')

// Raw Firecracker API Console
const rawMethod = ref<'GET' | 'PUT' | 'PATCH'>('GET')
const rawPath = ref('/machine-config')
const rawAllowWrite = ref(false)
const rawOutput = ref('')
const rawBusy = ref(false)

function hydrate(payload: VmDetailsPayload) {
	const c = payload.config
	vcpuCount.value = String(c.machine_config.vcpu_count)
	memMib.value = String(c.machine_config.mem_size_mib)
	smt.value = c.machine_config.smt
	cpuTemplate.value = c.machine_config.cpu_template
	hugePages.value = c.machine_config.huge_pages
	trackDirty.value = c.machine_config.track_dirty_pages
	pcieHotplugPorts.value = String(c.machine_config.pcie_hotplug_ports)

	kernelId.value = payload.vm.kernel_id || payload.kernels[0]?.name || 'vmlinux-6.6.58'
	bootArgs.value = c.boot_args

	balloonEnabled.value = c.balloon.enabled
	balloonMib.value = String(c.balloon.amount_mib)
	balloonDeflate.value = c.balloon.deflate_on_oom
	balloonHinting.value = c.balloon.hinting_active
	balloonReporting.value = c.balloon.reporting_enabled

	hotplugEnabled.value = c.hotplug_memory.enabled
	hotplugTotalMib.value = String(c.hotplug_memory.total_size_mib)
	hotplugBlockMib.value = String(c.hotplug_memory.block_size_mib)

	vsockEnabled.value = c.vsock.enabled
	vsockCid.value = String(c.vsock.guest_cid)
	vsockUds.value = c.vsock.uds_path
	vsockDmb.value = String(c.vsock.dmb_size_mib)

	mmdsEnabled.value = c.mmds.enabled
	mmdsVersion.value = c.mmds.version
	mmdsDisableHostGet.value = c.mmds.disable_host_get
	mmdsJson.value = JSON.stringify(c.mmds.data, null, 2)

	entropyEnabled.value = c.entropy.enabled
	serialEnabled.value = c.serial.enabled
	loggerLevel.value = c.logger.level

	enclaveEnabled.value = c.enclave.enabled
	enclaveCpus.value = String(c.enclave.cpu_pool_size)
	enclaveImage.value = c.enclave.image_path || '/var/lib/koto/enclaves/nitro.eif'
}

async function load() {
	loading.value = true
	error.value = ''
	try {
		const res = await kotoApi<VmDetailsPayload>(`/vms/${encodeURIComponent(props.resourceId)}/details`)
		data.value = res
		hydrate(res)
	} catch (e) {
		error.value = e instanceof Error ? e.message : 'Failed to load Firecracker config'
	} finally {
		loading.value = false
	}
}

onMounted(load)
watch(() => props.resourceId, load)

const kernelOptions = computed(() =>
	(data.value?.kernels || []).map((k) => ({
		label: `${k.name} (${k.version})`,
		value: k.name,
	})),
)

async function saveConfig() {
	let parsedMmds: Record<string, unknown> = {}
	try {
		parsedMmds = JSON.parse(mmdsJson.value || '{}')
	} catch {
		errorToast('MMDS payload must be valid JSON')
		return
	}

	saving.value = true
	try {
		await kotoApi(`/vms/${encodeURIComponent(props.resourceId)}/firecracker`, {
			method: 'PUT',
			body: {
				kernel_id: kernelId.value,
				boot_args: bootArgs.value.trim(),
				machine_config: {
					vcpu_count: Number(vcpuCount.value || 2),
					mem_size_mib: Number(memMib.value || 4096),
					smt: smt.value,
					cpu_template: cpuTemplate.value,
					huge_pages: hugePages.value,
					track_dirty_pages: trackDirty.value,
					pcie_hotplug_ports: Number(pcieHotplugPorts.value || 0),
				},
				balloon: {
					enabled: balloonEnabled.value,
					amount_mib: Number(balloonMib.value || 0),
					deflate_on_oom: balloonDeflate.value,
					hinting_active: balloonHinting.value,
					reporting_enabled: balloonReporting.value,
				},
				hotplug_memory: {
					enabled: hotplugEnabled.value,
					total_size_mib: Number(hotplugTotalMib.value || 0),
					block_size_mib: Number(hotplugBlockMib.value || 128),
				},
				vsock: {
					enabled: vsockEnabled.value,
					guest_cid: Number(vsockCid.value || 100),
					uds_path: vsockUds.value.trim(),
					dmb_size_mib: Number(vsockDmb.value || 0),
				},
				mmds: {
					enabled: mmdsEnabled.value,
					version: mmdsVersion.value,
					disable_host_get: mmdsDisableHostGet.value,
					data: parsedMmds,
				},
				entropy: { enabled: entropyEnabled.value },
				serial: { enabled: serialEnabled.value },
				logger: { level: loggerLevel.value },
				enclave: {
					enabled: enclaveEnabled.value,
					cpu_pool_size: Number(enclaveCpus.value || 0),
					image_path: enclaveImage.value.trim(),
				},
			},
		})
		await load()
		emit('changed')
		successToast('Firecracker v1.19.0-dev configuration saved')
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to save configuration')
	} finally {
		saving.value = false
	}
}

async function addPmem() {
	try {
		await kotoApi(`/vms/${encodeURIComponent(props.resourceId)}/pmem`, {
			method: 'POST',
			body: { id: pmemId.value.trim(), path_on_host: pmemPath.value.trim(), read_only: false },
		})
		await load()
		successToast('Pmem device attached')
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to add pmem')
	}
}

async function removePmem(id: string) {
	try {
		await kotoApi(`/vms/${encodeURIComponent(props.resourceId)}/pmem/${encodeURIComponent(id)}`, {
			method: 'DELETE',
		})
		await load()
		successToast(`Detached pmem ${id}`)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to detach pmem')
	}
}

async function addPassthrough() {
	try {
		await kotoApi(`/vms/${encodeURIComponent(props.resourceId)}/passthrough`, {
			method: 'POST',
			body: { id: devId.value.trim(), sbdf: devSbdf.value.trim(), dmb_size_mib: Number(devDmb.value || 0) },
		})
		await load()
		successToast('VFIO PCI passthrough attached')
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to attach passthrough device')
	}
}

async function removePassthrough(id: string) {
	try {
		await kotoApi(`/vms/${encodeURIComponent(props.resourceId)}/passthrough/${encodeURIComponent(id)}`, {
			method: 'DELETE',
		})
		await load()
		successToast(`Detached PCI device ${id}`)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to detach device')
	}
}

async function runFcAction(fcAction: 'InstanceStart' | 'FlushMetrics' | 'SendCtrlAltDel') {
	try {
		await kotoApi(`/vms/${encodeURIComponent(props.resourceId)}/lifecycle`, {
			method: 'POST',
			body: { action: 'fc-action', fc_action: fcAction },
		})
		successToast(`Sent Firecracker PUT /actions -> ${fcAction}`)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Firecracker action failed')
	}
}

async function runRawApi() {
	rawBusy.value = true
	rawOutput.value = ''
	try {
		const res = await kotoApi<{ status_code: number; response: unknown }>(
			`/vms/${encodeURIComponent(props.resourceId)}/api-raw`,
			{
				method: 'POST',
				body: {
					method: rawMethod.value,
					path: rawPath.value.trim(),
					allow_write: rawAllowWrite.value,
				},
			},
		)
		rawOutput.value = JSON.stringify(res, null, 2)
	} catch (e) {
		rawOutput.value = e instanceof Error ? e.message : 'Raw API request failed'
	} finally {
		rawBusy.value = false
	}
}

async function fetchBalloonStats() {
	try {
		balloonStats.value = await kotoApi<Record<string, unknown>>(
			`/vms/${encodeURIComponent(props.resourceId)}/balloon/stats`,
			{ method: 'POST' },
		)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Could not fetch balloon statistics')
	}
}

async function toggleHinting(action: 'start' | 'stop') {
	try {
		await kotoApi(`/vms/${encodeURIComponent(props.resourceId)}/balloon/hinting/${action}`, { method: 'POST' })
		await load()
		successToast(action === 'start' ? 'Free-page hinting started' : 'Free-page hinting stopped')
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to toggle hinting')
	}
}

async function exportVmConfig() {
	try {
		const cfg = await kotoApi(`/vms/${encodeURIComponent(props.resourceId)}/config`)
		const blob = new Blob([JSON.stringify(cfg, null, 2) + '\n'], { type: 'application/json' })
		const url = URL.createObjectURL(blob)
		const a = document.createElement('a')
		a.href = url
		a.download = `${props.resourceId}-firecracker-config.json`
		a.click()
		URL.revokeObjectURL(url)
		successToast('Exported Firecracker VM JSON configuration')
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Config export failed')
	}
}
</script>

<template>
	<div v-if="loading && !data" class="space-y-4">
		<Skeleton class="h-32 rounded-6" />
		<Skeleton class="h-44 rounded-6" />
	</div>

	<Alert
		v-else-if="error && !data"
		theme="red"
		title="Could not load Firecracker details"
		:description="error"
		:primary-action="{ label: 'Retry', onClick: load }"
	/>

	<div v-else-if="data" class="divide-y divide-outline-gray-1">
		<div v-if="data.config.locked" class="pb-4">
			<Alert
				theme="amber"
				title="VM configuration is locked (koto vm lock)"
				description="Unlock this VM under Settings -> MicroVM Lifecycle before modifying Firecracker devices or machine specs."
			/>
		</div>

		<!-- Machine Config & Boot Source -->
		<SettingsSection
			title="Machine Config & Boot Source"
			description="Firecracker /machine-config and /boot-source parameters (v1.19.0-dev). Pre-boot fields require stopping a Running VM."
		>
			<template #actions>
				<div class="flex items-center gap-2">
					<Button variant="outline" icon-left="lucide-download" label="Export Config" @click="exportVmConfig" />
					<Button variant="solid" label="Save Firecracker Config" :disabled="data.config.locked" :loading="saving" @click="saveConfig" />
				</div>
			</template>

			<div class="space-y-4 rounded-5 border border-outline-gray-1 bg-surface-base p-4">
				<div class="flex flex-wrap items-center gap-3 rounded-4 border border-outline-gray-1 bg-surface-gray-1/60 px-3 py-2 font-mono text-xs text-ink-gray-7">
					<span>instance={{ data.vm.resource_id }}</span>
					<span>state={{ data.vm.status }}</span>
					<span>vmm={{ data.config.firecracker_version }}</span>
					<span v-if="data.config.pid">pid={{ data.config.pid }}</span>
					<span>sock={{ data.config.api_sock }}</span>
				</div>

				<div class="grid gap-3 sm:grid-cols-3">
					<div>
						<label class="mb-1 block text-p-xs-medium text-ink-gray-6">vCPU count</label>
						<TextInput v-model="vcpuCount" />
					</div>
					<div>
						<label class="mb-1 block text-p-xs-medium text-ink-gray-6">Memory (MiB)</label>
						<TextInput v-model="memMib" />
					</div>
					<div>
						<label class="mb-1 block text-p-xs-medium text-ink-gray-6">CPU Template</label>
						<Select
							v-model="cpuTemplate"
							:options="['None', 'C3', 'T2', 'T2S', 'T2CL', 'T2A', 'V1N1'].map((v) => ({ label: v, value: v }))"
						/>
					</div>
				</div>

				<div class="grid gap-3 sm:grid-cols-3">
					<div>
						<label class="mb-1 block text-p-xs-medium text-ink-gray-6">Huge pages</label>
						<Select
							v-model="hugePages"
							:options="[
								{ label: 'None', value: 'None' },
								{ label: '2M', value: '2M' },
								{ label: 'Snapshot', value: 'Snapshot' },
								{ label: 'Transparent', value: 'Transparent' },
							]"
						/>
					</div>
					<div>
						<label class="mb-1 block text-p-xs-medium text-ink-gray-6">PCIe Hotplug Ports</label>
						<TextInput v-model="pcieHotplugPorts" />
					</div>
					<div>
						<label class="mb-1 block text-p-xs-medium text-ink-gray-6">Kernel</label>
						<Select v-model="kernelId" :options="kernelOptions" />
					</div>
				</div>

				<div class="flex flex-wrap gap-6 pt-1">
					<Switch v-model="smt" label="Enable SMT (hyperthreading)" />
					<Switch v-model="trackDirty" label="Track dirty pages (diff snapshots)" />
					<Switch v-model="entropyEnabled" label="Virtio-rng entropy device" />
					<Switch v-model="serialEnabled" label="Serial console log" />
				</div>

				<div class="grid gap-3 sm:grid-cols-[1fr_180px]">
					<div>
						<label class="mb-1 block text-p-xs-medium text-ink-gray-6">Kernel Boot Args</label>
						<TextInput v-model="bootArgs" class="font-mono text-xs" />
					</div>
					<div>
						<label class="mb-1 block text-p-xs-medium text-ink-gray-6">VMM Logger Level</label>
						<Select
							v-model="loggerLevel"
							:options="['Error', 'Warning', 'Info', 'Debug'].map((l) => ({ label: l, value: l }))"
						/>
					</div>
				</div>
			</div>
		</SettingsSection>

		<!-- Balloon, Hotplug Memory & Enclave -->
		<SettingsSection
			title="Balloon, Hotplug Memory & Enclave"
			description="Configure virtio-balloon hinting/reporting, virtio-mem hotplug capacity, and Firecracker v1.19.0-dev enclave pool."
		>
			<div class="grid gap-4 md:grid-cols-2">
				<div class="rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-3">
					<div class="flex items-center justify-between">
						<span class="text-base-semibold text-ink-gray-9">Memory Balloon (/balloon)</span>
						<Switch v-model="balloonEnabled" />
					</div>
					<div class="grid gap-2 sm:grid-cols-2">
						<div>
							<label class="mb-1 block text-p-xs text-ink-gray-6">Target balloon (MiB)</label>
							<TextInput v-model="balloonMib" />
						</div>
					</div>
					<div class="space-y-2 pt-1">
						<Switch v-model="balloonDeflate" label="Deflate on OOM" />
						<Switch v-model="balloonHinting" label="Free-page hinting active (1.19.0-dev)" />
						<Switch v-model="balloonReporting" label="Free-page reporting enabled" />
					</div>
					<div class="flex flex-wrap gap-2 border-t border-outline-gray-1 pt-2">
						<Button size="sm" variant="outline" label="Fetch Stats" @click="fetchBalloonStats" />
						<Button
							size="sm"
							variant="outline"
							:label="data.config.balloon.hinting_active ? 'Stop Hinting' : 'Start Hinting'"
							@click="toggleHinting(data.config.balloon.hinting_active ? 'stop' : 'start')"
						/>
					</div>
					<pre
						v-if="balloonStats"
						class="overflow-x-auto rounded-4 border border-outline-gray-1 bg-surface-gray-1 p-2 font-mono text-xs text-ink-gray-8"
					>{{ JSON.stringify(balloonStats, null, 2) }}</pre>
				</div>

				<div class="space-y-4">
					<div class="rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-3">
						<div class="flex items-center justify-between">
							<span class="text-base-semibold text-ink-gray-9">Hotplug Memory (/hotplug/memory)</span>
							<Switch v-model="hotplugEnabled" />
						</div>
						<div class="grid gap-2 sm:grid-cols-2">
							<div>
								<label class="mb-1 block text-p-xs text-ink-gray-6">Total hotplug size (MiB)</label>
								<TextInput v-model="hotplugTotalMib" />
							</div>
							<div>
								<label class="mb-1 block text-p-xs text-ink-gray-6">Block size (MiB)</label>
								<TextInput v-model="hotplugBlockMib" />
							</div>
						</div>
					</div>

					<div class="rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-3">
						<div class="flex items-center justify-between">
							<span class="text-base-semibold text-ink-gray-9">Confidential Enclave (/enclave)</span>
							<Switch v-model="enclaveEnabled" />
						</div>
						<div class="grid gap-2 sm:grid-cols-[120px_1fr]">
							<div>
								<label class="mb-1 block text-p-xs text-ink-gray-6">CPU pool</label>
								<TextInput v-model="enclaveCpus" />
							</div>
							<div>
								<label class="mb-1 block text-p-xs text-ink-gray-6">Enclave EIF image path</label>
								<TextInput v-model="enclaveImage" />
							</div>
						</div>
					</div>
				</div>
			</div>
		</SettingsSection>

		<!-- Vsock & MMDS -->
		<SettingsSection
			title="Vsock & MMDS Metadata"
			description="Host-guest vsock CID and Microvm Metadata Service (MMDS V1/V2) with host GET protection."
		>
			<div class="grid gap-4 md:grid-cols-2">
				<div class="rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-3">
					<div class="flex items-center justify-between">
						<span class="text-base-semibold text-ink-gray-9">Vsock (/vsock)</span>
						<Switch v-model="vsockEnabled" />
					</div>
					<div class="grid gap-2 sm:grid-cols-2">
						<div>
							<label class="mb-1 block text-p-xs text-ink-gray-6">Guest CID</label>
							<TextInput v-model="vsockCid" />
						</div>
						<div>
							<label class="mb-1 block text-p-xs text-ink-gray-6">DMB buffer (MiB)</label>
							<TextInput v-model="vsockDmb" />
						</div>
					</div>
					<div>
						<label class="mb-1 block text-p-xs text-ink-gray-6">UDS socket path</label>
						<TextInput v-model="vsockUds" class="font-mono text-xs" />
					</div>
				</div>

				<div class="rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-3">
					<div class="flex items-center justify-between">
						<span class="text-base-semibold text-ink-gray-9">MMDS (/mmds)</span>
						<Switch v-model="mmdsEnabled" />
					</div>
					<div class="grid gap-2 sm:grid-cols-2">
						<div>
							<label class="mb-1 block text-p-xs text-ink-gray-6">MMDS Version</label>
							<Select v-model="mmdsVersion" :options="[{ label: 'V2 (Token required)', value: 'V2' }, { label: 'V1', value: 'V1' }]" />
						</div>
						<div class="flex items-end pb-1.5">
							<Switch v-model="mmdsDisableHostGet" label="Disable host GET" />
						</div>
					</div>
					<Textarea v-model="mmdsJson" :rows="4" class="font-mono text-xs" />
				</div>
			</div>
		</SettingsSection>

		<!-- Pmem & PCI Passthrough -->
		<SettingsSection
			title="Pmem & PCI Device Passthrough"
			description="Attach persistent NVDIMM (/pmem) or VFIO PCIe passthrough devices (/device-passthrough)."
		>
			<div class="grid gap-4 md:grid-cols-2">
				<div class="rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-3">
					<h3 class="text-base-semibold text-ink-gray-9">Pmem Devices (/pmem)</h3>
					<div class="grid gap-2 sm:grid-cols-[100px_1fr_auto]">
						<TextInput v-model="pmemId" placeholder="pmem-0" />
						<TextInput v-model="pmemPath" placeholder="/var/lib/koto/pmem/data.img" />
						<Button size="sm" label="Attach" @click="addPmem" />
					</div>
					<ul v-if="data.config.pmem.length" class="divide-y divide-outline-gray-1 text-xs">
						<li v-for="p in data.config.pmem" :key="p.id" class="flex items-center justify-between py-2">
							<span class="font-mono text-ink-gray-8">{{ p.id }} -> {{ p.path_on_host }}</span>
							<Button size="sm" variant="ghost" theme="red" label="Detach" @click="removePmem(p.id)" />
						</li>
					</ul>
					<p v-else class="text-p-xs text-ink-gray-5">No pmem devices attached.</p>
				</div>

				<div class="rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-3">
					<h3 class="text-base-semibold text-ink-gray-9">PCI Passthrough (/device-passthrough)</h3>
					<div class="grid gap-2 sm:grid-cols-[90px_1fr_auto]">
						<TextInput v-model="devId" placeholder="gpu-0" />
						<TextInput v-model="devSbdf" placeholder="0000:01:00.0" />
						<Button size="sm" label="Attach" @click="addPassthrough" />
					</div>
					<ul v-if="data.config.device_passthrough.length" class="divide-y divide-outline-gray-1 text-xs">
						<li v-for="d in data.config.device_passthrough" :key="d.id" class="flex items-center justify-between py-2">
							<span class="font-mono text-ink-gray-8">{{ d.id }} ({{ d.sbdf }})</span>
							<Button size="sm" variant="ghost" theme="red" label="Detach" @click="removePassthrough(d.id)" />
						</li>
					</ul>
					<p v-else class="text-p-xs text-ink-gray-5">No VFIO PCI devices attached.</p>
				</div>
			</div>
		</SettingsSection>

		<!-- Firecracker Actions & Raw API Console -->
		<SettingsSection
			title="Firecracker Actions & Raw Socket API"
			description="Dispatch low-level Firecracker API calls over the VM socket (koto vm fc / koto vm api raw)."
		>
			<div class="space-y-4 rounded-5 border border-outline-gray-1 bg-surface-base p-4">
				<div class="flex flex-wrap items-center justify-between gap-2">
					<div class="flex items-center gap-2 text-xs">
						<span class="text-ink-gray-6">Socket:</span>
						<span class="font-mono text-ink-gray-9">{{ data.config.api_sock }}</span>
						<Badge :label="data.config.firecracker_version" theme="blue" />
					</div>
					<div class="flex flex-wrap gap-2">
						<Button size="sm" variant="outline" label="InstanceStart" @click="runFcAction('InstanceStart')" />
						<Button size="sm" variant="outline" label="FlushMetrics" @click="runFcAction('FlushMetrics')" />
						<Button size="sm" variant="outline" label="SendCtrlAltDel" @click="runFcAction('SendCtrlAltDel')" />
					</div>
				</div>

				<div class="grid gap-2 sm:grid-cols-[110px_1fr_auto] sm:items-center">
					<Select
						v-model="rawMethod"
						:options="[
							{ label: 'GET', value: 'GET' },
							{ label: 'PUT', value: 'PUT' },
							{ label: 'PATCH', value: 'PATCH' },
						]"
					/>
					<TextInput v-model="rawPath" class="font-mono text-xs" placeholder="/machine-config" />
					<Button size="sm" variant="solid" label="Execute Raw API" :loading="rawBusy" @click="runRawApi" />
				</div>
				<Switch v-if="rawMethod !== 'GET'" v-model="rawAllowWrite" label="Confirm write operation (--allow-write)" />

				<pre
					v-if="rawOutput"
					class="overflow-x-auto rounded-4 border border-outline-gray-1 bg-surface-gray-1 p-3 font-mono text-xs text-ink-gray-9"
				>{{ rawOutput }}</pre>
			</div>
		</SettingsSection>
	</div>
</template>
