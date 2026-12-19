import { computed, readonly, ref } from 'vue'

export interface AuthSessionState {
	signed_in: boolean
	user: string | null
	url: string
	detected_url: string
	configured: boolean
	setup_available: boolean
	username?: string
	must_change_password?: boolean
	default_credentials?: boolean
	csrf_token: string | null
}

const currentUser = ref<string | null>(bootUser())
const connectedUrl = ref<string>('')
const detectedUrl = ref<string>(
	typeof window !== 'undefined' ? window.location.origin : '',
)
const configured = ref<boolean>(true)
const setupAvailable = ref<boolean>(false)
const mustChangePassword = ref<boolean>(false)
const defaultCredentials = ref<boolean>(false)
const sessionHydrated = ref<boolean>(false)

let pendingHydration: Promise<AuthSessionState> | null = null

export function useAuth() {
	return {
		currentUser: readonly(currentUser),
		connectedUrl: readonly(connectedUrl),
		detectedUrl: readonly(detectedUrl),
		configured: readonly(configured),
		setupAvailable: readonly(setupAvailable),
		mustChangePassword: readonly(mustChangePassword),
		defaultCredentials: readonly(defaultCredentials),
		sessionHydrated: readonly(sessionHydrated),
		isLoggedIn: computed(() => currentUser.value !== null),
		isGuest: computed(() => currentUser.value === null),
		ensureSessionHydrated,
		enterSession,
		logout,
	}
}

export async function ensureSessionHydrated(
	force = false,
): Promise<AuthSessionState> {
	if (sessionHydrated.value && !force) {
		return {
			signed_in: currentUser.value !== null,
			user: currentUser.value,
			url: connectedUrl.value,
			detected_url: detectedUrl.value,
			configured: configured.value,
			setup_available: setupAvailable.value,
			must_change_password: mustChangePassword.value,
			default_credentials: defaultCredentials.value,
			csrf_token: window.csrf_token ?? null,
		}
	}
	if (pendingHydration && !force) return pendingHydration

	pendingHydration = fetch('/api/koto/auth/session', {
		credentials: 'include',
		headers: { Accept: 'application/json' },
	})
		.then(async (res) => {
			if (!res.ok) throw new Error(`HTTP ${res.status}`)
			const data = (await res.json()) as AuthSessionState
			connectedUrl.value = data.url || data.detected_url || window.location.origin
			detectedUrl.value = data.detected_url || window.location.origin
			configured.value = Boolean(data.configured)
			setupAvailable.value = Boolean(data.setup_available)
			mustChangePassword.value = Boolean(data.must_change_password)
			defaultCredentials.value = Boolean(data.default_credentials)

			if (data.signed_in && data.user) {
				window.user = data.user
				window.csrf_token = data.csrf_token || 'koto-session'
				currentUser.value = data.user
			} else {
				window.user = undefined
				window.csrf_token = undefined
				currentUser.value = null
			}
			sessionHydrated.value = true
			return data
		})
		.catch(() => {
			sessionHydrated.value = true
			const fallbackUrl =
				typeof window !== 'undefined' ? window.location.origin : ''
			return {
				signed_in: currentUser.value !== null,
				user: currentUser.value,
				url: connectedUrl.value || fallbackUrl,
				detected_url: detectedUrl.value || fallbackUrl,
				configured: configured.value,
				setup_available: setupAvailable.value,
				csrf_token: window.csrf_token ?? null,
			}
		})
		.finally(() => {
			pendingHydration = null
		})

	return pendingHydration
}

/** Take on a session a URL+secret sign-in or setup call just opened. */
function enterSession(user: string, csrfToken: string, url?: string): void {
	window.csrf_token = csrfToken
	window.user = user
	currentUser.value = user
	if (url) connectedUrl.value = url
	configured.value = true
	setupAvailable.value = false
	sessionHydrated.value = true
}

async function logout(): Promise<void> {
	await fetch('/api/koto/auth/logout', {
		method: 'POST',
		credentials: 'include',
		headers: {
			'Content-Type': 'application/json',
			'X-Requested-With': 'XMLHttpRequest',
		},
	})
	currentUser.value = null
	window.user = undefined
	window.csrf_token = undefined
}

function bootUser(): string | null {
	return typeof window !== 'undefined' && window.user && window.user !== 'Guest'
		? window.user
		: null
}
