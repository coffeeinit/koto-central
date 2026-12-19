<script setup lang="ts">
import { Button, Dialog, TextInput } from 'frappe-ui'
import { ref } from 'vue'
import { useAuth } from '@/composables/useAuth'

// Force-change warning. Shows on each page while the default admin
// password is active. The dialog changes it through the auth API.
const { mustChangePassword, ensureSessionHydrated } = useAuth()
const open = ref(false)
const current = ref('')
const next = ref('')
const error = ref('')
const saving = ref(false)

async function changePassword() {
	error.value = ''
	saving.value = true
	try {
		const res = await fetch('/api/koto/auth/change-password', {
			method: 'POST',
			credentials: 'include',
			headers: {
				'Content-Type': 'application/json',
				'X-Requested-With': 'XMLHttpRequest',
			},
			body: JSON.stringify({
				current_password: current.value,
				new_password: next.value,
			}),
		})
		const data = (await res.json().catch(() => ({}))) as { error?: string }
		if (!res.ok) throw new Error(data.error || 'Password change failed.')
		current.value = ''
		next.value = ''
		open.value = false
		await ensureSessionHydrated(true)
	} catch (e) {
		error.value = e instanceof Error ? e.message : 'Password change failed.'
	} finally {
		saving.value = false
	}
}
</script>

<template>
	<div
		v-if="mustChangePassword"
		class="flex flex-wrap items-center gap-3 border-b border-outline-amber-2 bg-surface-amber-1 px-4 py-2"
	>
		<span class="lucide-triangle-alert size-4 text-ink-amber-7" />
		<p class="flex-1 text-p-sm text-ink-amber-8">
			Default admin password is active. Change it now. Anyone who can reach
			this page can sign in with admin / admin.
		</p>
		<Button size="sm" variant="solid" label="Change password" @click="open = true" />
	</div>
	<Dialog v-model="open" :options="{ title: 'Change admin password', size: 'sm' }">
		<template #body-content>
			<div class="space-y-4">
				<p v-if="error" class="text-p-sm text-ink-red-7">{{ error }}</p>
				<div>
					<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Current password</label>
					<TextInput v-model="current" type="password" autocomplete="current-password" />
				</div>
				<div>
					<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">
						New password (8 characters or more)
					</label>
					<TextInput v-model="next" type="password" autocomplete="new-password" />
				</div>
			</div>
		</template>
		<template #actions>
			<div class="flex justify-end gap-2">
				<Button label="Cancel" @click="open = false" />
				<Button variant="solid" label="Change password" :loading="saving" @click="changePassword" />
			</div>
		</template>
	</Dialog>
</template>
