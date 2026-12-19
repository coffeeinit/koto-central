<script setup lang="ts">
import { Alert, Badge, Button, Dialog, Select, Skeleton, TextInput } from 'frappe-ui'
import { computed, onMounted, ref } from 'vue'
import { kotoApi, type CentralToken, type LinkedHost, type PairingState } from '@/api/kotoV1'
import SettingsSection from '@/components/common/SettingsSection.vue'
import { errorToast, successToast } from '@/lib/feedback'

const state = ref<PairingState | null>(null)
const loading = ref(true)
const error = ref('')
const centralUrlInput = ref('')
const savingUrl = ref(false)

const newTokenOpen = ref(false)
const newTokenLabel = ref('koto-cli-workstation')
const newTokenScope = ref<'full' | 'sync' | 'read'>('full')
const creatingToken = ref(false)
const revealedTokens = ref<Record<string, boolean>>({})
// Full tokens live in memory only, from the create or rotate response.
const createdTokens = ref<Record<string, string>>({})

const addHostOpen = ref(false)
const hostName = ref('')
const hostUrl = ref('http://127.0.0.1:8080')
const hostToken = ref('')
const addingHost = ref(false)
const verifyingId = ref<string | null>(null)
const revealedHostTokens = ref<Record<string, boolean>>({})
const createdHostTokens = ref<Record<string, string>>({})

const selectedTokenForSnippet = ref<string>('')

async function load() {
	loading.value = true
	error.value = ''
	try {
		const res = await kotoApi<PairingState>('/pairing')
		state.value = res
		centralUrlInput.value = res.central_url_override || ''
	} catch (e) {
		error.value = e instanceof Error ? e.message : 'Failed to load pairing state'
	} finally {
		loading.value = false
	}
}

onMounted(load)

const effectiveCentralUrl = computed(
	() => state.value?.central_url || window.location.origin,
)

const cliCommandSnippet = computed(() => {
	const url = effectiveCentralUrl.value
	const tok = selectedTokenForSnippet.value || '<generate-a-central-token>'
	return `koto login --central ${url} --token ${tok}`
})

const envSnippet = computed(() => {
	const url = effectiveCentralUrl.value
	const tok = selectedTokenForSnippet.value || '<generate-a-central-token>'
	return `export KOTO_CENTRAL_URL="${url}"\nexport KOTO_CENTRAL_TOKEN="${tok}"`
})

const credentialsJsonSnippet = computed(() => {
	const url = effectiveCentralUrl.value
	const tok = selectedTokenForSnippet.value || '<generate-a-central-token>'
	return JSON.stringify({ url, secret: tok }, null, 2)
})

async function copyText(text: string, label: string) {
	try {
		await navigator.clipboard.writeText(text)
		successToast(`${label} copied`)
	} catch {
		errorToast('Clipboard unavailable')
	}
}

async function saveCentralUrl() {
	savingUrl.value = true
	try {
		await kotoApi('/pairing/central-url', {
			method: 'PUT',
			body: { central_url: centralUrlInput.value.trim() },
		})
		await load()
		successToast('Central URL updated')
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Could not save Central URL')
	} finally {
		savingUrl.value = false
	}
}

async function generateCentralToken() {
	creatingToken.value = true
	try {
		const created = await kotoApi<CentralToken>('/pairing/tokens', {
			method: 'POST',
			body: { label: newTokenLabel.value.trim() || 'koto CLI', scope: newTokenScope.value },
		})
		if (created.token) createdTokens.value[created.id] = created.token
		revealedTokens.value[created.id] = true
		selectedTokenForSnippet.value = created.token ?? ''
		newTokenOpen.value = false
		newTokenLabel.value = 'koto-cli-workstation'
		await load()
		successToast('Central API token generated')
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to generate token')
	} finally {
		creatingToken.value = false
	}
}

async function revokeToken(id: string) {
	try {
		await kotoApi(`/pairing/tokens/${encodeURIComponent(id)}`, { method: 'DELETE' })
		await load()
		successToast('Token revoked')
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to revoke token')
	}
}

async function addHost() {
	addingHost.value = true
	try {
		const h = await kotoApi<LinkedHost>('/pairing/hosts', {
			method: 'POST',
			body: {
				name: hostName.value.trim(),
				url: hostUrl.value.trim(),
				token: hostToken.value.trim() || undefined,
			},
		})
		if (h.token) createdHostTokens.value[h.id] = h.token
		revealedHostTokens.value[h.id] = true
		addHostOpen.value = false
		hostName.value = ''
		hostUrl.value = 'http://127.0.0.1:8080'
		hostToken.value = ''
		await load()
		successToast(`Host ${h.name} linked — run Verify to test connectivity`)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to link host')
	} finally {
		addingHost.value = false
	}
}

