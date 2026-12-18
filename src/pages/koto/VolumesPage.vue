<script setup lang="ts">
import {
	Alert,
	Badge,
	Button,
	Dialog,
	ScrollArea,
	Select,
	Skeleton,
	TextInput,
} from 'frappe-ui'
import { computed, onMounted, ref } from 'vue'
import { kotoApi } from '@/api/kotoV1'
import EmptyState from '@/components/common/EmptyState.vue'
import { errorToast, successToast } from '@/lib/feedback'

interface VolumeRecord {
	name: string
	size_gb: number
	used_gb: number
	format: 'ext4' | 'xfs' | 'raw'
	status: 'In-Use' | 'Available'
	attached_vm: string | null
	mount_point: string | null
	path: string
	snapshots: { id: string; label: string; created_at: string; size_gb: number }[]
	backups: { id: string; created_at: string; size_gb: number }[]
	created_at: string
}

interface VmOption {
	resource_id: string
	title: string
	status: string
}

interface VolumesPayload {
	volumes: VolumeRecord[]
	vms: VmOption[]
}

const data = ref<VolumesPayload | null>(null)
const loading = ref(true)
const error = ref('')

// Create Volume Dialog
const createOpen = ref(false)
const newName = ref('')
const newSizeGb = ref('20')
const newFormat = ref<'ext4' | 'xfs' | 'raw'>('ext4')
const creating = ref(false)

// Attach Dialog
const attachTarget = ref<VolumeRecord | null>(null)
const attachVmId = ref('')
const attachMountPoint = ref('/mnt/data')

// Resize Dialog
const resizeTarget = ref<VolumeRecord | null>(null)
const resizeGb = ref('40')

// Clone Dialog
const cloneTarget = ref<VolumeRecord | null>(null)
const cloneName = ref('')

async function load() {
	loading.value = true
	error.value = ''
	try {
		data.value = await kotoApi<VolumesPayload>('/volumes')
	} catch (e) {
		error.value = e instanceof Error ? e.message : 'Failed to load volumes'
	} finally {
		loading.value = false
	}
}

onMounted(load)

const vmSelectOptions = computed(() =>
	(data.value?.vms || []).map((v) => ({
		label: `${v.title} (${v.resource_id} · ${v.status})`,
		value: v.resource_id,
	})),
)

async function createVolume() {
	creating.value = true
	try {
		await kotoApi('/volumes', {
			method: 'POST',
			body: {
				name: newName.value.trim(),
				size_gb: Number(newSizeGb.value || 20),
				format: newFormat.value,
			},
		})
		createOpen.value = false
		newName.value = ''
		await load()
		successToast('Persistent volume created')
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to create volume')
	} finally {
		creating.value = false
	}
}

async function runAction(vol: VolumeRecord, body: Record<string, unknown>, message: string) {
	try {
		await kotoApi(`/volumes/${encodeURIComponent(vol.name)}/action`, {
			method: 'POST',
			body,
		})
		await load()
		successToast(message)
		return true
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Volume action failed')
		return false
	}
}

async function deleteVolume(vol: VolumeRecord) {
	try {
		await kotoApi(`/volumes/${encodeURIComponent(vol.name)}`, { method: 'DELETE' })
		await load()
		successToast(`Deleted volume ${vol.name}`)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Could not delete volume')
	}
}

async function pruneVolumes() {
	try {
		const res = await kotoApi<{ pruned: number }>('/volumes/prune', { method: 'POST' })
		await load()
		successToast(`Pruned ${res.pruned} unattached volume(s)`)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to prune volumes')
	}
}

function openAttach(vol: VolumeRecord) {
	attachTarget.value = vol
	attachVmId.value = data.value?.vms[0]?.resource_id || ''
	attachMountPoint.value = `/mnt/${vol.name}`
}

async function confirmAttach() {
	if (!attachTarget.value) return
	const ok = await runAction(
		attachTarget.value,
		{ action: 'attach', vm_id: attachVmId.value, mount_point: attachMountPoint.value.trim() },
		`Attached ${attachTarget.value.name} to VM`,
	)
	if (ok) attachTarget.value = null
}

function openResize(vol: VolumeRecord) {
	resizeTarget.value = vol
	resizeGb.value = String(vol.size_gb + 10)
}

async function confirmResize() {
	if (!resizeTarget.value) return
	const ok = await runAction(
		resizeTarget.value,
		{ action: 'resize', size_gb: Number(resizeGb.value) },
		`Expanded ${resizeTarget.value.name} to ${resizeGb.value} GiB`,
	)
	if (ok) resizeTarget.value = null
}

