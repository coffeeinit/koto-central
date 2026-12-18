<script setup lang="ts">
import {
	Badge,
	Button,
	Dialog,
	Select,
	Switch,
	TextInput,
} from 'frappe-ui'
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { kotoApi } from '@/api/kotoV1'
import SettingsSection from '@/components/common/SettingsSection.vue'
import DeleteSnapshotsDialog from '@/components/snapshots/DeleteSnapshotsDialog.vue'
import KeepSnapshotDialog from '@/components/snapshots/KeepSnapshotDialog.vue'
import SelectSnapshotServerDialog from '@/components/snapshots/SelectSnapshotServerDialog.vue'
import SnapshotListView from '@/components/snapshots/SnapshotListView.vue'
import TakeSnapshotDialog from '@/components/snapshots/TakeSnapshotDialog.vue'
import { useCapabilities } from '@/composables/useCapabilities'
import { useServerMapData } from '@/composables/useServerMapData'
import type { VirtualMachineRow } from '@/composables/useServers'
import { useSnapshots } from '@/composables/useSnapshots'
import { errorToast, getErrorMessage, reportError, successToast } from '@/lib/feedback'
import { plural } from '@/lib/format'
import type { VMSnapshotRow } from '@/types/snapshots'

interface CheckpointRow {
	id: string
	vm_id: string
	vm_title: string
	label: string
	mem_backend: 'File' | 'Uffd' | 'SharedMemfd'
	size_mib: number
	created_at: string
	status: 'Ready' | 'Restoring'
}

interface Props {
	server?: VirtualMachineRow
	initialSearch?: string
}

const props = defineProps<Props>()

const router = useRouter()
const { canSnapshotServer, canCreateServer } = useCapabilities()

const {
	servers,
	loading: serversLoading,
	error: serversError,
	reload: reloadServers,
} = useServerMapData()

const {
	snapshots,
	server: setting,
	currency,
	rates,
	freePerServer,
	dailyRetentionHours,
	loading,
	error,
	reload,
	keep,
	remove,
	setAutomatic,
} = useSnapshots(
	props.server ? computed(() => props.server?.resource_id ?? null) : undefined,
)

const checkpoints = ref<CheckpointRow[]>([])
const checkpointOpen = ref(false)
const chkVmId = ref(props.server?.resource_id || '')
const chkLabel = ref('pre-deploy-checkpoint')
const chkBackend = ref<'File' | 'Uffd' | 'SharedMemfd'>('SharedMemfd')
const chkBusy = ref(false)

async function loadCheckpoints() {
	try {
		const res = await kotoApi<{ checkpoints: CheckpointRow[] }>('/checkpoints')
		checkpoints.value = props.server
			? res.checkpoints.filter((c) => c.vm_id === props.server?.resource_id)
			: res.checkpoints
	} catch {
		// keep panel resilient
	}
}

onMounted(loadCheckpoints)

const vmOptions = computed(() =>
	servers.value.map((s) => ({
		label: `${s.title} (${s.resource_id})`,
		value: s.resource_id,
	})),
)

async function createCheckpoint() {
	const vmId = props.server?.resource_id || chkVmId.value || servers.value[0]?.resource_id
	if (!vmId) return
	chkBusy.value = true
	try {
		await kotoApi('/checkpoints', {
			method: 'POST',
			body: {
				vm_id: vmId,
				label: chkLabel.value.trim(),
				mem_backend: chkBackend.value,
			},
		})
		checkpointOpen.value = false
		await loadCheckpoints()
		successToast('Memory checkpoint created')
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Could not create checkpoint')
	} finally {
		chkBusy.value = false
	}
}

async function restoreCheckpoint(chk: CheckpointRow) {
	try {
		await kotoApi(`/checkpoints/${encodeURIComponent(chk.id)}/restore`, { method: 'POST' })
		await reloadServers()
		successToast(`Restored checkpoint ${chk.label}`)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to restore checkpoint')
	}
}

async function pruneSnapshots() {
	try {
		const res = await kotoApi<{ pruned: number }>('/snapshots/prune', { method: 'POST' })
		await reload()
		successToast(`Pruned ${res.pruned} temporary snapshot(s)`)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Snapshot prune failed')
	}
}

const isAccessLocked = computed(() => !!props.server?.is_access_locked)

const canManage = computed(() =>
	props.server
		? !!props.server.capabilities?.includes('server:snapshot') &&
			!isAccessLocked.value
		: canSnapshotServer.value,
)

const eligibleServers = computed(() =>
	servers.value.filter(
		(server) =>
			['Running', 'Stopped', 'Paused'].includes(server.status ?? '') &&
			!server.is_access_locked,
	),
)

const selectingServer = ref(false)
const pendingSnapshot = ref<VirtualMachineRow | null>(null)