async function verifyHost(host: LinkedHost) {
	verifyingId.value = host.id
	try {
		const updated = await kotoApi<LinkedHost>(`/pairing/hosts/${encodeURIComponent(host.id)}/verify`, {
			method: 'POST',
		})
		await load()
		if (updated.status === 'Connected') {
			successToast(`${host.name} verified and connected`)
		} else {
			errorToast(updated.last_check_error || `${host.name} is unreachable`)
		}
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Verification failed')
	} finally {
		verifyingId.value = null
	}
}

async function rotateHostToken(host: LinkedHost) {
	try {
		const rotated = await kotoApi<LinkedHost>(`/pairing/hosts/${encodeURIComponent(host.id)}/rotate-token`, {
			method: 'POST',
		})
		if (rotated.token) createdHostTokens.value[host.id] = rotated.token
		revealedHostTokens.value[host.id] = true
		await load()
		successToast('Host daemon token rotated')
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to rotate host token')
	}
}

async function deleteHost(host: LinkedHost) {
	try {
		await kotoApi(`/pairing/hosts/${encodeURIComponent(host.id)}`, { method: 'DELETE' })
		await load()
		successToast(`Removed ${host.name}`)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Failed to remove host')
	}
}

defineExpose({ openNewToken: () => (newTokenOpen.value = true), openAddHost: () => (addHostOpen.value = true), reload: load })
</script>

