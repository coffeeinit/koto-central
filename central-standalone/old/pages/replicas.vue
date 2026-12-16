<script setup lang="ts">
import { Activity, Layers3, Play, Plus, RefreshCw, Server, Square, Trash2 } from 'lucide-vue-next'
import { computed, onMounted, ref } from 'vue'
import type { RunnerReplicaSet } from '~/composables/useRunner'

const { images, replicasets, refreshAll, request } = useRunner()
const expanded = ref('')
const name = ref('')
const image = ref('')
const count = ref(2)
const vcpu = ref(1)
const memory = ref(256)
const lbPort = ref(0)
const busy = ref(false)
const error = ref('')
const notice = ref('')
const running = computed(() => replicasets.value.filter(set => set.status === 'running').length)

async function createSet() {
  if (!image.value) { error.value = 'Pull an image before creating a replica set.'; return }
  busy.value = true
  error.value = ''
  try {
    const created = await request<RunnerReplicaSet>('/api/replicasets', {
      method: 'POST',
      body: JSON.stringify({ name: name.value.trim(), image: image.value, replicas: Number(count.value), vcpu: Number(vcpu.value), mem_mb: Number(memory.value), lb_port: Number(lbPort.value) }),
    })
    notice.value = `${created.name} created. Start it to create and launch its replicas.`
    name.value = ''
    await refreshAll()
  } catch (cause) { error.value = cause instanceof Error ? cause.message : 'Could not create replica set.' }
  finally { busy.value = false }
}

async function action(set: RunnerReplicaSet, actionName: 'start' | 'stop' | 'restart' | 'rollout') {
  busy.value = true
  error.value = ''
  try {
    await request(`/api/replicasets/${encodeURIComponent(set.id)}/${actionName}`, {
      method: 'POST', body: JSON.stringify(actionName === 'rollout' ? { image: set.image } : {}),
    })
    notice.value = `${set.name}: ${actionName === 'rollout' ? 'rollout requested' : actionName + ' completed'}.`
    await refreshAll()
  } catch (cause) { error.value = cause instanceof Error ? cause.message : `Could not ${actionName} replica set.` }
  finally { busy.value = false }
}

async function scale(set: RunnerReplicaSet, next: number) {
  busy.value = true
  try {
    await request(`/api/replicasets/${encodeURIComponent(set.id)}/scale`, { method: 'POST', body: JSON.stringify({ replicas: Math.max(0, Number(next)) }) })
    await refreshAll()
  } catch (cause) { error.value = cause instanceof Error ? cause.message : 'Could not scale replica set.' }
  finally { busy.value = false }
}

async function remove(set: RunnerReplicaSet) {
  if (!window.confirm(`Delete replica set ${set.name}? Its running VMs will be stopped.`)) return
  busy.value = true
  try {
    await request(`/api/replicasets/${encodeURIComponent(set.id)}`, { method: 'DELETE' })
    notice.value = `${set.name} deleted.`
    await refreshAll()
  } catch (cause) { error.value = cause instanceof Error ? cause.message : 'Could not delete replica set.' }
  finally { busy.value = false }
}

onMounted(() => { image.value = images.value[0]?.name || ''; void refreshAll().catch(() => {}) })
</script>

