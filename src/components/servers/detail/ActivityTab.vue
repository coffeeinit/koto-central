<script setup lang="ts">
import { Button, Select } from 'frappe-ui'
import { computed, onMounted, ref, watch } from 'vue'
import { kotoApi } from '@/api/kotoV1'
import ActivityFeed from '@/components/activity/ActivityFeed.vue'
import SettingsSection from '@/components/common/SettingsSection.vue'

interface LogEntry {
	ts: string
	source: 'firecracker' | 'guest' | 'serial' | 'jailer'
	level: string
	message: string
}

interface Props {
	resourceId: string
}

const props = defineProps<Props>()

const logs = ref<LogEntry[]>([])
const sourceFilter = ref<'all' | 'firecracker' | 'guest' | 'serial' | 'jailer'>('all')
const loading = ref(false)

async function loadLogs() {
	loading.value = true
	try {
		const res = await kotoApi<{ config: { logs: LogEntry[] } }>(
			`/vms/${encodeURIComponent(props.resourceId)}/details`,
		)
		logs.value = res.config.logs || []
	} catch {
		// retain feed
	} finally {
		loading.value = false
	}
}

onMounted(loadLogs)
watch(() => props.resourceId, loadLogs)

const filtered = computed(() =>
	sourceFilter.value === 'all'
		? logs.value
		: logs.value.filter((l) => l.source === sourceFilter.value),
)
</script>

<template>
	<div class="divide-y divide-outline-gray-1">
		<SettingsSection
			title="MicroVM Logs (koto vm logs)"
			description="Combined stream from Firecracker VMM, Jailer, serial console (ttyS0), and koto-init guest agent."
		>
			<template #actions>
				<div class="flex items-center gap-2">
					<Select
						v-model="sourceFilter"
						class="w-40"
						:options="[
							{ label: 'All sources', value: 'all' },
							{ label: 'firecracker', value: 'firecracker' },
							{ label: 'serial', value: 'serial' },
							{ label: 'guest agent', value: 'guest' },
							{ label: 'jailer', value: 'jailer' },
						]"
					/>
					<Button size="sm" variant="outline" label="Refresh" :loading="loading" @click="loadLogs" />
				</div>
			</template>

			<div class="max-h-64 overflow-y-auto rounded-5 border border-outline-gray-1 bg-surface-gray-1/60 p-3 font-mono text-xs">
				<div
					v-for="(entry, idx) in filtered"
					:key="idx"
					class="flex gap-3 border-b border-outline-gray-1/70 py-1.5 last:border-0"
				>
					<span class="shrink-0 text-ink-gray-5">{{ entry.ts }}</span>
					<span class="w-24 shrink-0 font-semibold text-ink-gray-7">[{{ entry.source }}]</span>
					<span class="min-w-0 flex-1 text-ink-gray-9">{{ entry.message }}</span>
				</div>
				<p v-if="!filtered.length" class="py-3 text-center text-ink-gray-5">
					No logs for this source yet.
				</p>
			</div>
		</SettingsSection>

		<div class="pt-6">
			<ActivityFeed scope="server" :resource-id="resourceId" />
		</div>
	</div>
</template>
