<script setup lang="ts">
import { Alert, Badge, Button, Skeleton } from 'frappe-ui'
import { onMounted, ref } from 'vue'
import { kotoApi } from '@/api/kotoV1'
import { useCentralWatch } from '@/composables/useCentralWatch'

const props = defineProps<{ resourceId: string }>()
const events = ref<any[]>([])
const commands = ref<any[]>([])
const error = ref('')
const loading = ref(true)

async function load() {
	loading.value = true
	try {
		const data = await kotoApi<any>(`/vms/${props.resourceId}`)
		events.value = data.events ?? []
		commands.value = data.commands ?? []
	} catch (e) {
		error.value = e instanceof Error ? e.message : 'Events failed'
	} finally {
		loading.value = false
	}
}
onMounted(load)
useCentralWatch(load)
function theme(status: string) {
	return status === 'acked' ? 'green' : status === 'failed' ? 'red' : status === 'sent' ? 'blue' : 'orange'
}
</script>

<template>
	<div>
		<div class="mb-3 flex items-center justify-between">
			<h2 class="text-base-medium text-ink-gray-8">Events</h2>
			<Button size="sm" label="Refresh" :loading="loading" @click="load" />
		</div>
		<Alert v-if="error" theme="red" title="Could not load events" :description="error" />
		<Skeleton v-else-if="loading && !events.length && !commands.length" class="h-24 rounded-6" />
		<template v-else>
			<h3 class="mb-2 text-p-sm-medium text-ink-gray-7">Commands</h3>
			<div class="mb-6 overflow-hidden rounded-6 border border-outline-gray-1">
				<div v-for="command in commands" :key="command.id" class="flex items-center gap-3 border-b border-outline-gray-1 px-4 py-3 last:border-b-0">
					<Badge :theme="theme(command.status)" variant="subtle" size="sm" :label="command.status" />
					<span class="text-base-medium text-ink-gray-8">{{ command.action }}</span>
					<span class="flex-1 truncate text-p-sm text-ink-gray-6">{{ command.detail }}</span>
					<span class="text-p-xs text-ink-gray-5">{{ command.transport || 'direct' }} · {{ command.ts }}</span>
				</div>
				<p v-if="!commands.length" class="px-4 py-6 text-p-sm text-ink-gray-6">No commands yet.</p>
			</div>
			<h3 class="mb-2 text-p-sm-medium text-ink-gray-7">Events</h3>
			<div class="overflow-hidden rounded-6 border border-outline-gray-1">
				<div v-for="event in events" :key="event.id" class="flex items-center gap-3 border-b border-outline-gray-1 px-4 py-3 last:border-b-0">
					<Badge :theme="event.level === 'error' ? 'red' : event.level === 'warn' ? 'orange' : 'gray'" variant="subtle" size="sm" :label="event.kind" />
					<span class="flex-1 text-p-sm text-ink-gray-7">{{ event.message }}</span>
					<span class="text-p-xs text-ink-gray-5">{{ event.ts }}</span>
				</div>
				<p v-if="!events.length" class="px-4 py-6 text-p-sm text-ink-gray-6">No events yet.</p>
			</div>
		</template>
	</div>
</template>
