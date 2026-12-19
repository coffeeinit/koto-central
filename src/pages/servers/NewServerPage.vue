<script setup lang="ts">
import { Alert, Button, ScrollArea, Select, Switch, TextInput } from 'frappe-ui'
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { kotoApi, type NodeSummary } from '@/api/kotoV1'
import { useBreadcrumbs } from '@/composables/useBreadcrumbs'

// New microVM form. Fields map to the agent vm.create executor:
// name, image, vcpus, memory_megabytes, disk_gigabytes, project,
// labels, ports ("host:guest" strings), env (KEY=value map),
// command (argv), and jailer (boolean). node_id routes in Central.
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
	image: '',
	vcpus: '1',
	memory_megabytes: '256',
	disk_gigabytes: '1',
	project: 'default',
	labels: '',
	command: '',
	jailer: true,
})
const portRows = ref<string[]>([''])
const envRows = ref<string[]>([''])

const nodeOptions = computed(() => [
	{ label: 'Any connected node', value: '' },
	...nodes.value
		.filter((n) => n.status === 'Connected' && !n.cordoned)
		.map((n) => ({ label: `${n.name} (${n.region})`, value: n.id })),
])
const imageOptions = computed(() =>
	[...new Set(images.value)].map((ref) => ({ label: ref, value: ref })),
)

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
			.map((img: any) => String(img.ref || (img.name && img.tag ? `${img.name}:${img.tag}` : img.name || '')))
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

function parsePorts(rows: string[]): string[] {
	const ports: string[] = []
	const seenHosts = new Set<number>()
	for (const row of rows) {
		const value = row.trim()
		if (!value) continue
		const match = /^(\d{1,5}):(\d{1,5})$/.exec(value)
		if (!match) throw new Error(`Invalid port "${value}". Use host:guest, for example 8080:80.`)
		const host = Number(match[1])
		const guest = Number(match[2])
		if (host < 1 || host > 65535 || guest < 1 || guest > 65535) {
			throw new Error(`Invalid port "${value}". Ports must be from 1 to 65535.`)
		}
		if (seenHosts.has(host)) throw new Error(`Host port ${host} is used more than once.`)
		seenHosts.add(host)
		ports.push(`${host}:${guest}`)
	}
	return ports
}

function parseEnv(rows: string[]): Record<string, string> {
	const env: Record<string, string> = {}
	for (const row of rows) {
		const value = row.trim()
		if (!value) continue
		const eq = value.indexOf('=')
		const key = eq > 0 ? value.slice(0, eq).trim() : ''
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
			throw new Error(`Invalid env "${value}". Use KEY=value.`)
		}
		env[key] = value.slice(eq + 1)
	}
	return env
}

// Split command text into argv. Single and double quotes group words;
// a backslash escapes the next character outside single quotes.
function parseCommand(text: string): string[] {
	const argv: string[] = []
	let current = ''
	let quote: "'" | '"' | null = null
	let hasToken = false
	for (let i = 0; i < text.length; i += 1) {
		const ch = text[i]
		if (quote) {
			if (ch === quote) quote = null
			else if (ch === '\\' && quote === '"' && i + 1 < text.length) current += text[++i]
			else current += ch
			hasToken = true
		} else if (ch === "'" || ch === '"') {
			quote = ch
			hasToken = true
		} else if (ch === '\\' && i + 1 < text.length) {
			current += text[++i]
			hasToken = true
		} else if (/\s/.test(ch)) {
			if (hasToken) {
				argv.push(current)
				current = ''
				hasToken = false
			}
		} else {
			current += ch
			hasToken = true
		}
	}
	if (quote) throw new Error('Command has an unclosed quote.')
	if (hasToken) argv.push(current)
	return argv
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
				ports: parsePorts(portRows.value),
				env: parseEnv(envRows.value),
				command: parseCommand(form.value.command),
				jailer: form.value.jailer,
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
					<p class="mt-1 text-p-xs text-ink-gray-5">Pick a synced image or type any OCI reference.</p>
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
				<div>
					<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Ports</label>
					<div v-for="(_, i) in portRows" :key="`port-${i}`" class="mb-2 flex gap-2">
						<TextInput v-model="portRows[i]" placeholder="8080:80" class="flex-1" />
						<Button
							v-if="portRows.length > 1"
							variant="ghost"
							theme="red"
							icon="lucide-trash-2"
							aria-label="Remove port"
							@click="portRows.splice(i, 1)"
						/>
					</div>
					<Button size="sm" variant="outline" icon-left="lucide-plus" label="Add port" @click="portRows.push('')" />
					<p class="mt-1 text-p-xs text-ink-gray-5">Host:guest pairs, for example 8080:80. Leave empty for no published ports.</p>
				</div>
				<div>
					<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Environment</label>
					<div v-for="(_, i) in envRows" :key="`env-${i}`" class="mb-2 flex gap-2">
						<TextInput v-model="envRows[i]" placeholder="KEY=value" class="flex-1" />
						<Button
							v-if="envRows.length > 1"
							variant="ghost"
							theme="red"
							icon="lucide-trash-2"
							aria-label="Remove env var"
							@click="envRows.splice(i, 1)"
						/>
					</div>
					<Button size="sm" variant="outline" icon-left="lucide-plus" label="Add env var" @click="envRows.push('')" />
				</div>
				<div>
					<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Command</label>
					<TextInput v-model="form.command" placeholder='nginx -g "daemon off;"' />
					<p class="mt-1 text-p-xs text-ink-gray-5">Optional. Quotes group words. Leave empty for the image default command.</p>
				</div>
				<div class="flex items-center justify-between rounded-5 border border-outline-gray-1 px-3.5 py-3">
					<div>
						<p class="text-p-sm-medium text-ink-gray-7">Jailer</p>
						<p class="text-p-xs text-ink-gray-5">Run Firecracker in the jailer chroot with seccomp.</p>
					</div>
					<Switch v-model="form.jailer" label="Jailer" />
				</div>
			</div>
			<div class="mt-6 flex justify-end gap-2">
				<Button label="Cancel" @click="router.push('/vms')" />
				<Button variant="solid" label="Create VM" :loading="busy" @click="create" />
			</div>
		</div>
	</ScrollArea>
</template>
