import { onMounted, onUnmounted } from 'vue'
import { kotoApi } from '@/api/kotoV1'

// Watch updates instead of fast polling. The client long-polls
// GET /watch?since=<rev> for up to 25 seconds. Central returns at once
// when the state revision moves, and the page reloads its data then.
// A failed watch backs off for two seconds and retries.
export function useCentralWatch(onChange: () => void | Promise<void>) {
	let stopped = false
	let revision: number | null = null
	let timer: ReturnType<typeof setTimeout> | undefined

	async function loop() {
		while (!stopped) {
			try {
				const query =
					revision === null ? '?wait=0' : `?since=${revision}&wait=25`
				const data = await kotoApi<{
					revision: number
					changed: boolean
					keys: string[]
				}>(`/watch${query}`)
				const moved = revision !== null && data.changed
				revision = data.revision
				if (moved && !stopped) await onChange()
			} catch {
				if (stopped) return
				await new Promise((resolve) => {
					timer = setTimeout(resolve, 2000)
				})
			}
		}
	}

	onMounted(() => {
		void loop()
	})
	onUnmounted(() => {
		stopped = true
		if (timer) clearTimeout(timer)
	})
}
