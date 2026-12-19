<script setup lang="ts">
import { Alert, Badge, Button, TextInput } from 'frappe-ui'
import { onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import AuthShell from '@/components/auth/AuthShell.vue'
import { useAuth } from '@/composables/useAuth'
import { useSession } from '@/composables/useSession'
import { signInDestination } from '@/lib/authRedirect'

// Simple admin login. No RBAC: one admin account has full access.
// Default credentials are admin/admin until the password changes, or
// KOTO_ADMIN_USER / KOTO_ADMIN_PASSWORD set them in the environment.
// Token sign-in stays as a secondary path for CLI pairing payloads.
const route = useRoute()
const router = useRouter()
const { defaultCredentials, ensureSessionHydrated, enterSession } = useAuth()
const { reload: reloadTeams } = useSession()

const username = ref('admin')
const password = ref('')
const token = ref('')
const useToken = ref(false)
const showPassword = ref(false)
const loading = ref(false)
const error = ref('')

onMounted(async () => {
	const state = await ensureSessionHydrated()
	if (state.username) username.value = state.username
})

async function submit() {
	error.value = ''
	if (!useToken.value && (!username.value.trim() || !password.value)) {
		error.value = 'Username and password are required.'
		return
	}
	if (useToken.value && !token.value.trim()) {
		error.value = 'Token is required.'
		return
	}
	loading.value = true
	try {
		const res = await fetch('/api/koto/auth/login', {
			method: 'POST',
			credentials: 'include',
			headers: {
				'Content-Type': 'application/json',
				'X-Requested-With': 'XMLHttpRequest',
			},
			body: JSON.stringify(
				useToken.value
					? { secret: token.value.trim() }
					: { username: username.value.trim(), password: password.value },
			),
		})
		const data = (await res.json().catch(() => ({}))) as {
			user?: string
			url?: string
			error?: string
			must_change_password?: boolean
		}
		if (!res.ok || !data.user) {
			throw new Error(data.error || 'Sign in failed.')
		}
		enterSession(data.user, 'koto-session', data.url)
		await ensureSessionHydrated(true)
		await reloadTeams()
		const destination = signInDestination(route.query)
		if (destination.startsWith('/dashboard/')) {
			await router.replace(destination.slice('/dashboard'.length))
		} else {
			await router.replace('/overview')
		}
	} catch (exception) {
		error.value =
			exception instanceof Error ? exception.message : 'Sign in failed.'
	} finally {
		loading.value = false
	}
}
</script>

<template>
	<AuthShell>
		<div class="flex items-center justify-between gap-2">
			<h1 class="text-xl-semibold text-ink-gray-9">Sign in to Koto Central</h1>
			<Badge v-if="defaultCredentials" label="Default password" theme="orange" size="sm" />
		</div>
		<p class="mt-1.5 text-p-base text-ink-gray-5">
			One admin account controls this Central. There are no roles.
		</p>
		<Alert
			v-if="defaultCredentials && !useToken"
			theme="orange"
			title="Default credentials are active"
			description="Sign in with admin / admin, then change the password. The warning banner stays until you do."
			class="mt-4"
		/>

		<form class="mt-5 space-y-4" novalidate @submit.prevent="submit">
			<template v-if="!useToken">
				<div>
					<label for="admin-user" class="mb-1.5 block text-p-sm-medium text-ink-gray-7">
						Username
					</label>
					<TextInput
						id="admin-user"
						v-model="username"
						autocomplete="username"
						placeholder="admin"
					/>
				</div>
				<div>
					<div class="mb-1.5 flex items-center justify-between">
						<label for="admin-password" class="block text-p-sm-medium text-ink-gray-7">
							Password
						</label>
						<button
							type="button"
							class="text-p-xs text-ink-gray-5 hover:text-ink-gray-8"
							@click="showPassword = !showPassword"
						>
							{{ showPassword ? 'Hide' : 'Show' }}
						</button>
					</div>
					<TextInput
						id="admin-password"
						v-model="password"
						:type="showPassword ? 'text' : 'password'"
						autocomplete="current-password"
						placeholder="Password"
					/>
				</div>
			</template>
			<div v-else>
				<label for="admin-token" class="mb-1.5 block text-p-sm-medium text-ink-gray-7">
					Central token
				</label>
				<TextInput
					id="admin-token"
					v-model="token"
					type="password"
					autocomplete="current-password"
					placeholder="koto_ct_..."
				/>
			</div>

			<Alert v-if="error" theme="red" :title="error" />

			<Button type="submit" variant="solid" size="md" class="w-full" :loading="loading">
				Sign in
			</Button>
			<button
				type="button"
				class="w-full text-center text-p-sm text-ink-gray-5 hover:text-ink-gray-8 hover:underline"
				@click="useToken = !useToken"
			>
				{{ useToken ? 'Use username and password' : 'Use a Central token instead' }}
			</button>
		</form>
	</AuthShell>
</template>
