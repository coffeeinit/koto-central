<script setup lang="ts">
import { Activity, Boxes, Cpu, LayoutDashboard, Moon, Server, Sun, Layers3 } from 'lucide-vue-next'
import { onMounted, onUnmounted, ref } from 'vue'

const route = useRoute()
const { refreshAll, health, images, jobs } = useRunner()
const pageError = ref('')
const dark = ref(true)
let timer: ReturnType<typeof setInterval> | undefined

const nav = [
  { label: 'Overview', to: '/', icon: LayoutDashboard },
  { label: 'Registry images', to: '/images', icon: Boxes },
  { label: 'MicroVMs', to: '/vms', icon: Server },
  { label: 'Replica sets', to: '/replicas', icon: Layers3 },
  { label: 'Activity', to: '/jobs', icon: Activity },
]

function titleFor(path: string) {
  if (path.startsWith('/vms/')) return 'MicroVM details'
  return nav.find(item => item.to === path)?.label || 'MicroVM Runner'
}

function setTheme(value: boolean) {
  dark.value = value
  document.documentElement.classList.toggle('dark', value)
  localStorage.setItem('mvm-runner-theme', value ? 'dark' : 'light')
}

onMounted(() => {
  setTheme(localStorage.getItem('mvm-runner-theme') !== 'light')
  void refreshAll().catch(error => { pageError.value = error instanceof Error ? error.message : 'Unable to reach the runner API' })
  timer = setInterval(() => {
    void refreshAll().catch(error => { pageError.value = error instanceof Error ? error.message : 'Runner API unavailable' })
  }, 3000)
})

onUnmounted(() => { if (timer) clearInterval(timer) })
</script>

<template>
  <div class="min-h-screen bg-[#f5f7fb] text-slate-900 transition-colors dark:bg-[#0a101a] dark:text-slate-100 lg:flex">
    <aside class="hidden w-64 shrink-0 flex-col border-r border-slate-200 bg-white px-4 py-5 dark:border-slate-800 dark:bg-[#0d1521] lg:flex">
      <NuxtLink to="/" class="flex items-center gap-3 px-2">
        <span class="grid h-10 w-10 place-items-center rounded-xl bg-blue-600 text-white shadow-lg shadow-blue-950/20"><Cpu class="h-5 w-5" /></span>
        <span><b class="block text-sm tracking-tight">MicroVM Runner</b><small class="mt-0.5 block text-[10px] uppercase tracking-[.16em] text-slate-500">Image runtime</small></span>
      </NuxtLink>
      <div class="mb-2 mt-10 px-3 text-[10px] font-semibold uppercase tracking-[.18em] text-slate-400">Workspace</div>
      <nav class="space-y-1" aria-label="Main navigation">
        <NuxtLink v-for="item in nav" :key="item.to" :to="item.to" class="nav-link" :class="route.path === item.to || route.path.startsWith(item.to + '/') ? 'nav-active' : ''">
          <component :is="item.icon" class="h-4 w-4" /><span class="flex-1">{{ item.label }}</span>
          <span v-if="item.to === '/images'" class="text-[10px] tabular-nums">{{ images.length }}</span>
        </NuxtLink>
      </nav>
      <div class="mt-auto rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-900/60">
        <div class="flex items-center gap-2 text-xs font-semibold"><span class="h-2 w-2 rounded-full" :class="health?.mode === 'kvm' ? 'bg-emerald-500' : 'bg-amber-500'" />{{ health?.mode === 'kvm' ? 'Host ready' : 'Host needs setup' }}</div>
        <p class="mt-1 text-[11px] text-slate-500">Firecracker · {{ health?.cpu_cores || '–' }} host CPUs</p>
      </div>
      <div class="px-3 pt-4 text-[10px] text-slate-400">Pull · store · run</div>
    </aside>

    <div class="min-w-0 flex-1">
      <header class="sticky top-0 z-30 border-b border-slate-200 bg-white/90 backdrop-blur dark:border-slate-800 dark:bg-[#0d1521]/90">
        <div class="flex h-14 items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
          <div class="flex min-w-0 items-center gap-2 text-sm font-semibold"><Cpu class="h-4 w-4 shrink-0 text-blue-600 lg:hidden" /><span class="truncate">{{ titleFor(route.path) }}</span></div>
          <div class="flex items-center gap-2">
            <span class="hidden text-xs text-slate-500 sm:inline">{{ jobs.filter(job => job.status === 'running').length }} active jobs</span>
            <button class="icon-button" type="button" :aria-label="dark ? 'Switch to light theme' : 'Switch to dark theme'" @click="setTheme(!dark)"><Sun v-if="dark" class="h-4 w-4" /><Moon v-else class="h-4 w-4" /></button>
          </div>
        </div>
        <nav class="flex gap-1 overflow-x-auto border-t border-slate-100 px-3 py-2 dark:border-slate-800 lg:hidden" aria-label="Mobile navigation">
          <NuxtLink v-for="item in nav" :key="item.to" :to="item.to" class="mobile-nav-link" :class="route.path === item.to || route.path.startsWith(item.to + '/') ? 'nav-active' : ''"><component :is="item.icon" class="h-3.5 w-3.5" />{{ item.label }}</NuxtLink>
        </nav>
      </header>

      <main class="mx-auto w-full max-w-[1500px] space-y-5 px-4 py-5 sm:px-6 lg:px-8 lg:py-7">
        <div v-if="pageError" class="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">{{ pageError }}</div>
        <NuxtPage />
      </main>
      <footer class="mx-auto max-w-[1500px] px-4 pb-6 text-[11px] text-slate-400 sm:px-6 lg:px-8">MicroVM Runner · self-hosted Firecracker image runtime</footer>
    </div>
  </div>
</template>
