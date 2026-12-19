import { nextTick } from 'vue'
import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router'
import { useAuth } from '@/composables/useAuth'
import { useSession } from '@/composables/useSession'
import { fetchBillingSetup } from '@/data/billingSetup'
import { rememberFirstTouch } from '@/lib/attribution'
import {
	carriedQuery,
	productOnboarding,
	signInDestination,
} from '@/lib/authRedirect'
import { features } from '@/lib/features'
import { __ } from '@/lib/translate'

const routes: RouteRecordRaw[] = [
	{
		path: '/login',
		name: 'Login',
		component: () => import('@/pages/auth/LoginPage.vue'),
		meta: { public: true },
	},
	{
		path: '/signup',
		redirect: '/login',
	},
	{
		path: '/verify',
		redirect: '/login',
	},
	{
		// Emailed invitation link, open to guests and signed-in users.
		path: '/join/:token',
		name: 'JoinTeam',
		redirect: '/login',
	},
	{
		path: '/onboarding/site',
		name: 'OnboardingSite',
		component: () => import('@/pages/onboarding/SiteNamePage.vue'),
	},
	{
		// No name in the path: the site's address follows from a machine that does not
		// exist yet, so the wait asks about the team instead.
		path: '/onboarding/provisioning',
		name: 'OnboardingProvisioning',
		component: () => import('@/pages/onboarding/SiteReadyPage.vue'),
	},
	{
		path: '/github/connect/:attempt?',
		name: 'ConnectGitHub',
		component: () => import('@/pages/github/ConnectGitHubPage.vue'),
	},
	// authenticated routes -> AppShell
	{
		path: '/',
		component: () => import('@/layouts/AppShell.vue'),
		children: [
			{ path: '', redirect: '/overview' },
			{ path: 'home', redirect: '/overview' },
			{
				path: 'overview',
				name: 'Overview',
				component: () => import('@/pages/cluster/OverviewPage.vue'),
				meta: { title: 'Overview' },
			},
			{
				path: 'groups',
				name: 'Groups',
				component: () => import('@/pages/cluster/GroupsPage.vue'),
				meta: { title: 'VM Groups' },
			},
			{
				path: 'projects',
				name: 'Projects',
				component: () => import('@/pages/cluster/ProjectsPage.vue'),
				meta: { title: 'Projects' },
			},
			{
				path: 'events',
				name: 'Events',
				component: () => import('@/pages/cluster/EventsPage.vue'),
				meta: { title: 'Events & Commands' },
			},
			{
				path: 'cluster-settings',
				name: 'ClusterSettings',
				component: () => import('@/pages/cluster/ClusterSettingsPage.vue'),
				meta: { title: 'Cluster Settings' },
			},
			{
				// Nodes are machines grouped by region. VMs have their own
				// flat list page because one node holds many VMs.
				path: 'nodes',
				name: 'Nodes',
				component: () => import('@/pages/servers/NodesPage.vue'),
				meta: { title: 'Nodes' },
			},
			{ path: 'servers', redirect: '/nodes' },
			{
				path: 'nodes/:id/:tab(overview|vms|metrics|logs|events|settings)?',
				name: 'Node',
				component: () => import('@/pages/servers/NodePage.vue'),
				meta: { title: 'Nodes' },
			},
			{
				path: 'vms',
				name: 'VirtualMachines',
				component: () => import('@/pages/servers/VmsPage.vue'),
				meta: { title: 'Virtual Machines' },
			},
			{
				path: 'snapshots',
				name: 'Snapshots',
				component: () => import('@/pages/servers/SnapshotsPage.vue'),
				meta: { title: 'Snapshots & Checkpoints' },
			},
			{ path: 'servers/snapshots', redirect: '/snapshots' },
			{
				path: 'images',
				name: 'Images',
				component: () => import('@/pages/koto/ImagesPage.vue'),
				meta: { title: 'Images & Kernels' },
			},
			{
				path: 'volumes',
				name: 'Volumes',
				component: () => import('@/pages/koto/VolumesPage.vue'),
				meta: { title: 'Volumes' },
			},
			{
				path: 'networks',
				name: 'Networks',
				component: () => import('@/pages/koto/NetworksPage.vue'),
				meta: { title: 'Networking' },
			},
			{
				path: 'presets',
				name: 'Presets',
				component: () => import('@/pages/koto/PresetsPage.vue'),
				meta: { title: 'Presets & Apply' },
			},
			{
				path: 'registry',
				name: 'Registry',
				component: () => import('@/pages/koto/RegistryPage.vue'),
				meta: { title: 'Registry' },
			},
			{
				path: 'build',
				name: 'Build',
				component: () => import('@/pages/koto/BuildPage.vue'),
				meta: { title: 'Build & Compose' },
			},
			{
				path: 'operations',
				name: 'Operations',
				component: () => import('@/pages/koto/OperationsPage.vue'),
				meta: { title: 'Operations' },
			},
			{
				path: 'host',
				name: 'Host',
				component: () => import('@/pages/koto/HostSystemPage.vue'),
				meta: { title: 'System / About' },
			},
			{
				path: 'link',
				name: 'CentralLink',
				component: () => import('@/pages/koto/CentralLinkPage.vue'),
				meta: { title: 'Tokens & Pairing' },
			},
			{
				path: 'vms/new',
				name: 'NewServer',
				component: () => import('@/pages/servers/NewServerPage.vue'),
				meta: { title: 'New VM' },
			},
			{ path: 'servers/new', redirect: '/vms/new' },
			{
				// VM detail lives under /vms. /nodes is the Nodes list.
				path: 'vms/:id/:tab(overview|console|logs|metrics|snapshots|network|events|settings|firecracker|storage|networking|access|activity)?',
				name: 'Server',
				component: () => import('@/pages/servers/ServerPage.vue'),
				meta: { title: 'Virtual Machines' },
			},
			{
				// Old VM detail links keep working.
				path: 'servers/:id/:tab(overview|console|logs|metrics|snapshots|network|events|settings|firecracker|storage|networking|access|activity)?',
				redirect: (to) => ({
					path: `/vms/${to.params.id}${to.params.tab ? `/${to.params.tab}` : ''}`,
					query: to.query,
				}),
			},
			{
				path: 'llm',
				redirect: '/nodes',
			},
			{
				path: 'object-storage',
				redirect: '/volumes',
			},
			{
				path: 'object-storage/:name',
				redirect: '/volumes',
			},
			{
				path: 'billing',
				name: 'Billing',
				redirect: '/overview',
			},
			{
				path: 'billing/subscriptions',
				name: 'BillingSubscriptions',
				redirect: '/overview',
			},
			{
				path: 'billing/invoices',
				name: 'BillingInvoices',
				redirect: '/overview',
			},
			{
				path: 'billing/payments',
				name: 'BillingPayments',
				redirect: '/overview',
			},
			{ path: 'affiliate', redirect: '/overview' },
			{ path: 'settings', redirect: '/cluster-settings' },
			// Mobile opens each settings tab as its own page — no dialog on a
			// phone. Desktop reaches the same tabs through the settings dialog,
			// but these routes stay valid there (deep links, browser Back).
			{ path: 'settings/:tab', redirect: '/cluster-settings' },
			{ path: 'team', redirect: '/overview' },
			// Members + roles share one tabbed page. Settings fold into this surface
			// (rename beside the title, transfer on member rows, delete in team menu).
			// /team/roles and /team/settings stay as aliases.
			{ path: 'team/members', redirect: '/overview' },
			{ path: 'team/roles', redirect: '/overview' },
			{ path: 'team/settings', redirect: '/overview' },
			{ path: ':pathMatch(.*)*', redirect: '/overview' },
		],
	},
]

