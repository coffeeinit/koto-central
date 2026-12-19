<script setup lang="ts">
import {
	Alert,
	Badge,
	Button,
	TextInput,
} from 'frappe-ui'
import { onMounted, ref, watch } from 'vue'
import { kotoApi } from '@/api/kotoV1'
import SettingsSection from '@/components/common/SettingsSection.vue'
import AccessTab from '@/components/servers/detail/AccessTab.vue'
import { errorToast, successToast } from '@/lib/feedback'
import type { ServerOverview } from '@/types/servers'

interface AgentData {
	agent: {
		installed: boolean
		connected: boolean
		version: string
		vsock_port: number
		uptime_seconds: number
	}
	jailer: {
		enabled: boolean
		uid: number
		gid: number
		chroot_base: string
		netns: string
		seccomp_level: string
		cgroups: string[]
	}
	env_vars: Record<string, string>
	labels: Record<string, string>
	annotations: Record<string, string>
}

interface ProcessRow {
	pid: number
	user: string
	cpu: string
	mem: string
	command: string
}

interface Props {
	overview: ServerOverview
	canManageKeys: boolean
	canManageNetwork: boolean
	isAccessLocked?: boolean
}

const props = defineProps<Props>()
const emit = defineEmits<{ changed: []; upgrade: [] }>()

const details = ref<AgentData | null>(null)
const agentError = ref('')

// Guest Exec / Cp / Top
const execCmd = ref('uname -a')
const execOutput = ref('')
const execError = ref('')
const execBusy = ref(false)

const cpDirection = ref<'upload' | 'download'>('upload')
const cpPath = ref('/etc/app/app.env')
const cpContent = ref('')
const cpResult = ref('')
const sessions = ref<any[]>([])
const agentState = ref<any>(null)
const attachResult = ref('')

const processes = ref<ProcessRow[]>([])

// Env & Metadata
const envKey = ref('')
const envVal = ref('')
const labelKey = ref('')
const labelVal = ref('')

async function load() {
	try {
		const id = encodeURIComponent(props.overview.server.resource_id)
		const res = await kotoApi<{ config: AgentData }>(`/vms/${id}/details`)
		details.value = res.config
		agentState.value = await kotoApi(`/vms/${id}/agent`).catch(() => null)
		const list = await kotoApi<{ sessions: any[] }>(`/vms/${id}/attach`).catch(() => ({ sessions: [] }))
		sessions.value = list.sessions
		agentError.value = ''
	} catch (e) {
		agentError.value = e instanceof Error ? e.message : 'Could not load agent info'
	}
}

onMounted(load)
watch(() => props.overview.server.resource_id, load)

async function agentControl(action: 'install' | 'restart' | 'toggle-disconnect', msg: string) {
	try {
		await kotoApi(`/vms/${encodeURIComponent(props.overview.server.resource_id)}/agent`, {
			method: 'POST',
			body: { action },
		})
		await load()
		execError.value = ''
		successToast(msg)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Agent command failed')
	}
}

async function runExec() {
	execBusy.value = true
	execError.value = ''
	execOutput.value = ''
	try {
		const res = await kotoApi<{ stdout: string; exit_code: number }>(
			`/vms/${encodeURIComponent(props.overview.server.resource_id)}/agent`,
			{ method: 'POST', body: { action: 'exec', command: execCmd.value.trim() } },
		)
		execOutput.value = res.stdout
	} catch (e) {
		execError.value = e instanceof Error ? e.message : 'Exec failed'
	} finally {
		execBusy.value = false
	}
}

