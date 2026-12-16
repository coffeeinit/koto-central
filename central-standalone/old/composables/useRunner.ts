export interface RunnerImage {
  name: string
  path: string
  size: number
  kernel_path?: string
  kernel_size?: number
  architecture?: string
  ref?: string
  source?: string
  manifest_digest?: string
  artifact: boolean
  exists: boolean
}

export interface RunnerVM {
  id: string
  name: string
  image: string
  vcpu: number
  mem_mb: number
  status: string
  pid?: number
  ip?: string
  tap?: string
  forwards?: { id: string; host_port: number; guest_port: number; proto: string }[]
  snapshots?: { id: string; name: string; created_at: string }[]
  created_at: string
  updated_at: string
}

export interface RunnerJob {
  id: string
  kind: string
  status: 'running' | 'ok' | 'error'
  message?: string
  error?: string
  created_at: string
  updated_at: string
}

export interface HostHealth {
  mode: string
  firecracker?: string
  kvm: boolean
  cpu_cores: number
  disk_free_mb?: number
  problems: string[]
}

export interface RunnerReplicaSet {
  id: string
  name: string
  image: string
  replicas: number
  vcpu: number
  mem_mb: number
  lb_port?: number
  vm_ids?: string[]
  status: string
  created_at: string
  updated_at: string
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  headers.set('Accept', 'application/json')
  if (init.body && !(init.body instanceof FormData)) headers.set('Content-Type', 'application/json')
  const response = await fetch(path, { ...init, headers, cache: 'no-store', credentials: 'same-origin' })
  const result = await response.json().catch(() => ({})) as T & { error?: string }
  if (!response.ok) throw new Error(result.error || `Request failed (${response.status})`)
  return result
}

export function useRunner() {
  const images = useState<RunnerImage[]>('runner-images', () => [])
  const vms = useState<RunnerVM[]>('runner-vms', () => [])
  const jobs = useState<RunnerJob[]>('runner-jobs', () => [])
  const health = useState<HostHealth | null>('runner-health', () => null)
  const replicasets = useState<RunnerReplicaSet[]>('runner-replicasets', () => [])

  async function refreshAll() {
    const [imageList, vmList, jobList, host, replicaList] = await Promise.all([
      request<RunnerImage[]>('/api/images'),
      request<RunnerVM[]>('/api/vms'),
      request<RunnerJob[]>('/api/jobs'),
      request<HostHealth>('/api/health'),
      request<RunnerReplicaSet[]>('/api/replicasets'),
    ])
    images.value = imageList
    vms.value = vmList
    jobs.value = jobList
    health.value = host
    replicasets.value = replicaList || []
  }

  return { images, vms, jobs, health, replicasets, refreshAll, request }
}

export function formatBytes(value?: number): string {
  let bytes = Number(value) || 0
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let unit = 0
  while (bytes >= 1024 && unit < units.length - 1) {
    bytes /= 1024
    unit++
  }
  return `${bytes.toFixed(unit && bytes < 10 ? 1 : 0)} ${units[unit]}`
}