const take = (): void => {
	if (props.server) {
		pendingSnapshot.value = props.server
		return
	}

	selectingServer.value = true
}

const savingAutomatic = ref(false)

const automaticDescription = computed(
	() =>
		`Take a snapshot every day. Each one is kept for ${plural(dailyRetentionHours.value, 'hour')} unless you keep it.`,
)

const toggleAutomatic = async (enabled: boolean): Promise<void> => {
	if (!props.server) return

	savingAutomatic.value = true

	try {
		await setAutomatic(props.server.resource_id, enabled)
	} catch (failure) {
		reportError(failure, { title: "Daily snapshots couldn't be changed" })
	} finally {
		savingAutomatic.value = false
	}
}

const pendingKeep = ref<VMSnapshotRow | null>(null)
const keepBusy = ref(false)
const keepError = ref('')

const confirmKeep = async (row: VMSnapshotRow): Promise<void> => {
	keepBusy.value = true
	keepError.value = ''

	try {
		await keep(row.name)
		successToast(`${row.title} is kept`)
		pendingKeep.value = null
	} catch (failure) {
		keepError.value = getErrorMessage(failure, "The snapshot couldn't be kept.")
	} finally {
		keepBusy.value = false
	}
}

const pendingDelete = ref<VMSnapshotRow[] | null>(null)
const deleteBusy = ref(false)
const deleteError = ref('')

const confirmDelete = async (rows: VMSnapshotRow[]): Promise<void> => {
	deleteBusy.value = true
	deleteError.value = ''

	try {
		const result = await remove(rows.map((row) => row.name))
		const failed = Object.values(result.failed)

		if (result.deleted.length)
			successToast(`${plural(result.deleted.length, 'snapshot')} deleted`)

		if (failed.length) {
			pendingDelete.value = rows.filter((row) => row.name in result.failed)
			deleteError.value = failed.join(' ')
		} else pendingDelete.value = null
	} catch (failure) {
		deleteError.value = getErrorMessage(
			failure,
			"The snapshots couldn't be deleted.",
		)
	} finally {
		deleteBusy.value = false
	}
}

// Firecracker v1.19.0-dev Restore Dialog
const restoreTarget = ref<VMSnapshotRow | null>(null)
const restoreMemBackend = ref<'File' | 'Uffd' | 'SharedMemfd'>('File')
const restoreResume = ref(true)
const restoreClockRealtime = ref(false)
const restoreHugePages = ref<'None' | '2M' | 'Snapshot' | 'Transparent'>('None')
const restoreDirtyPages = ref(false)
const restoreDriveOverrides = ref('')
const restoreNetworkOverrides = ref('')
const restorePmemOverrides = ref('')
const restoreVsockOverride = ref('')
const restoring = ref(false)

const restore = (row: VMSnapshotRow): void => {
	restoreTarget.value = row
}

async function exportSnapshot(row: VMSnapshotRow) {
	try {
		const bundle = await kotoApi(`/snapshots/${encodeURIComponent(row.name)}/export`)
		const blob = new Blob([JSON.stringify(bundle, null, 2) + '\n'], { type: 'application/json' })
		const url = URL.createObjectURL(blob)
		const a = document.createElement('a')
		a.href = url
		a.download = `${row.name}-bundle.json`
		a.click()
		URL.revokeObjectURL(url)
		successToast(`Exported ${row.name}`)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Snapshot export failed')
	}
}

async function confirmInPlaceRestore() {
	if (!restoreTarget.value) return
	restoring.value = true
	try {
		const splitList = (raw: string) =>
			raw
				.split(',')
				.map((x) => x.trim())
				.filter(Boolean)
		await kotoApi(`/snapshots/${encodeURIComponent(restoreTarget.value.name)}/restore`, {
			method: 'POST',
			body: {
				resume: restoreResume.value,
				mem_backend: restoreMemBackend.value,
				clock_realtime: restoreClockRealtime.value,
				huge_pages: restoreHugePages.value,
				track_dirty_pages: restoreDirtyPages.value,
				drive_overrides: splitList(restoreDriveOverrides.value),
				network_overrides: splitList(restoreNetworkOverrides.value),
				pmem_overrides: splitList(restorePmemOverrides.value),
				vsock_override: restoreVsockOverride.value.trim() || undefined,
			},
		})
		await reloadServers()
		successToast(`Restored snapshot ${restoreTarget.value.title} (${restoreMemBackend.value})`)
		restoreTarget.value = null
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Restore failed')
	} finally {
		restoring.value = false
	}
}

function cloneFromSnapshot() {
	if (!restoreTarget.value) return
	const row = restoreTarget.value
	restoreTarget.value = null
	router.push({
		path: '/servers/new',
		query: { region: row.region, snapshot: row.name },
	})
}
</script>

