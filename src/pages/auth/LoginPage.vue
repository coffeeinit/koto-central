<script setup lang="ts">
import { Alert, Badge, Button, TextInput } from 'frappe-ui'
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import AuthShell from '@/components/auth/AuthShell.vue'
import TermsNotice from '@/components/auth/TermsNotice.vue'
import { useAuth } from '@/composables/useAuth'
import { useSession } from '@/composables/useSession'
import { queryString } from '@/lib/auth'
import { signInDestination } from '@/lib/authRedirect'

const route = useRoute()
const router = useRouter()
const {
	connectedUrl,
	detectedUrl,
	setupAvailable,
	ensureSessionHydrated,
	enterSession,
} = useAuth()
const { reload: reloadTeams } = useSession()

const kotoUrl = ref(queryString(route.query.url))
const secret = ref('')
const showSecret = ref(false)
const showPasteBox = ref(false)
const pastedPayload = ref('')
const pasteMessage = ref('')
const loading = ref(false)
const error = ref('')
const manualMode = ref<'setup' | 'login' | null>(null)

const activeMode = computed<'setup' | 'login'>(() => {
	if (manualMode.value) return manualMode.value
	return setupAvailable.value ? 'setup' : 'login'
})

const isSetup = computed(() => activeMode.value === 'setup')

const credentialsPreview = computed(() =>
	JSON.stringify(
		{
			url: kotoUrl.value.trim() || detectedUrl.value || window.location.origin,
			secret: secret.value.trim() || '<your-koto-secret>',
		},
		null,
		2,
	),
)

onMounted(async () => {
	const state = await ensureSessionHydrated()
	if (!kotoUrl.value) {
		kotoUrl.value = state.url || state.detected_url || window.location.origin
	}
})

watch([connectedUrl, detectedUrl], ([nextUrl, nextDetected]) => {
	if (!kotoUrl.value) {
		kotoUrl.value = nextUrl || nextDetected || window.location.origin
	}
})

function generateSecret() {
	const bytes = new Uint8Array(18)
	window.crypto.getRandomValues(bytes)
	const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
	secret.value = `koto_${hex}`
	showSecret.value = true
	error.value = ''
}

function validateUrl(raw: string): string {
	const trimmed = raw.trim()
	if (!trimmed) return 'Koto URL is required.'
	try {
		const parsed = new URL(trimmed)
		if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
			return 'Koto URL must start with http:// or https://'
		}
		return ''
	} catch {
		return 'Enter a valid Koto URL (for example http://127.0.0.1:8080 or https://cloud.example.com).'
	}
}

function applyPastedCredentials() {
	pasteMessage.value = ''
	const raw = pastedPayload.value.trim()
	if (!raw) return

	// 1. Try JSON (~/.koto/credentials.json or central pairing JSON)
	try {
		const parsed = JSON.parse(raw) as Record<string, unknown>
		const extractedUrl = String(
			parsed.url ?? parsed.central_url ?? parsed.host_url ?? '',
		).trim()
		const extractedSecret = String(
			parsed.secret ??
				parsed.token ??
				parsed.central_token ??
				parsed.host_token ??
				'',
		).trim()
		if (extractedUrl) kotoUrl.value = extractedUrl
		if (extractedSecret) secret.value = extractedSecret
		if (extractedUrl || extractedSecret) {
			pasteMessage.value = 'Loaded URL and secret from JSON.'
			pastedPayload.value = ''
			showPasteBox.value = false
			error.value = ''
			return
		}
	} catch {
		// Fall through to CLI command / env var parsing
	}

	// 2. Try CLI command (`koto login --central <URL> --token <SECRET>`) or env vars
	const urlMatch =
		raw.match(/--(?:central|url)\s+['"]?([^\s'"]+)['"]?/) ||
		raw.match(/KOTO_(?:CENTRAL_URL|URL)=['"]?([^\s'"]+)['"]?/)
	const secretMatch =
		raw.match(/--(?:token|secret)\s+['"]?([^\s'"]+)['"]?/) ||
		raw.match(/KOTO_(?:CENTRAL_TOKEN|AUTH_SECRET|HOST_TOKEN|SECRET)=['"]?([^\s'"]+)['"]?/)

	if (urlMatch?.[1]) kotoUrl.value = urlMatch[1].trim()
	if (secretMatch?.[1]) secret.value = secretMatch[1].trim()

	if (urlMatch?.[1] || secretMatch?.[1]) {
		pasteMessage.value = 'Loaded URL and secret from CLI snippet.'
		pastedPayload.value = ''
		showPasteBox.value = false
		error.value = ''
	} else {
		pasteMessage.value = 'Could not find a URL or secret in the pasted text.'
	}
}

