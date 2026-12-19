<script setup lang="ts">
import {
	Alert,
	Button,
	Dialog,
	ScrollArea,
	Select,
	Skeleton,
	TabList,
	Tabs,
	TabTrigger,
	TextInput,
} from 'frappe-ui'
import { computed, onMounted, ref } from 'vue'
import { kotoApi, type NodeSummary } from '@/api/kotoV1'
import EmptyState from '@/components/common/EmptyState.vue'
import { errorToast, successToast } from '@/lib/feedback'

// Synced image rows come from node reports. Central does not invent
// channel, mount, format, or size values for a row.
interface SyncedImage {
	id: string
	ref: string
	name?: string
	registry?: string
	tag?: string
	size_bytes?: number
	digest?: string
	node?: string
	node_id?: string
	node_name?: string
}

interface CommandResult {
	id?: string
	action?: string
	status?: string
	detail?: string
	result?: unknown
}

const TABS = [
	{ label: 'OCI Images', value: 'images', iconLeft: 'lucide-layers' },
	{ label: 'Linux Kernels', value: 'kernels', iconLeft: 'lucide-cpu' },
	{ label: 'Registries', value: 'registries', iconLeft: 'lucide-package' },
	{ label: 'Build Cache', value: 'cache', iconLeft: 'lucide-hard-drive' },
]

const activeTab = ref('images')
const images = ref<SyncedImage[]>([])
const nodes = ref<NodeSummary[]>([])
const vmImageRefs = ref<string[] | null>(null)
const loading = ref(true)
const error = ref('')
const searchQuery = ref('')
const busyKey = ref('')
const lastResult = ref('')

const pullOpen = ref(false)
const pullRef = ref('')
const pullNodeId = ref('')
const inspectImage = ref<SyncedImage | null>(null)
const inspectResult = ref('')

const nodeOptions = computed(() => [
	{ label: 'Any connected node', value: '' },
	...nodes.value
		.filter((n) => n.status === 'Connected' && !n.cordoned)
		.map((n) => ({ label: `${n.name} (${n.region})`, value: n.id })),
])

const visibleImages = computed(() => {
	const q = searchQuery.value.trim().toLowerCase()
	if (!q) return images.value
	return images.value.filter((img) =>
		[img.ref, img.name, img.registry, img.tag, img.digest, img.node, img.node_name]
			.filter(Boolean)
			.join(' ')
			.toLowerCase()
			.includes(q),
	)
})

function normalizeRef(ref: string): string {
	return ref.trim().toLowerCase().replace(/^docker\.io\/(library\/)?/, '')
}

function vmCount(img: SyncedImage): string {
	if (vmImageRefs.value === null) return '—'
	const refs = new Set(
		[img.ref, img.name && img.tag ? `${img.name}:${img.tag}` : '', img.name || '']
			.filter(Boolean)
			.map(normalizeRef),
	)
	return String(vmImageRefs.value.filter((ref) => refs.has(normalizeRef(ref))).length)
}

