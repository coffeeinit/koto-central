<script setup lang="ts">
import { Alert, Badge, Button, Dialog, ScrollArea, Skeleton, TextInput } from 'frappe-ui'
import { onMounted, ref } from 'vue'
import { kotoApi } from '@/api/kotoV1'
import { useCentralWatch } from '@/composables/useCentralWatch'
import EmptyState from '@/components/common/EmptyState.vue'

const projects = ref<any[]>([])
const groups = ref<any[]>([])
const loading = ref(true)
const error = ref('')
const createOpen = ref(false)
const creating = ref(false)
const form = ref({ name: '', labels: '', max_vms: '', max_vcpus: '', max_memory: '', max_disk: '' })
const groupForm = ref({ name: '', project: 'default', region: '', replicas: '1', vcpus: '2', memory: '4096', disk: '40', image: '' })
const deleteTarget = ref<any>(null)

async function load() {
	loading.value = true
	try {
		const [p, g] = await Promise.all([kotoApi<any>('/projects'), kotoApi<any>('/groups')])
		projects.value = p.projects
		groups.value = g.groups
	} catch (e) {
		error.value = e instanceof Error ? e.message : 'Failed to load projects'
	} finally {
		loading.value = false
	}
}
onMounted(load)
useCentralWatch(load)

async function createProject() {
	creating.value = true
	error.value = ''
	try {
		await kotoApi('/projects', {
			method: 'POST',
			body: {
				name: form.value.name,
				labels: form.value.labels,
				quota: {
					max_vms: Number(form.value.max_vms) || 0,
					max_vcpus: Number(form.value.max_vcpus) || 0,
					max_memory_megabytes: Number(form.value.max_memory) || 0,
					max_disk_gigabytes: Number(form.value.max_disk) || 0,
				},
			},
		})
		createOpen.value = false
		await load()
	} catch (e) {
		error.value = e instanceof Error ? e.message : 'Failed to create project'
	} finally {
		creating.value = false
	}
}
async function createGroup() {
	error.value = ''
	try {
		await kotoApi('/groups', {
			method: 'POST',
			body: {
				name: groupForm.value.name,
				project: groupForm.value.project,
				region: groupForm.value.region,
				replicas: Number(groupForm.value.replicas) || 0,
				template: {
					vcpus: Number(groupForm.value.vcpus) || 2,
					memory_megabytes: Number(groupForm.value.memory) || 4096,
					disk_gigabytes: Number(groupForm.value.disk) || 40,
					image: groupForm.value.image,
				},
			},
		})
		await load()
	} catch (e) {
		error.value = e instanceof Error ? e.message : 'Failed to create group'
	}
}
async function deleteProject() {
	if (!deleteTarget.value) return
	await kotoApi(`/projects/${deleteTarget.value.id}?confirm=true`, { method: 'DELETE' })
	deleteTarget.value = null
	await load()
}
</script>

