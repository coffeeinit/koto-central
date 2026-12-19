<script setup lang="ts">
import { Alert, Badge, Button, ScrollArea, Select, Skeleton } from 'frappe-ui'
import { computed, onMounted, ref } from 'vue'
import { kotoApi } from '@/api/kotoV1'
import SettingsSection from '@/components/common/SettingsSection.vue'
import { errorToast, successToast } from '@/lib/feedback'

interface DoctorCheck {
	id: string
	label: string
	command: string
	status: 'pass' | 'warn' | 'fail'
	detail: string
}

interface HostData {
	initialized: boolean
	daemon_status: 'Running' | 'Stopped'
	hostname: string
	arch: string
	host_kernel: string
	kvm_available: boolean
	firecracker_version: string
	firecracker_bin: string
	jailer_bin: string
	jailer_status: 'Active' | 'Idle' | 'Disabled'
	state_dir: string
	uptime_seconds: number
	cpu_cores: number
	memory_total_mib: number
	memory_used_mib: number
	disk_usage: {
		images_mib: number
		volumes_mib: number
		snapshots_mib: number
		logs_mib: number
		build_cache_mib: number
	}
	doctor_checks: DoctorCheck[]
	cpu_templates: { name: string; description: string; supported: boolean }[]
	system_logs: { ts: string; source: string; level: string; message: string }[]
	vm_count: number
	running_vm_count: number
	image_count: number
	volume_count: number
	snapshot_count: number
}

const host = ref<HostData | null>(null)
const loading = ref(true)
const error = ref('')
const busyAction = ref('')
const logFilter = ref('all')
const supervisor = ref<any>(null)
async function loadSupervisor() {
	try {
		const res = await kotoApi<any>('/host/supervisor')
		supervisor.value = res.supervisor
	} catch {
		supervisor.value = null
	}
}
async function runSupervisor(action: string) {
	busyAction.value = `/host/supervisor/${action}`
	try {
		const res = await kotoApi<any>('/host/supervisor', { method: 'POST', body: { action } })
		supervisor.value = res.supervisor
		await load()
		successToast(`Supervisor ${action} complete`)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Supervisor action failed')
	} finally {
		busyAction.value = ''
	}
}

async function load() {
	loading.value = true
	error.value = ''
	try {
		host.value = await kotoApi<HostData>('/host')
	} catch (e) {
		error.value = e instanceof Error ? e.message : 'Failed to load host telemetry'
	} finally {
		loading.value = false
	}
}

onMounted(() => { void load(); void loadSupervisor() })

async function runHostAction(path: string, successMessage: string) {
	busyAction.value = path
	try {
		await kotoApi(path, { method: 'POST' })
		await load()
		successToast(successMessage)
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Command failed')
	} finally {
		busyAction.value = ''
	}
}

function exportSystemLogs() {
	if (!host.value) return
	const lines = host.value.system_logs
		.map((l) => `${l.ts} [${l.source}] ${l.level}: ${l.message}`)
		.join('\n')
	const blob = new Blob([lines + '\n'], { type: 'text/plain;charset=utf-8' })
	const url = URL.createObjectURL(blob)
	const a = document.createElement('a')
	a.href = url
	a.download = `${host.value.hostname}-system-logs.txt`
	a.click()
	URL.revokeObjectURL(url)
	successToast('Exported system logs')
}

async function downloadDebugBundle() {
	try {
		const bundle = await kotoApi('/host/debug')
		const blob = new Blob([JSON.stringify(bundle, null, 2) + '\n'], { type: 'application/json' })
		const url = URL.createObjectURL(blob)
		const a = document.createElement('a')
		a.href = url
		a.download = `koto-debug-bundle.json`
		a.click()
		URL.revokeObjectURL(url)
		successToast('Downloaded koto debug diagnostic bundle')
	} catch (e) {
		errorToast(e instanceof Error ? e.message : 'Debug export failed')
	}
}