export const router = createRouter({
	history: createWebHistory('/dashboard/'),
	routes,
})

// Route pairs that animate, keyed by the name their CSS selects on (see style.css).
const ROUTE_TRANSITIONS: Record<string, string> = {
	'Servers>Server': 'server-open',
	'Server>Servers': 'server-open-back',
	'Servers>NewServer': 'server-create',
	'NewServer>Servers': 'server-create-back',
	// A finished creation opens its server the same way the list does.
	'NewServer>Server': 'server-open',
	'OnboardingSite>OnboardingProvisioning': 'auth-step',
}

// The list layout of Servers has no map card to morph, so New server slides in as a
// page instead. Its names must not start with "server-create", or the map rules match.
const LIST_LAYOUT_TRANSITIONS: Record<string, string> = {
	'server-create': 'server-list-create',
	'server-create-back': 'server-list-create-back',
}

// Set when leaving Servers, so Cancel on New server reverses the way it came.
let isFleetMapLayout = true

function getRouteTransition(key: string): string | undefined {
	if (key === 'Servers>NewServer')
		isFleetMapLayout = Boolean(document.querySelector('.vt-server-map'))

	const transition = ROUTE_TRANSITIONS[key]
	if (!transition || isFleetMapLayout) return transition
	return LIST_LAYOUT_TRANSITIONS[transition] ?? transition
}

router.beforeResolve((to, from) => {
	const transition = getRouteTransition(
		`${String(from.name)}>${String(to.name)}`,
	)
	if (!document.startViewTransition || !transition) return

	const root = document.documentElement
	root.dataset.routeTransition = transition
	return new Promise<void>((resolve) => {
		const viewTransition = document.startViewTransition(
			() =>
				new Promise<void>((rendered) => {
					const stop = router.afterEach(() => {
						stop()
						nextTick(rendered)
					})

					resolve()
				}),
		)
		viewTransition.finished.finally(() => delete root.dataset.routeTransition)
	})
})

router.beforeEach(async (to) => {
	const { isGuest, ensureSessionHydrated } = useAuth()
	await ensureSessionHydrated()
	const productSignup = Boolean(carriedQuery(to.query).product)

	if (to.meta.public) {
		if (isGuest.value) rememberFirstTouch(to.query)
		if (isGuest.value || to.meta.allowSignedIn) return true
		// Logged in but on an auth page, such as browser-Back after verifying: go where sign-in would.
		const onboarding = productOnboarding(to.query)
		if (onboarding) return onboarding

		const destination = signInDestination(to.query)
		if (destination.startsWith('/dashboard/'))
			return destination.slice('/dashboard'.length)
		// Central's mailbox sign-in callback is a server route, not a console page.
		window.location.replace(destination)
		return false
	}

	if (isGuest.value) {
		return {
			path: '/login',
			query: { 'redirect-to': `/dashboard${to.fullPath}` },
		}
	}

	// A route behind a disabled feature flag doesn't exist for this session.
	// `feature` may name one flag or several; any one off redirects away.
	if (to.meta.feature) {
		const required = Array.isArray(to.meta.feature)
			? to.meta.feature
			: [to.meta.feature]
		if (required.some((flag) => !features[flag as keyof typeof features]))
			return '/nodes'
	}

	if (to.path.startsWith('/onboarding') && !productSignup) return '/nodes'

	// Warm the billing-profile completeness cache for the active team, non-blocking
	// (mirrors the legacy guard): money-moving actions gate on it via
	// useBillingSetup.requireSetup, but navigation stays open. Never redirects.
	const { activeTeam } = useSession()
	if (activeTeam.value) void fetchBillingSetup(activeTeam.value)

	return true
})
