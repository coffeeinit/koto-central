<script setup lang="ts">
import { Alert, Badge, Button, ScrollArea, Skeleton, TextInput } from 'frappe-ui'
import { onMounted, ref } from 'vue'
import { kotoApi } from '@/api/kotoV1'
import { useCentralWatch } from '@/composables/useCentralWatch'
import EmptyState from '@/components/common/EmptyState.vue'

// VM groups hold desired replicas. Scale sets the count, reconcile acts
// on drift, rollout restarts each replica. Apply upserts desired state
// for projects, groups, and VMs in one JSON document.
const groups = ref<any[]>([])
const loading = ref(true)
const error = ref('')
const note = ref('')
const form = ref({ name: '', project: 'default', region: '', replicas: '1', vcpus: '2', memory: '4096', disk: '40', image: '' })
const scaleDraft = ref<Record<string, string>>({})
const applyText = ref('{\n  "projects": [],\n  "groups": [],\n  "vms": []\n}')
const confirmDelete = ref<any | null>(null)

async function load() {
	loading.value = true
	try {
		const data = await kotoApi<any>('/groups')
		groups.value = data.groups
	} catch (e) {
		error.value = e instanceof Error ? e.message : 'Failed to load groups'
	} finally {
		loading.value = false
	}
}
onMounted(load)
useCentralWatch(load)

async function act(label: string, fn: () => Promise<any>) {
	error.value = ''
	note.value = ''
	try {
		const data = await fn()
		note.value = `${label}: ${data?.commands ? `${data.commands.length} commands` : 'done'}`
		await load()
	} catch (e) {
		error.value = e instanceof Error ? e.message : `${label} failed`
	}
}
const createGroup = () =>
	act('Create group', () =>
		kotoApi('/groups', {
			method: 'POST',
			body: {
				name: form.value.name,
				project: form.value.project,
				region: form.value.region,
				replicas: Number(form.value.replicas) || 0,
				vcpus: Number(form.value.vcpus) || 2,
				memory_megabytes: Number(form.value.memory) || 4096,
				disk_gigabytes: Number(form.value.disk) || 40,
				image: form.value.image,
			},
		}),
	)
const scale = (group: any) =>
	act(`Scale ${group.name}`, () =>
		kotoApi(`/groups/${group.id}/scale`, {
			method: 'POST',
			body: { replicas: Number(scaleDraft.value[group.id] ?? group.replicas) || 0 },
		}),
	)
const reconcile = (group: any) =>
	act(`Reconcile ${group.name}`, () =>
		kotoApi(`/groups/${group.id}/reconcile`, { method: 'POST', body: {} }),
	)
const rollout = (group: any) =>
	act(`Rollout ${group.name}`, () =>
		kotoApi(`/groups/${group.id}/rollout`, { method: 'POST', body: {} }),
	)
async function deleteGroup() {
	if (!confirmDelete.value) return
	const group = confirmDelete.value
	confirmDelete.value = null
	await act(`Delete ${group.name}`, () =>
		kotoApi(`/groups/${group.id}?confirm=true`, { method: 'DELETE' }),
	)
}
async function applyDesired() {
	let parsed: unknown
	try {
		parsed = JSON.parse(applyText.value)
	} catch {
		error.value = 'Apply document must be valid JSON.'
		return
	}
	await act('Apply', () => kotoApi('/apply', { method: 'POST', body: parsed }))
}
</script>