<template>
	<div class="space-y-6">
		<div class="flex flex-wrap items-center justify-between gap-3 rounded-5 border border-outline-gray-1 bg-surface-gray-1/50 px-4 py-3">
			<div class="space-y-0.5">
				<p class="text-base-semibold text-ink-gray-9">Firecracker Snapshots & Checkpoints (v1.19.0-dev)</p>
				<p class="text-p-xs text-ink-gray-6">
					Restore memory/CPU snapshots with <span class="font-mono">File</span>, <span class="font-mono">Uffd</span>, or <span class="font-mono">SharedMemfd</span> backends, manage VM checkpoints, or prune unkept snapshots.
				</p>
			</div>
			<div class="flex items-center gap-2">
				<Button
					size="sm"
					variant="outline"
					icon-left="lucide-trash-2"
					label="Prune Temporary"
					@click="pruneSnapshots"
				/>
				<Button
					size="sm"
					variant="solid"
					icon-left="lucide-bookmark-plus"
					label="Create Checkpoint"
					@click="chkVmId = props.server?.resource_id || servers[0]?.resource_id || ''; checkpointOpen = true"
				/>
			</div>
		</div>

		<Switch
			v-if="setting?.region_automatic && !isAccessLocked"
			:model-value="setting.automatic"
			:disabled="!canManage || savingAutomatic"
			label="Daily snapshots"
			:description="automaticDescription"
			class="rounded-6 bg-surface-gray-1 px-4 py-3"
			@update:model-value="toggleAutomatic"
		/>

		<SnapshotListView
			:snapshots="snapshots"
			:loading="loading && !snapshots.length"
			:error="error"
			:currency="currency"
			:can-manage="canManage"
			:can-restore="canCreateServer && canManage"
			:free-per-server="freePerServer"
			:initial-search="initialSearch"
			:server-scoped="!!server"
			:is-access-locked="isAccessLocked"
			@retry="reload"
			@keep="(row) => { keepError = ''; pendingKeep = row }"
			@delete="(rows) => { deleteError = ''; pendingDelete = rows }"
			@restore="restore"
			@take="take"
		/>

		<!-- VM Checkpoints Table (koto checkpoint ls/create/restore) -->
		<SettingsSection
			title="VM Memory Checkpoints"
			description="Warm-boot checkpoints with selectable Firecracker memory backends."
		>
			<div v-if="checkpoints.length" class="overflow-x-auto rounded-5 border border-outline-gray-1">
				<table class="w-full text-left text-p-sm">
					<thead class="border-b border-outline-gray-1 bg-surface-gray-1 text-p-xs-medium text-ink-gray-5">
						<tr>
							<th class="px-3.5 py-2.5">Checkpoint</th>
							<th class="px-3.5 py-2.5">VM</th>
							<th class="px-3.5 py-2.5">Memory Backend</th>
							<th class="px-3.5 py-2.5">Size</th>
							<th class="px-3.5 py-2.5">Created</th>
							<th class="px-3.5 py-2.5 text-right">Actions</th>
						</tr>
					</thead>
					<tbody class="divide-y divide-outline-gray-1">
						<tr v-for="chk in checkpoints" :key="chk.id">
							<td class="px-3.5 py-2.5 font-mono text-xs font-semibold text-ink-gray-9">{{ chk.label }}</td>
							<td class="px-3.5 py-2.5 text-ink-gray-7">{{ chk.vm_title }} ({{ chk.vm_id }})</td>
							<td class="px-3.5 py-2.5">
								<Badge :label="chk.mem_backend" theme="blue" />
							</td>
							<td class="px-3.5 py-2.5 font-mono text-xs tabular-nums text-ink-gray-7">{{ chk.size_mib }} MiB</td>
							<td class="px-3.5 py-2.5 font-mono text-xs text-ink-gray-5">{{ chk.created_at }}</td>
							<td class="px-3.5 py-2.5 text-right">
								<Button size="sm" variant="outline" label="Restore" @click="restoreCheckpoint(chk)" />
							</td>
						</tr>
					</tbody>
				</table>
			</div>
			<p v-else class="text-p-sm text-ink-gray-5">No VM checkpoints recorded yet.</p>
		</SettingsSection>

		<SelectSnapshotServerDialog
			v-if="!server"
			v-model="selectingServer"
			:servers="eligibleServers"
			:loading="serversLoading"
			:error="serversError"
			@retry="reloadServers"
			@selected="pendingSnapshot = $event"
		/>

		<TakeSnapshotDialog v-model:server="pendingSnapshot" @taken="reload" />

		<KeepSnapshotDialog
			v-model:target="pendingKeep"
			:rate="pendingKeep ? (rates[pendingKeep.region] ?? null) : null"
			:currency="currency"
			:free-per-server="freePerServer"
			:loading="keepBusy"
			:error="keepError"
			@confirm="confirmKeep"
		/>

		<DeleteSnapshotsDialog
			v-model:target="pendingDelete"
			:loading="deleteBusy"
			:error="deleteError"
			@confirm="confirmDelete"
		/>

		<!-- Create Checkpoint Dialog -->
		<Dialog v-model="checkpointOpen" :options="{ title: 'Create VM Checkpoint', size: 'md' }">
			<template #body-content>
				<div class="space-y-3">
					<div v-if="!server">
						<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Virtual Machine</label>
						<Select v-model="chkVmId" :options="vmOptions" />
					</div>
					<div>
						<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Checkpoint label</label>
						<TextInput v-model="chkLabel" />
					</div>
					<div>
						<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Memory backend</label>
						<Select
							v-model="chkBackend"
							:options="[
								{ label: 'SharedMemfd (fast warm boot)', value: 'SharedMemfd' },
								{ label: 'File (standard mmap)', value: 'File' },
								{ label: 'Uffd (userfaultfd lazy paging)', value: 'Uffd' },
							]"
						/>
					</div>
				</div>
			</template>
			<template #actions>
				<div class="flex justify-end gap-2">
					<Button label="Cancel" @click="checkpointOpen = false" />
					<Button variant="solid" label="Create Checkpoint" :loading="chkBusy" @click="createCheckpoint" />
				</div>
			</template>
		</Dialog>

		<!-- Firecracker v1.19.0-dev Snapshot Restore Dialog -->
		<Dialog
			:model-value="!!restoreTarget"
			:options="{ title: `Restore Snapshot: ${restoreTarget?.title || ''}`, size: 'md' }"
			@update:model-value="(v: boolean) => !v && (restoreTarget = null)"
		>
			<template #body-content>
				<div class="space-y-3">
					<div class="grid gap-3 sm:grid-cols-2">
						<div>
							<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Memory backend (--mem-backend)</label>
							<Select
								v-model="restoreMemBackend"
								:options="[
									{ label: 'File', value: 'File' },
									{ label: 'Uffd', value: 'Uffd' },
									{ label: 'SharedMemfd', value: 'SharedMemfd' },
								]"
							/>
						</div>
						<div>
							<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Huge pages (--huge-pages)</label>
							<Select
								v-model="restoreHugePages"
								:options="[
									{ label: 'None', value: 'None' },
									{ label: '2M', value: '2M' },
									{ label: 'Snapshot', value: 'Snapshot' },
									{ label: 'Transparent', value: 'Transparent' },
								]"
							/>
						</div>
					</div>
					<Switch v-model="restoreResume" label="Resume VM immediately after load (--resume)" />
					<Switch v-model="restoreClockRealtime" label="Synchronize realtime clock (--clock-realtime)" />
					<Switch v-model="restoreDirtyPages" label="Enable dirty page tracking (--track-dirty-pages)" />
					<div class="grid gap-2 border-t border-outline-gray-1 pt-2 sm:grid-cols-2">
						<div>
							<label class="mb-1 block text-p-xs-medium text-ink-gray-6">Drive overrides (--drive-override)</label>
							<TextInput v-model="restoreDriveOverrides" class="font-mono text-xs" placeholder="rootfs=/var/lib/koto/alt.ext4" />
						</div>
						<div>
							<label class="mb-1 block text-p-xs-medium text-ink-gray-6">Network overrides (--network-override)</label>
							<TextInput v-model="restoreNetworkOverrides" class="font-mono text-xs" placeholder="eth0=tap-alt-0" />
						</div>
						<div>
							<label class="mb-1 block text-p-xs-medium text-ink-gray-6">Pmem overrides (--pmem-override)</label>
							<TextInput v-model="restorePmemOverrides" class="font-mono text-xs" placeholder="pmem-0=/var/lib/koto/pmem.img" />
						</div>
						<div>
							<label class="mb-1 block text-p-xs-medium text-ink-gray-6">Vsock override (--vsock-override)</label>
							<TextInput v-model="restoreVsockOverride" class="font-mono text-xs" placeholder="/run/koto/v-alt.sock" />
						</div>
					</div>
				</div>
			</template>
			<template #actions>
				<div class="flex w-full justify-between gap-2">
					<div class="flex gap-2">
						<Button variant="outline" label="Clone as New VM" @click="cloneFromSnapshot" />
						<Button v-if="restoreTarget" variant="outline" icon-left="lucide-download" label="Export" @click="exportSnapshot(restoreTarget)" />
					</div>
					<div class="flex gap-2">
						<Button label="Cancel" @click="restoreTarget = null" />
						<Button variant="solid" label="Load Snapshot" :loading="restoring" @click="confirmInPlaceRestore" />
					</div>
				</div>
			</template>
		</Dialog>
	</div>
</template>