function formatSize(bytes?: number): string {
	if (bytes === undefined || bytes === null || !Number.isFinite(bytes)) return '—'
	if (bytes < 1024) return `${bytes} B`
	const units = ['KiB', 'MiB', 'GiB', 'TiB']
	let value = bytes / 1024
	let unit = units[0]
	for (let i = 1; i < units.length && value >= 1024; i += 1) {
		value /= 1024
		unit = units[i]
	}
	return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${unit}`
}

function nodeLabel(img: SyncedImage): string {
	return img.node_name || img.node || img.node_id || '—'
}

async function load() {
	loading.value = true
	error.value = ''
	try {
		const [imageData, nodeData, vmData] = await Promise.all([
			kotoApi<any>('/images'),
			kotoApi<{ nodes: NodeSummary[] }>('/nodes').catch(() => ({ nodes: [] })),
			kotoApi<any>('/vms?limit=500').catch(() => null),
		])
		const rows = Array.isArray(imageData) ? imageData : imageData.images
		images.value = (Array.isArray(rows) ? rows : [])
			.filter((img: any) => img && (img.ref || img.name))
			.map((img: any) => ({
				id: String(img.id || img.digest || img.ref || img.name),
				ref: String(img.ref || (img.tag ? `${img.name}:${img.tag}` : img.name)),
				name: img.name ? String(img.name) : undefined,
				registry: img.registry ? String(img.registry) : undefined,
				tag: img.tag ? String(img.tag) : undefined,
				size_bytes:
					typeof img.size_bytes === 'number' ? img.size_bytes : undefined,
				digest: img.digest ? String(img.digest) : undefined,
				node: img.node ? String(img.node) : undefined,
				node_id: img.node_id ? String(img.node_id) : undefined,
				node_name: img.node_name ? String(img.node_name) : undefined,
			}))
		nodes.value = nodeData.nodes ?? []
		const connected = nodes.value.filter((n) => n.status === 'Connected')
		if (!pullNodeId.value && connected.length === 1) pullNodeId.value = connected[0].id
		vmImageRefs.value = vmData
			? (vmData.vms ?? [])
					.map((vm: any) => String(vm.image || vm.image_title || vm.image_offering || ''))
					.filter(Boolean)
			: null
	} catch (e) {
		error.value = e instanceof Error ? e.message : 'Failed to load synced images'
	} finally {
		loading.value = false
	}
}

onMounted(load)

// Image verbs go through the node command queue. The queue response is
// the result: a queued or acked command, or a visible error. Central
// does not mark a row changed before a node reports new state.
async function dispatchImageCommand(
	action: 'image.inspect' | 'image.pull' | 'image.push' | 'image.delete',
	targetId: string,
	payload: Record<string, unknown>,
): Promise<CommandResult> {
	const data = await kotoApi<any>('/commands', {
		method: 'POST',
		body: { action, target_id: targetId, payload },
	})
	const command: CommandResult = data.command ?? data
	const status = command.status || 'queued'
	const detail = command.detail ? `: ${command.detail}` : ''
	lastResult.value = `${action} ${status}${command.id ? ` (${command.id})` : ''}${detail}`
	if (status === 'failed') throw new Error(lastResult.value)
	successToast(lastResult.value)
	return command
}

async function openInspect(img: SyncedImage) {
	inspectImage.value = img
	inspectResult.value = ''
	busyKey.value = `inspect:${img.id}`
	try {
		const command = await dispatchImageCommand(
			'image.inspect',
			img.node_id || img.node || img.id,
			{ image_id: img.id, ref: img.ref, digest: img.digest, node_id: img.node_id || img.node },
		)
		inspectResult.value = JSON.stringify(command.result ?? command, null, 2)
	} catch (e) {
		inspectResult.value = e instanceof Error ? e.message : 'Inspect failed'
		errorToast(inspectResult.value)
	} finally {
		busyKey.value = ''
	}
}

async function pushImage(img: SyncedImage) {
	busyKey.value = `push:${img.id}`
	try {
		await dispatchImageCommand('image.push', img.node_id || img.node || img.id, {
			image_id: img.id,
			ref: img.ref,
			digest: img.digest,
			node_id: img.node_id || img.node,
		})
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Push failed')
	} finally {
		busyKey.value = ''
	}
}

async function deleteImage(img: SyncedImage) {
	busyKey.value = `delete:${img.id}`
	try {
		await dispatchImageCommand('image.delete', img.node_id || img.node || img.id, {
			image_id: img.id,
			ref: img.ref,
			digest: img.digest,
			node_id: img.node_id || img.node,
		})
		await load()
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Delete failed')
	} finally {
		busyKey.value = ''
	}
}

async function submitPull() {
	const ref = pullRef.value.trim()
	if (!ref) {
		errorToast('Image reference is required')
		return
	}
	busyKey.value = 'pull'
	try {
		await dispatchImageCommand('image.pull', pullNodeId.value || ref, {
			ref,
			node_id: pullNodeId.value || undefined,
		})
		pullOpen.value = false
		pullRef.value = ''
		await load()
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Pull failed')
	} finally {
		busyKey.value = ''
	}
}
</script>

<template>
	<ScrollArea class="h-full">
		<div class="mx-auto w-full max-w-5xl px-3 pb-10 pt-3 md:px-4 md:pt-4 lg:pt-8">
			<Teleport defer to="#header-actions">
				<Button
					variant="solid"
					icon-left="lucide-download"
					label="Pull OCI Image"
					@click="pullOpen = true"
				/>
			</Teleport>

			<div class="mb-5 space-y-1">
				<h1 class="text-xl-semibold text-ink-gray-9">Images & Kernels</h1>
				<p class="text-p-sm text-ink-gray-6">
					Images synced from nodes. Pull, push, inspect, and delete run as node commands.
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

			<Alert
				v-if="lastResult"
				theme="green"
				title="Last image command"
				:description="lastResult"
				class="mb-4"
			/>

			<div v-if="loading && !images.length" class="space-y-3">
				<Skeleton class="h-28 rounded-6" />
				<Skeleton class="h-28 rounded-6" />
			</div>

			<Alert
				v-else-if="error"
				theme="red"
				title="Could not load synced images"
				:description="error"
				:primary-action="{ label: 'Retry', onClick: load }"
			/>

			<template v-else>
				<div v-if="activeTab === 'images'" class="space-y-4">
					<TextInput
						v-model="searchQuery"
						placeholder="Search synced images by ref, registry, tag, digest, or node"
					/>
					<EmptyState
						v-if="!visibleImages.length"
						icon="lucide-layers"
						:title="images.length ? 'No synced images match the search' : 'No synced images'"
						:description="
							images.length
								? 'Clear the search to see every synced image.'
								: 'No node has reported an image yet. Pull an image to a node, then wait for its next sync.'
						"
					>
						<template #action>
							<Button
								v-if="!images.length"
								variant="solid"
								label="Pull OCI Image"
								@click="pullOpen = true"
							/>
							<Button v-else label="Clear search" @click="searchQuery = ''" />
						</template>
					</EmptyState>

					<div v-else class="overflow-x-auto rounded-5 border border-outline-gray-1">
						<table class="w-full text-left text-p-sm">
							<thead class="border-b border-outline-gray-1 bg-surface-gray-1 text-p-xs-medium text-ink-gray-5">
								<tr>
									<th class="px-3.5 py-2.5">Reference</th>
									<th class="px-3.5 py-2.5">Registry</th>
									<th class="px-3.5 py-2.5">Tag</th>
									<th class="px-3.5 py-2.5">Node</th>
									<th class="px-3.5 py-2.5">Size</th>
									<th class="px-3.5 py-2.5">VMs</th>
									<th class="px-3.5 py-2.5 text-right">Actions</th>
								</tr>
							</thead>
							<tbody class="divide-y divide-outline-gray-1">
								<tr v-for="img in visibleImages" :key="`${img.node_id || img.node || ''}:${img.id}`" class="hover:bg-surface-gray-1/40">
									<td class="px-3.5 py-2.5">
										<div class="font-mono text-xs font-medium text-ink-gray-9">{{ img.ref }}</div>
										<div v-if="img.name || img.digest" class="mt-0.5 font-mono text-p-xs text-ink-gray-5">
											<span v-if="img.name">{{ img.name }}</span>
											<span v-if="img.name && img.digest"> · </span>
											<span v-if="img.digest">{{ img.digest.slice(0, 24) }}…</span>
										</div>
									</td>
									<td class="px-3.5 py-2.5 font-mono text-xs text-ink-gray-7">{{ img.registry || '—' }}</td>
									<td class="px-3.5 py-2.5 font-mono text-xs text-ink-gray-7">{{ img.tag || '—' }}</td>
									<td class="px-3.5 py-2.5 text-xs text-ink-gray-7">{{ nodeLabel(img) }}</td>
									<td class="px-3.5 py-2.5 font-mono text-xs tabular-nums text-ink-gray-7">
										{{ formatSize(img.size_bytes) }}
									</td>
									<td class="px-3.5 py-2.5 font-mono text-xs tabular-nums text-ink-gray-7">
										{{ vmCount(img) }}
									</td>
									<td class="px-3.5 py-2.5">
										<div class="flex flex-wrap items-center justify-end gap-1">
											<Button
												size="sm"
												variant="ghost"
												label="Inspect"
												:loading="busyKey === `inspect:${img.id}`"
												@click="openInspect(img)"
											/>
											<Button
												size="sm"
												variant="outline"
												label="Push"
												:loading="busyKey === `push:${img.id}`"
												@click="pushImage(img)"
											/>
											<Button
												size="sm"
												variant="ghost"
												theme="red"
												icon="lucide-trash-2"
												aria-label="Delete image"
												:loading="busyKey === `delete:${img.id}`"
												@click="deleteImage(img)"
											/>
										</div>
									</td>
								</tr>
							</tbody>
						</table>
					</div>
				</div>

				<EmptyState
					v-else-if="activeTab === 'kernels'"
					icon="lucide-cpu"
					title="No synced kernels"
					description="No node has reported kernel inventory to Central."
				/>
				<EmptyState
					v-else-if="activeTab === 'registries'"
					icon="lucide-package"
					title="No synced registries"
					description="No node has reported registry configuration to Central."
				/>
				<EmptyState
					v-else
					icon="lucide-hard-drive"
					title="No synced build cache"
					description="No node has reported build cache usage to Central."
				/>
			</template>
		</div>

		<Dialog v-model="pullOpen" title="Pull OCI Image" size="md">
			<template #default>
				<div class="space-y-4">
					<div>
						<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Image reference</label>
						<TextInput v-model="pullRef" placeholder="ghcr.io/org/app:v1" />
					</div>
					<div>
						<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Node</label>
						<Select v-model="pullNodeId" :options="nodeOptions" />
					</div>
					<p class="text-p-xs text-ink-gray-5">
						The pull runs as a node command. The image appears after the node syncs it.
					</p>
				</div>
			</template>
			<template #actions>
				<div class="flex justify-end gap-2">
					<Button label="Cancel" @click="pullOpen = false" />
					<Button
						variant="solid"
						label="Pull Image"
						:loading="busyKey === 'pull'"
						@click="submitPull"
					/>
				</div>
			</template>
		</Dialog>

		<Dialog
			:model-value="!!inspectImage"
			:title="inspectImage ? inspectImage.ref : 'Image Details'"
			size="lg"
			@update:model-value="(v: boolean) => !v && (inspectImage = null)"
		>
			<template #default>
				<div v-if="inspectImage" class="space-y-4 text-p-sm">
					<div class="grid gap-3 rounded-4 border border-outline-gray-1 bg-surface-gray-1/60 p-3 sm:grid-cols-3">
						<div>
							<p class="text-p-xs text-ink-gray-5">ID</p>
							<p class="break-all font-mono text-xs text-ink-gray-9">{{ inspectImage.id }}</p>
						</div>
						<div>
							<p class="text-p-xs text-ink-gray-5">Node</p>
							<p class="font-mono text-xs text-ink-gray-9">{{ nodeLabel(inspectImage) }}</p>
						</div>
						<div>
							<p class="text-p-xs text-ink-gray-5">Size</p>
							<p class="font-mono text-xs text-ink-gray-9">{{ formatSize(inspectImage.size_bytes) }}</p>
						</div>
						<div>
							<p class="text-p-xs text-ink-gray-5">Registry</p>
							<p class="break-all font-mono text-xs text-ink-gray-9">{{ inspectImage.registry || '—' }}</p>
						</div>
						<div>
							<p class="text-p-xs text-ink-gray-5">Tag</p>
							<p class="font-mono text-xs text-ink-gray-9">{{ inspectImage.tag || '—' }}</p>
						</div>
						<div>
							<p class="text-p-xs text-ink-gray-5">VMs</p>
							<p class="font-mono text-xs text-ink-gray-9">{{ vmCount(inspectImage) }}</p>
						</div>
					</div>
					<div>
						<p class="text-p-xs text-ink-gray-5">Digest</p>
						<p class="break-all font-mono text-xs text-ink-gray-9">{{ inspectImage.digest || '—' }}</p>
					</div>
					<div v-if="inspectResult">
						<p class="mb-1.5 text-p-xs-medium text-ink-gray-6">Node inspect result</p>
						<pre class="max-h-64 overflow-auto rounded-4 border border-outline-gray-1 bg-surface-gray-1 p-2.5 font-mono text-xs">{{ inspectResult }}</pre>
					</div>
				</div>
			</template>
			<template #actions>
				<Button label="Close" @click="inspectImage = null" />
			</template>
		</Dialog>
	</ScrollArea>
</template>