async function runCp() {
	execError.value = ''
	cpResult.value = ''
	try {
		const body: Record<string, unknown> = { direction: cpDirection.value, path: cpPath.value.trim() }
		if (cpDirection.value === 'upload') body.content = cpContent.value
		const res = await kotoApi<any>(
			`/vms/${encodeURIComponent(props.overview.server.resource_id)}/cp`,
			{ method: 'POST', body },
		)
		cpResult.value =
			cpDirection.value === 'download' && res.content_base64
				? atob(res.content_base64)
				: `${res.direction} ${res.path}: ${res.size_bytes} bytes (${res.command?.status || 'done'})`
		successToast('File copy complete')
	} catch (e) {
		execError.value = e instanceof Error ? e.message : 'File copy failed'
	}
}
async function runAttach(kind: 'attach' | 'debug') {
	execError.value = ''
	try {
		const res = await kotoApi<any>(
			`/vms/${encodeURIComponent(props.overview.server.resource_id)}/${kind}`,
			{ method: 'POST', body: {} },
		)
		attachResult.value = `${kind} session ${res.session_id}${res.console_url ? ' · ' + res.console_url : ''}`
		await load()
		successToast(`${kind} session open`)
	} catch (e) {
		execError.value = e instanceof Error ? e.message : `${kind} failed`
	}
}
async function closeSession(sessionId: string) {
	try {
		await kotoApi(
			`/vms/${encodeURIComponent(props.overview.server.resource_id)}/attach/${encodeURIComponent(sessionId)}/close`,
			{ method: 'POST', body: {} },
		)
		await load()
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Close failed')
	}
}

async function runTop() {
	execError.value = ''
	try {
		const res = await kotoApi<{ processes: ProcessRow[] }>(
			`/vms/${encodeURIComponent(props.overview.server.resource_id)}/top`,
			{ method: 'POST', body: {} },
		)
		processes.value = res.processes
	} catch (e) {
		execError.value = e instanceof Error ? e.message : 'Could not fetch guest processes'
	}
}

async function saveEnvAndLabels(nextEnv: Record<string, string>, nextLabels: Record<string, string>, msg: string) {
	try {
		await kotoApi(`/vms/${encodeURIComponent(props.overview.server.resource_id)}/firecracker`, {
			method: 'PUT',
			body: { env_vars: nextEnv, labels: nextLabels },
		})
		await load()
		successToast(msg)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Update failed')
	}
}

function addEnv() {
	if (!details.value || !envKey.value.trim()) return
	const next = { ...details.value.env_vars, [envKey.value.trim()]: envVal.value }
	envKey.value = ''
	envVal.value = ''
	saveEnvAndLabels(next, details.value.labels, 'Environment variable updated')
}

function removeEnv(key: string) {
	if (!details.value) return
	const next = { ...details.value.env_vars }
	delete next[key]
	saveEnvAndLabels(next, details.value.labels, `Removed ${key}`)
}

function addLabel() {
	if (!details.value || !labelKey.value.trim()) return
	const next = { ...details.value.labels, [labelKey.value.trim()]: labelVal.value }
	labelKey.value = ''
	labelVal.value = ''
	saveEnvAndLabels(details.value.env_vars, next, 'Label updated')
}
</script>

