<script setup lang="ts">
import { Alert, Button, ScrollArea, Select, TextInput } from 'frappe-ui'
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { kotoApi, type NodeSummary } from '@/api/kotoV1'
import { useBreadcrumbs } from '@/composables/useBreadcrumbs'

// New microVM form. Fields map to the agent vm.create executor
// (agent_wire.go): name, image, vcpus, memory_megabytes,
// disk_gigabytes, project, labels. node_id routes in Central.
// Ports, env, command, and jailer flags have no executor support
// yet, so the form holds no such fields.
const router = useRouter()
const { setBreadcrumbs } = useBreadcrumbs()
setBreadcrumbs([
	{ label: 'Virtual Machines', route: { path: '/vms' } },
	{ label: 'New VM' },
])

const nodes = ref<NodeSummary[]>([])
const images = ref<string[]>([])
const busy = ref(false)
const error = ref('')
const form = ref({
	name: '',
	node_id: '',
	image: 'nginx:alpine',
	vcpus: '1',
	memory_megabytes: '256',
	disk_gigabytes: '1',
	project: 'default',
	labels: '',
})

const nodeOptions = computed(() => [
	{ label: 'Any connected node', value: '' },
	...nodes.value
		.filter((n) => n.status === 'Connected' && !n.cordoned)
		.map((n) => ({ label: `${n.name} (${n.region})`, value: n.id })),
])
const imageOptions = computed(() => {
	const known = ['nginx:alpine', 'nginx:latest', 'alpine:3.20', 'node:22-alpine']
	return [...new Set([...images.value, ...known])].map((ref) => ({ label: ref, value: ref }))
})

onMounted(async () => {
	try {
		const [nodeData, imageData] = await Promise.all([
			kotoApi<{ nodes: NodeSummary[] }>('/nodes'),
			kotoApi<{ images: any[] }>('/images').catch(() => ({ images: [] })),
		])
		nodes.value = nodeData.nodes
		const connected = nodeData.nodes.filter((n) => n.status === 'Connected')
		if (connected.length === 1) form.value.node_id = connected[0].id
		images.value = (imageData.images ?? [])
			.map((img: any) => String(img.ref || img.offering || ''))
			.filter(Boolean)
	} catch (e) {
		error.value = e instanceof Error ? e.message : 'Failed to load nodes'
	}
})

function parseLabels(text: string): Record<string, string> {
	const out: Record<string, string> = {}
	for (const part of text.split(',')) {
		const [k, ...rest] = part.split('=')
		if (k?.trim() && rest.length) out[k.trim()] = rest.join('=').trim()
	}
	return out
}

async function create() {
	busy.value = true
	error.value = ''
	try {
		const name = form.value.name.trim()
		if (!name) throw new Error('VM name is required.')
		if (!form.value.image.trim()) throw new Error('Image is required.')
		const node = nodes.value.find((n) => n.id === form.value.node_id)
		const data = await kotoApi<any>('/vms', {
			method: 'POST',
			body: {
				name,
				node_id: form.value.node_id || undefined,
				region: node?.region || undefined,
				image: form.value.image.trim(),
				vcpus: Math.max(1, Number(form.value.vcpus) || 1),
				memory_megabytes: Math.max(128, Number(form.value.memory_megabytes) || 256),
				disk_gigabytes: Math.max(1, Number(form.value.disk_gigabytes) || 1),
				project: form.value.project.trim() || 'default',
				labels: parseLabels(form.value.labels),
			},
		})
		const vmId = data.vm?.resource_id || name
		router.push(`/vms/${vmId}`)
	} catch (e) {
		error.value = e instanceof Error ? e.message : 'Failed to create VM'
	} finally {
		busy.value = false
	}
}
</script>

<template>
	<ScrollArea class="h-full">
		<div class="mx-auto w-full max-w-2xl p-4 md:p-6">
			<h1 class="text-xl font-semibold text-ink-gray-9">New VM</h1>
			<p class="mt-1 text-p-sm text-ink-gray-6">
				Create a Firecracker microVM on a connected node. The node agent runs
				<code class="font-mono text-xs">koto run -d</code> with these values.
			</p>
			<Alert v-if="error" theme="red" title="Could not create VM" :description="error" class="mt-4" />
			<div class="mt-6 space-y-4">
				<div>
					<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Name</label>
					<TextInput v-model="form.name" placeholder="web" />
				</div>
				<div>
					<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Node</label>
					<Select v-model="form.node_id" :options="nodeOptions" />
				</div>
				<div>
					<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Image</label>
					<Select v-model="form.image" :options="imageOptions" />
					<TextInput v-model="form.image" placeholder="nginx:alpine" class="mt-2" />
					<p class="mt-1 text-p-xs text-ink-gray-5">Pick a known image or type any OCI reference.</p>
				</div>
				<div class="grid gap-3 sm:grid-cols-3">
					<div>
						<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">vCPUs</label>
						<TextInput v-model="form.vcpus" type="number" />
					</div>
					<div>
						<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Memory MiB</label>
						<TextInput v-model="form.memory_megabytes" type="number" />
					</div>
					<div>
						<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Disk GiB</label>
						<TextInput v-model="form.disk_gigabytes" type="number" />
					</div>
				</div>
				<div class="grid gap-3 sm:grid-cols-2">
					<div>
						<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Project</label>
						<TextInput v-model="form.project" placeholder="default" />
					</div>
					<div>
						<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Labels</label>
						<TextInput v-model="form.labels" placeholder="app=web, tier=front" />
					</div>
				</div>
			</div>
			<div class="mt-6 flex justify-end gap-2">
				<Button label="Cancel" @click="router.push('/vms')" />
				<Button variant="solid" label="Create VM" :loading="busy" @click="create" />
			</div>
		</div>
	</ScrollArea>
</template>
