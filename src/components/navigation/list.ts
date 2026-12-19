import { type Component, computed, defineAsyncComponent } from 'vue'
import { useCapabilities } from '@/composables/useCapabilities'
import { useIsMobile } from '@/composables/useIsMobile'
import { openSearch } from '@/composables/useSearch'

const NotificationsPanel = defineAsyncComponent(
	() => import('@/components/notifications/NotificationsPanel.vue'),
)

type SidebarItem = {
	label: string
	icon: string
	to?: string
	condition?: boolean
	class?: string
	onClick?: () => void
	component?: Component
	/** Display combo, e.g. `Mod+K`. */
	shortcut?: string
}

type SidebarSection = {
	label: string
	collapsible?: boolean
	items: SidebarItem[]
}

export const sidebarSections = computed<SidebarSection[]>(() => {
	const isMobile = useIsMobile()
	const { canViewServers, isMember } = useCapabilities()

	return [
		{
			label: '',
			items: [
				{
					label: 'Search',
					icon: 'lucide-search',
					onClick: openSearch,
					condition: !isMobile.value,
					shortcut: 'Mod+K',
				},
				{
					label: 'Notifications',
					icon: 'lucide-bell',
					condition: isMember.value && !isMobile.value,
					component: NotificationsPanel,
				},
			],
		},

		{
			label: 'Runtime',
			items: [
				{
					label: 'Virtual Machines',
					icon: 'lucide-server',
					to: '/servers',
					condition: canViewServers.value,
				},
				{
					label: 'Images & Kernels',
					icon: 'lucide-layers',
					to: '/images',
					condition: isMember.value,
				},
				{
					label: 'Volumes',
					icon: 'lucide-hard-drive',
					to: '/volumes',
					condition: isMember.value,
				},
				{
					label: 'Networking',
					icon: 'lucide-network',
					to: '/networks',
					condition: isMember.value,
				},
				{
					label: 'Snapshots',
					icon: 'lucide-camera',
					to: '/snapshots',
					condition: isMember.value,
				},
				{
					label: 'Presets & Apply',
					icon: 'lucide-file-code',
					to: '/presets',
					condition: isMember.value,
				},
				{
					label: 'Registry',
					icon: 'lucide-package',
					to: '/registry',
					condition: isMember.value,
				},
				{
					label: 'Build & Compose',
					icon: 'lucide-hammer',
					to: '/build',
					condition: isMember.value,
				},
				{
					label: 'Operations',
					icon: 'lucide-activity',
					to: '/operations',
					condition: isMember.value,
				},
			],
		},

		{
			label: 'Host & Link',
			collapsible: true,
			items: [
				{
					label: 'Host & System',
					icon: 'lucide-cpu',
					to: '/host',
					condition: isMember.value,
				},
				{
					label: 'Central & CLI Link',
					icon: 'lucide-link-2',
					to: '/link',
					condition: isMember.value,
				},
				{
					label: 'Team',
					icon: 'lucide-users',
					to: '/team/members',
					condition: isMember.value,
				},
			],
		},
	]
})
