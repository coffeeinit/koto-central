<script setup lang="ts">
import { Alert, Button } from 'frappe-ui'
import { onMounted, ref } from 'vue'
import { kotoApi } from '@/api/kotoV1'

const props = defineProps<{ resourceId: string }>()
const logs = ref('')
const error = ref('')
const loading = ref(false)

async function load() {
	loading.value = true
	error.value = ''
	try {
		const data = await kotoApi<any>(`/vms/${props.resourceId}/logs`, {
			method: 'POST',
			body: {},
		})
		const payload = data.command?.payload ?? {}
		logs.value =
			typeof payload.logs === 'string'
				? payload.logs
				: payload.logs
					? JSON.stringify(payload.logs, null, 2)
					: data.command?.detail || 'No logs returned yet.'
		if (data.command?.status === 'pending') {
			logs.value = `Command queued for the agent (${data.command.id}). Reload after the agent polls.`
		}
	} catch (e) {
		error.value = e instanceof Error ? e.message : 'Logs failed'
	} finally {
		loading.value = false
	}
}
onMounted(load)
</script>

<template>
	<div>
		<div class="mb-3 flex items-center justify-between">
			<h2 class="text-base-medium text-ink-gray-8">Logs</h2>
			<Button size="sm" label="Refresh logs" :loading="loading" @click="load" />
		</div>
		<Alert v-if="error" theme="red" title="Could not load logs" :description="error" />
		<pre v-else class="max-h-[32rem] overflow-auto whitespace-pre-wrap rounded-6 bg-surface-gray-2 px-4 py-3 font-mono text-xs text-ink-gray-9">{{ logs || 'No logs yet.' }}</pre>
	</div>
</template>