function openClone(vol: VolumeRecord) {
	cloneTarget.value = vol
	cloneName.value = `${vol.name}-clone`
}

async function confirmClone() {
	if (!cloneTarget.value) return
	const ok = await runAction(
		cloneTarget.value,
		{ action: 'clone', new_name: cloneName.value.trim() },
		`Cloned volume as ${cloneName.value.trim()}`,
	)
	if (ok) cloneTarget.value = null
}
</script>

<template>
	<ScrollArea class="h-full">
		<div class="mx-auto w-full max-w-5xl px-3 pb-10 pt-3 md:px-4 md:pt-4 lg:pt-8">
			<Teleport defer to="#header-actions">
				<Button
					variant="outline"
					icon-left="lucide-trash-2"
					label="Prune Unused"
					@click="pruneVolumes"
				/>
				<Button
					variant="solid"
					icon-left="lucide-plus"
					label="Create Volume"
					@click="createOpen = true"
				/>
			</Teleport>

			<div class="mb-6 space-y-1">
				<h1 class="text-xl-semibold text-ink-gray-9">Persistent Volumes</h1>
				<p class="text-p-sm text-ink-gray-6">
					Manage host block volumes (<span class="font-mono">koto volume</span>): attach/detach to microVMs, grow size, snapshot, backup, clone, format, and restore. Format/restore actions are safety-blocked while attached.
				</p>
			</div>

			<div v-if="loading && !data" class="space-y-3">
				<Skeleton class="h-28 rounded-6" />
				<Skeleton class="h-28 rounded-6" />
			</div>

			<Alert
				v-else-if="error && !data"
				theme="red"
				title="Could not load volumes"
				:description="error"
				:primary-action="{ label: 'Retry', onClick: load }"
			/>

			<template v-else-if="data">
				<EmptyState
					v-if="!data.volumes.length"
					icon="lucide-database"
					title="No persistent volumes"
					description="Create a persistent ext4/xfs/raw disk volume to attach across microVM restarts."
				>
					<template #action>
						<Button variant="solid" label="Create Volume" @click="createOpen = true" />
					</template>
				</EmptyState>

				<div v-else class="space-y-3">
					<div
						v-for="vol in data.volumes"
						:key="vol.name"
						class="rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-3"
					>
						<div class="flex flex-wrap items-start justify-between gap-3">
							<div class="space-y-1">
								<div class="flex flex-wrap items-center gap-2">
									<span class="font-mono text-base-semibold text-ink-gray-9">{{ vol.name }}</span>
									<Badge
										:label="vol.status"
										:theme="vol.status === 'In-Use' ? 'green' : 'gray'"
									/>
									<span class="font-mono text-xs text-ink-gray-6">
										{{ vol.used_gb }} / {{ vol.size_gb }} GiB · {{ vol.format }}
									</span>
								</div>
								<p class="font-mono text-xs text-ink-gray-5">
									{{ vol.path }}
									<span v-if="vol.attached_vm"> · attached to {{ vol.attached_vm }} ({{ vol.mount_point }})</span>
								</p>
							</div>

							<div class="flex flex-wrap items-center gap-1.5">
								<Button
									v-if="!vol.attached_vm"
									size="sm"
									variant="solid"
									label="Attach to VM"
									@click="openAttach(vol)"
								/>
								<Button
									v-else
									size="sm"
									variant="outline"
									label="Detach"
									@click="runAction(vol, { action: 'detach' }, `Detached ${vol.name}`)"
								/>
								<Button size="sm" variant="outline" label="Resize" @click="openResize(vol)" />
								<Button size="sm" variant="ghost" label="Clone" @click="openClone(vol)" />
								<Button
									size="sm"
									variant="ghost"
									label="Snapshot"
									@click="runAction(vol, { action: 'snapshot' }, `Volume snapshot created for ${vol.name}`)"
								/>
								<Button
									size="sm"
									variant="ghost"
									label="Backup"
									@click="runAction(vol, { action: 'backup' }, `Backup saved for ${vol.name}`)"
								/>
								<Button
									size="sm"
									variant="ghost"
									label="Check"
									@click="runAction(vol, { action: 'check' }, `Filesystem check passed for ${vol.name}`)"
								/>
								<Button
									size="sm"
									variant="ghost"
									label="Format"
									@click="runAction(vol, { action: 'format', format: vol.format }, `Formatted ${vol.name}`)"
								/>
								<Button
									size="sm"
									variant="ghost"
									label="Restore"
									@click="runAction(vol, { action: 'restore' }, `Restored ${vol.name}`)"
								/>
								<Button
									size="sm"
									variant="ghost"
									theme="red"
									icon="lucide-trash-2"
									aria-label="Delete volume"
									@click="deleteVolume(vol)"
								/>
							</div>
						</div>

						<div v-if="vol.snapshots.length || vol.backups.length" class="flex flex-wrap gap-4 border-t border-outline-gray-1 pt-2.5 text-p-xs text-ink-gray-6">
							<span v-if="vol.snapshots.length">
								Snapshots: <span class="font-mono">{{ vol.snapshots.map((s) => s.label).join(', ') }}</span>
							</span>
							<span v-if="vol.backups.length">
								Backups: <span class="font-mono">{{ vol.backups.length }} archive(s)</span>
							</span>
						</div>
					</div>
				</div>
			</template>
		</div>

		<!-- Create Volume Dialog -->
		<Dialog v-model="createOpen" :options="{ title: 'Create Persistent Volume', size: 'md' }">
			<template #body-content>
				<div class="space-y-3">
					<div>
						<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Volume name</label>
						<TextInput v-model="newName" placeholder="pg-data-main" />
					</div>
					<div class="grid gap-3 sm:grid-cols-2">
						<div>
							<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Size (GiB)</label>
							<TextInput v-model="newSizeGb" placeholder="20" />
						</div>
						<div>
							<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Filesystem format</label>
							<Select
								v-model="newFormat"
								:options="[
									{ label: 'ext4', value: 'ext4' },
									{ label: 'xfs', value: 'xfs' },
									{ label: 'raw block', value: 'raw' },
								]"
							/>
						</div>
					</div>
				</div>
			</template>
			<template #actions>
				<div class="flex justify-end gap-2">
					<Button label="Cancel" @click="createOpen = false" />
					<Button variant="solid" label="Create Volume" :loading="creating" @click="createVolume" />
				</div>
			</template>
		</Dialog>

		<!-- Attach Volume Dialog -->
		<Dialog
			:model-value="!!attachTarget"
			:options="{ title: `Attach ${attachTarget?.name || ''}`, size: 'md' }"
			@update:model-value="(v: boolean) => !v && (attachTarget = null)"
		>
			<template #body-content>
				<div class="space-y-3">
					<div>
						<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Target Virtual Machine</label>
						<Select v-model="attachVmId" :options="vmSelectOptions" />
					</div>
					<div>
						<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Guest mount point</label>
						<TextInput v-model="attachMountPoint" placeholder="/mnt/data" />
					</div>
				</div>
			</template>
			<template #actions>
				<div class="flex justify-end gap-2">
					<Button label="Cancel" @click="attachTarget = null" />
					<Button variant="solid" label="Attach Volume" @click="confirmAttach" />
				</div>
			</template>
		</Dialog>

		<!-- Resize Volume Dialog -->
		<Dialog
			:model-value="!!resizeTarget"
			:options="{ title: `Resize ${resizeTarget?.name || ''}`, size: 'sm' }"
			@update:model-value="(v: boolean) => !v && (resizeTarget = null)"
		>
			<template #body-content>
				<div class="space-y-2">
					<p class="text-p-sm text-ink-gray-6">Current size: {{ resizeTarget?.size_gb }} GiB (grow only).</p>
					<TextInput v-model="resizeGb" placeholder="40" />
				</div>
			</template>
			<template #actions>
				<div class="flex justify-end gap-2">
					<Button label="Cancel" @click="resizeTarget = null" />
					<Button variant="solid" label="Resize Volume" @click="confirmResize" />
				</div>
			</template>
		</Dialog>

		<!-- Clone Volume Dialog -->
		<Dialog
			:model-value="!!cloneTarget"
			:options="{ title: `Clone ${cloneTarget?.name || ''}`, size: 'sm' }"
			@update:model-value="(v: boolean) => !v && (cloneTarget = null)"
		>
			<template #body-content>
				<div>
					<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Cloned volume name</label>
					<TextInput v-model="cloneName" />
				</div>
			</template>
			<template #actions>
				<div class="flex justify-end gap-2">
					<Button label="Cancel" @click="cloneTarget = null" />
					<Button variant="solid" label="Clone" @click="confirmClone" />
				</div>
			</template>
		</Dialog>
	</ScrollArea>
</template>
