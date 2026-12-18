<script setup lang="ts">
import { Badge, Button, ScrollArea, TextInput } from 'frappe-ui'
import { computed, onUnmounted, ref } from 'vue'
import EmptyState from '@/components/common/EmptyState.vue'
import { successToast } from '@/lib/feedback'

interface TagRecord { tag: string; digest: string; size_mb: number; pushed_at: string }
interface RepoRecord { name: string; tags: TagRecord[] }

const repos = ref<RepoRecord[]>([
	{ name: 'postgres', tags: [
		{ tag: 'alpine', digest: 'sha256:9f2c41aa', size_mb: 112, pushed_at: '2026-12-18 22:36' },
		{ tag: 'latest', digest: 'sha256:334fe154', size_mb: 145, pushed_at: '2026-12-18 22:36' },
	] },
	{ name: 'alpine2', tags: [
		{ tag: '3.20', digest: 'sha256:0b9dee47', size_mb: 4.2, pushed_at: '2026-12-18 22:32' },
	] },
	{ name: 'myapp', tags: [
		{ tag: 'v1.0.0-beta', digest: 'sha256:77ab10cd', size_mb: 38, pushed_at: '2026-12-18 21:10' },
	] },
])
const search = ref('')
const newRepo = ref('')
const newTag = ref('latest')
const pullRef = ref('localhost:5000/postgres:alpine')
const pulling = ref(false)
const pullProgress = ref(0)
const pullLog = ref<string[]>([])
let timer: ReturnType<typeof setInterval> | undefined
onUnmounted(() => timer && clearInterval(timer))

const filtered = computed(() => repos.value.filter((r) => r.name.includes(search.value.trim())))
const tagCount = computed(() => repos.value.reduce((a, r) => a + r.tags.length, 0))
const totalMb = computed(() => repos.value.reduce((a, r) => a + r.tags.reduce((b, t) => b + t.size_mb, 0), 0))