const copied = ref(false)
async function copyCredentialsJson() {
	try {
		await navigator.clipboard.writeText(credentialsPreview.value)
		copied.value = true
		setTimeout(() => {
			copied.value = false
		}, 1800)
	} catch {
		error.value = 'Clipboard unavailable.'
	}
}

async function submit() {
	error.value = ''
	const urlErr = validateUrl(kotoUrl.value)
	if (urlErr) {
		error.value = urlErr
		return
	}
	const trimmedSecret = secret.value.trim()
	if (!trimmedSecret) {
		error.value = 'Koto secret is required.'
		return
	}
	if (isSetup.value && trimmedSecret.length < 6) {
		error.value = 'Secret must be at least 6 characters.'
		return
	}

	loading.value = true
	try {
		const endpoint = isSetup.value
			? '/api/koto/auth/setup'
			: '/api/koto/auth/login'
		const res = await fetch(endpoint, {
			method: 'POST',
			credentials: 'include',
			headers: {
				'Content-Type': 'application/json',
				'X-Requested-With': 'XMLHttpRequest',
			},
			body: JSON.stringify({
				url: kotoUrl.value.trim(),
				secret: trimmedSecret,
			}),
		})
		const data = (await res.json().catch(() => ({}))) as {
			ok?: boolean
			user?: string
			url?: string
			csrf_token?: string
			error?: string
		}
		if (!res.ok || !data.user) {
			throw new Error(data.error || 'Could not authenticate with Koto Cloud.')
		}

		enterSession(data.user, data.csrf_token || 'koto-session', data.url)
		await reloadTeams()

		const destination = signInDestination(route.query)
		if (destination.startsWith('/dashboard/')) {
			await router.replace(destination.slice('/dashboard'.length))
		} else {
			await router.replace('/servers')
		}
	} catch (exception) {
		error.value =
			exception instanceof Error
				? exception.message
				: 'Could not authenticate with Koto Cloud.'
	} finally {
		loading.value = false
	}
}
</script>