const filteredLogs = computed(() => {
	if (!host.value) return []
	if (logFilter.value === 'all') return host.value.system_logs
	return host.value.system_logs.filter((l) => l.source === logFilter.value)
})

const totalDiskMib = computed(() => {
	if (!host.value) return 0
	const d = host.value.disk_usage
	return d.images_mib + d.volumes_mib + d.snapshots_mib + d.logs_mib + d.build_cache_mib
})

const uptimeLabel = computed(() => {
	const s = host.value?.uptime_seconds || 0
	const hrs = Math.floor(s / 3600)
	const mins = Math.floor((s % 3600) / 60)
	return hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`
})

const diskBreakdown = computed(() => {
	if (!host.value) return []
	const d = host.value.disk_usage
	return [
		{ label: 'Persistent Volumes', mib: d.volumes_mib },
		{ label: 'OCI & Rootfs Images', mib: d.images_mib },
		{ label: 'VM Snapshots', mib: d.snapshots_mib },
		{ label: 'Build Cache', mib: d.build_cache_mib },
		{ label: 'Runtime & Serial Logs', mib: d.logs_mib },
	]
})
</script>

<template>
	<ScrollArea class="h-full">
		<div class="mx-auto w-full max-w-5xl px-3 pb-10 pt-3 md:px-4 md:pt-4 lg:pt-8">
			<Teleport defer to="#header-actions">
				<Button
					variant="outline"
					icon-left="lucide-bug"
					label="Debug Bundle"
					@click="downloadDebugBundle"
				/>
				<Button
					variant="outline"
					icon-left="lucide-stethoscope"
					label="Run Doctor"
					:loading="busyAction === '/host/doctor'"
					@click="runHostAction('/host/doctor', 'koto doctor passed all runtime checks')"
				/>
				<Button
					variant="outline"
					icon-left="lucide-rotate-cw"
					label="Restart Daemon"
					:loading="busyAction === '/host/system/restart'"
					@click="runHostAction('/host/system/restart', 'Koto daemon restarted')"
				/>
				<Button
					variant="solid"
					icon-left="lucide-trash-2"
					label="Prune Unused"
					:loading="busyAction === '/host/system/prune'"
					@click="runHostAction('/host/system/prune', 'Pruned build cache and rotated logs')"
				/>
			</Teleport>

			<div class="mb-6 flex flex-wrap items-start justify-between gap-3">
				<div class="space-y-1">
					<h1 class="text-xl-semibold text-ink-gray-9">System / About</h1>
					<p class="text-p-sm text-ink-gray-6">
						Single-host Firecracker <span class="font-mono">v1.19.0-dev</span> runtime health, Jailer isolation, disk usage, CPU templates, and system logs.
					</p>
				</div>
				<Badge
					v-if="host"
					:label="host.daemon_status === 'Running' ? `Daemon Running (${uptimeLabel})` : 'Daemon Stopped'"
					:theme="host.daemon_status === 'Running' ? 'green' : 'red'"
				/>
			</div>

			<div v-if="loading && !host" class="space-y-4">
				<Skeleton class="h-24 rounded-6" />
				<Skeleton class="h-48 rounded-6" />
			</div>

			<Alert
				v-else-if="error && !host"
				theme="red"
				title="Could not load host status"
				:description="error"
				:primary-action="{ label: 'Retry', onClick: load }"
			/>

			<div v-else-if="host" class="divide-y divide-outline-gray-1">
				<!-- Top KPI Row -->
				<div class="grid gap-3 pb-6 sm:grid-cols-2 lg:grid-cols-4">
					<div class="rounded-5 border border-outline-gray-1 bg-surface-base p-4">
						<p class="text-p-xs text-ink-gray-5">Host & Kernel</p>
						<p class="mt-1 font-mono text-base-semibold text-ink-gray-9">{{ host.hostname }}</p>
						<p class="mt-0.5 font-mono text-xs text-ink-gray-6">{{ host.host_kernel }} · {{ host.arch }}</p>
					</div>
					<div class="rounded-5 border border-outline-gray-1 bg-surface-base p-4">
						<p class="text-p-xs text-ink-gray-5">Hypervisor & Jailer</p>
						<p class="mt-1 font-mono text-base-semibold text-ink-gray-9">{{ host.firecracker_version }}</p>
						<p class="mt-0.5 text-p-xs text-ink-gray-6">
							KVM {{ host.kvm_available ? 'ready' : 'missing' }} · Jailer {{ host.jailer_status }}
						</p>
					</div>
					<div class="rounded-5 border border-outline-gray-1 bg-surface-base p-4">
						<p class="text-p-xs text-ink-gray-5">Memory & Compute</p>
						<p class="mt-1 font-mono text-base-semibold tabular-nums text-ink-gray-9">
							{{ Math.round(host.memory_used_mib / 1024) }} / {{ Math.round(host.memory_total_mib / 1024) }} GiB
						</p>
						<p class="mt-0.5 text-p-xs tabular-nums text-ink-gray-6">
							{{ host.cpu_cores }} host cores · {{ host.running_vm_count }}/{{ host.vm_count }} VMs active
						</p>
					</div>
					<div class="rounded-5 border border-outline-gray-1 bg-surface-base p-4">
						<p class="text-p-xs text-ink-gray-5">Runtime Footprints (df)</p>
						<p class="mt-1 font-mono text-base-semibold tabular-nums text-ink-gray-9">
							{{ (totalDiskMib / 1024).toFixed(1) }} GiB
						</p>
						<p class="mt-0.5 text-p-xs tabular-nums text-ink-gray-6">
							{{ host.image_count }} images · {{ host.volume_count }} volumes · {{ host.snapshot_count }} snapshots
						</p>
					</div>
				</div>

				<!-- Host Daemon & Jailer Lifecycle -->
				<SettingsSection
					title="System & Jailer Control"
					description="Initialize host runtime state, control kotod, and verify Firecracker Jailer sandboxing."
				>
					<div class="flex flex-wrap items-center justify-between gap-3 rounded-5 border border-outline-gray-1 bg-surface-gray-1/60 p-4">
						<div class="space-y-1 text-p-sm">
							<p class="font-medium text-ink-gray-8">
								State dir: <span class="font-mono text-xs">{{ host.state_dir }}</span> · Binary: <span class="font-mono text-xs">{{ host.firecracker_bin }}</span>
							</p>
							<p class="text-p-xs text-ink-gray-6">
								Jailer binary: <span class="font-mono">{{ host.jailer_bin }}</span> ({{ host.jailer_status }})
							</p>
						</div>
						<div class="flex flex-wrap items-center gap-2">
							<Button
								size="sm"
								variant="outline"
								label="koto init"
								:loading="busyAction === '/host/init'"
								@click="runHostAction('/host/init', 'Host initialized and verified')"
							/>
							<Button
								v-if="host.daemon_status !== 'Running'"
								size="sm"
								variant="solid"
								label="Start Daemon"
								:loading="busyAction === '/host/system/start'"
								@click="runHostAction('/host/system/start', 'Daemon started')"
							/>
							<Button
								v-else
								size="sm"
								variant="outline"
								label="Stop Daemon"
								:loading="busyAction === '/host/system/stop'"
								@click="runHostAction('/host/system/stop', 'Daemon stopped')"
							/>
							<Button
								size="sm"
								variant="outline"
								:label="host.jailer_status === 'Active' ? 'Verify Jailer' : 'Start Jailer'"
								:loading="busyAction === '/host/jailer/verify'"
								@click="runHostAction('/host/jailer/verify', 'Jailer cgroups v2 & seccomp verified')"
							/>
							<Button
								v-if="host.jailer_status === 'Active'"
								size="sm"
								variant="ghost"
								label="Stop Jailer"
								:loading="busyAction === '/host/jailer/stop'"
								@click="runHostAction('/host/jailer/stop', 'Jailer set to Idle')"
							/>
						</div>
					</div>
				</SettingsSection>

				<SettingsSection title="Supervisor" description="Daemon supervisor status and actions.">
					<div class="flex flex-wrap items-center justify-between gap-3 rounded-5 border border-outline-gray-1 bg-surface-gray-1/60 p-4">
						<div class="space-y-1 text-p-sm">
							<Badge :label="supervisor ? `Supervisor ${supervisor.status}` : 'Supervisor unknown'" :theme="supervisor?.status === 'Running' ? 'green' : 'gray'" />
							<p v-if="supervisor" class="text-p-xs text-ink-gray-6">
								PID {{ supervisor.pid ?? 'none' }} · restarts {{ supervisor.restarts }} · last action {{ supervisor.last_action || 'none' }} · {{ supervisor.running_vms }}/{{ supervisor.vms }} VMs running
							</p>
							<p v-else class="text-p-xs text-ink-gray-6">No supervisor data yet.</p>
						</div>
						<div class="flex flex-wrap gap-2">
							<Button size="sm" variant="outline" label="Start" :loading="busyAction === '/host/supervisor/start'" @click="runSupervisor('start')" />
							<Button size="sm" variant="outline" label="Restart" :loading="busyAction === '/host/supervisor/restart'" @click="runSupervisor('restart')" />
							<Button size="sm" variant="outline" label="Reload" :loading="busyAction === '/host/supervisor/reload'" @click="runSupervisor('reload')" />
							<Button size="sm" variant="ghost" theme="red" label="Stop" :loading="busyAction === '/host/supervisor/stop'" @click="runSupervisor('stop')" />
						</div>
					</div>
					<ul v-if="supervisor?.log?.length" class="mt-2 space-y-1 font-mono text-xs text-ink-gray-6">
						<li v-for="(entry, i) in supervisor.log.slice(0, 5)" :key="i">{{ entry.ts }} {{ entry.detail }}</li>
					</ul>
				</SettingsSection>

				<!-- koto doctor checks -->
				<SettingsSection
					title="Runtime Preflight Checks (koto doctor)"
					description="Host kernel KVM, TUN/TAP bridge, Firecracker v1.19.0-dev binary, and storage checks."
				>
					<template #actions>
						<Button
							size="sm"
							label="Re-run Doctor"
							:loading="busyAction === '/host/doctor'"
							@click="runHostAction('/host/doctor', 'Doctor check completed')"
						/>
					</template>

					<div class="overflow-hidden rounded-5 border border-outline-gray-1">
						<table class="w-full text-left text-p-sm">
							<thead class="border-b border-outline-gray-1 bg-surface-gray-1 text-p-xs-medium text-ink-gray-5">
								<tr>
									<th class="px-3.5 py-2.5">Check</th>
									<th class="px-3.5 py-2.5">CLI Equivalent</th>
									<th class="px-3.5 py-2.5">Result</th>
									<th class="px-3.5 py-2.5">Details</th>
								</tr>
							</thead>
							<tbody class="divide-y divide-outline-gray-1">
								<tr v-for="chk in host.doctor_checks" :key="chk.id">
									<td class="px-3.5 py-2.5 font-medium text-ink-gray-8">{{ chk.label }}</td>
									<td class="px-3.5 py-2.5 font-mono text-xs text-ink-gray-6">{{ chk.command }}</td>
									<td class="px-3.5 py-2.5">
										<Badge
											:label="chk.status.toUpperCase()"
											:theme="chk.status === 'pass' ? 'green' : chk.status === 'warn' ? 'orange' : 'red'"
										/>
									</td>
									<td class="px-3.5 py-2.5 text-p-xs text-ink-gray-6">{{ chk.detail }}</td>
								</tr>
							</tbody>
						</table>
					</div>
				</SettingsSection>

				<!-- koto system df & CPU templates -->
				<SettingsSection
					title="Disk Usage & CPU Templates"
					description="Host storage distribution (koto system df) and Firecracker CPU compatibility profiles (koto cpu-template list)."
				>
					<div class="grid gap-4 md:grid-cols-2">
						<div class="rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-3">
							<div class="flex items-center justify-between">
								<h3 class="text-base-semibold text-ink-gray-9">Storage Footprint (koto system df)</h3>
								<span class="font-mono text-xs tabular-nums text-ink-gray-6">{{ totalDiskMib }} MiB total</span>
							</div>
							<div class="space-y-2.5">
								<div v-for="row in diskBreakdown" :key="row.label" class="space-y-1">
									<div class="flex items-center justify-between text-p-xs">
										<span class="text-ink-gray-7">{{ row.label }}</span>
										<span class="font-mono tabular-nums text-ink-gray-8">{{ row.mib }} MiB</span>
									</div>
									<div class="h-1.5 overflow-hidden rounded-full bg-surface-gray-2">
										<div
											class="h-full rounded-full bg-ink-gray-8"
											:style="{ width: `${totalDiskMib ? Math.max(2, Math.round((row.mib / totalDiskMib) * 100)) : 0}%` }"
										/>
									</div>
								</div>
							</div>
						</div>

						<div class="rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-3">
							<h3 class="text-base-semibold text-ink-gray-9">CPU Templates (koto cpu-template list)</h3>
							<ul class="divide-y divide-outline-gray-1">
								<li
									v-for="tpl in host.cpu_templates"
									:key="tpl.name"
									class="flex items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
								>
									<div class="min-w-0">
										<p class="font-mono text-xs font-semibold text-ink-gray-9">{{ tpl.name }}</p>
										<p class="truncate text-p-xs text-ink-gray-6">{{ tpl.description }}</p>
									</div>
									<Badge
										:label="tpl.supported ? 'Supported' : 'Arch N/A'"
										:theme="tpl.supported ? 'green' : 'gray'"
									/>
								</li>
							</ul>
						</div>
					</div>
				</SettingsSection>

				<!-- System Logs -->
				<SettingsSection
					title="System Daemon Logs"
					description="Recent logs from kotod, recovery, network manager, doctor, and jailer."
				>
					<template #actions>
						<div class="flex items-center gap-2">
							<Select
								v-model="logFilter"
								class="w-36"
								:options="[
									{ label: 'All sources', value: 'all' },
									{ label: 'kotod', value: 'kotod' },
									{ label: 'recovery', value: 'recovery' },
									{ label: 'network', value: 'network' },
									{ label: 'doctor', value: 'doctor' },
									{ label: 'jailer', value: 'jailer' },
									{ label: 'system', value: 'system' },
								]"
							/>
							<Button
								size="sm"
								variant="outline"
								icon-left="lucide-download"
								label="Export"
								@click="exportSystemLogs"
							/>
						</div>
					</template>

					<div class="max-h-72 overflow-y-auto rounded-5 border border-outline-gray-1 bg-surface-gray-1/60 p-3 font-mono text-xs">
						<div
							v-for="(entry, idx) in filteredLogs"
							:key="idx"
							class="flex gap-3 border-b border-outline-gray-1/70 py-1.5 last:border-0"
						>
							<span class="shrink-0 text-ink-gray-5">{{ entry.ts }}</span>
							<span class="w-20 shrink-0 font-semibold text-ink-gray-7">[{{ entry.source }}]</span>
							<span class="min-w-0 flex-1 text-ink-gray-9">{{ entry.message }}</span>
						</div>
						<p v-if="!filteredLogs.length" class="py-4 text-center text-ink-gray-5">
							No logs match the selected source.
						</p>
					</div>
				</SettingsSection>
			</div>
		</div>
	</ScrollArea>
</template>