function addTag() {
	const name = newRepo.value.trim().replace(/^localhost:5000\//, '')
	const tag = newTag.value.trim() || 'latest'
	if (!name) return
	let repo = repos.value.find((r) => r.name === name)
	if (!repo) { repo = { name, tags: [] }; repos.value.push(repo) }
	if (!repo.tags.some((t) => t.tag === tag)) {
		repo.tags.push({ tag, digest: 'sha256:' + Math.random().toString(16).slice(2, 10), size_mb: 12, pushed_at: 'just now' })
	}
	newRepo.value = ''
	successToast(`Pushed localhost:5000/${name}:${tag} (demo)`)
}
function deleteTag(repo: RepoRecord, tag: string) {
	repo.tags = repo.tags.filter((t) => t.tag !== tag)
	if (!repo.tags.length) repos.value = repos.value.filter((r) => r.name !== repo.name)
	successToast(`Deleted ${repo.name}:${tag} — GC reclaims layers (demo)`)
}
function deleteRepo(repo: RepoRecord) {
	repos.value = repos.value.filter((r) => r.name !== repo.name)
	successToast(`Deleted repository ${repo.name} (demo)`)
}
function retag(repo: RepoRecord, t: TagRecord) {
	const next = t.tag === 'latest' ? 'stable' : 'latest'
	if (!repo.tags.some((x) => x.tag === next)) repo.tags.push({ ...t, tag: next, pushed_at: 'just now' })
	successToast(`Tagged ${repo.name}:${t.tag} as ${repo.name}:${next} (demo)`)
}
function copyPull(repo: RepoRecord, t: TagRecord) {
	navigator.clipboard?.writeText(`koto pull localhost:5000/${repo.name}:${t.tag}`)
	successToast('Pull command copied')
}
function startPull() {
	if (pulling.value) return
	pulling.value = true
	pullProgress.value = 0
	pullLog.value = [`Pulling ${pullRef.value} …`, 'Fetching OCI manifest & blobs via HTTP v2']
	timer = setInterval(() => {
		pullProgress.value = Math.min(100, pullProgress.value + 14)
		if (pullProgress.value === 42) pullLog.value.push('layer 1/1 downloading …')
		if (pullProgress.value >= 100) {
			if (timer) clearInterval(timer)
			pulling.value = false
			pullLog.value.push('Unpacked rootfs · prepared /koto-init · digest verified', 'Status: Downloaded newer image (demo)')
			successToast('Image pull complete (demo)')
		}
	}, 350)
}
</script>

<template>
	<ScrollArea class="h-full">
		<div class="mx-auto w-full max-w-5xl px-3 pb-10 pt-3 md:px-4 md:pt-4 lg:pt-8">
			<Teleport defer to="#header-actions">
				<Button variant="solid" icon-left="lucide-download" label="Pull Image" @click="startPull" />
			</Teleport>
			<div class="mb-6 space-y-1">
				<h1 class="text-xl-semibold text-ink-gray-9">Registry</h1>
				<p class="text-p-sm text-ink-gray-6">
					Self-hosted koto-registry (<span class="font-mono">localhost:5000</span>): repositories, versions/tags, push/pull and delete.
					{{ repos.length }} repositories · {{ tagCount }} tags · {{ totalMb.toFixed(1) }} MiB (demo data)
				</p>
			</div>

			<div class="mb-4 rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-3">
				<div class="flex flex-wrap items-end gap-2">
					<div class="min-w-56 flex-1">
						<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Pull image</label>
						<TextInput v-model="pullRef" placeholder="localhost:5000/postgres:alpine" />
					</div>
					<Button variant="solid" :loading="pulling" label="Pull" @click="startPull" />
				</div>
				<div v-if="pullProgress" class="space-y-2">
					<div class="h-2 overflow-hidden rounded-full bg-surface-gray-2">
						<div class="h-full bg-surface-blue-5 transition-all" :style="{ width: pullProgress + '%' }" />
					</div>
					<pre class="overflow-auto rounded-5 bg-surface-gray-1 p-3 font-mono text-xs text-ink-gray-7">{{ pullLog.join('\n') }}</pre>
				</div>
				<div class="flex flex-wrap items-end gap-2 border-t border-outline-gray-1 pt-3">
					<div class="min-w-48 flex-1">
						<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Push / add repository</label>
						<TextInput v-model="newRepo" placeholder="myapp" />
					</div>
					<div class="w-36">
						<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Version / tag</label>
						<TextInput v-model="newTag" placeholder="latest" />
					</div>
					<Button variant="outline" icon-left="lucide-upload" label="Push" @click="addTag" />
				</div>
			</div>

			<TextInput v-model="search" class="mb-4" placeholder="Search repositories…" />
			<EmptyState v-if="!filtered.length" icon="lucide-package" title="No repositories" description="Push an image with koto push localhost:5000/myapp:latest" />
			<div v-else class="space-y-3">
				<div v-for="repo in filtered" :key="repo.name" class="rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-3">
					<div class="flex flex-wrap items-center justify-between gap-2">
						<span class="font-mono text-base-semibold text-ink-gray-9">📦 {{ repo.name }}</span>
						<Button size="sm" variant="ghost" theme="red" label="Delete repository" @click="deleteRepo(repo)" />
					</div>
					<div v-for="t in repo.tags" :key="t.tag" class="flex flex-wrap items-center justify-between gap-2 border-t border-outline-gray-1 pt-2.5">
						<div class="space-y-0.5">
							<div class="flex items-center gap-2">
								<Badge :label="t.tag" theme="blue" />
								<span class="font-mono text-xs text-ink-gray-6">{{ t.digest }} · {{ t.size_mb }} MiB · {{ t.pushed_at }}</span>
							</div>
							<p class="font-mono text-xs text-ink-gray-5">koto pull localhost:5000/{{ repo.name }}:{{ t.tag }}</p>
						</div>
						<div class="flex flex-wrap gap-1.5">
							<Button size="sm" variant="outline" label="Copy pull" @click="copyPull(repo, t)" />
							<Button size="sm" variant="ghost" label="Retag" @click="retag(repo, t)" />
							<Button size="sm" variant="ghost" theme="red" icon="lucide-trash-2" aria-label="Delete tag" @click="deleteTag(repo, t.tag)" />
						</div>
					</div>
				</div>
			</div>
		</div>
	</ScrollArea>
</template>
