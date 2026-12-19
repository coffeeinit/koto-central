<script setup lang="ts">
import {
	Alert,
	Badge,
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
import { kotoApi } from '@/api/kotoV1'
import EmptyState from '@/components/common/EmptyState.vue'
import { errorToast, successToast } from '@/lib/feedback'

interface OciImage {
	id: string
	ref: string
	tag: string
	offering: string
	architecture: string
	rootfs_format: 'ext4' | 'squashfs'
	rootfs_size_mib: number
	compressed_size_mib: number
	digest: string
	channel: 'stable' | 'candidate' | 'deprecated'
	verified: boolean
	mounted: boolean
	mount_path: string | null
	layers: string[]
	labels: Record<string, string>
	created_at: string
	instances?: number
}

interface KernelRow {
	name: string
	version: string
	arch: string
	path: string
	default_boot_args: string
	size_mib: number
	created_at: string
}

interface RegistryRow {
	name: string
	url: string
	authenticated: boolean
	username: string | null
	is_default: boolean
	created_at: string
}

interface BuildRow {
	id: string
	ref: string
	status: string
	progress: number
	steps: { name: string; status: string }[]
	image_id: string | null
}
interface ImagesPayload {
	builds?: BuildRow[]
	images: OciImage[]
	kernels: KernelRow[]
	registries: RegistryRow[]
	build_cache: { total_mib: number; entries: number; last_pruned: string | null }
}

const TABS = [
	{ label: 'OCI Images', value: 'images', iconLeft: 'lucide-layers' },
	{ label: 'Linux Kernels', value: 'kernels', iconLeft: 'lucide-cpu' },
	{ label: 'Registries', value: 'registries', iconLeft: 'lucide-package' },
	{ label: 'Build Cache', value: 'cache', iconLeft: 'lucide-hard-drive' },
]

const activeTab = ref('images')
const data = ref<ImagesPayload | null>(null)
const loading = ref(true)
const error = ref('')

// Pull / Build Dialog
const pullOpen = ref(false)
const pullMode = ref<'pull' | 'build'>('pull')
const pullRef = ref('ghcr.io/coffeeinit/koto-node:22')
const pullFormat = ref<'ext4' | 'squashfs'>('ext4')
const pullSize = ref('256')
const pulling = ref(false)
const searchQuery = ref('')
const searchResults = ref<OciImage[] | null>(null)
const builds = ref<BuildRow[]>([])
const buildEvents = ref<any[]>([])
const loadOpen = ref(false)
const loadText = ref('')
const inspectHistory = ref<any[]>([])
const inspectManifest = ref<any>(null)

// Inspect Dialog
const inspectImage = ref<OciImage | null>(null)
const tagTarget = ref('')
const labelKey = ref('')
const labelValue = ref('')

// Compare / Diff Dialog (koto image diff)
const diffOpen = ref(false)
const diffA = ref('')
const diffB = ref('')
const diffResult = ref<Record<string, unknown> | null>(null)
const diffBusy = ref(false)

// Add Kernel Dialog
const kernelOpen = ref(false)
const kernelName = ref('vmlinux-6.12.8')
const kernelPath = ref('/var/lib/koto/kernels/vmlinux-6.12.8')
const kernelArch = ref('x86_64')
const kernelBootArgs = ref('console=ttyS0 reboot=k panic=1 pci=off init=/koto-init')
const addingKernel = ref(false)

// Add Registry Dialog
const regOpen = ref(false)
const regName = ref('')
const regUrl = ref('')
const regUsername = ref('')
const addingReg = ref(false)

async function load() {
	loading.value = true
	error.value = ''
	try {
		data.value = await kotoApi<ImagesPayload>('/images')
		builds.value = data.value.builds ?? []
	} catch (e) {
		error.value = e instanceof Error ? e.message : 'Failed to load images and kernels'
	} finally {
		loading.value = false
	}
}

onMounted(load)

async function pollBuild(buildId: string) {
	let since = 0
	buildEvents.value = []
	for (let i = 0; i < 40; i += 1) {
		const res = await kotoApi<any>(`/images/builds/${encodeURIComponent(buildId)}/events?since=${since}&wait=5`)
		buildEvents.value = [...buildEvents.value, ...(res.events ?? [])]
		since = res.next_since ?? since
		const row = builds.value.find((b) => b.id === buildId)
		if (row) { row.status = res.status; row.progress = res.progress; row.steps = res.steps }
		if (res.status === 'succeeded' || res.status === 'failed') break
	}
	await load()
}
async function runSearch() {
	try {
		const res = await kotoApi<{ images: OciImage[] }>(`/images/search?q=${encodeURIComponent(searchQuery.value.trim())}`)
		searchResults.value = res.images
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Search failed')
	}
}
async function submitLoad() {
	try {
		const text = loadText.value.trim()
		const body = text.startsWith('{') ? { bundle: JSON.parse(text) } : { content_base64: text }
		await kotoApi('/images/load', { method: 'POST', body })
		loadOpen.value = false
		loadText.value = ''
		await load()
		successToast('Image loaded')
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Load failed')
	}
}
async function submitPull() {
	pulling.value = true
	try {
		if (pullMode.value === 'build') {
			const res = await kotoApi<any>('/images/build', {
				method: 'POST',
				body: { ref: pullRef.value.trim(), rootfs_format: pullFormat.value, size_mib: Number(pullSize.value || 256) },
			})
			pullOpen.value = false
			builds.value = [res.build, ...builds.value]
			successToast('Build started')
			void pollBuild(res.build_id)
			return
		}
		await kotoApi('/images/pull', {
			method: 'POST',
			body: {
				ref: pullRef.value.trim(),
				rootfs_format: pullFormat.value,
				size_mib: Number(pullSize.value || 256),
				action: pullMode.value,
			},
		})
		pullOpen.value = false
		await load()
		successToast('OCI image pulled')
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to pull image')
	} finally {
		pulling.value = false
	}
}

async function runImageAction(img: OciImage, body: Record<string, unknown>, message: string) {
	try {
		const updated = await kotoApi<OciImage>(`/images/${encodeURIComponent(img.id)}/action`, {
			method: 'POST',
			body,
		})
		if (inspectImage.value?.id === img.id) inspectImage.value = updated
		await load()
		successToast(message)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Action failed')
	}
}

async function deleteImage(img: OciImage) {
	try {
		await kotoApi(`/images/${encodeURIComponent(img.id)}`, { method: 'DELETE' })
		if (inspectImage.value?.id === img.id) inspectImage.value = null
		await load()
		successToast(`Removed ${img.ref}`)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to delete image')
	}
}

async function addKernel() {
	addingKernel.value = true
	try {
		await kotoApi('/kernels', {
			method: 'POST',
			body: {
				name: kernelName.value.trim(),
				path: kernelPath.value.trim(),
				arch: kernelArch.value,
				boot_args: kernelBootArgs.value.trim(),
			},
		})
		kernelOpen.value = false
		await load()
		successToast('Kernel registered')
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to add kernel')
	} finally {
		addingKernel.value = false
	}
}

async function deleteKernel(name: string) {
	try {
		await kotoApi(`/kernels/${encodeURIComponent(name)}`, { method: 'DELETE' })
		await load()
		successToast(`Removed kernel ${name}`)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to remove kernel')
	}
}

async function addRegistry() {
	addingReg.value = true
	try {
		await kotoApi('/registries', {
			method: 'POST',
			body: {
				name: regName.value.trim(),
				url: regUrl.value.trim(),
				username: regUsername.value.trim() || undefined,
			},
		})
		regOpen.value = false
		regName.value = ''
		regUrl.value = ''
		regUsername.value = ''
		await load()
		successToast('Registry added')
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to add registry')
	} finally {
		addingReg.value = false
	}
}

async function toggleRegistryAuth(reg: RegistryRow) {
	try {
		await kotoApi(`/registries/${encodeURIComponent(reg.name)}/auth`, {
			method: 'POST',
			body: reg.authenticated ? { logout: true } : { username: 'koto-operator' },
		})
		await load()
		successToast(reg.authenticated ? `Logged out of ${reg.name}` : `Logged into ${reg.name}`)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Auth update failed')
	}
}

async function deleteRegistry(name: string) {
	try {
		await kotoApi(`/registries/${encodeURIComponent(name)}`, { method: 'DELETE' })
		await load()
		successToast(`Removed registry ${name}`)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to remove registry')
	}
}

async function pruneCache() {
	try {
		await kotoApi('/build-cache/prune', { method: 'POST' })
		await load()
		successToast('Pruned rootfs build cache')
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to prune cache')
	}
}

async function openInspect(img: OciImage) {
	inspectImage.value = img
	tagTarget.value = img.ref
	labelKey.value = ''
	labelValue.value = ''
	inspectHistory.value = []
	inspectManifest.value = null
	try {
		const [hist, man] = await Promise.all([
			kotoApi<any>(`/images/${encodeURIComponent(img.id)}/history`),
			kotoApi<any>(`/images/${encodeURIComponent(img.id)}/manifest`),
		])
		inspectHistory.value = hist.history ?? []
		inspectManifest.value = man.manifest ?? null
	} catch {
		// Inspect stays usable with layer data alone.
	}
}
async function saveImage(img: OciImage) {
	try {
		const res = await kotoApi<any>(`/images/${encodeURIComponent(img.id)}/save`, { method: 'POST', body: {} })
		const blob = new Blob([JSON.stringify(res.bundle, null, 2) + '\n'], { type: 'application/json' })
		const url = URL.createObjectURL(blob)
		const a = document.createElement('a')
		a.href = url
		a.download = res.filename || `${img.id}-bundle.json`
		a.click()
		URL.revokeObjectURL(url)
		successToast(`Saved ${img.ref}`)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Save failed')
	}
}

const imageSelectOptions = computed(() =>
	(data.value?.images || []).map((i) => ({ label: i.ref, value: i.id })),
)

function openDiffDialog() {
	const imgs = data.value?.images || []
	diffA.value = imgs[0]?.id || ''
	diffB.value = imgs[1]?.id || imgs[0]?.id || ''
	diffResult.value = null
	diffOpen.value = true
}

async function runImageDiff() {
	if (!diffA.value || !diffB.value) return
	diffBusy.value = true
	try {
		diffResult.value = await kotoApi<Record<string, unknown>>(
			`/images/diff?a=${encodeURIComponent(diffA.value)}&b=${encodeURIComponent(diffB.value)}`,
		)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Diff failed')
	} finally {
		diffBusy.value = false
	}
}

</script>

<template>
	<ScrollArea class="h-full">
		<div class="mx-auto w-full max-w-5xl px-3 pb-10 pt-3 md:px-4 md:pt-4 lg:pt-8">
			<Teleport defer to="#header-actions">
				<Button
					variant="outline"
					icon-left="lucide-git-compare"
					label="Diff Images"
					@click="openDiffDialog"
				/>
				<Button
					variant="outline"
					icon-left="lucide-hammer"
					label="Build Rootfs"
					@click="pullMode = 'build'; pullOpen = true"
				/>
				<Button variant="outline" icon-left="lucide-upload" label="Load Image" @click="loadOpen = true" />
				<Button
					variant="solid"
					icon-left="lucide-download"
					label="Pull OCI Image"
					@click="pullMode = 'pull'; pullOpen = true"
				/>
			</Teleport>

			<div class="mb-5 space-y-1">
				<h1 class="text-xl-semibold text-ink-gray-9">Images & Kernels</h1>
				<p class="text-p-sm text-ink-gray-6">
					Manage OCI-to-rootfs images (<span class="font-mono">ext4</span> / <span class="font-mono">squashfs</span>), uncompressed <span class="font-mono">vmlinux</span> kernels, container registries, and build cache.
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
				<Skeleton class="h-28 rounded-6" />
				<Skeleton class="h-28 rounded-6" />
			</div>

			<Alert
				v-else-if="error && !data"
				theme="red"
				title="Could not load images"
				:description="error"
				:primary-action="{ label: 'Retry', onClick: load }"
			/>

			<template v-else-if="data">
				<!-- Tab 1: OCI Images -->
				<div v-if="activeTab === 'images'" class="space-y-4">
					<div class="flex flex-wrap gap-2">
						<TextInput v-model="searchQuery" class="min-w-56 flex-1" placeholder="Search images by ref, tag, label, digest" @keydown.enter="runSearch" />
						<Button size="sm" variant="outline" label="Search" @click="runSearch" />
						<Button v-if="searchResults" size="sm" variant="ghost" label="Clear" @click="searchResults = null; searchQuery = ''" />
					</div>
					<p v-if="searchResults" class="text-p-xs text-ink-gray-6">{{ searchResults.length }} search results</p>
					<div v-if="builds.length" class="space-y-2 rounded-5 border border-outline-gray-1 p-4">
						<p class="text-base-medium text-ink-gray-8">Image builds</p>
						<div v-for="b in builds.slice(0, 5)" :key="b.id" class="space-y-1">
							<div class="flex flex-wrap justify-between gap-2 text-p-xs text-ink-gray-6">
								<span class="font-mono">{{ b.ref }}</span><span>{{ b.status }} · {{ b.progress }}%</span>
							</div>
							<div class="h-1.5 overflow-hidden rounded-full bg-surface-gray-3">
								<div class="h-full rounded-full bg-ink-gray-7" :style="{ width: b.progress + '%' }" />
							</div>
							<p class="font-mono text-xs text-ink-gray-5">{{ b.steps.map((x) => x.name + ':' + x.status).join(' · ') }}</p>
						</div>
						<pre v-if="buildEvents.length" class="max-h-32 overflow-auto rounded-4 bg-surface-gray-1 p-2 font-mono text-xs">{{ buildEvents.map((e) => e.seq + ' ' + e.step + ' ' + e.message).join('\n') }}</pre>
					</div>
					<EmptyState
						v-if="!(searchResults ?? data.images).length"
						icon="lucide-layers"
						title="No rootfs images available"
						description="Pull an OCI container image and convert it to ext4 or squashfs."
					>
						<template #action>
							<Button variant="solid" label="Pull OCI Image" @click="pullMode = 'pull'; pullOpen = true" />
						</template>
					</EmptyState>

					<div v-else class="overflow-x-auto rounded-5 border border-outline-gray-1">
						<table class="w-full text-left text-p-sm">
							<thead class="border-b border-outline-gray-1 bg-surface-gray-1 text-p-xs-medium text-ink-gray-5">
								<tr>
									<th class="px-3.5 py-2.5">OCI Reference</th>
									<th class="px-3.5 py-2.5">Format</th>
									<th class="px-3.5 py-2.5">Channel</th>
									<th class="px-3.5 py-2.5">Size</th>
									<th class="px-3.5 py-2.5">VMs</th>
									<th class="px-3.5 py-2.5 text-right">Actions</th>
								</tr>
							</thead>
							<tbody class="divide-y divide-outline-gray-1">
								<tr v-for="img in searchResults ?? data.images" :key="img.id" class="hover:bg-surface-gray-1/40">
									<td class="px-3.5 py-2.5">
										<div class="font-mono text-xs font-medium text-ink-gray-9">{{ img.ref }}</div>
										<div class="mt-0.5 flex flex-wrap items-center gap-2 text-p-xs text-ink-gray-5">
											<span class="font-mono">{{ img.digest.slice(0, 18) }}…</span>
											<span v-if="img.verified" class="text-ink-green-6">verified</span>
											<span v-if="img.mounted" class="font-mono text-ink-blue-6">mounted at {{ img.mount_path }}</span>
										</div>
									</td>
									<td class="px-3.5 py-2.5 font-mono text-xs text-ink-gray-7">{{ img.rootfs_format }}</td>
									<td class="px-3.5 py-2.5">
										<Badge
											:label="img.channel"
											:theme="img.channel === 'stable' ? 'green' : img.channel === 'candidate' ? 'blue' : 'orange'"
										/>
									</td>
									<td class="px-3.5 py-2.5 font-mono text-xs tabular-nums text-ink-gray-7">
										{{ img.rootfs_size_mib }} MiB
									</td>
									<td class="px-3.5 py-2.5 font-mono text-xs tabular-nums text-ink-gray-7">
										{{ img.instances ?? 0 }}
									</td>
									<td class="px-3.5 py-2.5">
										<div class="flex flex-wrap items-center justify-end gap-1">
											<Button
												size="sm"
												variant="ghost"
												label="Inspect"
												@click="openInspect(img)"
											/>
											<Button
												size="sm"
												variant="ghost"
												:label="img.rootfs_format === 'ext4' ? '-> squashfs' : '-> ext4'"
												@click="runImageAction(img, { action: 'convert', rootfs_format: img.rootfs_format === 'ext4' ? 'squashfs' : 'ext4' }, 'Rootfs format converted')"
											/>
											<Button
												size="sm"
												variant="ghost"
												:label="img.mounted ? 'Unmount' : 'Mount'"
												@click="runImageAction(img, { action: img.mounted ? 'unmount' : 'mount' }, img.mounted ? 'Image unmounted' : 'Image mounted')"
											/>
											<Button size="sm" variant="outline" label="Push" @click="runImageAction(img, { action: 'push' }, 'Image pushed')" />
						<Button
												v-if="img.channel !== 'stable'"
												size="sm"
												variant="ghost"
												label="Promote"
												@click="runImageAction(img, { action: 'promote', channel: 'stable' }, 'Promoted to stable channel')"
											/>
											<Button
												v-else
												size="sm"
												variant="ghost"
												label="Deprecate"
												@click="runImageAction(img, { action: 'deprecate' }, 'Marked deprecated')"
											/>
											<Button
												size="sm"
												variant="ghost"
												theme="red"
												icon="lucide-trash-2"
												aria-label="Remove image"
												@click="deleteImage(img)"
											/>
										</div>
									</td>
								</tr>
							</tbody>
						</table>
					</div>
				</div>

				<!-- Tab 2: Linux Kernels -->
				<div v-else-if="activeTab === 'kernels'" class="space-y-4">
					<div class="flex items-center justify-between">
						<p class="text-p-sm text-ink-gray-6">Uncompressed ELF vmlinux kernels used for Firecracker direct kernel boot.</p>
						<Button size="sm" variant="outline" icon-left="lucide-plus" label="Add Kernel" @click="kernelOpen = true" />
					</div>

					<div class="overflow-x-auto rounded-5 border border-outline-gray-1">
						<table class="w-full text-left text-p-sm">
							<thead class="border-b border-outline-gray-1 bg-surface-gray-1 text-p-xs-medium text-ink-gray-5">
								<tr>
									<th class="px-3.5 py-2.5">Kernel</th>
									<th class="px-3.5 py-2.5">Arch</th>
									<th class="px-3.5 py-2.5">Host Path & Default Boot Args</th>
									<th class="px-3.5 py-2.5">Size</th>
									<th class="px-3.5 py-2.5 text-right">Actions</th>
								</tr>
							</thead>
							<tbody class="divide-y divide-outline-gray-1">
								<tr v-for="k in data.kernels" :key="k.name">
									<td class="px-3.5 py-2.5 font-mono text-xs font-semibold text-ink-gray-9">{{ k.name }}</td>
									<td class="px-3.5 py-2.5 font-mono text-xs text-ink-gray-6">{{ k.arch }}</td>
									<td class="px-3.5 py-2.5">
										<p class="font-mono text-xs text-ink-gray-8">{{ k.path }}</p>
										<p class="mt-0.5 truncate font-mono text-xs text-ink-gray-5">{{ k.default_boot_args }}</p>
									</td>
									<td class="px-3.5 py-2.5 font-mono text-xs tabular-nums text-ink-gray-7">{{ k.size_mib }} MiB</td>
									<td class="px-3.5 py-2.5 text-right">
										<Button
											size="sm"
											variant="ghost"
											theme="red"
											icon="lucide-trash-2"
											aria-label="Remove kernel"
											@click="deleteKernel(k.name)"
										/>
									</td>
								</tr>
							</tbody>
						</table>
					</div>
				</div>

				<!-- Tab 3: Registries -->
				<div v-else-if="activeTab === 'registries'" class="space-y-4">
					<div class="flex items-center justify-between">
						<p class="text-p-sm text-ink-gray-6">OCI registries configured for koto image pull and authentication.</p>
						<Button size="sm" variant="outline" icon-left="lucide-plus" label="Add Registry" @click="regOpen = true" />
					</div>

					<div class="overflow-x-auto rounded-5 border border-outline-gray-1">
						<table class="w-full text-left text-p-sm">
							<thead class="border-b border-outline-gray-1 bg-surface-gray-1 text-p-xs-medium text-ink-gray-5">
								<tr>
									<th class="px-3.5 py-2.5">Name</th>
									<th class="px-3.5 py-2.5">Endpoint</th>
									<th class="px-3.5 py-2.5">Auth Status</th>
									<th class="px-3.5 py-2.5 text-right">Actions</th>
								</tr>
							</thead>
							<tbody class="divide-y divide-outline-gray-1">
								<tr v-for="reg in data.registries" :key="reg.name">
									<td class="px-3.5 py-2.5 font-medium text-ink-gray-9">
										{{ reg.name }}
										<span v-if="reg.is_default" class="ml-1.5 text-p-xs text-ink-gray-5">(default)</span>
									</td>
									<td class="px-3.5 py-2.5 font-mono text-xs text-ink-gray-7">{{ reg.url }}</td>
									<td class="px-3.5 py-2.5">
										<Badge
											:label="reg.authenticated ? `Authenticated (${reg.username})` : 'Anonymous'"
											:theme="reg.authenticated ? 'green' : 'gray'"
										/>
									</td>
									<td class="px-3.5 py-2.5">
										<div class="flex justify-end gap-1">
											<Button
												size="sm"
												variant="outline"
												:label="reg.authenticated ? 'Logout' : 'Login'"
												@click="toggleRegistryAuth(reg)"
											/>
											<Button
												size="sm"
												variant="ghost"
												theme="red"
												icon="lucide-trash-2"
												aria-label="Remove registry"
												@click="deleteRegistry(reg.name)"
											/>
										</div>
									</td>
								</tr>
							</tbody>
						</table>
					</div>
				</div>

				<!-- Tab 4: Build Cache -->
				<div v-else-if="activeTab === 'cache'" class="rounded-5 border border-outline-gray-1 bg-surface-base p-5">
					<div class="flex flex-wrap items-center justify-between gap-4">
						<div class="space-y-1">
							<h3 class="text-base-semibold text-ink-gray-9">Rootfs Layer & Conversion Cache</h3>
							<p class="text-p-sm text-ink-gray-6">
								Currently holding <span class="font-mono">{{ data.build_cache.total_mib }} MiB</span> across <span class="font-mono">{{ data.build_cache.entries }}</span> cached layers.
								<span v-if="data.build_cache.last_pruned">Last pruned: {{ data.build_cache.last_pruned }}</span>
							</p>
						</div>
						<Button
							variant="outline"
							theme="red"
							icon-left="lucide-trash-2"
							label="Prune Build Cache"
							:disabled="data.build_cache.total_mib === 0"
							@click="pruneCache"
						/>
					</div>
				</div>
			</template>
		</div>

		<!-- Pull / Build Image Dialog -->
		<Dialog v-model="pullOpen" :options="{ title: pullMode === 'build' ? 'Build & Convert Rootfs' : 'Pull OCI Image', size: 'md' }">
			<template #body-content>
				<div class="space-y-4">
					<div>
						<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Image reference</label>
						<TextInput v-model="pullRef" placeholder="ghcr.io/org/app:v1" />
					</div>
					<div class="grid gap-3 sm:grid-cols-2">
						<div>
							<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Rootfs format</label>
							<Select
								v-model="pullFormat"
								:options="[
									{ label: 'ext4 (read-write)', value: 'ext4' },
									{ label: 'squashfs (immutable)', value: 'squashfs' },
								]"
							/>
						</div>
						<div>
							<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Rootfs size (MiB)</label>
							<TextInput v-model="pullSize" placeholder="256" />
						</div>
					</div>
				</div>
			</template>
			<template #actions>
				<div class="flex justify-end gap-2">
					<Button label="Cancel" @click="pullOpen = false" />
					<Button
						variant="solid"
						:label="pullMode === 'build' ? 'Build Rootfs' : 'Pull Image'"
						:loading="pulling"
						@click="submitPull"
					/>
				</div>
			</template>
		</Dialog>

		<!-- Inspect & Mutate Image Dialog -->
		<Dialog
			:model-value="!!inspectImage"
			:options="{ title: inspectImage ? inspectImage.ref : 'Image Details', size: 'lg' }"
			@update:model-value="(v: boolean) => !v && (inspectImage = null)"
		>
			<template #body-content>
				<div v-if="inspectImage" class="space-y-4 text-p-sm">
					<div class="grid gap-3 rounded-4 border border-outline-gray-1 bg-surface-gray-1/60 p-3 sm:grid-cols-3">
						<div>
							<p class="text-p-xs text-ink-gray-5">ID</p>
							<p class="font-mono text-xs text-ink-gray-9">{{ inspectImage.id }}</p>
						</div>
						<div>
							<p class="text-p-xs text-ink-gray-5">Format & Arch</p>
							<p class="font-mono text-xs text-ink-gray-9">{{ inspectImage.rootfs_format }} · {{ inspectImage.architecture }}</p>
						</div>
						<div>
							<p class="text-p-xs text-ink-gray-5">Digest</p>
							<p class="truncate font-mono text-xs text-ink-gray-9">{{ inspectImage.digest }}</p>
						</div>
					</div>

					<div>
						<p class="mb-1.5 text-p-xs-medium text-ink-gray-6">OCI Layers (koto image layers)</p>
						<ul class="space-y-1 rounded-4 border border-outline-gray-1 p-2.5 font-mono text-xs text-ink-gray-7">
							<li v-for="layer in inspectImage.layers" :key="layer">{{ layer }}</li>
						</ul>
					</div>

					<div v-if="inspectHistory.length">
						<p class="mb-1.5 text-p-xs-medium text-ink-gray-6">History</p>
						<ul class="space-y-1 rounded-4 border border-outline-gray-1 p-2.5 font-mono text-xs text-ink-gray-7">
							<li v-for="(h, i) in inspectHistory" :key="i">{{ h.kind }} · {{ h.detail }} · {{ h.created_at }}</li>
						</ul>
					</div>
					<div v-if="inspectManifest">
						<p class="mb-1.5 text-p-xs-medium text-ink-gray-6">Manifest</p>
						<pre class="max-h-48 overflow-auto rounded-4 border border-outline-gray-1 bg-surface-gray-1 p-2.5 font-mono text-xs">{{ JSON.stringify(inspectManifest, null, 2) }}</pre>
					</div>
					<div class="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
						<div>
							<label class="mb-1 block text-p-xs-medium text-ink-gray-6">Retag Image (koto image tag)</label>
							<TextInput v-model="tagTarget" />
						</div>
						<Button
							size="sm"
							label="Save Tag"
							@click="runImageAction(inspectImage, { action: 'tag', target: tagTarget }, 'Image retagged')"
						/>
					</div>

					<div class="space-y-2">
						<p class="text-p-xs-medium text-ink-gray-6">Labels (koto image label)</p>
						<div class="flex flex-wrap gap-1.5">
							<div
								v-for="(val, key) in inspectImage.labels"
								:key="key"
								class="inline-flex items-center gap-1.5 rounded-4 border border-outline-gray-2 bg-surface-gray-1 px-2 py-1 font-mono text-xs"
							>
								<span>{{ key }}={{ val }}</span>
								<button
									type="button"
									class="text-ink-gray-5 hover:text-ink-red-6"
									@click="runImageAction(inspectImage, { action: 'unlabel', key }, 'Removed label')"
								>
									×
								</button>
							</div>
						</div>
						<div class="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
							<TextInput v-model="labelKey" placeholder="key" />
							<TextInput v-model="labelValue" placeholder="value" />
							<Button
								size="sm"
								label="Set Label"
								:disabled="!labelKey.trim()"
								@click="runImageAction(inspectImage, { action: 'label', key: labelKey.trim(), value: labelValue.trim() }, 'Label saved'); labelKey = ''; labelValue = ''"
							/>
						</div>
					</div>
				</div>
			</template>
			<template #actions>
				<div v-if="inspectImage" class="flex justify-between w-full gap-2">
					<div class="flex gap-2">
						<Button
							size="sm"
							variant="outline"
							label="Verify Checksum"
							@click="runImageAction(inspectImage, { action: 'verify' }, 'Digest verified')"
						/>
						<Button
							size="sm"
							variant="outline"
							label="Rebuild Rootfs"
							@click="runImageAction(inspectImage, { action: 'rebuild' }, 'Rootfs rebuilt')"
						/>
						<Button
							size="sm"
							variant="outline"
							icon-left="lucide-download"
							label="Save / Export Bundle"
							@click="saveImage(inspectImage)"
						/>
					</div>
					<Button label="Close" @click="inspectImage = null" />
				</div>
			</template>
		</Dialog>

		<Dialog v-model="loadOpen" :options="{ title: 'Load Image Bundle', size: 'md' }">
			<template #body-content>
				<div class="space-y-3">
					<p class="text-p-sm text-ink-gray-6">Paste a saved bundle JSON, or its base64 form.</p>
					<TextInput v-model="loadText" placeholder='{"format":"koto-image-bundle/v1",...}' />
				</div>
			</template>
			<template #actions>
				<div class="flex justify-end gap-2">
					<Button label="Cancel" @click="loadOpen = false" />
					<Button variant="solid" label="Load Image" @click="submitLoad" />
				</div>
			</template>
		</Dialog>

		<!-- Compare / Diff Images Dialog -->
		<Dialog v-model="diffOpen" :options="{ title: 'Compare Images (koto image diff)', size: 'lg' }">
			<template #body-content>
				<div class="space-y-4">
					<div class="grid gap-3 sm:grid-cols-2">
						<div>
							<label class="mb-1 block text-p-xs-medium text-ink-gray-6">Image A</label>
							<Select v-model="diffA" :options="imageSelectOptions" />
						</div>
						<div>
							<label class="mb-1 block text-p-xs-medium text-ink-gray-6">Image B</label>
							<Select v-model="diffB" :options="imageSelectOptions" />
						</div>
					</div>
					<pre
						v-if="diffResult"
						class="max-h-72 overflow-auto rounded-4 border border-outline-gray-1 bg-surface-gray-1 p-3 font-mono text-xs text-ink-gray-9"
					>{{ JSON.stringify(diffResult, null, 2) }}</pre>
				</div>
			</template>
			<template #actions>
				<div class="flex justify-end gap-2">
					<Button label="Close" @click="diffOpen = false" />
					<Button variant="solid" label="Compare" :loading="diffBusy" @click="runImageDiff" />
				</div>
			</template>
		</Dialog>

		<!-- Add Kernel Dialog -->
		<Dialog v-model="kernelOpen" :options="{ title: 'Add Linux Kernel', size: 'md' }">
			<template #body-content>
				<div class="space-y-3">
					<div>
						<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Kernel name</label>
						<TextInput v-model="kernelName" placeholder="vmlinux-6.12.8" />
					</div>
					<div>
						<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Path on host</label>
						<TextInput v-model="kernelPath" placeholder="/var/lib/koto/kernels/vmlinux-6.12.8" />
					</div>
					<div>
						<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Architecture</label>
						<Select v-model="kernelArch" :options="[{ label: 'x86_64', value: 'x86_64' }, { label: 'aarch64', value: 'aarch64' }]" />
					</div>
					<div>
						<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Default boot args</label>
						<TextInput v-model="kernelBootArgs" />
					</div>
				</div>
			</template>
			<template #actions>
				<div class="flex justify-end gap-2">
					<Button label="Cancel" @click="kernelOpen = false" />
					<Button variant="solid" label="Add Kernel" :loading="addingKernel" @click="addKernel" />
				</div>
			</template>
		</Dialog>

		<!-- Add Registry Dialog -->
		<Dialog v-model="regOpen" :options="{ title: 'Add Container Registry', size: 'md' }">
			<template #body-content>
				<div class="space-y-3">
					<div>
						<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Registry alias</label>
						<TextInput v-model="regName" placeholder="private-ecr" />
					</div>
					<div>
						<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Registry URL</label>
						<TextInput v-model="regUrl" placeholder="https://registry.example.com" />
					</div>
					<div>
						<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Username (optional)</label>
						<TextInput v-model="regUsername" placeholder="robot$koto" />
					</div>
				</div>
			</template>
			<template #actions>
				<div class="flex justify-end gap-2">
					<Button label="Cancel" @click="regOpen = false" />
					<Button variant="solid" label="Save Registry" :loading="addingReg" @click="addRegistry" />
				</div>
			</template>
		</Dialog>
	</ScrollArea>
</template>
