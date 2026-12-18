<script setup lang="ts">
interface AuthShellProps {
	step?: number
	steps?: number
	showProgress?: boolean
}

withDefaults(defineProps<AuthShellProps>(), {
	step: 1,
	steps: 4,
	showProgress: false,
})
</script>

<template>
	<main class="flex min-h-screen flex-col bg-surface-base px-4">
		<section class="mx-auto w-full max-w-[384px] flex-1 pb-12 pt-16 sm:pt-24">
			<div
				v-if="showProgress"
				class="vt-auth-progress mb-12 flex gap-2"
				aria-label="Setup progress"
			>
				<span
					v-for="index in steps"
					:key="index"
					class="h-1 flex-1 rounded-4"
					:class="index <= step ? 'bg-surface-gray-6' : 'bg-surface-gray-3'"
				/>
			</div>

			<div class="vt-auth-step">
				<slot />
			</div>
		</section>

		<footer class="flex items-center justify-center gap-2 py-8">
			<span
				class="grid size-6 place-items-center rounded-4 bg-surface-gray-7 text-xs font-semibold text-ink-white"
				aria-hidden="true"
			>
				K
			</span>
			<span class="text-base-semibold text-ink-gray-8">Koto Cloud</span>
		</footer>
	</main>
</template>
