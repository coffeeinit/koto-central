<script setup lang="ts">
import { Alert, Badge, Button } from 'frappe-ui'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import {
	commandResultValue,
	commandStatusLabel,
	commandStatusTheme,
	dispatchVmCommand,
	isFailedCommand,
	isTerminalCommand,
	pollVmCommand,
	type VmCommand,
} from '@/components/servers/detail/vmCommand'

const props = defineProps<{ resourceId: string }>()

const command = ref<VmCommand | null>(null)
const error = ref('')
const loading = ref(false)
const timedOut = ref(false)
let runToken = 0

function logsText(cmd: VmCommand | null): string {
	const raw = commandResultValue(cmd, ['logs', 'output', 'stdout'])
	if (typeof raw === 'string') return raw
	if (Array.isArray(raw)) {
		return raw
			.map((line) => {
				if (typeof line === 'string') return line
				if (line && typeof line === 'object') {
					const entry = line as Record<string, unknown>
					const head = [entry.ts, entry.source && `[${entry.source}]`, entry.level]
						.filter(Boolean)
						.join(' ')
					return head
						? `${head}: ${entry.message ?? ''}`
						: String(entry.message ?? JSON.stringify(entry))
				}
				return String(line)
			})
			.join('\n')
	}
	if (raw && typeof raw === 'object') return JSON.stringify(raw, null, 2)
	return ''
}

const logs = computed(() => logsText(command.value))
const finished = computed(() => isTerminalCommand(command.value))
const failed = computed(() => isFailedCommand(command.value))

async function settle(initial: VmCommand, token: number) {
	const result = await pollVmCommand(initial, {
		onUpdate: (next) => {
			if (token === runToken) command.value = next
		},
		isCancelled: () => token !== runToken,
	})
	if (token !== runToken) return
	command.value = result.command
	timedOut.value = result.timedOut
}

async function load() {
	const token = ++runToken
	loading.value = true
	error.value = ''
	timedOut.value = false
	command.value = null
	try {
		const dispatched = await dispatchVmCommand(
			`/vms/${encodeURIComponent(props.resourceId)}/logs`,
			{},
			'vm.logs',
			props.resourceId,
		)
		if (token !== runToken) return
		command.value = dispatched
		await settle(dispatched, token)
	} catch (e) {
		if (token === runToken) {
			error.value = e instanceof Error ? e.message : 'Logs failed'
		}
	} finally {
		if (token === runToken) loading.value = false
	}
}

/** Keep waiting on the same queued command after a poll timeout. */
async function checkAgain() {
	if (!command.value) return load()
	const token = ++runToken
	loading.value = true
	timedOut.value = false
	try {
		await settle(command.value, token)
	} finally {
		if (token === runToken) loading.value = false
	}
}

onMounted(load)
onUnmounted(() => {
	runToken++
})
</script>

<template>
	<div>
		<div class="mb-3 flex items-center justify-between">
			<h2 class="text-base-medium text-ink-gray-8">Logs</h2>
			<Button size="sm" label="Refresh logs" :loading="loading" @click="load" />
		</div>

		<div v-if="command" class="mb-3 flex flex-wrap items-center gap-2">
			<Badge
				variant="subtle"
				size="sm"
				:theme="commandStatusTheme(command.status)"
				:label="commandStatusLabel(command.status)"
			/>
			<span v-if="!finished" class="text-p-sm text-ink-gray-6">
				Waiting for the node to return logs…
			</span>
			<span v-if="command.detail" class="text-p-sm text-ink-gray-6">
				{{ command.detail }}
			</span>
			<span v-if="command.id" class="font-mono text-p-xs text-ink-gray-5">
				{{ command.id }}
			</span>
			<Button
				v-if="timedOut"
				size="sm"
				variant="outline"
				label="Check again"
				:loading="loading"
				@click="checkAgain"
			/>
		</div>

		<Alert
			v-if="error"
			theme="red"
			title="Could not load logs"
			:description="error"
		/>
		<Alert
			v-else-if="failed"
			theme="red"
			title="Log command failed"
			:description="command?.detail || 'The node reported a failure without detail.'"
		/>
		<Alert
			v-else-if="timedOut"
			theme="orange"
			title="Still waiting for logs"
			:description="`The command is ${commandStatusLabel(command?.status || 'pending').toLowerCase()} and has not finished yet. The node may be offline or busy.`"
		/>

		<pre
			v-if="logs"
			class="mt-3 max-h-[32rem] overflow-auto whitespace-pre-wrap rounded-6 bg-surface-gray-2 px-4 py-3 font-mono text-xs text-ink-gray-9"
		>{{ logs }}</pre>
		<div
			v-else-if="finished && !failed && !error"
			class="mt-3 rounded-6 border border-outline-gray-1 px-4 py-6 text-center"
		>
			<p class="text-p-sm text-ink-gray-7">No log output.</p>
			<p class="mt-1 text-p-xs text-ink-gray-5">
				The log command finished and the node returned no log lines for this VM.
			</p>
		</div>
		<p v-else-if="loading && !command" class="text-p-sm text-ink-gray-6">
			Requesting logs from the node…
		</p>
	</div>
</template>
