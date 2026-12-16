<script setup lang="ts">
import { ArrowLeft, CheckCircle2, CircleStop, LoaderCircle, Play, RefreshCw, Trash2, Pause, Copy, RotateCcw, Upload, Download, Terminal, Settings2, Camera } from 'lucide-vue-next'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import type { RunnerVM } from '~/composables/useRunner'
import { formatBytes } from '~/composables/useRunner'

const route = useRoute()
const router = useRouter()
const { images, refreshAll, request } = useRunner()
const vm = ref<RunnerVM | null>(null)
const consoleText = ref('')
const firecrackerLog = ref('')
const runtimeStats = ref<Record<string, unknown> | null>(null)
const loading = ref(true)
const busy = ref(false)
const error = ref('')
const notice = ref('')
const view = ref<'overview' | 'terminal' | 'console' | 'files' | 'snapshots' | 'network' | 'memory' | 'metadata' | 'logs' | 'settings'>('overview')
const hostPort = ref(8081)
const guestPort = ref(80)
const proto = ref<'tcp' | 'udp'>('tcp')
const command = ref('uname -a')
const workdir = ref('/')
const terminalOutput = ref('')
const terminalBusy = ref(false)
const filePath = ref('/')
const uploadFile = ref<File | null>(null)
const snapshotName = ref('')
const machine = ref<Record<string, unknown> | null>(null)
const cpuEdit = ref(1)
const memoryEdit = ref(256)
let timer: ReturnType<typeof setInterval> | undefined
const image = computed(() => images.value.find(item => item.name === vm.value?.image))
const forwards = computed(() => vm.value?.forwards || [])
const machineText = computed(() => machine.value ? JSON.stringify(machine.value, null, 2) : 'No live Firecracker machine config is available. The VM may be stopped, restarting, or its Firecracker API socket may be unavailable.')

function publishedUrl(port: number, protocol: string) {
  if (!import.meta.client || protocol !== 'tcp') return ''
  return `${window.location.protocol}//${window.location.hostname}:${port}/`
}

async function loadVM() {
  try {
    vm.value = await request<RunnerVM>(`/api/vms/${encodeURIComponent(String(route.params.id))}`)
    cpuEdit.value = vm.value.vcpu || 1
    memoryEdit.value = vm.value.mem_mb || 256
    // Console output remains useful after Firecracker exits, particularly
    // when diagnosing guest boot failures and restart loops.
    const id = encodeURIComponent(vm.value.id)
    const [consoleResult, logResult, stats, machineResult] = await Promise.all([
      request<{ console: string }>(`/api/vms/${id}/console`).catch(() => ({ console: '' })),
      request<{ log: string }>(`/api/vms/${id}/firecracker-log`).catch(() => ({ log: '' })),
      request<Record<string, unknown>>(`/api/vms/${id}/stats`).catch(() => null),
      request<Record<string, unknown>>(`/api/vms/${id}/machine`).catch(() => null),
    ])
    consoleText.value = consoleResult.console || ''
    firecrackerLog.value = logResult.log || ''
    runtimeStats.value = stats
    machine.value = machineResult
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Unable to load VM details.'
  } finally {
    loading.value = false
  }
}

async function operate(action: 'start' | 'stop' | 'restart' | 'kill' | 'pause' | 'resume') {
  if (!vm.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    vm.value = await request<RunnerVM>(`/api/vms/${encodeURIComponent(vm.value.id)}/${action}`, { method: 'POST', body: '{}' })
    notice.value = ({ start: 'VM started.', stop: 'VM stopped.', restart: 'VM restarted.', kill: 'VM force-stopped.', pause: 'VM paused.', resume: 'VM resumed.' })[action]
    await Promise.all([refreshAll(), loadVM()])
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : `Could not ${action} VM.`
  } finally {
    busy.value = false
  }
}

async function cloneVM() {
  if (!vm.value) return
  busy.value = true
  try {
    const clone = await request<RunnerVM>(`/api/vms/${encodeURIComponent(vm.value.id)}/clone`, { method: 'POST', body: JSON.stringify({}) })
    await refreshAll()
    await router.push(`/vms/${encodeURIComponent(clone.id)}`)
  } catch (cause) { error.value = cause instanceof Error ? cause.message : 'Could not clone VM.' }
  finally { busy.value = false }
}