<template>
  <div class="space-y-6">
    <section class="page-intro"><div><div class="eyebrow">SCALE A PUBLISHED IMAGE</div><h1>Replica sets</h1><p>Manage a group of identical microVMs from one stored image. Scale, start, stop, restart, and roll out the group.</p></div><div class="intro-count"><b>{{ running }}/{{ replicasets.length }}</b><span>sets running</span></div></section>
    <div v-if="error" class="notice-error">{{ error }}</div><div v-if="notice" class="notice-success">{{ notice }}</div>

    <section class="surface-card overflow-hidden">
      <div class="section-head"><div><h2>Create a replica set</h2><p>Creating a set saves its template; click Start to create and boot the replicas.</p></div><Layers3 class="h-5 w-5 text-blue-500" /></div>
      <form class="grid gap-4 p-5 sm:grid-cols-2 xl:grid-cols-6" @submit.prevent="createSet">
        <label class="field-label xl:col-span-2">Name<input v-model="name" class="field-input" placeholder="web-workers" required maxlength="63" pattern="[a-z0-9][-a-z0-9_.]{0,62}"></label>
        <label class="field-label xl:col-span-2">Stored image<select v-model="image" class="field-input" required><option value="" disabled>Select an image</option><option v-for="item in images" :key="item.name" :value="item.name">{{ item.name }}</option></select></label>
        <label class="field-label">Replicas<input v-model.number="count" class="field-input" type="number" min="1" max="100" required></label>
        <label class="field-label">Load balancer port<input v-model.number="lbPort" class="field-input" type="number" min="0" max="65535"><small>0 disables it</small></label>
        <label class="field-label">vCPU<input v-model.number="vcpu" class="field-input" type="number" min="1" max="32" required></label>
        <label class="field-label">Memory (MiB)<input v-model.number="memory" class="field-input" type="number" min="64" step="64" required></label>
        <div class="flex items-end xl:col-span-2"><button class="button-primary" type="submit" :disabled="busy || !images.length"><Plus class="h-4 w-4" />Create replica set</button></div>
      </form>
    </section>

    <section v-if="replicasets.length" class="space-y-4">
      <article v-for="set in replicasets" :key="set.id" class="surface-card overflow-hidden">
        <div class="flex flex-col gap-4 p-5 lg:flex-row lg:items-center">
          <span class="metric-icon violet"><Layers3 /></span>
          <div class="min-w-0 flex-1"><div class="flex flex-wrap items-center gap-2"><h2>{{ set.name }}</h2><span class="state-pill" :class="set.status === 'running' ? 'state-green' : ''">{{ set.status }}</span></div><p class="mt-1 truncate font-mono text-xs text-slate-500">{{ set.image }} · {{ set.replicas }} replicas · {{ set.vcpu }} vCPU · {{ set.mem_mb }} MiB</p></div>
          <div class="flex flex-wrap gap-2"><button v-if="set.status !== 'running'" class="button-primary" :disabled="busy" @click="action(set, 'start')"><Play class="h-4 w-4" />Start all</button><button v-else class="button-secondary" :disabled="busy" @click="action(set, 'stop')"><Square class="h-4 w-4" />Stop all</button><button class="button-secondary" :disabled="busy" @click="action(set, 'restart')"><RefreshCw class="h-4 w-4" />Restart</button><button class="button-secondary" :disabled="busy" @click="action(set, 'rollout')"><Activity class="h-4 w-4" />Roll out</button><button class="icon-button danger-icon" :disabled="busy" aria-label="Delete replica set" @click="remove(set)"><Trash2 class="h-4 w-4" /></button></div>
        </div>
        <div class="flex flex-wrap items-center gap-3 border-t border-slate-100 px-5 py-3 dark:border-slate-800"><label class="flex items-center gap-2 text-xs font-semibold text-slate-600 dark:text-slate-300">Desired replicas<input class="field-input w-24" type="number" min="0" max="100" :value="set.replicas" @change="scale(set, Number(($event.target as HTMLInputElement).value))"></label><button class="text-link" type="button" @click="expanded = expanded === set.id ? '' : set.id">{{ expanded === set.id ? 'Hide' : 'Show' }} VM members <span class="text-slate-400">({{ set.vm_ids?.length || 0 }})</span></button><span v-if="set.lb_port" class="summary-chip">Load balancer · 127.0.0.1:{{ set.lb_port }}</span></div>
        <div v-if="expanded === set.id" class="divide-y divide-slate-100 dark:divide-slate-800">
          <NuxtLink v-for="(id, index) in set.vm_ids || []" :key="id" :to="`/vms/${encodeURIComponent(id)}`" class="compact-row hover:bg-slate-50 dark:hover:bg-slate-800/30"><Server class="h-4 w-4 text-slate-400" /><span class="flex-1 text-sm font-medium">{{ set.name }}-{{ index + 1 }}</span><code class="text-xs text-slate-500">{{ id }}</code><span class="text-link">Open VM</span></NuxtLink>
          <div v-if="!set.vm_ids?.length" class="px-5 py-7 text-center text-xs text-slate-500">No VM members yet. Start this set to create them.</div>
        </div>
      </article>
    </section>
    <section v-else class="surface-card empty-state py-14"><Layers3 class="h-8 w-8" /><b>No replica sets</b><span>Create a set above from a stored MicroVM image.</span></section>
  </div>
</template>
