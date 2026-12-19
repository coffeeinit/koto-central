import { FrappeUI, setConfig, vFocus } from 'frappe-ui'
import { io } from 'socket.io-client'
import { createApp } from 'vue'
import App from '@/App.vue'
import { __ } from '@/lib/translate'
import { router } from '@/router'
import './style.css'

// The new data-fetching composables (useCall/useList) read window.csrf_token —
// injected by central/www/dashboard.py — and POST relative to the served origin,
// so no extra request config is needed beyond the FrappeUI plugin.
const app = createApp(App)
app.use(router)
app.use(FrappeUI)
// The autofocus attribute works once per document, so a page reached in-app uses v-focus.
app.directive('focus', vFocus)
// Templates call __('...') directly; a script imports it from '@/lib/translate'.
app.config.globalProperties.__ = __

if (window.system_timezone) setConfig('systemTimezone', window.system_timezone)
if (window.max_file_size) setConfig('maxFileSize', window.max_file_size)

// Where Socket.IO listens: what Frappe put on the page when it served it, else the
// bench's own `socketio_port`, compiled in by vite.config.ts. Never a guess — a wrong
// port looks exactly like a working app whose live updates silently never arrive.
const socketioPort = window.socketio_port ?? __SOCKETIO_PORT__
// Central has no Socket.IO server. Live updates use the watch long-poll.
// With no port configured, install a no-op socket: consumers keep their
// on/off/emit calls, and no connection or reconnect loop ever starts.
if (!socketioPort) {
	app.config.globalProperties.$socket = {
		connected: false,
		on: () => undefined,
		off: () => undefined,
		emit: () => undefined,
	}
} else {
	const host = window.location.hostname
	const siteName = import.meta.env.DEV ? host : window.site_name
	const port = `:${socketioPort}`
	const protocol = window.location.protocol === 'https:' ? 'https' : 'http'
	app.config.globalProperties.$socket = io(
		`${protocol}://${host}${port}/${siteName}`,
		{ withCredentials: true },
	)
}

if (window.lang) document.documentElement.lang = window.lang

router.isReady().then(() => app.mount('#app'))
