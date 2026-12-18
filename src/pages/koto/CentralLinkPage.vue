<script setup lang="ts">
import { Button, ScrollArea } from 'frappe-ui'
import { ref } from 'vue'
import LinkSettingsForm from '@/components/settings/forms/LinkSettingsForm.vue'

const linkForm = ref<InstanceType<typeof LinkSettingsForm> | null>(null)
</script>

<template>
	<ScrollArea class="h-full">
		<div class="mx-auto w-full max-w-5xl px-3 pb-10 pt-3 md:px-4 md:pt-4 lg:pt-8">
			<Teleport defer to="#header-actions">
				<Button
					variant="outline"
					icon-left="lucide-key-round"
					label="Generate Central Token"
					@click="linkForm?.openNewToken()"
				/>
				<Button
					variant="solid"
					icon-left="lucide-plus"
					label="Link Host"
					@click="linkForm?.openAddHost()"
				/>
			</Teleport>

			<div class="mb-6 space-y-1">
				<h1 class="text-xl-semibold text-ink-gray-9">Central & CLI Link</h1>
				<p class="text-p-sm text-ink-gray-6">
					Pair your <span class="font-mono">koto</span> CLI with Koto Central in both directions — generate a Central token for <span class="font-mono">koto login</span>, or register a local/remote Koto host daemon URL and token.
				</p>
			</div>

			<LinkSettingsForm ref="linkForm" />
		</div>
	</ScrollArea>
</template>
