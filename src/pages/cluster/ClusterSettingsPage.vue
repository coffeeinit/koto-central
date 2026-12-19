<script setup lang="ts">
import { Alert, Badge, ScrollArea } from 'frappe-ui'
import { onMounted, ref } from 'vue'
import { kotoApi } from '@/api/kotoV1'

const mode = ref<'single' | 'multi'>('multi')
const envOverride = ref(false)
const localNodeId = ref<string | null>(null)
const saving = ref(false)
const error = ref('')
const saved = ref(false)

async function load() {
	try {
		const data = await kotoApi<any>('/cluster/mode')
		mode.value = data.mode
		envOverride.value = data.env_override
		localNodeId.value = data.local_node_id
	} catch (e) {
		error.value = e instanceof Error ? e.message : 'Failed to load mode'
	}
}
onMounted(load)
async function save(next: 'single' | 'multi') {
	saving.value = true
	error.value = ''
	saved.value = false
	try {
		const data = await kotoApi<any>('/cluster/mode', { method: 'PUT', body: { mode: next } })
		mode.value = data.mode
		localNodeId.value = data.local_node_id
		saved.value = true
	} catch (e) {
		error.value = e instanceof Error ? e.message : 'Failed to save mode'
	} finally {
		saving.value = false
	}
}
</script>

<template>
	<ScrollArea class="h-full">
		<div class="mx-auto w-full max-w-3xl p-4 md:p-6">
			<h1 class="text-xl font-semibold text-ink-gray-9">Cluster Settings</h1>
			<p class="mt-1 text-p-sm text-ink-gray-6">Pick one node or many nodes. Both modes use the same API.</p>
			<Alert v-if="error" theme="red" title="Settings error" :description="error" class="mt-4" />
			<Alert v-if="saved" theme="green" title="Mode saved" :description="`Central now runs in ${mode}-node mode.`" class="mt-4" />
			<Alert v-if="envOverride" theme="orange" title="Environment override is set" description="KOTO_CENTRAL_MODE wins over this setting." class="mt-4" />
			<div class="mt-6 grid gap-3 sm:grid-cols-2">
				<button
					class="rounded-6 border p-4 text-left"
					:class="mode === 'single' ? 'border-outline-gray-4 bg-surface-gray-1' : 'border-outline-gray-1'"
					@click="save('single')"
				>
					<div class="flex items-center gap-2">
						<span class="text-base-medium text-ink-gray-8">Single node</span>
						<Badge v-if="mode === 'single'" theme="green" variant="subtle" size="sm" label="Active" />
					</div>
					<p class="mt-2 text-p-sm text-ink-gray-6">
						The local node auto-registers. The scheduler pins VMs to it. No add-node step.
					</p>
					<p v-if="localNodeId" class="mt-2 text-p-xs text-ink-gray-5">Local node: {{ localNodeId }}</p>
				</button>
				<button
					class="rounded-6 border p-4 text-left"
					:class="mode === 'multi' ? 'border-outline-gray-4 bg-surface-gray-1' : 'border-outline-gray-1'"
					@click="save('multi')"
				>
					<div class="flex items-center gap-2">
						<span class="text-base-medium text-ink-gray-8">Multi node</span>
						<Badge v-if="mode === 'multi'" theme="green" variant="subtle" size="sm" label="Active" />
					</div>
					<p class="mt-2 text-p-sm text-ink-gray-6">
						Add nodes by IP across regions. The scheduler spreads VMs by free capacity.
					</p>
				</button>
			</div>
			<p v-if="saving" class="mt-4 text-p-sm text-ink-gray-6">Saving mode…</p>
			<div class="mt-8 rounded-6 border border-outline-gray-1 p-4">
				<p class="text-base-medium text-ink-gray-8">Node daemon contract</p>
				<p class="mt-1 text-p-sm text-ink-gray-6">
					Central calls the node CLI daemon API. The full contract is in docs/node-api.md.
				</p>
			</div>
		</div>
	</ScrollArea>
</template>
