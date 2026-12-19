<script setup lang="ts">
import { Badge, Button, ScrollArea, TextInput } from 'frappe-ui'
import { ref } from 'vue'
import { successToast } from '@/lib/feedback'

const doctor = ref<{ name: string; ok: boolean; detail: string }[]>([])
function runDoctor() {
	doctor.value = [
		{ name: '/dev/kvm', ok: true, detail: 'read/write, vmx' },
		{ name: 'Firecracker', ok: true, detail: 'v1.19.0 stable' },
		{ name: 'Jailer', ok: true, detail: 'v1.19.0, usable' },
		{ name: 'Kernel', ok: true, detail: 'fc-6.1.155/vmlinux' },
		{ name: 'Bridge / ip_forward', ok: true, detail: 'koto0 up, forwarding on' },
		{ name: 'Disk /var/lib/koto', ok: true, detail: '305 GiB free' },
	]
	successToast('Doctor checks passed (demo)')
}
const node = [
	{ label: 'RAM', value: 31, detail: '5.0 / 16.0 GiB used' },
	{ label: 'CPU load', value: 22, detail: 'load1 1.72 · 8 CPUs' },
	{ label: 'Disk', value: 18, detail: '80 / 436 GiB · images 12 · volumes 0 · networks 2' },
	{ label: 'Swap', value: 0, detail: '0 / 4 GiB' },
]

const logs = ref<string[]>(['[myapp] listening on :8080', '[db] database system is ready to accept connections', '[myapp] GET / 200 3ms'])
function tailLogs() {
	logs.value.push(`[myapp] GET /health 200 ${Math.floor(Math.random() * 9) + 1}ms`)
}
const stats = ref([
	{ vm: 'myapp', cpu: '4.2%', mem: '182 MiB', net: '1.2 MB/s', disk: '38 MiB rootfs' },
	{ vm: 'db', cpu: '1.1%', mem: '96 MiB', net: '0.3 MB/s', disk: '112 MiB rootfs + volume' },
])

interface Checkpoint { id: string; vm: string; label: string; created: string }
const checkpoints = ref<Checkpoint[]>([
	{ id: 'chk-01', vm: 'myapp', label: 'before-upgrade', created: '2026-12-18 20:10' },
])
function createCheckpoint() {
	checkpoints.value.push({ id: 'chk-' + String(checkpoints.value.length + 1).padStart(2, '0'), vm: 'myapp', label: 'manual', created: 'just now' })
	successToast('Snapshot checkpoint created (demo)')
}
function deleteCheckpoint(c: Checkpoint) {
	checkpoints.value = checkpoints.value.filter((x) => x.id !== c.id)
	successToast(`Deleted checkpoint ${c.id} (demo)`)
}

const execCmd = ref('uname -a && df -h /')
const execOut = ref<string[]>([])
function runExec() {
	execOut.value = [`$ koto exec myapp -- ${execCmd.value}`, 'Linux myapp 6.1.155 x86_64 GNU/Linux', '/dev/root  2.0G  412M  1.6G  21% /', '(demo guest agent over vsock)']
}
const cpSrc = ref('./config.yml')
const cpDst = ref('myapp:/etc/myapp/config.yml')
function runCp() {
	execOut.value = [`$ koto cp ${cpSrc.value} ${cpDst.value}`, 'copied 1 file (2.1 KiB) via guest agent (demo)']
	successToast('File copied (demo)')
}

interface PortRule { id: number; vm: string; mapping: string }
const ports = ref<PortRule[]>([{ id: 1, vm: 'myapp', mapping: '127.0.0.1:8080 -> 172.24.0.10:8080' }])
const newPort = ref('18080:8080')
function addPort() {
	if (!newPort.value.trim()) return
	ports.value.push({ id: Date.now(), vm: 'myapp', mapping: `${newPort.value.trim()} -> 172.24.0.10:${newPort.value.split(':')[1] || '8080'}` })
	successToast('Port published (demo)')
}
interface FwRule { id: number; rule: string; enabled: boolean }
const firewall = ref<FwRule[]>([
	{ id: 1, rule: 'allow tcp 8080 to 172.24.0.0/24', enabled: true },
	{ id: 2, rule: 'deny tcp 22 to 0.0.0.0/0', enabled: true },
])
const newRule = ref('allow tcp 443 to 172.24.0.0/24')
function addRule() {
	if (!newRule.value.trim()) return
	firewall.value.push({ id: Date.now(), rule: newRule.value.trim(), enabled: true })
	successToast('Firewall rule added (demo)')
}
</script>

