<script setup lang="ts">
import { Alert, Badge, Button, Select, TextInput } from 'frappe-ui'
import { computed, onMounted, ref, watch } from 'vue'
import { kotoApi } from '@/api/kotoV1'
import ConfirmDialog from '@/components/common/ConfirmDialog.vue'
import SettingsSection from '@/components/common/SettingsSection.vue'
import { useServerRescue } from '@/composables/useServerRescue'
import type { VirtualMachineRow } from '@/composables/useServers'
import type { ServerActions } from '@/lib/capabilities'
import { errorToast, successToast } from '@/lib/feedback'
import { canStart, isUnavailable } from '@/lib/status'
import IdleSleepSection from './IdleSleepSection.vue'
import KernelSection from './KernelSection.vue'

interface Props {
	server: VirtualMachineRow
	actions: ServerActions
}

const props = defineProps<Props>()
const emit = defineEmits<{
	resize: []
	terminate: []
	changed: []
}>()

const { state, loading, saving, error, refresh, select } = useServerRescue(
	computed(() => props.server.resource_id),
)
const selection = ref<boolean | null>(null)
const canSelect = computed(
	() =>
		props.actions.power &&
		props.actions.console &&
		!props.actions.isAccessLocked,
)
const isRescueSelected = computed(
	() =>
		!!state.value?.is_rescue_mode_enabled || !!state.value?.is_in_rescue_mode,
)
const rescueButtonLabel = computed(() => {
	const isEnabled = state.value?.is_rescue_mode_enabled
	if (isEnabled == null) return loading.value ? 'Enable' : 'N/A'
	return isEnabled ? 'Disable' : 'Enable'
})
const bootAction = computed(() =>
	canStart(props.server.status) ? 'Start' : 'Restart',
)
const pendingBootMessage = computed(() => {
	const rescue = state.value
	if (
		rescue?.is_rescue_mode_enabled == null ||
		rescue.is_in_rescue_mode == null
	)
		return ''
	if (rescue.is_rescue_mode_enabled === rescue.is_in_rescue_mode) return ''
	return rescue.is_rescue_mode_enabled
		? `${bootAction.value} the server to boot into rescue mode.`
		: `${bootAction.value} the server to boot normally.`
})
async function confirmSelection(enabled: boolean) {
	if (await select(enabled)) selection.value = null
}
watch(
	() => props.server.pending_action,
	() => {
		if (!saving.value) refresh()
	},
)
watch(
	() => props.server.resource_id,
	() => {
		selection.value = null
	},
)

const isLocked = computed(
	() => !!props.server.pending_action || isUnavailable(props.server.status),
)

// Koto v1 Lifecycle state
const vmLocked = ref(false)
const restartPolicy = ref<'always' | 'on-failure' | 'never'>('on-failure')
const cloneName = ref(`${props.server.title}-clone`)
const commitRef = ref(`local/${props.server.title}:v1`)

async function loadV1Config() {
	try {
		const res = await kotoApi<{
			config: { locked: boolean; restart_policy: 'always' | 'on-failure' | 'never' }
		}>(`/vms/${encodeURIComponent(props.server.resource_id)}/details`)
		vmLocked.value = res.config.locked
		restartPolicy.value = res.config.restart_policy
	} catch {
		// keep defaults
	}
}

onMounted(loadV1Config)
watch(() => props.server.resource_id, () => {
	cloneName.value = `${props.server.title}-clone`
	commitRef.value = `local/${props.server.title}:v1`
	loadV1Config()
})

