<script setup lang="ts">
import { Badge, Button, ScrollArea, TextInput } from 'frappe-ui'
import { onUnmounted, ref } from 'vue'
import { successToast } from '@/lib/feedback'

interface Service { name: string; image: string; ports: string; status: 'Running' | 'Stopped'; depends: string }
const services = ref<Service[]>([
	{ name: 'web', image: 'localhost:5000/myapp:latest', ports: '8080:8080', status: 'Running', depends: 'db' },
	{ name: 'db', image: 'postgres:16-alpine', ports: '—', status: 'Running', depends: '—' },
	{ name: 'cache', image: 'redis:7-alpine', ports: '6379:6379', status: 'Stopped', depends: '—' },
])
const composeLog = ref<string[]>([])
function compose(action: string) {
	if (action === 'up') services.value.forEach((s) => (s.status = 'Running'))
	if (action === 'down') services.value.forEach((s) => (s.status = 'Stopped'))
	composeLog.value = [
		`$ koto compose ${action}`,
		...services.value.map((s) => `${s.name}\t${s.image}\t${s.status}\t${s.ports}`),
		'(demo — real run shells out to koto compose --json)',
	]
	successToast(`Compose ${action} (demo)`)
}

const repoUrl = ref('github.com/coffeeinit/tensemi')
const buildTag = ref('localhost:5000/tensemi:latest')
const building = ref(false)
const buildProgress = ref(0)
const buildLog = ref<string[]>([])
let timer: ReturnType<typeof setInterval> | undefined
onUnmounted(() => timer && clearInterval(timer))
function startBuild() {
	if (building.value) return
	building.value = true
	buildProgress.value = 0
	buildLog.value = [
		`$ koto build ${repoUrl.value}`,
		'Packer: detected JS/React (package.json + vite) — own builder only, no BuildKit/Dockerfile',
		'Builder microVM: KVM + NAT, no published ports, jailer on',
	]
	const steps = ['Cloning repository (shallow) …', 'Installing dependencies …', 'Running build script …', 'Packing squashfs rootfs + /koto-init …', `Tagged ${buildTag.value}`]
	let i = 0
	timer = setInterval(() => {
		buildProgress.value = Math.min(100, buildProgress.value + 20)
		if (steps[i]) buildLog.value.push(steps[i++])
		if (buildProgress.value >= 100) {
			if (timer) clearInterval(timer)
			building.value = false
			successToast('Packer build complete (demo)')
		}
	}, 450)
}

const kotoYml = ref(`name: myapp
image: localhost:5000/myapp:latest
cpus: 2
memory_mib: 1024
ports:
  - "8080:8080"
volumes:
  - data:/data
restart: unless-stopped`)
const applyLog = ref<string[]>([])
function applyYml(action: 'diff' | 'apply' | 'delete') {
	const name = /name:\s*(\S+)/.exec(kotoYml.value)?.[1] || 'app'
	applyLog.value =
		action === 'diff'
			? [`$ koto diff -f koto.yml`, `~ vm/${name} cpus 1 -> 2`, `+ port 8080:8080`, '(demo diff)']
			: action === 'apply'
				? [`$ koto apply -f koto.yml`, `vm/${name} created/updated`, 'healthcheck: service_healthy', '(demo apply)']
				: [`$ koto delete -f koto.yml`, `vm/${name} removed (volumes kept)`, '(demo delete)']
	successToast(`koto.yml ${action} (demo)`)
}
</script>