<template>
	<AuthShell>
		<div class="flex items-center justify-between gap-2">
			<h1 class="text-xl-semibold text-ink-gray-9">
				Sign in to Koto Cloud
			</h1>
			<Badge
				v-if="isSetup"
				label="First-run setup"
				theme="blue"
				size="sm"
			/>
		</div>
		<p class="mt-1.5 text-p-base text-ink-gray-5">
			{{
				isSetup
					? 'Set your Koto Cloud URL and secret to match your koto CLI credentials.'
					: 'Connect using your Koto URL and secret generated in koto.'
			}}
		</p>

		<div class="mt-4 flex items-center justify-between">
			<button
				type="button"
				class="text-p-sm-medium text-ink-gray-7 hover:text-ink-gray-9 hover:underline"
				@click="showPasteBox = !showPasteBox"
			>
				{{
					showPasteBox
						? 'Hide CLI credentials import'
						: 'Paste ~/.koto/credentials.json or CLI login'
				}}
			</button>
			<button
				v-if="setupAvailable"
				type="button"
				class="text-p-sm text-ink-gray-5 hover:text-ink-gray-8 hover:underline"
				@click="manualMode = isSetup ? 'login' : 'setup'"
			>
				{{ isSetup ? 'Use existing token' : 'Initial setup' }}
			</button>
		</div>

		<div
			v-if="showPasteBox"
			class="mt-3 space-y-2 rounded-5 border border-outline-gray-2 bg-surface-gray-1 p-3"
		>
			<label class="block text-p-xs-medium text-ink-gray-7">
				Paste JSON or <span class="font-mono">koto login ...</span>
			</label>
			<textarea
				v-model="pastedPayload"
				rows="3"
				class="w-full rounded-4 border border-outline-gray-2 bg-surface-base px-2.5 py-2 font-mono text-xs text-ink-gray-9 focus:border-outline-gray-4 focus:outline-none"
				placeholder='{"url": "http://127.0.0.1:8080", "secret": "koto_..."}'
			/>
			<div class="flex items-center justify-between gap-2">
				<span v-if="pasteMessage" class="text-p-xs text-ink-gray-6">
					{{ pasteMessage }}
				</span>
				<Button
					size="sm"
					variant="outline"
					label="Fill URL & Secret"
					class="ms-auto"
					@click="applyPastedCredentials"
				/>
			</div>
		</div>

		<form class="mt-5 space-y-4" novalidate @submit.prevent="submit">
			<div>
				<label
					for="koto-url"
					class="mb-1.5 block text-p-sm-medium text-ink-gray-7"
				>
					Koto URL
				</label>
				<TextInput
					id="koto-url"
					v-model="kotoUrl"
					type="url"
					autocomplete="url"
					placeholder="https://cloud.example.com or http://127.0.0.1:8080"
				/>
			</div>

			<div>
				<div class="mb-1.5 flex items-center justify-between">
					<label
						for="koto-secret"
						class="block text-p-sm-medium text-ink-gray-7"
					>
						Secret / Token
					</label>
					<div class="flex items-center gap-3">
						<button
							v-if="isSetup"
							type="button"
							class="text-p-xs-medium text-ink-gray-7 hover:text-ink-gray-9 hover:underline"
							@click="generateSecret"
						>
							Generate
						</button>
						<button
							type="button"
							class="text-p-xs text-ink-gray-5 hover:text-ink-gray-8"
							@click="showSecret = !showSecret"
						>
							{{ showSecret ? 'Hide' : 'Show' }}
						</button>
					</div>
				</div>
				<TextInput
					id="koto-secret"
					v-model="secret"
					:type="showSecret ? 'text' : 'password'"
					autocomplete="current-password"
					placeholder="koto_ct_... or shared secret"
				/>
			</div>

			<div
				v-if="isSetup && secret.trim()"
				class="space-y-1.5 rounded-5 border border-outline-gray-2 bg-surface-gray-1/70 p-3"
			>
				<div class="flex items-center justify-between">
					<span class="text-p-xs-medium text-ink-gray-6">
						Save to <span class="font-mono">~/.koto/credentials.json</span>
					</span>
					<button
						type="button"
						class="text-p-xs-medium text-ink-gray-7 hover:underline"
						@click="copyCredentialsJson"
					>
						{{ copied ? 'Copied' : 'Copy JSON' }}
					</button>
				</div>
				<pre class="overflow-x-auto rounded-4 bg-surface-base p-2 font-mono text-[11px] text-ink-gray-8">{{ credentialsPreview }}</pre>
			</div>

			<Alert
				v-if="error"
				theme="red"
				:title="error"
			/>

			<Button
				type="submit"
				variant="solid"
				size="md"
				class="w-full"
				:loading="loading"
			>
				{{ isSetup ? 'Save URL & Secret and Sign in' : 'Sign in to Koto Cloud' }}
			</Button>
		</form>

		<div class="mt-6">
			<TermsNotice />
		</div>
	</AuthShell>
</template>