async function runCommand() {
  if (!vm.value || !command.value.trim()) return
  terminalBusy.value = true
  error.value = ''
  try {
    const result = await request<unknown>(`/api/vms/${encodeURIComponent(vm.value.id)}/exec`, {
      method: 'POST', body: JSON.stringify({ cmd: command.value, workdir: workdir.value || '/', timeout: 120 }),
    })
    terminalOutput.value = `${terminalOutput.value}${terminalOutput.value ? '\n' : ''}$ ${command.value}\n${typeof result === 'string' ? result : JSON.stringify(result, null, 2)}`
  } catch (cause) { error.value = cause instanceof Error ? cause.message : 'Guest command failed. The guest agent may not be installed.' }
  finally { terminalBusy.value = false }
}

async function downloadFile() {
  if (!vm.value) return
  try {
    const response = await fetch(`/api/vms/${encodeURIComponent(vm.value.id)}/files?path=${encodeURIComponent(filePath.value)}`, { credentials: 'same-origin', cache: 'no-store' })
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || `Download failed (${response.status})`)
    const blob = await response.blob()
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = filePath.value.split('/').pop() || 'guest-file'
    link.click()
    URL.revokeObjectURL(link.href)
  } catch (cause) { error.value = cause instanceof Error ? cause.message : 'Could not download guest file.' }
}

async function sendFile() {
  if (!vm.value || !uploadFile.value) return
  const form = new FormData()
  form.set('path', filePath.value)
  form.set('file', uploadFile.value)
  try {
    await request(`/api/vms/${encodeURIComponent(vm.value.id)}/files`, { method: 'POST', body: form })
    notice.value = `Uploaded ${uploadFile.value.name} to ${filePath.value}.`
  } catch (cause) { error.value = cause instanceof Error ? cause.message : 'Could not upload guest file.' }
}

async function createSnapshot() {
  if (!vm.value) return
  try {
    await request(`/api/vms/${encodeURIComponent(vm.value.id)}/snapshots`, { method: 'POST', body: JSON.stringify({ name: snapshotName.value.trim() }) })
    snapshotName.value = ''
    notice.value = 'Snapshot request completed.'
    await loadVM()
  } catch (cause) { error.value = cause instanceof Error ? cause.message : 'Could not create snapshot.' }
}

async function deleteSnapshot(id: string) {
  if (!vm.value || !window.confirm('Delete this snapshot and its saved VM state?')) return
  try {
    await request(`/api/vms/${encodeURIComponent(vm.value.id)}/snapshots/${encodeURIComponent(id)}`, { method: 'DELETE' })
    await loadVM()
  } catch (cause) { error.value = cause instanceof Error ? cause.message : 'Could not delete snapshot.' }
}

async function restoreSnapshot(id: string) {
  if (!vm.value || !window.confirm('Restore this snapshot? It replaces the current VM state and resumes the VM.')) return
  try {
    vm.value = await request<RunnerVM>(`/api/vms/${encodeURIComponent(vm.value.id)}/snapshots/${encodeURIComponent(id)}/restore`, { method: 'POST', body: '{}' })
    notice.value = 'Snapshot restore completed.'
    await loadVM()
  } catch (cause) { error.value = cause instanceof Error ? cause.message : 'Could not restore snapshot.' }
}

async function saveMemory() {
  if (!vm.value) return
  try {
    vm.value = await request<RunnerVM>(`/api/vms/${encodeURIComponent(vm.value.id)}/live`, {
      method: 'POST', body: JSON.stringify({ vcpu: Number(cpuEdit.value), mem_mb: Number(memoryEdit.value) }),
    })
    notice.value = 'VM configuration saved. Restart the VM for the new CPU and memory values to take effect.'
    await refreshAll()
  } catch (cause) { error.value = cause instanceof Error ? cause.message : 'Could not save VM configuration.' }
}

async function deleteVM() {
  if (!vm.value || !window.confirm(`Delete ${vm.value.name}? This removes the VM record and its logs, but keeps the image.`)) return
  busy.value = true
  try {
    await request(`/api/vms/${encodeURIComponent(vm.value.id)}`, { method: 'DELETE' })
    await refreshAll()
    await router.push('/vms')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Could not delete VM.'
  } finally { busy.value = false }
}

