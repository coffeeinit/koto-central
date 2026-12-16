<script setup lang="ts">
import { ArrowDownToLine, Boxes, CheckCircle2, Copy, HardDrive, LoaderCircle, Play, ShieldCheck, Trash2 } from 'lucide-vue-next'
import { computed, onMounted, ref } from 'vue'
import type { RunnerJob } from '~/composables/useRunner'
import { formatBytes } from '~/composables/useRunner'

const { images, refreshAll, request } = useRunner()
const registry = ref('http://127.0.0.1:3000')
const reference = ref('')
const localName = ref('')
const ownerToken = ref('')
const busy = ref(false)
const error = ref('')
const notice = ref('')
const activeJob = ref<RunnerJob | null>(null)
const fullRefExample = computed(() => `${registry.value.replace(/\/$/, '')}/team/service:v1.0.0`)

async function pullImage() {
  error.value = ''
  notice.value = ''
  if (!registry.value.trim() || !reference.value.trim() || !localName.value.trim()) {
    error.value = 'Enter a registry URL, image name and tag, and a local name.'
    return
  }
  if (!/^[a-z0-9][-a-z0-9_.]{0,62}$/.test(localName.value.trim())) {
    error.value = 'Local name must start with a lowercase letter or digit and contain only lowercase letters, digits, ., _ or -.'
    return
  }

  busy.value = true
  try {
    const job = await request<RunnerJob>('/api/images/pull', {
      method: 'POST',
      body: JSON.stringify({ registry: registry.value.trim(), ref: reference.value.trim(), name: localName.value.trim(), token: ownerToken.value }),
    })
    activeJob.value = job
    await pollJob(job.id)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Image pull failed.'
  } finally {
    busy.value = false
    ownerToken.value = ''
  }
}