<template>
	<div class="divide-y divide-outline-gray-1">
		<!-- Guest Agent Control & Vsock Console -->
		<SettingsSection
			v-if="details"
			title="Koto Guest Agent (Vsock Exec, Cp & Top)"
			description="Execute commands, inspect processes, and copy files over vsock via koto-init. Returns an explicit error when the guest agent is disconnected."
		>
			<div class="space-y-4 rounded-5 border border-outline-gray-1 bg-surface-base p-4">
				<div class="flex flex-wrap items-center justify-between gap-3">
					<div class="flex flex-wrap items-center gap-2 text-p-sm">
						<Badge
							:label="details.agent.connected ? 'Agent Connected' : 'Agent Disconnected'"
							:theme="details.agent.connected ? 'green' : 'red'"
						/>
						<span class="font-mono text-xs text-ink-gray-6">
							{{ details.agent.version }} · vsock:{{ details.agent.vsock_port }}
						</span>
					</div>
					<div class="flex flex-wrap items-center gap-2">
						<Button size="sm" variant="outline" label="Install Agent" @click="agentControl('install', 'koto-init guest agent installed')" />
						<Button size="sm" variant="outline" label="Restart Agent" @click="agentControl('restart', 'Guest agent restarted')" />
						<Button
							size="sm"
							variant="ghost"
							:label="details.agent.connected ? 'Simulate Disconnect' : 'Reconnect Agent'"
							@click="agentControl('toggle-disconnect', 'Updated agent connection state')"
						/>
					</div>
				</div>

				<Alert v-if="execError" theme="red" title="Guest Agent Unavailable" :description="execError" />

				<!-- koto vm exec -->
				<div class="space-y-2">
					<label class="block text-p-xs-medium text-ink-gray-7">Execute command (koto vm exec)</label>
					<div class="flex gap-2">
						<TextInput v-model="execCmd" class="flex-1 font-mono text-xs" placeholder="uname -a" @keydown.enter="runExec" />
						<Button size="sm" variant="solid" label="Run Exec" :loading="execBusy" @click="runExec" />
						<Button size="sm" variant="outline" label="Process Top" @click="runTop" />
					</div>
					<pre
						v-if="execOutput"
						class="overflow-x-auto rounded-4 border border-outline-gray-1 bg-surface-gray-1 p-3 font-mono text-xs text-ink-gray-9"
					>{{ execOutput }}</pre>
				</div>

				<!-- koto vm top -->
				<div v-if="processes.length" class="overflow-x-auto rounded-4 border border-outline-gray-1">
					<table class="w-full text-left font-mono text-xs">
						<thead class="border-b border-outline-gray-1 bg-surface-gray-1 text-ink-gray-5">
							<tr>
								<th class="px-3 py-1.5">PID</th>
								<th class="px-3 py-1.5">USER</th>
								<th class="px-3 py-1.5">CPU</th>
								<th class="px-3 py-1.5">MEM</th>
								<th class="px-3 py-1.5">COMMAND</th>
							</tr>
						</thead>
						<tbody class="divide-y divide-outline-gray-1">
							<tr v-for="p in processes" :key="p.pid">
								<td class="px-3 py-1.5">{{ p.pid }}</td>
								<td class="px-3 py-1.5">{{ p.user }}</td>
								<td class="px-3 py-1.5">{{ p.cpu }}</td>
								<td class="px-3 py-1.5">{{ p.mem }}</td>
								<td class="px-3 py-1.5">{{ p.command }}</td>
							</tr>
						</tbody>
					</table>
				</div>

				<!-- attach / debug sessions -->
				<div class="space-y-2 border-t border-outline-gray-1 pt-3">
					<label class="block text-p-xs-medium text-ink-gray-7">Console attach and debug shell</label>
					<div class="flex flex-wrap gap-2">
						<Button size="sm" variant="outline" label="Attach" @click="runAttach('attach')" />
						<Button size="sm" variant="outline" label="Debug Shell" @click="runAttach('debug')" />
						<span v-if="agentState" class="text-p-xs text-ink-gray-6">
							Agent {{ agentState.agent?.connected ? 'connected' : 'disconnected' }} · {{ agentState.sessions }} open sessions
						</span>
					</div>
					<p v-if="attachResult" class="font-mono text-xs text-ink-green-6">{{ attachResult }}</p>
					<ul v-if="sessions.length" class="space-y-1 font-mono text-xs text-ink-gray-7">
						<li v-for="s in sessions.slice(0, 8)" :key="s.id" class="flex flex-wrap items-center gap-2">
							<span>{{ s.kind }} {{ s.id }} · {{ s.status }}</span>
							<a v-if="s.console_url" :href="s.console_url" target="_blank" rel="noreferrer" class="text-ink-blue-6">console</a>
							<Button v-if="s.status === 'open'" size="sm" variant="ghost" label="Close" @click="closeSession(s.id)" />
						</li>
					</ul>
					<p v-else class="text-p-xs text-ink-gray-5">No console sessions yet.</p>
				</div>

				<!-- koto vm cp -->
				<div class="space-y-2 border-t border-outline-gray-1 pt-3">
					<label class="block text-p-xs-medium text-ink-gray-7">Copy files (koto cp, 1 MiB cap)</label>
					<div class="flex flex-wrap gap-2">
						<Button size="sm" :variant="cpDirection === 'upload' ? 'solid' : 'outline'" label="Upload" @click="cpDirection = 'upload'" />
						<Button size="sm" :variant="cpDirection === 'download' ? 'solid' : 'outline'" label="Download" @click="cpDirection = 'download'" />
						<TextInput v-model="cpPath" class="min-w-48 flex-1 font-mono text-xs" placeholder="/etc/app/local.conf" />
						<Button size="sm" variant="outline" label="Copy File" @click="runCp" />
					</div>
					<TextInput v-if="cpDirection === 'upload'" v-model="cpContent" class="font-mono text-xs" placeholder="File content to upload" />
					<pre v-if="cpResult" class="overflow-x-auto rounded-4 bg-surface-gray-1 p-2 font-mono text-xs text-ink-gray-9">{{ cpResult }}</pre>
				</div>
			</div>
		</SettingsSection>

		<!-- Jailer & Env/Labels -->
		<SettingsSection
			v-if="details"
			title="Jailer Sandbox, Environment & Labels"
			description="Per-VM Jailer chroot/seccomp boundaries and runtime environment variables (koto vm env / label)."
		>
			<div class="grid gap-4 md:grid-cols-2">
				<div class="rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-2 text-p-xs">
					<div class="flex items-center justify-between">
						<span class="text-base-semibold text-ink-gray-9">Jailer Isolation</span>
						<Badge :label="details.jailer.enabled ? 'Enabled' : 'Disabled'" :theme="details.jailer.enabled ? 'green' : 'gray'" />
					</div>
					<p class="font-mono text-ink-gray-7">uid={{ details.jailer.uid }} gid={{ details.jailer.gid }} · seccomp={{ details.jailer.seccomp_level }}</p>
					<p class="font-mono text-ink-gray-6">chroot: {{ details.jailer.chroot_base }}</p>
					<p class="font-mono text-ink-gray-6">netns: {{ details.jailer.netns }}</p>
					<p class="font-mono text-ink-gray-5">cgroups: {{ details.jailer.cgroups.join(', ') }}</p>
				</div>

				<div class="rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-3">
					<p class="text-base-semibold text-ink-gray-9">Environment & Labels</p>
					<div class="flex flex-wrap gap-1.5">
						<span
							v-for="(val, key) in details.env_vars"
							:key="key"
							class="inline-flex items-center gap-1 rounded-4 border border-outline-gray-2 bg-surface-gray-1 px-2 py-0.5 font-mono text-xs"
						>
							{{ key }}={{ val }}
							<button type="button" class="text-ink-red-6" @click="removeEnv(String(key))">×</button>
						</span>
					</div>
					<div class="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
						<TextInput v-model="envKey" placeholder="ENV_KEY" />
						<TextInput v-model="envVal" placeholder="value" />
						<Button size="sm" label="Set Env" @click="addEnv" />
					</div>
					<div class="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
						<TextInput v-model="labelKey" placeholder="label key" />
						<TextInput v-model="labelVal" placeholder="value" />
						<Button size="sm" label="Set Label" @click="addLabel" />
					</div>
				</div>
			</div>
		</SettingsSection>

		<!-- Inherited SSH Keys, SSH Command & WireGuard VPN Access -->
		<AccessTab
			:overview="overview"
			:can-manage-keys="canManageKeys"
			:can-manage-network="canManageNetwork"
			:is-access-locked="isAccessLocked"
			@changed="emit('changed')"
			@upgrade="emit('upgrade')"
		/>
	</div>
</template>
