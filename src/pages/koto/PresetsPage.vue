<script setup lang="ts">
import {
	Alert,
	Badge,
	Button,
	Dialog,
	ScrollArea,
	Select,
	Skeleton,
	Textarea,
	TextInput,
} from 'frappe-ui'
import { computed, onMounted, ref } from 'vue'
import { kotoApi } from '@/api/kotoV1'
import SettingsSection from '@/components/common/SettingsSection.vue'
import { useServerMapData } from '@/composables/useServerMapData'
import { errorToast, successToast } from '@/lib/feedback'

interface PresetRow {
	name: string
	cpus: number
	memory_mib: number
	kernel: string
	image: string
	rootfs_format: 'ext4' | 'squashfs'
	boot_args: string
	network: string
	description: string
	created_at: string
}

const presets = ref<PresetRow[]>([])
const loading = ref(true)
const error = ref('')

const { servers, reload: reloadServers } = useServerMapData()

// Create Preset Dialog
const createOpen = ref(false)
const presetName = ref('')
const presetCpus = ref('2')
const presetMem = ref('2048')
const presetKernel = ref('vmlinux-6.6.58')
const presetImage = ref('ghcr.io/coffeeinit/koto-ubuntu:24.04')
const presetFormat = ref<'ext4' | 'squashfs'>('ext4')
const presetNetwork = ref('koto-default')
const presetDesc = ref('')

// Apply preset to VM
const targetVmId = ref<Record<string, string>>({})

// Declarative Apply Editor
const manifest = ref(`name: api-worker-01
cpus: 2
memory_mib: 2048
image: ghcr.io/coffeeinit/koto-ubuntu:24.04
kernel: vmlinux-6.6.58`)
const diffOutput = ref('')
const applyBusy = ref(false)
const composeName = ref('shop')
const composeServices = ref('[{"name":"web","image":"ghcr.io/coffeeinit/koto-ubuntu:24.04","replicas":1,"vcpus":1,"memory_megabytes":1024}]')
const composeProjects = ref<any[]>([])
const composeBusy = ref(false)
async function loadCompose() {
	try {
		const res = await kotoApi<{ projects: any[] }>('/compose')
		composeProjects.value = res.projects ?? []
	} catch {
		composeProjects.value = []
	}
}
async function runCompose(action: 'up' | 'down') {
	composeBusy.value = true
	try {
		const body: Record<string, unknown> = { name: composeName.value.trim() }
		if (action === 'up') {
			const text = composeServices.value.trim()
			body.services = text.startsWith('[') || text.startsWith('{') ? JSON.parse(text) : undefined
			if (!body.services) body.manifest = text
		}
		const res = await kotoApi<any>(`/compose/${action}`, { method: 'POST', body })
		await loadCompose()
		await reloadServers()
		successToast(`Compose ${res.project.name} is ${res.project.status}`)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : `Compose ${action} failed`)
	} finally {
		composeBusy.value = false
	}
}

async function load() {
	loading.value = true
	error.value = ''
	try {
		const res = await kotoApi<{ presets: PresetRow[] }>('/presets')
		presets.value = res.presets
	} catch (e) {
		error.value = e instanceof Error ? e.message : 'Failed to load presets'
	} finally {
		loading.value = false
	}
}

onMounted(() => { void load(); void loadCompose() })

const vmOptions = computed(() =>
	servers.value.map((s) => ({
		label: `${s.title} (${s.resource_id})`,
		value: s.resource_id,
	})),
)

async function createPreset() {
	try {
		await kotoApi('/presets', {
			method: 'POST',
			body: {
				name: presetName.value.trim(),
				cpus: Number(presetCpus.value || 2),
				memory_mib: Number(presetMem.value || 2048),
				kernel: presetKernel.value.trim(),
				image: presetImage.value.trim(),
				rootfs_format: presetFormat.value,
				network: presetNetwork.value.trim(),
				description: presetDesc.value.trim(),
			},
		})
		createOpen.value = false
		presetName.value = ''
		presetDesc.value = ''
		await load()
		successToast('VM preset saved')
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Could not create preset')
	}
}

async function deletePreset(name: string) {
	try {
		await kotoApi(`/presets/${encodeURIComponent(name)}`, { method: 'DELETE' })
		await load()
		successToast(`Removed preset ${name}`)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to delete preset')
	}
}

async function applyPresetToVm(presetName: string) {
	const vmId = targetVmId.value[presetName]
	if (!vmId) return
	try {
		await kotoApi(`/vms/${encodeURIComponent(vmId)}/lifecycle`, {
			method: 'POST',
			body: { action: 'preset-apply', preset: presetName },
		})
		await reloadServers()
		successToast(`Applied preset '${presetName}' to ${vmId}`)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to apply preset')
	}
}

