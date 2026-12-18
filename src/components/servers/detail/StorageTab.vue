<script setup lang="ts">
import {
	Alert,
	Badge,
	Button,
	Dialog,
	Select,
	Skeleton,
	Switch,
	TextInput,
} from 'frappe-ui'
import { onMounted, ref, watch } from 'vue'
import { kotoApi } from '@/api/kotoV1'
import SettingsSection from '@/components/common/SettingsSection.vue'
import { errorToast, successToast } from '@/lib/feedback'

interface DriveConfig {
	drive_id: string
	path_on_host: string
	is_root_device: boolean
	is_read_only: boolean
	cache_type: 'Unsafe' | 'Writeback'
	io_engine: 'Sync' | 'Async'
	num_queues: number
	blk_size: number
	discard: boolean
	image_format: 'Raw' | 'Vmdk'
	dmb_size_mib: number
	size_mib?: number
	partuuid?: string
	rate_limiter?: { bw_size: number; bw_refill: number; ops_size: number; ops_refill: number }
}

interface DetailsResponse {
	config: { drives: DriveConfig[] }
	volumes: { name: string; size_gb: number; status: string; attached_vm: string | null; mount_point: string | null }[]
}

interface Props {
	resourceId: string
}

const props = defineProps<Props>()
const data = ref<DetailsResponse | null>(null)
const loading = ref(true)
const error = ref('')

const addOpen = ref(false)
const driveId = ref('scratch-disk')
const pathOnHost = ref('/var/lib/koto/drives/scratch-disk.raw')
const cacheType = ref<'Unsafe' | 'Writeback'>('Writeback')
const ioEngine = ref<'Sync' | 'Async'>('Sync')
const imageFormat = ref<'Raw' | 'Vmdk'>('Raw')
const isReadOnly = ref(false)
const discard = ref(true)
const driveSizeMib = ref('10240')
const numQueues = ref('1')
const blkSize = ref('512')

// Drive Rate-Limit & Resize Dialogs
const rlTarget = ref<DriveConfig | null>(null)
const rlBwSize = ref('52428800')
const rlBwRefill = ref('1000')
const rlOpsSize = ref('2000')
const rlOpsRefill = ref('1000')

const resizeTarget = ref<DriveConfig | null>(null)
const resizeMib = ref('20480')

async function load() {
	loading.value = true
	error.value = ''
	try {
		data.value = await kotoApi<DetailsResponse>(`/vms/${encodeURIComponent(props.resourceId)}/details`)
	} catch (e) {
		error.value = e instanceof Error ? e.message : 'Failed to load VM drives'
	} finally {
		loading.value = false
	}
}

onMounted(load)
watch(() => props.resourceId, load)

async function attachDrive() {
	try {
		await kotoApi(`/vms/${encodeURIComponent(props.resourceId)}/drives`, {
			method: 'POST',
			body: {
				drive_id: driveId.value.trim(),
				path_on_host: pathOnHost.value.trim(),
				cache_type: cacheType.value,
				io_engine: ioEngine.value,
				image_format: imageFormat.value,
				is_read_only: isReadOnly.value,
				discard: discard.value,
				size_mib: Number(driveSizeMib.value || 10240),
				num_queues: Number(numQueues.value || 1),
				blk_size: Number(blkSize.value || 512),
			},
		})
		addOpen.value = false
		await load()
		successToast('Firecracker drive attached')
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to attach drive')
	}
}

async function detachDrive(id: string, force: boolean) {
	try {
		await kotoApi(`/vms/${encodeURIComponent(props.resourceId)}/drives/${encodeURIComponent(id)}?force=${force}`, {
			method: 'DELETE',
		})
		await load()
		successToast(force ? `Force hot-unplugged drive ${id}` : `Detached drive ${id}`)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to detach drive')
	}
}

function openRateLimit(d: DriveConfig) {
	rlTarget.value = d
	rlBwSize.value = String(d.rate_limiter?.bw_size ?? 52428800)
	rlBwRefill.value = String(d.rate_limiter?.bw_refill ?? 1000)
	rlOpsSize.value = String(d.rate_limiter?.ops_size ?? 2000)
	rlOpsRefill.value = String(d.rate_limiter?.ops_refill ?? 1000)
}

async function saveRateLimit(clear = false) {
	if (!rlTarget.value) return
	try {
		await kotoApi(
			`/vms/${encodeURIComponent(props.resourceId)}/drives/${encodeURIComponent(rlTarget.value.drive_id)}`,
			{
				method: 'PATCH',
				body: clear
					? { clear_rate_limit: true }
					: {
							rate_limiter: {
								bw_size: Number(rlBwSize.value || 0),
								bw_refill: Number(rlBwRefill.value || 1000),
								ops_size: Number(rlOpsSize.value || 0),
								ops_refill: Number(rlOpsRefill.value || 1000),
							},
						},
			},
		)
		rlTarget.value = null
		await load()
		successToast(clear ? 'Drive rate limit cleared' : 'Drive rate limit updated')
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to update rate limit')
	}
}