const waitState = ref('running')
const waitResult = ref('')
async function runCommit() {
	try {
		const res = await kotoApi<{ image: { ref: string } }>(
			`/vms/${encodeURIComponent(props.server.resource_id)}/commit`,
			{ method: 'POST', body: { ref: commitRef.value.trim() } },
		)
		emit('changed')
		successToast(`Committed rootfs to ${res.image.ref}`)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Commit failed')
	}
}
async function runWait() {
	waitResult.value = 'Waiting…'
	try {
		const res = await kotoApi<{ matched: boolean; status: string; waited_ms: number }>(
			`/vms/${encodeURIComponent(props.server.resource_id)}/wait?state=${encodeURIComponent(waitState.value)}&timeout=25`,
		)
		waitResult.value = res.matched
			? `State ${res.status} reached in ${res.waited_ms} ms`
			: `Wait timed out. State is ${res.status}.`
	} catch (e) {
		waitResult.value = e instanceof Error ? e.message : 'Wait failed'
	}
}
async function runLifecycle(body: Record<string, unknown>, message: string) {
	try {
		await kotoApi(`/vms/${encodeURIComponent(props.server.resource_id)}/lifecycle`, {
			method: 'POST',
			body,
		})
		await loadV1Config()
		emit('changed')
		successToast(message)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Lifecycle action failed')
	}
}
</script>