async function runDeclarative(action: 'diff' | 'apply' | 'delete') {
	applyBusy.value = true
	diffOutput.value = ''
	try {
		const res = await kotoApi<{ diff?: string; message?: string }>('/apply', {
			method: 'POST',
			body: { action, manifest: manifest.value },
		})
		if (action === 'diff') {
			diffOutput.value = res.diff || 'No changes'
		} else {
			diffOutput.value = res.message || `${action} succeeded`
			await reloadServers()
			successToast(res.message || `Declarative ${action} completed`)
		}
	} catch (e) {
		errorToast(e instanceof Error ? e.message : `Declarative ${action} failed`)
	} finally {
		applyBusy.value = false
	}
}
</script>

<template>
	<ScrollArea class="h-full">
		<div class="mx-auto w-full max-w-5xl px-3 pb-10 pt-3 md:px-4 md:pt-4 lg:pt-8">
			<Teleport defer to="#header-actions">
				<Button
					variant="solid"
					icon-left="lucide-plus"
					label="Create Preset"
					@click="createOpen = true"
				/>
			</Teleport>

			<div class="mb-6 space-y-1">
				<h1 class="text-xl-semibold text-ink-gray-9">Presets & Declarative Apply</h1>
				<p class="text-p-sm text-ink-gray-6">
					Manage reusable Firecracker VM presets (<span class="font-mono">koto preset</span>) and reconcile declarative manifests (<span class="font-mono">koto apply -f / diff / delete</span> & <span class="font-mono">koto compose</span>).
				</p>
			</div>

			<div v-if="loading && !presets.length" class="space-y-4">
				<Skeleton class="h-28 rounded-6" />
				<Skeleton class="h-44 rounded-6" />
			</div>

			<Alert
				v-else-if="error && !presets.length"
				theme="red"
				title="Could not load presets"
				:description="error"
				:primary-action="{ label: 'Retry', onClick: load }"
			/>

			<div v-else class="divide-y divide-outline-gray-1">
				<SettingsSection
					title="VM Presets"
					description="Apply repeatable CPU, memory, kernel, and rootfs configurations to microVMs."
				>
					<div class="grid gap-3 md:grid-cols-2">
						<div
							v-for="p in presets"
							:key="p.name"
							class="flex flex-col justify-between rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-3"
						>
							<div class="space-y-1.5">
								<div class="flex items-start justify-between gap-2">
									<div>
										<span class="font-mono text-base-semibold text-ink-gray-9">{{ p.name }}</span>
										<p class="text-p-xs text-ink-gray-6">{{ p.description || 'Custom Firecracker preset' }}</p>
									</div>
									<Button
										size="sm"
										variant="ghost"
										theme="red"
										icon="lucide-trash-2"
										aria-label="Delete preset"
										@click="deletePreset(p.name)"
									/>
								</div>
								<div class="flex flex-wrap gap-1.5 font-mono text-xs text-ink-gray-7">
									<Badge :label="`${p.cpus} vCPU`" theme="gray" />
									<Badge :label="`${p.memory_mib} MiB`" theme="gray" />
									<Badge :label="p.rootfs_format" theme="blue" />
									<span class="px-1.5 py-0.5 text-ink-gray-6">{{ p.kernel }}</span>
								</div>
								<p class="truncate font-mono text-xs text-ink-gray-5">{{ p.image }}</p>
							</div>

							<div v-if="vmOptions.length" class="flex items-center gap-2 border-t border-outline-gray-1 pt-3">
								<Select
									v-model="targetVmId[p.name]"
									class="flex-1"
									:options="vmOptions"
									placeholder="Select VM…"
								/>
								<Button
									size="sm"
									variant="outline"
									label="Apply to VM"
									:disabled="!targetVmId[p.name]"
									@click="applyPresetToVm(p.name)"
								/>
							</div>
						</div>
					</div>
				</SettingsSection>

				<SettingsSection
					title="Compose Projects"
					description="Compose up creates service VMs. Compose down stops or removes them. Central stores project state."
				>
					<div class="space-y-3 rounded-5 border border-outline-gray-1 bg-surface-base p-4">
						<div class="grid gap-2 sm:grid-cols-[1fr_auto_auto]">
							<TextInput v-model="composeName" placeholder="Project name" />
							<Button size="sm" variant="solid" label="Compose Up" :loading="composeBusy" @click="runCompose('up')" />
							<Button size="sm" variant="outline" theme="red" label="Compose Down" :loading="composeBusy" @click="runCompose('down')" />
						</div>
						<Textarea v-model="composeServices" :rows="3" class="font-mono text-xs" placeholder='[{"name":"web","image":"ubuntu:24.04","replicas":1}]' />
						<div v-if="composeProjects.length" class="space-y-2">
							<div v-for="proj in composeProjects" :key="proj.name" class="flex flex-wrap items-center gap-2 text-p-sm">
								<span class="font-mono font-medium">{{ proj.name }}</span>
								<Badge :label="proj.status" :theme="proj.status === 'up' ? 'green' : proj.status === 'partial' ? 'orange' : 'gray'" />
								<span class="font-mono text-xs text-ink-gray-6">{{ proj.services.map((x: any) => x.name + ' x' + x.replicas + ' (' + x.vm_ids.join(', ') + ')').join(' · ') }}</span>
								<Button size="sm" variant="ghost" label="Down" @click="composeName = proj.name; runCompose('down')" />
							</div>
						</div>
						<p v-else class="text-p-sm text-ink-gray-6">No compose projects yet.</p>
					</div>
				</SettingsSection>

				<SettingsSection
					title="Declarative Apply, Diff & Compose"
					description="Reconcile YAML or JSON microVM manifests via koto apply -f, preview with koto diff -f, or tear down with koto delete -f."
				>
					<div class="space-y-3 rounded-5 border border-outline-gray-1 bg-surface-base p-4">
						<Textarea
							v-model="manifest"
							:rows="6"
							class="font-mono text-xs"
							placeholder="name: worker-01&#10;cpus: 2&#10;memory_mib: 2048"
						/>
						<div class="flex flex-wrap items-center justify-between gap-2">
							<p class="text-p-xs text-ink-gray-5">
								CLI compose equivalents: <span class="font-mono">koto compose up -f koto-compose.yaml</span>, <span class="font-mono">ps</span>, <span class="font-mono">down</span>
							</p>
							<div class="flex items-center gap-2">
								<Button
									size="sm"
									variant="outline"
									label="Diff (koto diff)"
									:loading="applyBusy"
									@click="runDeclarative('diff')"
								/>
								<Button
									size="sm"
									variant="outline"
									theme="red"
									label="Delete (koto delete)"
									:loading="applyBusy"
									@click="runDeclarative('delete')"
								/>
								<Button
									size="sm"
									variant="solid"
									label="Apply Manifest"
									:loading="applyBusy"
									@click="runDeclarative('apply')"
								/>
							</div>
						</div>

						<pre
							v-if="diffOutput"
							class="overflow-x-auto rounded-4 border border-outline-gray-2 bg-surface-gray-1 p-3 font-mono text-xs text-ink-gray-9"
						>{{ diffOutput }}</pre>
					</div>
				</SettingsSection>
			</div>
		</div>

		<Dialog v-model="createOpen" :options="{ title: 'Create VM Preset', size: 'md' }">
			<template #body-content>
				<div class="space-y-3">
					<div>
						<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Preset name</label>
						<TextInput v-model="presetName" placeholder="gpu-worker" />
					</div>
					<div class="grid gap-3 sm:grid-cols-2">
						<div>
							<label class="mb-1 block text-p-sm-medium text-ink-gray-7">vCPUs</label>
							<TextInput v-model="presetCpus" />
						</div>
						<div>
							<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Memory (MiB)</label>
							<TextInput v-model="presetMem" />
						</div>
					</div>
					<div class="grid gap-3 sm:grid-cols-2">
						<div>
							<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Kernel</label>
							<TextInput v-model="presetKernel" />
						</div>
						<div>
							<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Rootfs Format</label>
							<Select
								v-model="presetFormat"
								:options="[
									{ label: 'ext4', value: 'ext4' },
									{ label: 'squashfs', value: 'squashfs' },
								]"
							/>
						</div>
					</div>
					<div>
						<label class="mb-1 block text-p-sm-medium text-ink-gray-7">OCI Image</label>
						<TextInput v-model="presetImage" />
					</div>
					<div>
						<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Default Network</label>
						<TextInput v-model="presetNetwork" />
					</div>
					<div>
						<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Description</label>
						<TextInput v-model="presetDesc" placeholder="Short description" />
					</div>
				</div>
			</template>
			<template #actions>
				<div class="flex justify-end gap-2">
					<Button label="Cancel" @click="createOpen = false" />
					<Button variant="solid" label="Save Preset" @click="createPreset" />
				</div>
			</template>
		</Dialog>
	</ScrollArea>
</template>
