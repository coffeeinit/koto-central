<script setup lang="ts">
import { AlertCircle, ArrowRight, Cpu, Plus, Server } from 'lucide-vue-next'
import { computed, onMounted, ref } from 'vue'
import { formatBytes, type RunnerVM } from '~/composables/useRunner'

const route = useRoute()
const router = useRouter()
const { images, vms, refreshAll, request } = useRunner()
const showCreate = ref(false)
const name = ref('')
const imageName = ref('')
const vcpu = ref(1)
const memory = ref(256)
const startNow = ref(true)
const busy = ref(false)
const error = ref('')
const notice = ref('')
const runningVMs = computed(() => vms.value.filter(vm => vm.status === 'running'))

function openCreate() {
  error.value = ''
  notice.value = ''
  imageName.value = String(route.query.image || images.value[0]?.name || '')
  showCreate.value = true
}

async function createVM() {
  if (!imageName.value) { error.value = 'Pull an image before creating a microVM.'; return }
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const vm = await request<RunnerVM>('/api/vms', {
      method: 'POST',
      body: JSON.stringify({ name: name.value.trim(), image: imageName.value, vcpu: vcpu.value, mem_mb: memory.value }),
    })
    showCreate.value = false
    await refreshAll()
    if (startNow.value) {
      try {
        await request(`/api/vms/${encodeURIComponent(vm.id)}/start`, { method: 'POST', body: '{}' })
        await refreshAll()
        await router.push(`/vms/${encodeURIComponent(vm.id)}`)
      } catch (cause) {
        await refreshAll()
        error.value = `VM ${vm.name} was created and saved, but could not start: ${cause instanceof Error ? cause.message : 'Firecracker start failed.'}`
      }
    } else {
      notice.value = `${vm.name} created and saved.`
      await router.push(`/vms/${encodeURIComponent(vm.id)}`)
    }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Could not create VM.'
  } finally {
    busy.value = false
  }
}

function imageSize(vm: RunnerVM) {
  return images.value.find(image => image.name === vm.image)?.size || 0
}

onMounted(() => { void refreshAll().catch(() => {}) })
</script>

<template>
  <div class="space-y-6">
    <section class="page-intro">
      <div><div class="eyebrow">RUNNER INSTANCES</div><h1>MicroVMs</h1><p>Create a VM from a stored image. Image choice, vCPU, and memory are all that is needed to get started.</p></div>
      <button class="button-primary" type="button" :disabled="!images.length" @click="openCreate"><Plus class="h-4 w-4" />New microVM</button>
    </section>
    <div v-if="error" class="notice-error"><AlertCircle class="h-4 w-4 shrink-0" />{{ error }}</div>
    <div v-if="notice" class="notice-success">{{ notice }}</div>
    <div class="flex flex-wrap gap-2"><span class="summary-chip"><span class="status-dot bg-emerald-500" />{{ runningVMs.length }} running</span><span class="summary-chip"><Server class="h-3.5 w-3.5" />{{ vms.length }} saved</span><span class="summary-chip"><Cpu class="h-3.5 w-3.5" />{{ images.length }} images available</span></div>

    <section v-if="vms.length" class="grid gap-4 xl:grid-cols-2">
      <article v-for="vm in vms" :key="vm.id" class="vm-card">
        <div class="flex items-start gap-3">
          <span class="vm-symbol"><Server class="h-5 w-5" /><span class="status-dot" :class="vm.status === 'running' ? 'bg-emerald-500' : 'bg-slate-400'" /></span>
          <div class="min-w-0 flex-1"><NuxtLink :to="`/vms/${encodeURIComponent(vm.id)}`" class="text-base font-semibold hover:text-blue-600">{{ vm.name }}</NuxtLink><p class="mt-1 truncate font-mono text-xs text-slate-500">{{ vm.image }}</p></div>
          <span class="state-pill" :class="vm.status === 'running' ? 'state-green' : ''">{{ vm.status }}</span>
        </div>
        <div class="vm-stats"><div><small>CPU</small><b>{{ vm.vcpu || 1 }} vCPU</b></div><div><small>Memory</small><b>{{ vm.mem_mb || 256 }} MiB</b></div><div><small>Rootfs</small><b>{{ formatBytes(imageSize(vm)) }}</b></div><div><small>Address</small><b class="font-mono">{{ vm.ip || '—' }}</b></div></div>
        <NuxtLink :to="`/vms/${encodeURIComponent(vm.id)}`" class="text-link mt-4">Open VM details <ArrowRight class="h-3.5 w-3.5" /></NuxtLink>
      </article>
    </section>
    <section v-else class="empty-state surface-card py-16"><Server class="h-8 w-8" /><b>No microVMs created</b><span>Pull an image first, then create a VM from it.</span><NuxtLink to="/images" class="text-link">Go to Registry images</NuxtLink></section>

    <div v-if="showCreate" class="modal-backdrop" role="presentation" @click.self="showCreate = false">
      <section class="modal-card" role="dialog" aria-modal="true" aria-labelledby="create-title">
        <div class="flex items-start justify-between gap-4"><div><div class="eyebrow">NEW INSTANCE</div><h2 id="create-title" class="mt-1">Create a microVM</h2><p class="mt-1 text-sm text-slate-500">Port publishing is optional and configured later from the VM details page.</p></div><button class="icon-button" type="button" aria-label="Close" @click="showCreate = false">×</button></div>
        <form class="mt-5 space-y-4" @submit.prevent="createVM">
          <label class="field-label">Stored image<select v-model="imageName" class="field-input" required><option value="" disabled>Select an image</option><option v-for="image in images" :key="image.name" :value="image.name">{{ image.name }} · {{ image.architecture || 'host default' }}</option></select></label>
          <label class="field-label">VM name<input v-model="name" class="field-input" required maxlength="63" pattern="[a-z0-9][-a-z0-9_.]{0,62}" placeholder="my-service"></label>
          <div class="grid grid-cols-2 gap-4"><label class="field-label">vCPU<input v-model.number="vcpu" class="field-input" type="number" min="1" max="32" required></label><label class="field-label">Memory (MiB)<input v-model.number="memory" class="field-input" type="number" min="64" step="64" required></label></div>
          <label class="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300"><input v-model="startNow" type="checkbox" class="accent-blue-600"> Start after creating</label>
          <div v-if="error" class="notice-error">{{ error }}</div>
          <div class="flex justify-end gap-2 pt-2"><button class="button-secondary" type="button" @click="showCreate = false">Cancel</button><button class="button-primary" type="submit" :disabled="busy"><span v-if="busy">Saving…</span><span v-else>Create VM</span></button></div>
        </form>
      </section>
    </div>
  </div>
</template>