function openResizeDrive(d: DriveConfig) {
	resizeTarget.value = d
	resizeMib.value = String((d.size_mib ?? 10240) + 5120)
}

async function confirmDriveResize() {
	if (!resizeTarget.value) return
	try {
		await kotoApi(
			`/vms/${encodeURIComponent(props.resourceId)}/drives/${encodeURIComponent(resizeTarget.value.drive_id)}/resize`,
			{ method: 'POST', body: { size_mib: Number(resizeMib.value) } },
		)
		resizeTarget.value = null
		await load()
		successToast('Drive backing file resized')
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Drive resize failed')
	}
}

async function growFs(d: DriveConfig) {
	try {
		const res = await kotoApi<{ message: string }>(
			`/vms/${encodeURIComponent(props.resourceId)}/drives/${encodeURIComponent(d.drive_id)}/grow-fs`,
			{ method: 'POST' },
		)
		successToast(res.message)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Could not grow filesystem')
	}
}
</script>

<template>
	<div v-if="loading && !data" class="space-y-4">
		<Skeleton class="h-32 rounded-6" />
	</div>

	<Alert
		v-else-if="error && !data"
		theme="red"
		title="Could not load storage devices"
		:description="error"
		:primary-action="{ label: 'Retry', onClick: load }"
	/>

	<div v-else-if="data" class="divide-y divide-outline-gray-1">
		<SettingsSection
			title="Firecracker Block Drives (/drives/{id})"
			description="Virtio-blk devices configured for this microVM, including cache mode, I/O engine, format, and graceful/forced hot-unplug."
		>
			<template #actions>
				<Button size="sm" variant="solid" icon-left="lucide-plus" label="Attach Drive" @click="addOpen = true" />
			</template>

			<div class="overflow-x-auto rounded-5 border border-outline-gray-1">
				<table class="w-full text-left text-p-sm">
					<thead class="border-b border-outline-gray-1 bg-surface-gray-1 text-p-xs-medium text-ink-gray-5">
						<tr>
							<th class="px-3.5 py-2.5">Drive ID</th>
							<th class="px-3.5 py-2.5">Backing Path</th>
							<th class="px-3.5 py-2.5">Options</th>
							<th class="px-3.5 py-2.5 text-right">Actions</th>
						</tr>
					</thead>
					<tbody class="divide-y divide-outline-gray-1">
						<tr v-for="d in data.config.drives" :key="d.drive_id">
							<td class="px-3.5 py-2.5 font-mono text-xs font-semibold text-ink-gray-9">
								{{ d.drive_id }}
								<Badge v-if="d.is_root_device" label="root" theme="blue" class="ml-1" />
							</td>
							<td class="px-3.5 py-2.5 font-mono text-xs text-ink-gray-7">{{ d.path_on_host }}</td>
							<td class="px-3.5 py-2.5 font-mono text-xs text-ink-gray-6">
								{{ d.image_format }} · {{ d.cache_type }} · {{ d.io_engine }} · {{ Math.round((d.size_mib ?? 10240) / 1024) }} GiB · q={{ d.num_queues }} · blk={{ d.blk_size }}
								<span v-if="d.rate_limiter"> · rl={{ d.rate_limiter.bw_size }}B/s</span>
								<span v-if="d.is_read_only"> · RO</span>
							</td>
							<td class="px-3.5 py-2.5 text-right">
								<div class="flex flex-wrap justify-end gap-1">
									<Button size="sm" variant="ghost" label="Rate Limit" @click="openRateLimit(d)" />
									<Button size="sm" variant="ghost" label="Resize" @click="openResizeDrive(d)" />
									<Button size="sm" variant="ghost" label="Grow FS" @click="growFs(d)" />
									<template v-if="!d.is_root_device">
										<Button size="sm" variant="ghost" label="Detach" @click="detachDrive(d.drive_id, false)" />
										<Button size="sm" variant="ghost" theme="red" label="Force Unplug" @click="detachDrive(d.drive_id, true)" />
									</template>
								</div>
							</td>
						</tr>
					</tbody>
				</table>
			</div>
		</SettingsSection>

		<SettingsSection
			title="Attached Persistent Volumes"
			description="Host persistent volumes currently mapped into this microVM."
		>
			<template #actions>
				<Button size="sm" variant="outline" label="Manage All Volumes" route="/volumes" />
			</template>

			<div class="space-y-2">
				<div
					v-for="vol in data.volumes.filter((v) => v.attached_vm === resourceId)"
					:key="vol.name"
					class="flex items-center justify-between rounded-5 border border-outline-gray-1 bg-surface-base px-4 py-3 text-p-sm"
				>
					<div>
						<span class="font-mono font-semibold text-ink-gray-9">{{ vol.name }}</span>
						<span class="ml-2 font-mono text-xs text-ink-gray-6">{{ vol.size_gb }} GiB · mounted at {{ vol.mount_point }}</span>
					</div>
					<Badge label="Attached" theme="green" />
				</div>
				<p v-if="!data.volumes.some((v) => v.attached_vm === resourceId)" class="text-p-sm text-ink-gray-5">
					No persistent volumes attached to this VM. Open Volumes to attach one.
				</p>
			</div>
		</SettingsSection>

		<Dialog v-model="addOpen" :options="{ title: 'Attach Firecracker Drive', size: 'md' }">
			<template #body-content>
				<div class="space-y-3">
					<div>
						<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Drive ID</label>
						<TextInput v-model="driveId" />
					</div>
					<div>
						<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Host backing path</label>
						<TextInput v-model="pathOnHost" class="font-mono text-xs" />
					</div>
					<div class="grid gap-3 sm:grid-cols-3">
						<div>
							<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Format</label>
							<Select v-model="imageFormat" :options="[{ label: 'Raw', value: 'Raw' }, { label: 'Vmdk', value: 'Vmdk' }]" />
						</div>
						<div>
							<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Cache type</label>
							<Select v-model="cacheType" :options="[{ label: 'Writeback', value: 'Writeback' }, { label: 'Unsafe', value: 'Unsafe' }]" />
						</div>
						<div>
							<label class="mb-1 block text-p-sm-medium text-ink-gray-7">IO Engine</label>
							<Select v-model="ioEngine" :options="[{ label: 'Sync', value: 'Sync' }, { label: 'Async', value: 'Async' }]" />
						</div>
					</div>
					<div class="grid gap-3 sm:grid-cols-3">
						<div>
							<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Size (MiB)</label>
							<TextInput v-model="driveSizeMib" />
						</div>
						<div>
							<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Queues</label>
							<TextInput v-model="numQueues" />
						</div>
						<div>
							<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Block size</label>
							<TextInput v-model="blkSize" />
						</div>
					</div>
					<div class="flex gap-6 pt-1">
						<Switch v-model="isReadOnly" label="Read-only" />
						<Switch v-model="discard" label="TRIM / Discard" />
					</div>
				</div>
			</template>
			<template #actions>
				<div class="flex justify-end gap-2">
					<Button label="Cancel" @click="addOpen = false" />
					<Button variant="solid" label="Attach Drive" @click="attachDrive" />
				</div>
			</template>
		</Dialog>

		<!-- Drive Rate Limit Dialog -->
		<Dialog
			:model-value="!!rlTarget"
			:options="{ title: `Drive Rate Limiter: ${rlTarget?.drive_id || ''}`, size: 'md' }"
			@update:model-value="(v: boolean) => !v && (rlTarget = null)"
		>
			<template #body-content>
				<div class="grid gap-3 sm:grid-cols-2">
					<div>
						<label class="mb-1 block text-p-xs-medium text-ink-gray-6">Bandwidth size (bytes/s)</label>
						<TextInput v-model="rlBwSize" />
					</div>
					<div>
						<label class="mb-1 block text-p-xs-medium text-ink-gray-6">Bandwidth refill (ms)</label>
						<TextInput v-model="rlBwRefill" />
					</div>
					<div>
						<label class="mb-1 block text-p-xs-medium text-ink-gray-6">Ops size (IOPS)</label>
						<TextInput v-model="rlOpsSize" />
					</div>
					<div>
						<label class="mb-1 block text-p-xs-medium text-ink-gray-6">Ops refill (ms)</label>
						<TextInput v-model="rlOpsRefill" />
					</div>
				</div>
			</template>
			<template #actions>
				<div class="flex w-full justify-between gap-2">
					<Button variant="ghost" theme="red" label="Clear Limiter" @click="saveRateLimit(true)" />
					<div class="flex gap-2">
						<Button label="Cancel" @click="rlTarget = null" />
						<Button variant="solid" label="Apply Rate Limit" @click="saveRateLimit(false)" />
					</div>
				</div>
			</template>
		</Dialog>

		<!-- Drive Resize Dialog -->
		<Dialog
			:model-value="!!resizeTarget"
			:options="{ title: `Resize Drive: ${resizeTarget?.drive_id || ''}`, size: 'sm' }"
			@update:model-value="(v: boolean) => !v && (resizeTarget = null)"
		>
			<template #body-content>
				<div class="space-y-2">
					<p class="text-p-xs text-ink-gray-6">New drive size (MiB, grow only). Follow with Grow FS to expand guest filesystem.</p>
					<TextInput v-model="resizeMib" />
				</div>
			</template>
			<template #actions>
				<div class="flex justify-end gap-2">
					<Button label="Cancel" @click="resizeTarget = null" />
					<Button variant="solid" label="Resize Drive" @click="confirmDriveResize" />
				</div>
			</template>
		</Dialog>
	</div>
</template>
