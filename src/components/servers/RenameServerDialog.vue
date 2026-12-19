<script setup lang="ts">
import { Alert, Dialog, TextInput } from 'frappe-ui'
import { computed, ref, watch } from 'vue'
import { kotoApi } from '@/api/kotoV1'
import type { VirtualMachineRow } from '@/composables/useServers'
import { getErrorMessage, successToast } from '@/lib/feedback'
import { __ } from '@/lib/translate'

interface Props {
	server: VirtualMachineRow
}

const props = defineProps<Props>()
const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ renamed: [] }>()

const title = ref('')

const renameError = ref('')
const renaming = ref(false)

watch(open, (isOpen) => {
	if (!isOpen) return

	title.value = props.server.title || ''
	renameError.value = ''
})

const canSave = computed(() => {
	const next = title.value.trim()
	return !!next && next !== props.server.title
})

const error = computed(() => renameError.value)

async function save(): Promise<void> {
	if (!canSave.value) return
	renaming.value = true
	renameError.value = ''
	try {
		await kotoApi(`/vms/${encodeURIComponent(props.server.resource_id)}/rename`, {
			method: 'POST',
			body: { name: title.value.trim() },
		})
	} catch (e) {
		renameError.value = getErrorMessage(e, "Couldn't rename the server.")
		return
	} finally {
		renaming.value = false
	}

	successToast(__('Server renamed'))
	open.value = false
	emit('renamed')
}

const renameServerErrorTitle = __("Couldn't rename the server")
</script>

<template>
	<Dialog
		v-model="open"
		:title="__('Rename server')"
		:actions="[
			{
				label: __('Save'),
				variant: 'solid',
				disabled: !canSave,
				onClick: save,
			},
		]"
	>
		<template #default>
			<div class="space-y-4">
				<Alert
					v-if="error"
					theme="red"
					:title="renameServerErrorTitle"
					:description="error"
				/>

				<TextInput
					v-model="title"
					:label="__('Name')"
					maxlength="140"
					autofocus
					@keyup.enter="save"
				/>
			</div>
		</template>
	</Dialog>
</template>