async function pollJob(id: string) {
  const deadline = Date.now() + 45 * 60 * 1000
  while (Date.now() < deadline) {
    const job = await request<RunnerJob>(`/api/jobs/${encodeURIComponent(id)}`)
    activeJob.value = job
    if (job.status === 'ok') {
      notice.value = `Stored ${localName.value.trim()} on this runner.`
      await refreshAll()
      return
    }
    if (job.status === 'error') throw new Error(job.error || 'Registry pull failed. Open Activity for details.')
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
  throw new Error('The pull is taking longer than expected. Check Activity for its current status.')
}

async function removeImage(name: string) {
  if (!window.confirm(`Remove ${name} from this runner? Existing VMs will be left unchanged.`)) return
  error.value = ''
  try {
    await request(`/api/images/${encodeURIComponent(name)}`, { method: 'DELETE' })
    await refreshAll()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Could not remove image.'
  }
}

async function copyRef(value: string) {
  try { await navigator.clipboard.writeText(value); notice.value = 'Image reference copied.' }
  catch { notice.value = value }
}

onMounted(() => { void refreshAll().catch(() => {}) })
</script>

<template>
  <div class="space-y-6">
    <section class="page-intro">
      <div><div class="eyebrow">OCI · DISTRIBUTION V2</div><h1>Registry images</h1><p>Pull a finished MicroVM image from your registry, keep its kernel and root filesystem paired, and launch it from this runner.</p></div>
      <div class="intro-count"><b>{{ images.length }}</b><span>stored image{{ images.length === 1 ? '' : 's' }}</span></div>
    </section>

    <div v-if="error" class="notice-error">{{ error }}</div>
    <div v-if="notice" class="notice-success"><CheckCircle2 class="h-4 w-4 shrink-0" />{{ notice }}</div>

    <section class="grid gap-5 xl:grid-cols-[minmax(0,1.15fr)_minmax(340px,.85fr)]">
      <div class="surface-card overflow-hidden">
        <div class="border-b border-slate-100 bg-slate-50/70 px-5 py-4 dark:border-slate-800 dark:bg-slate-900/30 sm:px-6">
          <div class="flex items-center gap-3"><span class="metric-icon blue"><ArrowDownToLine /></span><div><h2>Pull from a registry</h2><p class="mt-0.5 text-xs text-slate-500">This runner pulls and stores images. Build them in MicroVM Image Builder.</p></div></div>
        </div>
        <form class="space-y-4 p-5 sm:p-6" @submit.prevent="pullImage">
          <label class="field-label">Registry URL<input v-model="registry" class="field-input" type="url" placeholder="https://registry.example.com" required></label>
          <label class="field-label">Image name and tag<input v-model="reference" class="field-input font-mono" placeholder="team/service:v1.0.0" required><small>Enter the repository and tag only; the registry URL goes above.</small></label>
          <div class="grid gap-4 sm:grid-cols-2">
            <label class="field-label">Name saved on this runner<input v-model="localName" class="field-input" placeholder="service" required maxlength="63" pattern="[a-z0-9][-a-z0-9_.]{0,62}"></label>
            <label class="field-label">Registry owner token <span class="text-slate-400">(if protected)</span><input v-model="ownerToken" class="field-input" type="password" autocomplete="new-password" placeholder="Token is used for this pull only"></label>
          </div>
          <button class="button-primary w-full justify-center sm:w-auto" type="submit" :disabled="busy"><LoaderCircle v-if="busy" class="h-4 w-4 animate-spin" /><ArrowDownToLine v-else class="h-4 w-4" />{{ busy ? (activeJob?.message || 'Pulling and verifying…') : 'Pull and store image' }}</button>
          <div v-if="activeJob" class="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-xs text-blue-900 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-100"><b>{{ activeJob.status === 'ok' ? 'Pull complete' : activeJob.status === 'error' ? 'Pull failed' : 'Pull in progress' }}</b><span v-if="activeJob.error"> · {{ activeJob.error }}</span><span v-else-if="activeJob.message"> · {{ activeJob.message }}</span></div>
        </form>
      </div>

      <aside class="surface-card p-5 sm:p-6">
        <div class="eyebrow">IMAGE REFERENCE</div><h2 class="mt-2">What to enter</h2><p class="mt-2 text-sm leading-6 text-slate-600 dark:text-slate-300">Use the registry base URL separately from the repository and tag. No ORAS command is needed in the runner UI.</p>
        <div class="mt-5 space-y-3">
          <div class="reference-step"><span>1</span><div><b>Registry URL</b><code>{{ registry || 'https://registry.example.com' }}</code></div></div>
          <div class="reference-step"><span>2</span><div><b>Repository and tag</b><code>{{ reference || 'team/service:v1.0.0' }}</code></div></div>
          <div class="reference-step"><span>3</span><div><b>Resulting image reference</b><code>{{ reference ? `${registry.replace(/\/$/, '')}/${reference}` : fullRefExample }}</code><button class="icon-button ml-auto" type="button" aria-label="Copy reference" @click="copyRef(`${registry.replace(/\/$/, '')}/${reference || 'team/service:v1.0.0'}`)"><Copy class="h-3.5 w-3.5" /></button></div></div>
        </div>
        <div class="mt-5 rounded-xl bg-slate-50 p-4 dark:bg-slate-900/60"><div class="flex items-center gap-2 text-xs font-semibold"><ShieldCheck class="h-4 w-4 text-emerald-600" />Verified before install</div><p class="mt-2 text-xs leading-5 text-slate-500">The runner downloads `rootfs.ext4` and `vmlinux`, checks both SHA-256 digests, and validates the ext4 and kernel architecture.</p></div>
      </aside>
    </section>

    <section class="surface-card overflow-hidden">
      <div class="section-head"><div><h2>Images stored on this runner</h2><p>Each artifact stays local until you remove it.</p></div><NuxtLink to="/vms" class="text-link"><Play class="h-3.5 w-3.5" /> MicroVMs</NuxtLink></div>
      <div v-if="images.length" class="grid gap-3 p-4 sm:p-5 xl:grid-cols-2">
        <article v-for="image in images" :key="image.name" class="stored-image">
          <div class="flex items-start gap-3"><span class="metric-icon blue"><Boxes /></span><div class="min-w-0 flex-1"><div class="flex flex-wrap items-center gap-2"><h3 class="truncate">{{ image.name }}</h3><span class="state-pill" :class="image.artifact ? 'state-green' : ''">{{ image.artifact ? 'verified MicroVM artifact' : 'legacy rootfs' }}</span></div><p class="mt-1 truncate font-mono text-[11px] text-slate-500">{{ image.ref || image.source || 'Imported locally' }}</p></div><button class="icon-button danger-icon" type="button" :aria-label="`Remove ${image.name}`" @click="removeImage(image.name)"><Trash2 class="h-4 w-4" /></button></div>
          <div class="mt-4 grid grid-cols-3 gap-2 border-y border-slate-100 py-3 dark:border-slate-800"><div><small>Rootfs</small><b>{{ formatBytes(image.size) }}</b></div><div><small>Kernel</small><b>{{ image.kernel_size ? formatBytes(image.kernel_size) : 'Host kernel' }}</b></div><div><small>Architecture</small><b>{{ image.architecture || 'Host default' }}</b></div></div>
          <div v-if="image.manifest_digest" class="mt-3 truncate font-mono text-[10px] text-slate-400" :title="image.manifest_digest">{{ image.manifest_digest }}</div>
          <NuxtLink class="button-secondary mt-4 w-full justify-center" :to="`/vms?image=${encodeURIComponent(image.name)}`"><Play class="h-3.5 w-3.5" />Create microVM from image</NuxtLink>
        </article>
      </div>
      <div v-else class="empty-state px-5 py-12"><HardDrive class="h-7 w-7" /><b>Nothing stored yet</b><span>Pull a published MicroVM artifact above. The runner does not build container images.</span></div>
    </section>
  </div>
</template>