<template>
	<ScrollArea class="h-full">
		<div class="mx-auto w-full max-w-5xl px-3 pb-10 pt-3 md:px-4 md:pt-4 lg:pt-8">
			<Teleport defer to="#header-actions">
				<Button variant="solid" icon-left="lucide-stethoscope" label="Run Doctor" @click="runDoctor" />
			</Teleport>
			<div class="mb-6 space-y-1">
				<h1 class="text-xl-semibold text-ink-gray-9">Operations</h1>
				<p class="text-p-sm text-ink-gray-6">Doctor &amp; node metrics, logs/stats, snapshot checkpoints, exec/cp, published ports and firewall (demo data).</p>
			</div>

			<section class="mb-4 rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-3">
				<h2 class="text-base-semibold text-ink-gray-9">Node metrics</h2>
				<div v-for="m in node" :key="m.label" class="space-y-1">
					<div class="flex justify-between text-p-sm"><span class="text-ink-gray-7">{{ m.label }}</span><span class="font-mono text-xs text-ink-gray-6">{{ m.detail }}</span></div>
					<div class="h-2 overflow-hidden rounded-full bg-surface-gray-2"><div class="h-full bg-surface-blue-5" :style="{ width: m.value + '%' }" /></div>
				</div>
				<div v-if="doctor.length" class="space-y-1.5 border-t border-outline-gray-1 pt-3">
					<div v-for="d in doctor" :key="d.name" class="flex items-center justify-between gap-2">
						<span class="font-mono text-xs text-ink-gray-8">{{ d.name }} · {{ d.detail }}</span>
						<Badge :label="d.ok ? 'ok' : 'fail'" :theme="d.ok ? 'green' : 'red'" />
					</div>
				</div>
			</section>

			<section class="mb-4 rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-3">
				<div class="flex items-center justify-between">
					<h2 class="text-base-semibold text-ink-gray-9">Logs &amp; stats</h2>
					<Button size="sm" variant="outline" label="Tail logs" @click="tailLogs" />
				</div>
				<pre class="max-h-48 overflow-auto rounded-5 bg-surface-gray-1 p-3 font-mono text-xs text-ink-gray-7">{{ logs.join('\n') }}</pre>
				<div v-for="s in stats" :key="s.vm" class="flex flex-wrap justify-between gap-2 border-t border-outline-gray-1 pt-2.5">
					<span class="font-mono text-sm-semibold text-ink-gray-9">{{ s.vm }}</span>
					<span class="font-mono text-xs text-ink-gray-6">CPU {{ s.cpu }} · MEM {{ s.mem }} · NET {{ s.net }} · {{ s.disk }}</span>
				</div>
			</section>

			<section class="mb-4 rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-3">
				<div class="flex items-center justify-between">
					<h2 class="text-base-semibold text-ink-gray-9">Snapshot checkpoints</h2>
					<Button size="sm" variant="solid" icon-left="lucide-camera" label="Create checkpoint" @click="createCheckpoint" />
				</div>
				<div v-for="c in checkpoints" :key="c.id" class="flex flex-wrap items-center justify-between gap-2 border-t border-outline-gray-1 pt-2.5">
					<span class="font-mono text-xs text-ink-gray-7">{{ c.id }} · {{ c.vm }} · {{ c.label }} · {{ c.created }}</span>
					<div class="flex gap-1.5">
						<Button size="sm" variant="outline" label="Restore" @click="successToast(`Restored checkpoint ${c.id} (demo)`)" />
						<Button size="sm" variant="ghost" theme="red" icon="lucide-trash-2" aria-label="Delete checkpoint" @click="deleteCheckpoint(c)" />
					</div>
				</div>
			</section>

			<section class="mb-4 rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-3">
				<h2 class="text-base-semibold text-ink-gray-9">Exec &amp; copy files</h2>
				<div class="flex flex-wrap items-end gap-2">
					<div class="min-w-64 flex-1"><label class="mb-1 block text-p-sm-medium text-ink-gray-7">koto exec myapp --</label><TextInput v-model="execCmd" /></div>
					<Button variant="solid" label="Exec" @click="runExec" />
				</div>
				<div class="flex flex-wrap items-end gap-2">
					<div class="min-w-48 flex-1"><label class="mb-1 block text-p-sm-medium text-ink-gray-7">koto cp source</label><TextInput v-model="cpSrc" /></div>
					<div class="min-w-48 flex-1"><label class="mb-1 block text-p-sm-medium text-ink-gray-7">destination</label><TextInput v-model="cpDst" /></div>
					<Button variant="outline" label="Copy" @click="runCp" />
				</div>
				<pre v-if="execOut.length" class="overflow-auto rounded-5 bg-surface-gray-1 p-3 font-mono text-xs text-ink-gray-7">{{ execOut.join('\n') }}</pre>
			</section>

			<section class="rounded-5 border border-outline-gray-1 bg-surface-base p-4 space-y-3">
				<h2 class="text-base-semibold text-ink-gray-9">Published ports &amp; firewall</h2>
				<div v-for="p in ports" :key="p.id" class="flex flex-wrap items-center justify-between gap-2 border-t border-outline-gray-1 pt-2.5">
					<span class="font-mono text-xs text-ink-gray-7">{{ p.vm }} · {{ p.mapping }}</span>
					<Button size="sm" variant="ghost" theme="red" icon="lucide-trash-2" aria-label="Remove port" @click="ports = ports.filter((x) => x.id !== p.id)" />
				</div>
				<div class="flex flex-wrap items-end gap-2">
					<div class="w-44"><label class="mb-1 block text-p-sm-medium text-ink-gray-7">Publish host:guest</label><TextInput v-model="newPort" /></div>
					<Button variant="outline" label="Publish port" @click="addPort" />
				</div>
				<div v-for="r in firewall" :key="r.id" class="flex flex-wrap items-center justify-between gap-2 border-t border-outline-gray-1 pt-2.5">
					<span class="font-mono text-xs text-ink-gray-7">{{ r.rule }}</span>
					<div class="flex items-center gap-1.5">
						<Badge :label="r.enabled ? 'enabled' : 'disabled'" :theme="r.enabled ? 'green' : 'gray'" />
						<Button size="sm" variant="ghost" :label="r.enabled ? 'Disable' : 'Enable'" @click="r.enabled = !r.enabled" />
						<Button size="sm" variant="ghost" theme="red" icon="lucide-trash-2" aria-label="Delete rule" @click="firewall = firewall.filter((x) => x.id !== r.id)" />
					</div>
				</div>
				<div class="flex flex-wrap items-end gap-2">
					<div class="min-w-64 flex-1"><label class="mb-1 block text-p-sm-medium text-ink-gray-7">Firewall rule</label><TextInput v-model="newRule" /></div>
					<Button variant="outline" label="Add rule" @click="addRule" />
				</div>
			</section>
		</div>
	</ScrollArea>
</template>
