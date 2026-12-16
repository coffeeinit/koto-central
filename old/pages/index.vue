<script setup lang="ts">
import { Activity, ArrowDownToLine, Boxes, Cpu, HardDrive, Plus, Server, ShieldCheck } from 'lucide-vue-next'
import { computed, onMounted, ref } from 'vue'
import { formatBytes } from '~/composables/useRunner'

const { images, vms, jobs, health, refreshAll } = useRunner()
const error = ref('')
const running = computed(() => vms.value.filter(vm => vm.status === 'running').length)
const storedSize = computed(() => images.value.reduce((sum, image) => sum + image.size + (image.kernel_size || 0), 0))

onMounted(() => { void refreshAll().catch(cause => { error.value = cause instanceof Error ? cause.message : 'Unable to load runner status' }) })
</script>

<template>
  <div class="space-y-6">
    <section class="hero-card">
      <div class="relative z-10 max-w-3xl">
        <div class="eyebrow"><span class="status-dot" /> Self-hosted Firecracker runner</div>
        <h1 class="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">Pull. Store. Run.</h1>
        <p class="mt-3 max-w-2xl text-sm leading-6 text-slate-600 dark:text-slate-300">Pull a published MicroVM image from any OCI v2 registry. This runner keeps the matching root filesystem and kernel together, verifies them, and launches the image with Firecracker.</p>
        <div class="mt-6 flex flex-wrap gap-3">
          <NuxtLink to="/images" class="button-primary"><ArrowDownToLine class="h-4 w-4" /> Pull an image</NuxtLink>
          <NuxtLink to="/vms" class="button-secondary"><Plus class="h-4 w-4" /> Create a microVM</NuxtLink>
        </div>
      </div>
      <div class="hero-orbit"><div><Cpu class="h-8 w-8" /><span>OCI</span></div></div>
    </section>

    <div v-if="error" class="notice-error">{{ error }}</div>
    <section class="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <article class="metric-card"><span class="metric-icon blue"><Boxes /></span><div><span>Stored images</span><b>{{ images.length }}</b><small>{{ formatBytes(storedSize) }} rootfs + kernel</small></div></article>
      <article class="metric-card"><span class="metric-icon green"><Server /></span><div><span>MicroVMs running</span><b>{{ running }} <small class="metric-total">/ {{ vms.length }}</small></b><small>saved VM instances</small></div></article>
      <article class="metric-card"><span class="metric-icon violet"><Activity /></span><div><span>Recent pulls</span><b>{{ jobs.length }}</b><small>{{ jobs.filter(job => job.status === 'running').length }} active</small></div></article>
      <article class="metric-card"><span class="metric-icon amber"><ShieldCheck /></span><div><span>Host status</span><b class="metric-word">{{ health?.mode === 'kvm' ? 'Ready' : 'Setup needed' }}</b><small>{{ health?.firecracker ? 'Firecracker found' : 'Firecracker missing' }} · {{ health?.kvm ? 'KVM accessible' : 'KVM unavailable' }}</small></div></article>
    </section>

    <section class="grid gap-5 xl:grid-cols-[1.15fr_.85fr]">
      <div class="surface-card">
        <div class="section-head"><div><h2>Stored images</h2><p>Verified image pairs ready to launch.</p></div><NuxtLink to="/images" class="text-link">View registry images</NuxtLink></div>
        <div v-if="images.length" class="divide-y divide-slate-100 dark:divide-slate-800">
          <div v-for="image in images.slice(0, 5)" :key="image.name" class="compact-row">
            <span class="row-icon"><Boxes class="h-4 w-4" /></span><div class="min-w-0 flex-1"><b>{{ image.name }}</b><small>{{ image.ref || 'Local image' }} · {{ image.architecture || 'architecture unknown' }}</small></div><span class="text-right text-xs text-slate-500">{{ formatBytes(image.size) }}</span>
          </div>
        </div>
        <div v-else class="empty-state"><Boxes class="h-6 w-6" /><b>No images stored yet</b><span>Pull a bootable artifact from your registry to get started.</span><NuxtLink to="/images" class="text-link">Open Registry images</NuxtLink></div>
      </div>
      <div class="surface-card">
        <div class="section-head"><div><h2>MicroVMs</h2><p>Instances created from stored images.</p></div><NuxtLink to="/vms" class="text-link">View all</NuxtLink></div>
        <div v-if="vms.length" class="divide-y divide-slate-100 dark:divide-slate-800">
          <NuxtLink v-for="vm in vms.slice(0, 5)" :key="vm.id" :to="`/vms/${vm.id}`" class="compact-row hover:bg-slate-50 dark:hover:bg-slate-800/30">
            <span class="status-dot" :class="vm.status === 'running' ? 'bg-emerald-500' : 'bg-slate-400'" /><div class="min-w-0 flex-1"><b>{{ vm.name }}</b><small>{{ vm.image }} · {{ vm.vcpu }} vCPU · {{ vm.mem_mb }} MiB RAM</small></div><span class="state-pill" :class="vm.status === 'running' ? 'state-green' : ''">{{ vm.status }}</span>
          </NuxtLink>
        </div>
        <div v-else class="empty-state"><Server class="h-6 w-6" /><b>No microVMs yet</b><span>Create one after pulling an image.</span><NuxtLink to="/vms" class="text-link">Open MicroVMs</NuxtLink></div>
      </div>
    </section>

    <section v-if="health?.problems?.length" class="surface-card border-amber-200 dark:border-amber-900">
      <div class="section-head"><div><h2>Host checks</h2><p>Fix these before starting a microVM.</p></div><HardDrive class="h-5 w-5 text-amber-500" /></div>
      <ul class="list-disc space-y-1 pl-5 text-sm text-amber-800 dark:text-amber-200"><li v-for="problem in health.problems" :key="problem">{{ problem }}</li></ul>
    </section>
  </div>
</template>