<template>
	<div class="divide-y divide-outline-gray-1">
		<!-- Koto v1 Lifecycle, Lock, Clone & Commit -->
		<SettingsSection
			title="MicroVM Lifecycle & Operations"
			description="Pause/unpause guest vCPUs, kill immediately, lock VM configuration, clone, or commit rootfs to a reusable OCI image."
		>
			<div class="space-y-4 rounded-5 border border-outline-gray-1 bg-surface-base p-4">
				<div class="flex flex-wrap items-center justify-between gap-3">
					<div class="flex items-center gap-2 text-p-sm">
						<span class="font-medium text-ink-gray-8">State & Lock:</span>
						<Badge :label="server.status" :theme="server.status === 'Running' ? 'green' : server.status === 'Paused' ? 'orange' : 'gray'" />
						<Badge :label="vmLocked ? 'Config Locked' : 'Unlocked'" :theme="vmLocked ? 'orange' : 'gray'" />
					</div>
					<div class="flex flex-wrap gap-2">
						<Button
							v-if="server.status === 'Running'"
							size="sm"
							variant="outline"
							label="Pause VM"
							@click="runLifecycle({ action: 'pause' }, 'MicroVM paused')"
						/>
						<Button
							v-if="server.status === 'Paused'"
							size="sm"
							variant="solid"
							label="Unpause VM"
							@click="runLifecycle({ action: 'unpause' }, 'MicroVM unpaused')"
						/>
						<Button
							size="sm"
							variant="outline"
							theme="red"
							label="Kill / Force Halt"
							:disabled="server.status === 'Stopped'"
							@click="runLifecycle({ action: 'kill' }, 'MicroVM force halted')"
						/>
						<Button
							size="sm"
							variant="outline"
							:label="vmLocked ? 'Unlock Config' : 'Lock Config'"
							@click="runLifecycle({ action: vmLocked ? 'unlock' : 'lock' }, vmLocked ? 'VM unlocked' : 'VM configuration locked')"
						/>
					</div>
				</div>

				<div class="grid gap-3 border-t border-outline-gray-1 pt-3 md:grid-cols-3">
					<div>
						<label class="mb-1 block text-p-xs-medium text-ink-gray-6">Restart Policy</label>
						<div class="flex gap-2">
							<Select
								v-model="restartPolicy"
								class="flex-1"
								:options="[
									{ label: 'on-failure', value: 'on-failure' },
									{ label: 'always', value: 'always' },
									{ label: 'never', value: 'never' },
								]"
							/>
							<Button
								size="sm"
								label="Save"
								@click="runLifecycle({ action: 'restart-policy', policy: restartPolicy }, `Restart policy set to ${restartPolicy}`)"
							/>
						</div>
					</div>
					<div>
						<label class="mb-1 block text-p-xs-medium text-ink-gray-6">Clone VM (koto vm clone)</label>
						<div class="flex gap-2">
							<TextInput v-model="cloneName" class="flex-1" />
							<Button
								size="sm"
								label="Clone"
								@click="runLifecycle({ action: 'clone', new_name: cloneName.trim() }, `Cloned VM as ${cloneName.trim()}`)"
							/>
						</div>
					</div>
					<div>
					<div class="space-y-2 border-t border-outline-gray-1 pt-3">
					<label class="block text-p-xs-medium text-ink-gray-6">Wait for state (koto wait)</label>
					<div class="flex flex-wrap gap-2">
						<Select v-model="waitState" class="w-36" :options="[{ label: 'Running', value: 'running' }, { label: 'Stopped', value: 'stopped' }, { label: 'Paused', value: 'paused' }]" />
						<Button size="sm" variant="outline" label="Wait" @click="runWait" />
						<span v-if="waitResult" class="text-p-xs text-ink-gray-6">{{ waitResult }}</span>
					</div>
				</div>
					<label class="mb-1 block text-p-xs-medium text-ink-gray-6">Commit Rootfs (koto vm commit)</label>
						<div class="flex gap-2">
							<TextInput v-model="commitRef" class="flex-1 font-mono text-xs" />
							<Button
								size="sm"
								label="Commit"
								@click="runCommit"
							/>
						</div>
					</div>
				</div>
			</div>
		</SettingsSection>

		<IdleSleepSection
			v-if="server.is_idle_sleep_available"
			:resource-id="server.resource_id"
			:can-change="actions.resize"
			:is-trial="!!actions.isAccessLocked"
			:is-locked="isLocked"
		/>

		<SettingsSection
			title="Resize VM"
			description="Change CPU, memory, or disk size. CPU and memory changes restart the VM. Disk size can only increase."
		>
			<template v-if="actions.resize" #actions>
				<Button label="Resize" :disabled="isLocked" @click="emit('resize')" />
			</template>
		</SettingsSection>

		<SettingsSection title="Rescue mode">
			<template #description>
				Boot a rescue environment with your original disk attached.
				<span v-if="error" role="alert" class="mt-1 block text-ink-red-5">
					{{ error }}
				</span>
			</template>
			<Alert
				v-if="pendingBootMessage"
				theme="amber"
				:title="pendingBootMessage"
			/>
			<template #actions>
				<Button
					v-if="canSelect"
					:label="rescueButtonLabel"
					:disabled="isLocked || loading || saving || state?.is_rescue_mode_enabled == null"
					@click="selection = !state?.is_rescue_mode_enabled"
				/>
			</template>
		</SettingsSection>
		<ConfirmDialog
			v-model:target="selection"
			:title="selection ? 'Enable rescue mode' : 'Disable rescue mode'"
			:confirm-label="selection ? 'Enable' : 'Disable'"
			size="lg"
			:loading="saving"
			:error="error"
			:disabled="state?.is_rescue_mode_enabled == null"
			@confirm="confirmSelection"
		>
			<div v-if="selection" class="space-y-3 text-p-base text-ink-gray-7">
				<p>
					The VM boots into rescue mode the next time you start or restart
					it. This does not restart the VM now.
				</p>
				<p>
					Your original disk is attached in rescue mode. Changes you make apply
					to that disk, so it's safer to take a snapshot first.
				</p>
				<p class="font-semibold text-ink-gray-8">
					{{ bootAction }}
					the VM after you enable rescue mode.
				</p>
			</div>
			<div v-else class="space-y-3 text-p-base text-ink-gray-7">
				<p>
					The VM boots normally the next time you start or restart it. This
					does not restart the VM now.
				</p>
				<p class="font-semibold text-ink-gray-8">
					{{ bootAction }}
					the VM after you disable rescue mode.
				</p>
			</div>
		</ConfirmDialog>

		<KernelSection
			:server="server"
			:can-change="!!canSelect"
			:is-locked="isLocked"
			:is-rescue-selected="isRescueSelected"
		/>

		<SettingsSection
			v-if="actions.terminate"
			title="Delete VM"
			description="Permanently deletes the microVM and its ephemeral rootfs. Create a snapshot first to keep a backup."
		>
			<template #actions>
				<Button
					theme="red"
					label="Delete VM"
					:disabled="isLocked"
					@click="emit('terminate')"
				/>
			</template>
		</SettingsSection>
	</div>
</template>