<template>
	<div v-if="loading && !state" class="space-y-4">
		<Skeleton class="h-32 rounded-6" />
		<Skeleton class="h-44 rounded-6" />
	</div>

	<Alert
		v-else-if="error && !state"
		theme="red"
		title="Could not load Central pairing state"
		:description="error"
		:primary-action="{ label: 'Retry', onClick: load }"
	/>

	<div v-else-if="state" class="divide-y divide-outline-gray-1">
		<!-- Section 1: Central URL + Generated Central Tokens -> Koto CLI -->
		<SettingsSection
			title="1. Connect koto CLI to Koto Central"
			description="Enter this Central URL and a generated Central API token in your koto CLI so local or remote hosts can push VMs, metrics, and snapshots."
		>
			<template #actions>
				<Button
					variant="solid"
					icon-left="lucide-key-round"
					label="Generate Central Token"
					@click="newTokenOpen = true"
				/>
			</template>

			<div class="space-y-4 rounded-5 border border-outline-gray-1 bg-surface-gray-1/60 p-4">
				<div class="grid gap-3 md:grid-cols-[1fr_auto_auto] md:items-end">
					<div>
						<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">
							Central URL (advertised to koto CLI)
						</label>
						<TextInput
							v-model="centralUrlInput"
							:placeholder="state.detected_central_url"
						/>
						<p class="mt-1 text-p-xs text-ink-gray-5">
							Auto-detected: <span class="font-mono">{{ state.detected_central_url }}</span>. Leave blank to use auto-detected URL.
						</p>
					</div>
					<Button
						label="Save URL"
						:loading="savingUrl"
						@click="saveCentralUrl"
					/>
					<Button
						variant="outline"
						icon-left="lucide-copy"
						label="Copy URL"
						@click="copyText(effectiveCentralUrl, 'Central URL')"
					/>
				</div>

				<!-- One-line pairing snippet -->
				<div class="rounded-4 border border-outline-gray-2 bg-surface-base p-3 space-y-2">
					<div class="flex flex-wrap items-center justify-between gap-2">
						<span class="text-p-xs-medium text-ink-gray-6">
							One-line koto CLI login &amp; credentials
						</span>
						<div class="flex flex-wrap items-center gap-2">
							<Button
								size="sm"
								variant="ghost"
								icon-left="lucide-copy"
								label="Copy CLI Command"
								@click="copyText(cliCommandSnippet, 'koto CLI command')"
							/>
							<Button
								size="sm"
								variant="ghost"
								icon-left="lucide-terminal"
								label="Copy Env Exports"
								@click="copyText(envSnippet, 'Environment exports')"
							/>
							<Button
								size="sm"
								variant="ghost"
								icon-left="lucide-file-json"
								label="Copy credentials.json"
								@click="copyText(credentialsJsonSnippet, '~/.koto/credentials.json')"
							/>
						</div>
					</div>
					<pre class="overflow-x-auto rounded-4 bg-surface-gray-2/70 px-3 py-2 font-mono text-xs text-ink-gray-9">{{ cliCommandSnippet }}</pre>
				</div>
			</div>

			<!-- Central Tokens Table -->
			<div class="overflow-hidden rounded-5 border border-outline-gray-1">
				<table class="w-full text-left text-p-sm">
					<thead class="border-b border-outline-gray-1 bg-surface-gray-1 text-p-xs-medium text-ink-gray-5">
						<tr>
							<th class="px-3.5 py-2.5">Label</th>
							<th class="px-3.5 py-2.5">Scope</th>
							<th class="px-3.5 py-2.5">Central Token</th>
							<th class="px-3.5 py-2.5">Last used</th>
							<th class="px-3.5 py-2.5 text-right">Actions</th>
						</tr>
					</thead>
					<tbody class="divide-y divide-outline-gray-1">
						<tr v-for="tok in state.tokens" :key="tok.id" class="hover:bg-surface-gray-1/40">
							<td class="px-3.5 py-2.5 font-medium text-ink-gray-8">{{ tok.label }}</td>
							<td class="px-3.5 py-2.5">
								<Badge :label="tok.scope" theme="blue" />
							</td>
							<td class="px-3.5 py-2.5 font-mono text-xs text-ink-gray-7">
								{{ revealedTokens[tok.id] && createdTokens[tok.id] ? createdTokens[tok.id] : tok.token_preview }}
							</td>
							<td class="px-3.5 py-2.5 font-mono text-xs text-ink-gray-5">
								{{ tok.last_used_at || 'Never' }}
							</td>
							<td class="px-3.5 py-2.5">
								<div class="flex items-center justify-end gap-1">
									<Button
										size="sm"
										variant="ghost"
										:icon="revealedTokens[tok.id] ? 'lucide-eye-off' : 'lucide-eye'"
										v-if="createdTokens[tok.id]"
									:aria-label="revealedTokens[tok.id] ? 'Hide token' : 'Reveal token'"
										@click="revealedTokens[tok.id] = !revealedTokens[tok.id]"
									/>
									<Button
										size="sm"
										variant="ghost"
										icon="lucide-copy"
										aria-label="Copy token"
										v-if="createdTokens[tok.id]"
									@click="copyText(createdTokens[tok.id], 'Central token')"
									/>
									<Button
										size="sm"
										variant="ghost"
										theme="red"
										icon="lucide-trash-2"
										aria-label="Revoke token"
										@click="revokeToken(tok.id)"
									/>
								</div>
							</td>
						</tr>
						<tr v-if="!state.tokens.length">
							<td colspan="5" class="px-4 py-6 text-center text-p-sm text-ink-gray-5">
								No Central API tokens yet. Click "Generate Central Token" above to create one.
							</td>
						</tr>
					</tbody>
				</table>
			</div>
		</SettingsSection>

		<!-- Section 2: Vice Versa -> Link Koto Host URL + Host Token into Central -->
		<SettingsSection
			title="2. Link a Koto Host Daemon to Central (Vice Versa)"
			description="Enter your local (127.0.0.1:8080) or remote (HTTPS / WireGuard) koto daemon URL and host token so UI actions dispatch directly to Firecracker."
		>
			<template #actions>
				<Button
					variant="solid"
					icon-left="lucide-plus"
					label="Link Koto Host"
					@click="addHostOpen = true"
				/>
			</template>

			<div class="space-y-3">
				<div
					v-for="host in state.hosts"
					:key="host.id"
					class="rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-3"
				>
					<div class="flex flex-wrap items-start justify-between gap-3">
						<div class="space-y-1">
							<div class="flex flex-wrap items-center gap-2">
								<span class="text-base-semibold text-ink-gray-9">{{ host.name }}</span>
								<Badge
									:label="host.status"
									:theme="host.status === 'Connected' ? 'green' : host.status === 'Unreachable' ? 'red' : 'orange'"
								/>
								<span class="text-p-xs text-ink-gray-5">
									{{ host.mode === 'local' ? 'Local Host' : 'Remote Host' }} · {{ host.transport.toUpperCase() }}
								</span>
							</div>
							<p class="font-mono text-xs text-ink-gray-7">{{ host.url }}</p>
							<p class="text-p-xs text-ink-gray-5">
								Firecracker {{ host.firecracker_version }} · Kernel {{ host.kernel_version }} · {{ host.arch }}
								<span v-if="host.last_sync_at"> · Verified {{ host.last_sync_at }}</span>
							</p>
							<p v-if="host.last_check_error" class="text-p-xs text-ink-red-6">
								{{ host.last_check_error }}
							</p>
						</div>

						<div class="flex flex-wrap items-center gap-1.5">
							<Button
								size="sm"
								variant="outline"
								icon-left="lucide-activity"
								label="Verify"
								:loading="verifyingId === host.id"
								@click="verifyHost(host)"
							/>
							<Button
								size="sm"
								variant="ghost"
								icon-left="lucide-refresh-cw"
								label="Rotate Token"
								@click="rotateHostToken(host)"
							/>
							<Button
								size="sm"
								variant="ghost"
								theme="red"
								icon="lucide-trash-2"
								aria-label="Remove host"
								@click="deleteHost(host)"
							/>
						</div>
					</div>

					<div class="flex flex-wrap items-center justify-between gap-2 rounded-4 bg-surface-gray-1 px-3 py-2 text-xs">
						<div class="min-w-0">
							<span class="text-ink-gray-5">Host Daemon Token: </span>
							<span class="font-mono text-ink-gray-8">
								{{ revealedHostTokens[host.id] && createdHostTokens[host.id] ? createdHostTokens[host.id] : host.token_preview }}
							</span>
						</div>
						<div class="flex items-center gap-1">
							<Button
								size="sm"
								variant="ghost"
								:label="revealedHostTokens[host.id] ? 'Hide' : 'Reveal'"
								@click="revealedHostTokens[host.id] = !revealedHostTokens[host.id]"
							/>
							<Button
								size="sm"
								variant="ghost"
								icon-left="lucide-copy"
								label="Copy Host Start Env"
								@click="copyText(`KOTO_HOST_TOKEN=${createdHostTokens[host.id] || '<rotate-token-to-reveal>'} KOTO_CENTRAL_URL=${effectiveCentralUrl} koto system start`, 'Host startup command')"
							/>
						</div>
					</div>
				</div>

				<div
					v-if="!state.hosts.length"
					class="rounded-5 border border-dashed border-outline-gray-3 p-6 text-center text-p-sm text-ink-gray-5"
				>
					No Koto hosts linked yet. Add your local or remote Koto host URL and token above.
				</div>
			</div>
		</SettingsSection>
	</div>

	<!-- Generate Central Token Dialog -->
	<Dialog v-model="newTokenOpen" :options="{ title: 'Generate Central API Token', size: 'md' }">
		<template #body-content>
			<div class="space-y-4">
				<div>
					<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Token label</label>
					<TextInput v-model="newTokenLabel" placeholder="e.g. prod-kvm-mumbai" />
				</div>
				<div>
					<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Permissions scope</label>
					<Select
						v-model="newTokenScope"
						:options="[
							{ label: 'Full control (sync VMs + execute commands)', value: 'full' },
							{ label: 'Sync only (push inventory & metrics)', value: 'sync' },
							{ label: 'Read only (inspect fleet & config)', value: 'read' },
						]"
					/>
				</div>
			</div>
		</template>
		<template #actions>
			<div class="flex justify-end gap-2">
				<Button label="Cancel" @click="newTokenOpen = false" />
				<Button
					variant="solid"
					label="Generate token"
					:loading="creatingToken"
					@click="generateCentralToken"
				/>
			</div>
		</template>
	</Dialog>

	<!-- Link Koto Host Dialog -->
	<Dialog v-model="addHostOpen" :options="{ title: 'Link Koto Host Daemon', size: 'md' }">
		<template #body-content>
			<div class="space-y-4">
				<div>
					<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Host name</label>
					<TextInput v-model="hostName" placeholder="e.g. mumbai-kvm-01" />
				</div>
				<div>
					<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">Koto Host URL</label>
					<TextInput v-model="hostUrl" placeholder="http://127.0.0.1:8080 or https://koto.example.com" />
					<p class="mt-1 text-p-xs text-ink-gray-5">
						Local: http://127.0.0.1:8080 · Remote: https://host.example.com or http://[fdac:...]:8080
					</p>
				</div>
				<div>
					<label class="mb-1.5 block text-p-sm-medium text-ink-gray-7">
						Host Daemon Token (optional — leave blank to auto-generate)
					</label>
					<TextInput v-model="hostToken" placeholder="Paste existing koto_ht_... or leave blank" />
				</div>
			</div>
		</template>
		<template #actions>
			<div class="flex justify-end gap-2">
				<Button label="Cancel" @click="addHostOpen = false" />
				<Button
					variant="solid"
					label="Link Host"
					:loading="addingHost"
					@click="addHost"
				/>
			</div>
		</template>
	</Dialog>
</template>
