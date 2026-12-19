<script setup lang="ts">
import { Badge, Button, ScrollArea, Skeleton, TextInput } from 'frappe-ui'
import { onMounted, ref } from 'vue'
import { kotoApi } from '@/api/kotoV1'
import { useCentralWatch } from '@/composables/useCentralWatch'

const events = ref<any[]>([])
const commands = ref<any[]>([])
const loading = ref(true)
const subject = ref('')
async function load() {
	loading.value = true
	try {
		const query = subject.value ? `?subject=${encodeURIComponent(subject.value)}` : ''
		const [e, c] = await Promise.all([
			kotoApi<any>(`/events${query}`),
			kotoApi<any>('/commands'),
		])
		events.value = e.events
		commands.value = c.commands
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
	<ScrollArea class="h-full">
		<div class="mx-auto w-full max-w-6xl p-4 md:p-6">
			<div class="mb-4 flex flex-wrap items-end justify-between gap-3">
				<div>
					<h1 class="text-xl font-semibold text-ink-gray-9">Events & Commands</h1>
					<p class="mt-1 text-p-sm text-ink-gray-6">Activity feed and command history for nodes and VMs.</p>
				</div>
				<div class="flex gap-2">
					<TextInput v-model="subject" placeholder="Filter by node or VM id" class="w-56" />
					<Button label="Refresh" icon-left="lucide-refresh-cw" :loading="loading" @click="load" />
				</div>
			</div>
			<div v-if="loading" class="space-y-2"><Skeleton v-for="i in 4" :key="i" class="h-14 rounded-6" /></div>
			<template v-else>
				<h2 class="mb-2 text-base-medium text-ink-gray-8">Commands</h2>
				<div class="mb-6 overflow-hidden rounded-6 border border-outline-gray-1">
					<div v-for="command in commands" :key="command.id" class="flex items-center gap-3 border-b border-outline-gray-1 px-4 py-3 last:border-b-0">
						<Badge :theme="theme(command.status)" variant="subtle" size="sm" :label="command.status" />
						<span class="text-base-medium text-ink-gray-8">{{ command.action }}</span>
						<span class="flex-1 truncate text-p-sm text-ink-gray-6">{{ command.target_id }} · {{ command.detail }}</span>
						<span class="text-p-xs text-ink-gray-5">{{ command.ts }}</span>
					</div>
					<p v-if="!commands.length" class="px-4 py-6 text-p-sm text-ink-gray-6">No commands yet.</p>
				</div>
				<h2 class="mb-2 text-base-medium text-ink-gray-8">Events</h2>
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
	</ScrollArea>
</template>