<template>
	<ScrollArea class="h-full">
		<div class="mx-auto w-full max-w-6xl p-4 md:p-6">
			<div class="mb-4 flex items-end justify-between gap-3">
				<div>
					<h1 class="text-xl font-semibold text-ink-gray-9">Projects</h1>
					<p class="mt-1 text-p-sm text-ink-gray-6">Namespaces with resource quotas and VM groups.</p>
				</div>
				<Button variant="solid" label="New project" icon-left="lucide-plus" @click="createOpen = true" />
			</div>
			<Alert v-if="error" theme="red" title="Project error" :description="error" class="mb-4" />
			<div v-if="loading" class="space-y-2"><Skeleton v-for="i in 3" :key="i" class="h-16 rounded-6" /></div>
			<EmptyState v-else-if="!projects.length" icon="lucide-folder" title="No projects yet" description="Create a project to group VMs and set quotas." />
			<div v-else class="overflow-hidden rounded-6 border border-outline-gray-1">
				<div v-for="project in projects" :key="project.id" class="flex items-center gap-3 border-b border-outline-gray-1 px-4 py-3 last:border-b-0">
					<div class="min-w-0 flex-1">
						<p class="text-base-medium text-ink-gray-8">{{ project.name }}</p>
						<p class="text-p-sm text-ink-gray-6">
							{{ project.use.vms }} VMs · {{ project.use.vcpus }} vCPU ·
							quota {{ project.quota.max_vms || '∞' }} VMs / {{ project.quota.max_vcpus || '∞' }} vCPU
						</p>
					</div>
					<Badge v-for="(value, key) in project.labels" :key="key" theme="gray" variant="subtle" size="sm" :label="`${key}=${value}`" />
					<Button size="sm" label="Delete" @click="deleteTarget = project" />
				</div>
			</div>

			<h2 class="mb-2 mt-8 text-base-medium text-ink-gray-8">VM groups · desired state</h2>
			<div class="mb-3 flex flex-wrap gap-2">
				<TextInput v-model="groupForm.name" placeholder="Group name" class="w-40" />
				<TextInput v-model="groupForm.project" placeholder="Project" class="w-36" />
				<TextInput v-model="groupForm.region" placeholder="Region" class="w-36" />
				<TextInput v-model="groupForm.replicas" placeholder="Replicas" class="w-28" />
				<TextInput v-model="groupForm.image" placeholder="Image" class="w-48" />
				<Button label="Create group" @click="createGroup" />
			</div>
			<div class="overflow-hidden rounded-6 border border-outline-gray-1">
				<div v-for="group in groups" :key="group.id" class="flex items-center gap-3 border-b border-outline-gray-1 px-4 py-3 last:border-b-0">
					<div class="flex-1">
						<p class="text-base-medium text-ink-gray-8">{{ group.name }}</p>
						<p class="text-p-sm text-ink-gray-6">
							{{ group.project }} · {{ group.region || 'local' }} ·
							desired {{ group.reconcile.desired }} · actual {{ group.reconcile.actual }} ·
							running {{ group.reconcile.running }}
						</p>
						<p v-for="action in group.reconcile.pending_actions" :key="action.action" class="text-p-xs text-ink-orange-7">
							Pending: {{ action.action }} × {{ action.count }} — {{ action.reason }}
						</p>
					</div>
					<Badge :theme="group.reconcile.status === 'Synced' ? 'green' : 'orange'" variant="subtle" size="sm" :label="group.reconcile.status" />
				</div>
				<p v-if="!groups.length" class="px-4 py-6 text-p-sm text-ink-gray-6">No VM groups yet.</p>
			</div>

			<Dialog v-model="createOpen" :options="{ title: 'New project', size: 'md' }">
				<template #body-content>
					<div class="space-y-4">
						<div><label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Name</label><TextInput v-model="form.name" placeholder="web" /></div>
						<div><label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Labels</label><TextInput v-model="form.labels" placeholder="team=core" /></div>
						<div class="grid gap-3 sm:grid-cols-2">
							<div><label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Max VMs</label><TextInput v-model="form.max_vms" placeholder="0 = no limit" /></div>
							<div><label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Max vCPU</label><TextInput v-model="form.max_vcpus" placeholder="0 = no limit" /></div>
							<div><label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Max memory MiB</label><TextInput v-model="form.max_memory" placeholder="0 = no limit" /></div>
							<div><label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Max disk GiB</label><TextInput v-model="form.max_disk" placeholder="0 = no limit" /></div>
						</div>
					</div>
				</template>
				<template #actions>
					<div class="flex justify-end gap-2">
						<Button label="Cancel" @click="createOpen = false" />
						<Button variant="solid" label="Create project" :loading="creating" @click="createProject" />
					</div>
				</template>
			</Dialog>
			<Dialog :model-value="!!deleteTarget" :options="{ title: 'Delete project', size: 'sm' }" @update:model-value="(v: boolean) => !v && (deleteTarget = null)">
				<template #body-content>
					<p class="text-p-sm text-ink-gray-7">Delete project {{ deleteTarget?.name }}? VMs keep running.</p>
				</template>
				<template #actions>
					<div class="flex justify-end gap-2">
						<Button label="Cancel" @click="deleteTarget = null" />
						<Button variant="solid" theme="red" label="Delete" @click="deleteProject" />
					</div>
				</template>
			</Dialog>
		</div>
	</ScrollArea>
</template>