async function addForward() {
  if (!vm.value) return
  error.value = ''
  try {
    await request(`/api/vms/${encodeURIComponent(vm.value.id)}/forwards`, {
      method: 'POST',
      body: JSON.stringify({ host_port: Number(hostPort.value), guest_port: Number(guestPort.value), proto: proto.value }),
    })
    notice.value = `Saved port mapping host:${hostPort.value} → guest:${guestPort.value}/${proto.value}.`
    await Promise.all([refreshAll(), loadVM()])
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Could not save port mapping.'
  }
}

async function removeForward(id: string) {
  if (!vm.value) return
  try {
    await request(`/api/vms/${encodeURIComponent(vm.value.id)}/forwards/${encodeURIComponent(id)}`, { method: 'DELETE' })
    await Promise.all([refreshAll(), loadVM()])
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Could not remove mapping.'
  }
}

onMounted(() => {
  void Promise.all([refreshAll(), loadVM()])
  timer = setInterval(() => { void loadVM(); void refreshAll().catch(() => {}) }, 2500)
})
onUnmounted(() => { if (timer) clearInterval(timer) })
</script>

<template>
  <div class="space-y-5">
    <NuxtLink to="/vms" class="text-link"><ArrowLeft class="h-3.5 w-3.5" /> All microVMs</NuxtLink>
    <div v-if="loading" class="surface-card flex items-center gap-3 p-6 text-sm text-slate-500"><LoaderCircle class="h-4 w-4 animate-spin" />Loading VM…</div>
    <template v-else-if="vm">
      <section class="surface-card p-5 sm:p-7">
        <div class="flex flex-col gap-5 xl:flex-row xl:items-center">
          <span class="vm-symbol large"><span class="status-dot" :class="vm.status === 'running' ? 'bg-emerald-500' : 'bg-slate-400'" /></span>
          <div class="min-w-0 flex-1"><div class="eyebrow">MICROVM · {{ vm.id }}</div><div class="mt-1 flex flex-wrap items-center gap-3"><h1 class="truncate text-2xl font-semibold tracking-tight sm:text-3xl">{{ vm.name }}</h1><span class="state-pill" :class="vm.status === 'running' ? 'state-green' : ''">{{ vm.status }}</span></div><p class="mt-2 truncate font-mono text-sm text-slate-500">{{ vm.image }}<span v-if="image?.ref"> · {{ image.ref }}</span></p></div>
          <div class="flex flex-wrap gap-2">
            <button v-if="vm.status !== 'running' && vm.status !== 'paused'" class="button-primary" type="button" :disabled="busy" @click="operate('start')"><Play class="h-4 w-4" />Start</button>
            <button v-else-if="vm.status === 'paused'" class="button-primary" type="button" :disabled="busy" @click="operate('resume')"><Play class="h-4 w-4" />Resume</button>
            <button v-else class="button-secondary" type="button" :disabled="busy" @click="operate('stop')"><CircleStop class="h-4 w-4" />Stop</button>
            <button v-if="vm.status === 'running'" class="button-secondary" type="button" :disabled="busy" @click="operate('pause')"><Pause class="h-4 w-4" />Pause</button>
            <button v-if="vm.status === 'running' || vm.status === 'paused'" class="button-secondary" type="button" :disabled="busy" @click="operate('restart')"><RefreshCw class="h-4 w-4" />Restart</button>
            <button v-if="vm.status === 'running' || vm.status === 'paused'" class="button-secondary" type="button" :disabled="busy" @click="operate('kill')"><CircleStop class="h-4 w-4" />Force stop</button>
            <button class="button-secondary" type="button" :disabled="busy" @click="cloneVM"><Copy class="h-4 w-4" />Clone</button>
            <button class="icon-button danger-icon" type="button" aria-label="Delete VM" :disabled="busy" @click="deleteVM"><Trash2 class="h-4 w-4" /></button>
          </div>
        </div>
        <div class="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <div class="vm-detail-metric"><small>vCPU</small><b>{{ vm.vcpu || 1 }}</b><span>virtual cores</span></div>
          <div class="vm-detail-metric"><small>Memory</small><b>{{ vm.mem_mb || 256 }} MiB</b><span>configured RAM</span></div>
          <div class="vm-detail-metric"><small>Root filesystem</small><b>{{ formatBytes(image?.size) }}</b><span>stored image disk</span></div>
          <div class="vm-detail-metric"><small>Guest address</small><b class="font-mono">{{ vm.ip || '—' }}</b><span>{{ vm.tap || 'network not attached' }}</span></div>
        </div>
      </section>

      <div v-if="error" class="notice-error">{{ error }}</div>
      <div v-if="notice" class="notice-success"><CheckCircle2 class="h-4 w-4" />{{ notice }}</div>
      <nav class="detail-tabs" aria-label="MicroVM sections"><button v-for="tab in ['overview', 'terminal', 'console', 'files', 'snapshots', 'network', 'memory', 'metadata', 'logs', 'settings'] as const" :key="tab" type="button" :class="view === tab ? 'detail-tab-active' : ''" @click="view = tab">{{ ({ overview: 'Overview', terminal: 'Terminal', console: 'Console', files: 'Files', snapshots: 'Snapshots', network: 'Networking', memory: 'Memory', metadata: 'Metadata', logs: 'Firecracker', settings: 'Settings' })[tab] }}</button></nav>

      <section v-if="view === 'overview'" class="grid gap-5 xl:grid-cols-2">
        <div class="surface-card p-5"><h2>Image and runtime</h2><dl class="detail-list"><dt>Registry ref</dt><dd class="font-mono">{{ image?.ref || 'Local image' }}</dd><dt>Architecture</dt><dd>{{ image?.architecture || 'Unknown' }}</dd><dt>Manifest digest</dt><dd class="break-all font-mono text-xs">{{ image?.manifest_digest || '—' }}</dd><dt>Created</dt><dd>{{ vm.created_at ? new Date(vm.created_at).toLocaleString() : '—' }}</dd><dt>Process ID</dt><dd>{{ vm.pid || 'Not running' }}</dd><dt>Firecracker process</dt><dd>{{ runtimeStats?.pid_alive ? 'Alive' : 'Stopped' }}</dd><dt>API socket</dt><dd>{{ runtimeStats?.sock_exists ? 'Connected' : 'Unavailable' }}</dd></dl></div>
        <div class="surface-card p-5"><h2>Guest access</h2><p class="mt-2 text-sm leading-6 text-slate-600 dark:text-slate-300">The serial console shows boot and application output. An interactive shell needs a guest vsock agent; this image has `/mvm-init` but does not include that agent, so shell and file transfer are unavailable for this image.</p><button class="button-secondary mt-4" type="button" @click="view = 'console'">Open serial console</button></div>
      </section>

      <section v-else-if="view === 'terminal'" class="surface-card overflow-hidden">
        <div class="section-head"><div><h2>Guest terminal</h2><p>Runs one command through the guest vsock agent; no SSH port is required.</p></div><Terminal class="h-5 w-5 text-blue-500" /></div>
        <div class="p-5"><div class="mb-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">This requires the MVM vsock agent inside the guest image. The current `/mvm-init` image does not include it, so requests will show the runner’s exact agent connection error.</div><form class="grid gap-3 sm:grid-cols-[1fr_180px_auto]" @submit.prevent="runCommand"><label class="field-label">Command<input v-model="command" class="field-input font-mono" placeholder="uname -a" required></label><label class="field-label">Working directory<input v-model="workdir" class="field-input font-mono" placeholder="/"></label><button class="button-primary self-end" type="submit" :disabled="terminalBusy || vm.status !== 'running'"><LoaderCircle v-if="terminalBusy" class="h-4 w-4 animate-spin" /><Play v-else class="h-4 w-4" />Run</button></form><pre class="console-output mt-4 min-h-40">{{ terminalOutput || 'Command output will appear here.' }}</pre></div>
      </section>

      <section v-else-if="view === 'console'" class="surface-card overflow-hidden">
        <div class="section-head"><div><h2>Serial console</h2><p>Kernel boot output and guest application logs. Kept visible after the VM stops so failures can be diagnosed.</p></div><span class="state-pill" :class="vm.status === 'running' ? 'state-green' : ''">{{ vm.status }}</span></div>
        <pre class="console-output" aria-live="polite">{{ consoleText || (vm.status === 'running' ? 'Waiting for guest serial output…' : 'No serial output captured yet. Start the VM to capture its boot log.') }}</pre>
        <details class="mx-5 mb-5 rounded-xl border border-slate-200 p-4 dark:border-slate-800"><summary class="cursor-pointer text-sm font-medium">Firecracker log</summary><pre class="console-output mt-3 max-h-64">{{ firecrackerLog || 'No Firecracker log output.' }}</pre></details>
      </section>

      <section v-else-if="view === 'files'" class="surface-card overflow-hidden">
        <div class="section-head"><div><h2>Guest files</h2><p>Upload or download files through the guest vsock agent.</p></div></div><div class="p-5"><div class="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">File transfer requires the MVM vsock agent inside the guest image. It is not provided by `/mvm-init` alone.</div><label class="field-label max-w-2xl">Guest file path<input v-model="filePath" class="field-input font-mono" placeholder="/tmp/example.txt"></label><div class="mt-4 flex flex-wrap items-end gap-3"><label class="field-label">Choose a local file<input class="field-input" type="file" @change="uploadFile = ($event.target as HTMLInputElement).files?.[0] || null"></label><button class="button-primary" type="button" :disabled="!uploadFile || vm.status !== 'running'" @click="sendFile"><Upload class="h-4 w-4" />Upload</button><button class="button-secondary" type="button" :disabled="vm.status !== 'running'" @click="downloadFile"><Download class="h-4 w-4" />Download path</button></div></div>
      </section>

      <section v-else-if="view === 'snapshots'" class="grid gap-5 xl:grid-cols-[.8fr_1.2fr]">
        <div class="surface-card p-5"><h2>Create snapshot</h2><p class="mt-2 text-sm leading-6 text-slate-500">Save Firecracker machine state and memory so it can be restored later. Snapshot support depends on the host Firecracker version.</p><form class="mt-4 space-y-4" @submit.prevent="createSnapshot"><label class="field-label">Snapshot name<input v-model="snapshotName" class="field-input" maxlength="80" placeholder="before-upgrade"></label><button class="button-primary" type="submit" :disabled="busy"><Camera class="h-4 w-4" />Create snapshot</button></form></div>
        <div class="surface-card overflow-hidden"><div class="section-head"><div><h2>Saved snapshots</h2><p>{{ vm.snapshots?.length || 0 }} snapshots recorded</p></div></div><div v-if="vm.snapshots?.length" class="divide-y divide-slate-100 dark:divide-slate-800"><div v-for="snapshot in vm.snapshots" :key="snapshot.id" class="compact-row"><div class="min-w-0 flex-1"><b>{{ snapshot.name || snapshot.id }}</b><small>{{ snapshot.created_at }}</small></div><button class="button-secondary" type="button" :disabled="vm.status === 'running' || vm.status === 'paused'" @click="restoreSnapshot(snapshot.id)"><RotateCcw class="h-3.5 w-3.5" />Restore</button><button class="icon-button danger-icon" type="button" aria-label="Delete snapshot" @click="deleteSnapshot(snapshot.id)"><Trash2 class="h-4 w-4" /></button></div></div><div v-else class="empty-state py-12"><Camera class="h-7 w-7" /><b>No snapshots yet</b><span>Take a snapshot to record this VM state.</span></div></div>
      </section>

      <section v-else-if="view === 'network'" class="grid gap-5 xl:grid-cols-[.9fr_1.1fr]">
        <div class="surface-card p-5"><h2>Save a port mapping</h2><p class="mt-2 text-sm leading-6 text-slate-500">Mappings are saved with the VM. Host forwarding is not implemented by this runner version yet, so saving a mapping alone will not expose the guest port.</p>
          <form class="mt-4 space-y-4" @submit.prevent="addForward"><div class="grid grid-cols-2 gap-3"><label class="field-label">Host port<input v-model.number="hostPort" class="field-input" type="number" min="1024" max="65535" required></label><label class="field-label">Guest port<input v-model.number="guestPort" class="field-input" type="number" min="1" max="65535" required><small>Nginx in this image listens on port 80, confirmed from its configuration.</small></label></div><label class="field-label">Protocol<select v-model="proto" class="field-input"><option value="tcp">TCP</option><option value="udp">UDP</option></select></label><button class="button-primary" type="submit">Save mapping</button></form>
        </div>
        <div class="surface-card overflow-hidden"><div class="section-head"><div><h2>Saved mappings</h2><p>Each row names the runner host port and this VM's guest port.</p></div></div><div v-if="forwards.length" class="divide-y divide-slate-100 dark:divide-slate-800"><div v-for="forward in forwards" :key="forward.id" class="compact-row"><div class="min-w-0 flex-1"><b class="font-mono">{{ publishedUrl(forward.host_port, forward.proto) || `host:${forward.host_port}` }} → {{ vm.ip || 'guest' }}:{{ forward.guest_port }}/{{ forward.proto }}</b><a v-if="publishedUrl(forward.host_port, forward.proto)" class="mt-1 block text-xs font-semibold text-blue-700 underline dark:text-blue-300" :href="publishedUrl(forward.host_port, forward.proto)" target="_blank" rel="noopener">Open {{ publishedUrl(forward.host_port, forward.proto) }}</a><small>Saved mapping for {{ vm.name }}. Host forwarding is not active in this runner build yet.</small></div><button class="icon-button danger-icon" type="button" aria-label="Remove mapping" @click="removeForward(forward.id)"><Trash2 class="h-4 w-4" /></button></div></div><div v-else class="empty-state py-10"><span>No port mappings saved</span></div></div>
      </section>

      <section v-else-if="view === 'memory'" class="surface-card max-w-3xl p-5"><h2>CPU and memory</h2><p class="mt-2 text-sm leading-6 text-slate-500">Update the saved Firecracker machine configuration. Restart the VM to apply changes.</p><form class="mt-5 grid gap-4 sm:grid-cols-2" @submit.prevent="saveMemory"><label class="field-label">Virtual CPUs<input v-model.number="cpuEdit" class="field-input" type="number" min="1" max="32" required></label><label class="field-label">Memory (MiB)<input v-model.number="memoryEdit" class="field-input" type="number" min="64" step="64" required></label><button class="button-primary sm:col-span-2 sm:w-fit" type="submit"><Settings2 class="h-4 w-4" />Save configuration</button></form></section>

      <section v-else-if="view === 'metadata'" class="grid gap-5 xl:grid-cols-2"><div class="surface-card p-5"><h2>VM record</h2><dl class="detail-list"><dt>ID</dt><dd class="font-mono">{{ vm.id }}</dd><dt>Name</dt><dd>{{ vm.name }}</dd><dt>Image</dt><dd class="font-mono">{{ vm.image }}</dd><dt>Status</dt><dd>{{ vm.status }}</dd><dt>Created</dt><dd>{{ vm.created_at || '—' }}</dd><dt>Updated</dt><dd>{{ vm.updated_at || '—' }}</dd><dt>Tap device</dt><dd class="font-mono">{{ vm.tap || '—' }}</dd><dt>Guest IP</dt><dd class="font-mono">{{ vm.ip || '—' }}</dd></dl></div><div class="surface-card overflow-hidden"><div class="section-head"><div><h2>Firecracker machine config</h2><p>Response from the VM machine API.</p></div></div><pre class="console-output max-h-[32rem]">{{ machineText }}</pre></div></section>

      <section v-else-if="view === 'logs'" class="surface-card overflow-hidden"><div class="section-head"><div><h2>Firecracker process log</h2><p>Host-side Firecracker diagnostics, separate from the guest serial console.</p></div></div><pre class="console-output">{{ firecrackerLog || 'No Firecracker log output captured.' }}</pre></section>

      <section v-else-if="view === 'settings'" class="surface-card max-w-3xl p-5"><h2>VM settings</h2><p class="mt-2 text-sm leading-6 text-slate-500">Control lifecycle and copy or remove this VM. Deleting the VM does not remove its stored OCI image.</p><div class="mt-5 flex flex-wrap gap-2"><button class="button-secondary" type="button" @click="cloneVM"><Copy class="h-4 w-4" />Clone VM</button><button v-if="vm.status === 'running'" class="button-secondary" type="button" @click="operate('pause')"><Pause class="h-4 w-4" />Pause</button><button v-if="vm.status === 'paused'" class="button-secondary" type="button" @click="operate('resume')"><Play class="h-4 w-4" />Resume</button><button class="button-secondary danger-icon" type="button" @click="deleteVM"><Trash2 class="h-4 w-4" />Delete VM</button></div><div class="mt-5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">Autostart and persistent-volume attachment are not supported by the current runner API.</div></section>
    </template>
    <section v-else class="surface-card p-6"><div class="notice-error">{{ error || 'VM not found.' }}</div><NuxtLink to="/vms" class="text-link mt-4">Return to MicroVMs</NuxtLink></section>
  </div>
</template>