<template>
	<ScrollArea class="h-full">
		<div class="mx-auto w-full max-w-5xl px-3 pb-10 pt-3 md:px-4 md:pt-4 lg:pt-8">
			<Teleport defer to="#header-actions">
				<Button variant="solid" icon-left="lucide-hammer" label="Build" @click="startBuild" />
			</Teleport>
			<div class="mb-6 space-y-1">
				<h1 class="text-xl-semibold text-ink-gray-9">Build &amp; Compose</h1>
				<p class="text-p-sm text-ink-gray-6">Packer GitHub builds, <span class="font-mono">koto compose</span> and declarative <span class="font-mono">koto.yml</span> apply (demo data).</p>
			</div>

			<section class="mb-4 rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-3">
				<div class="flex flex-wrap items-center justify-between gap-2">
					<h2 class="text-base-semibold text-ink-gray-9">Compose stack</h2>
					<div class="flex gap-1.5">
						<Button size="sm" variant="solid" label="Up" @click="compose('up')" />
						<Button size="sm" variant="outline" label="Ps" @click="compose('ps')" />
						<Button size="sm" variant="outline" label="Logs" @click="compose('logs')" />
						<Button size="sm" variant="ghost" theme="red" label="Down" @click="compose('down')" />
					</div>
				</div>
				<div v-for="s in services" :key="s.name" class="flex flex-wrap items-center justify-between gap-2 border-t border-outline-gray-1 pt-2.5">
					<div>
						<span class="font-mono text-sm-semibold text-ink-gray-9">{{ s.name }}</span>
						<span class="ml-2 font-mono text-xs text-ink-gray-6">{{ s.image }} · {{ s.ports }} · depends_on {{ s.depends }}</span>
					</div>
					<Badge :label="s.status" :theme="s.status === 'Running' ? 'green' : 'gray'" />
				</div>
				<pre v-if="composeLog.length" class="overflow-auto rounded-5 bg-surface-gray-1 p-3 font-mono text-xs text-ink-gray-7">{{ composeLog.join('\n') }}</pre>
			</section>

			<section class="mb-4 rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-3">
				<h2 class="text-base-semibold text-ink-gray-9">Packer / GitHub build</h2>
				<p class="text-p-sm text-ink-gray-6">Providers: JS/React, PHP/Laravel, Python/Flask. Builder runs in a throwaway microVM, never on host.</p>
				<div class="flex flex-wrap items-end gap-2">
					<div class="min-w-64 flex-1">
						<label class="mb-1 block text-p-sm-medium text-ink-gray-7">GitHub repository</label>
						<TextInput v-model="repoUrl" placeholder="github.com/owner/repo[@ref][#subdir]" />
					</div>
					<div class="min-w-56 flex-1">
						<label class="mb-1 block text-p-sm-medium text-ink-gray-7">Image tag</label>
						<TextInput v-model="buildTag" />
					</div>
					<Button variant="solid" :loading="building" label="Build" @click="startBuild" />
				</div>
				<div v-if="buildProgress" class="h-2 overflow-hidden rounded-full bg-surface-gray-2">
					<div class="h-full bg-surface-blue-5 transition-all" :style="{ width: buildProgress + '%' }" />
				</div>
				<pre v-if="buildLog.length" class="overflow-auto rounded-5 bg-surface-gray-1 p-3 font-mono text-xs text-ink-gray-7">{{ buildLog.join('\n') }}</pre>
			</section>

			<section class="rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-3">
				<div class="flex flex-wrap items-center justify-between gap-2">
					<h2 class="text-base-semibold text-ink-gray-9">koto.yml apply</h2>
					<div class="flex gap-1.5">
						<Button size="sm" variant="outline" label="Diff" @click="applyYml('diff')" />
						<Button size="sm" variant="solid" label="Apply" @click="applyYml('apply')" />
						<Button size="sm" variant="ghost" theme="red" label="Delete" @click="applyYml('delete')" />
					</div>
				</div>
				<textarea v-model="kotoYml" rows="9" spellcheck="false" class="w-full rounded-5 border border-outline-gray-2 bg-surface-gray-1 p-3 font-mono text-xs text-ink-gray-8" />
				<pre v-if="applyLog.length" class="overflow-auto rounded-5 bg-surface-gray-1 p-3 font-mono text-xs text-ink-gray-7">{{ applyLog.join('\n') }}</pre>
			</section>
		</div>
	</ScrollArea>
</template>
