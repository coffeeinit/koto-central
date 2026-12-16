<script setup lang="ts">
import { Activity, AlertCircle, CheckCircle2, Clock3, LoaderCircle, RefreshCw } from 'lucide-vue-next'
import { computed, onMounted } from 'vue'

const { jobs, refreshAll } = useRunner()
const sortedJobs = computed(() => [...jobs.value].sort((a, b) => b.created_at.localeCompare(a.created_at)))
onMounted(() => { void refreshAll().catch(() => {}) })
</script>

<template>
  <div class="space-y-5">
    <section class="page-intro"><div><div class="eyebrow">RUNNER ACTIVITY</div><h1>Pull jobs</h1><p>Track image downloads, verification, and local storage.</p></div><button class="button-secondary" type="button" @click="refreshAll"><RefreshCw class="h-4 w-4" />Refresh</button></section>
    <section class="surface-card overflow-hidden">
      <div v-if="sortedJobs.length" class="divide-y divide-slate-100 dark:divide-slate-800">
        <article v-for="job in sortedJobs" :key="job.id" class="job-row">
          <span class="metric-icon" :class="job.status === 'ok' ? 'green' : job.status === 'error' ? 'rose' : 'blue'"><CheckCircle2 v-if="job.status === 'ok'" /><AlertCircle v-else-if="job.status === 'error'" /><LoaderCircle v-else class="animate-spin" /></span>
          <div class="min-w-0 flex-1"><div class="flex flex-wrap items-center gap-2"><b>{{ job.kind === 'pull' ? 'Registry image pull' : job.kind }}</b><span class="state-pill" :class="job.status === 'ok' ? 'state-green' : job.status === 'error' ? 'state-red' : ''">{{ job.status === 'ok' ? 'complete' : job.status }}</span></div><p class="mt-1 truncate text-sm text-slate-500">{{ job.error || job.message || 'Downloading and verifying image files…' }}</p><small class="mt-1 block font-mono text-[10px] text-slate-400">{{ job.id }} · {{ new Date(job.created_at).toLocaleString() }}</small></div>
          <Clock3 class="hidden h-4 w-4 text-slate-400 sm:block" />
        </article>
      </div>
      <div v-else class="empty-state py-16"><Activity class="h-7 w-7" /><b>No pull jobs yet</b><span>Registry image downloads will appear here.</span><NuxtLink to="/images" class="text-link">Pull an image</NuxtLink></div>
    </section>
  </div>
</template>