<template>
	<ScrollArea class="h-full">
		<div class="mx-auto w-full max-w-6xl p-4 md:p-6">
			<h1 class="text-xl font-semibold text-ink-gray-9">VM Groups</h1>
			<p class="mt-1 text-p-sm text-ink-gray-6">
				Desired replicas with reconcile, scale, and rollout restart.
			</p>
			<Alert v-if="error" theme="red" title="Group work failed" :description="error" class="mt-4" />
			<Alert v-if="note" theme="gray" title="Group work" :description="note" class="mt-4" />

			<div class="mt-4 flex flex-wrap gap-2">
				<TextInput v-model="form.name" placeholder="Group name" class="w-40" />
				<TextInput v-model="form.project" placeholder="Project" class="w-32" />
				<TextInput v-model="form.region" placeholder="Region" class="w-32" />
				<TextInput v-model="form.replicas" placeholder="Replicas" class="w-24" />
				<TextInput v-model="form.vcpus" placeholder="vCPU" class="w-20" />
				<TextInput v-model="form.memory" placeholder="Memory MiB" class="w-28" />
				<TextInput v-model="form.disk" placeholder="Disk GiB" class="w-24" />
				<TextInput v-model="form.image" placeholder="Image" class="w-44" />
				<Button variant="solid" label="Create group" @click="createGroup" />
			</div>

			<div v-if="loading" class="mt-4 space-y-2">
				<Skeleton v-for="i in 3" :key="i" class="h-16 rounded-6" />
			</div>
			<EmptyState
				v-else-if="!groups.length"
				icon="lucide-layers"
				title="No VM groups yet"
				description="Create a group to hold desired replicas for a set of VMs."
				class="mt-4"
			/>
			<div v-else class="mt-4 overflow-hidden rounded-6 border border-outline-gray-1">
				<div
					v-for="group in groups"
					:key="group.id"
					class="flex flex-wrap items-center gap-3 border-b border-outline-gray-1 px-4 py-3 last:border-b-0"
				>
					<div class="min-w-48 flex-1">
						<p class="text-base-medium text-ink-gray-8">{{ group.name }}</p>
						<p class="text-p-sm text-ink-gray-6">
							{{ group.project }} · {{ group.region || 'local' }} · desired
							{{ group.reconcile.desired }} · actual {{ group.reconcile.actual }} ·
							running {{ group.reconcile.running }}
						</p>
						<p
							v-for="action in group.reconcile.pending_actions"
							:key="action.action"
							class="text-p-xs text-ink-orange-7"
						>
							{{ action.action }} × {{ action.count }} — {{ action.reason }}
						</p>
					</div>
					<Badge
						:theme="group.reconcile.status === 'Synced' ? 'green' : 'orange'"
						variant="subtle"
						size="sm"
						:label="group.reconcile.status"
					/>
					<TextInput
						:model-value="scaleDraft[group.id] ?? String(group.replicas)"
						class="w-20"
						@update:model-value="(v: string) => (scaleDraft[group.id] = v)"
					/>
					<Button size="sm" label="Scale" @click="scale(group)" />
					<Button size="sm" label="Reconcile" @click="reconcile(group)" />
					<Button size="sm" label="Rollout restart" @click="rollout(group)" />
					<Button size="sm" theme="red" label="Delete" @click="confirmDelete = group" />
				</div>
			</div>

			<div v-if="confirmDelete" class="mt-4 flex items-center gap-3 rounded-6 border border-outline-red-2 bg-surface-red-1 px-4 py-3">
				<p class="flex-1 text-p-sm text-ink-red-8">
					Delete group {{ confirmDelete.name }}? VMs stay. Desired state goes away.
				</p>
				<Button size="sm" label="Cancel" @click="confirmDelete = null" />
				<Button size="sm" variant="solid" theme="red" label="Confirm delete" @click="deleteGroup" />
			</div>

			<h2 class="mb-2 mt-8 text-base-medium text-ink-gray-8">Apply desired state</h2>
			<p class="mb-2 text-p-sm text-ink-gray-6">
				One JSON document with projects, groups, and vms lists. Apply upserts each item.
			</p>
			<textarea
				v-model="applyText"
				rows="8"
				class="w-full rounded-6 border border-outline-gray-2 bg-surface-base px-3 py-2 font-mono text-xs text-ink-gray-9"
			/>
			<Button class="mt-2" variant="solid" label="Apply" @click="applyDesired" />
		</div>
	</ScrollArea>
</template>
