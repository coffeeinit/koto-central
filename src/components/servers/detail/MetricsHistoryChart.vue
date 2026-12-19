<script setup lang="ts">
import { computed } from 'vue'

/**
 * Shared CPU/RAM history chart (VM metrics tab and node metrics tab).
 * Samples carry `ts` (or sampled_at/timestamp/time), `cpu_percent`, and
 * `memory_used_mib` with `memory_total_mib` (or a ready `memory_percent`).
 * Both series plot on a fixed 0-100% axis.
 */
const props = withDefaults(
	defineProps<{
		samples: any[]
		title?: string
		emptyText?: string
	}>(),
	{
		title: 'History (CPU % and memory %)',
		emptyText: 'No metric samples yet. Node heartbeat data fills this chart.',
	},
)

interface Row {
	time: number | null
	cpu: number | null
	memory: number | null
}

function sampleTime(sample: any): number | null {
	const raw = sample?.ts ?? sample?.sampled_at ?? sample?.timestamp ?? sample?.time
	if (typeof raw === 'number' && Number.isFinite(raw)) {
		// Seconds since epoch read as milliseconds would land in 1970.
		return raw < 1e12 ? raw * 1000 : raw
	}
	if (typeof raw === 'string' && raw) {
		const parsed = Date.parse(raw.replace(' ', 'T'))
		return Number.isFinite(parsed) ? parsed : null
	}
	return null
}

function percent(value: unknown): number | null {
	const number = Number(value)
	if (value == null || !Number.isFinite(number)) return null
	return Math.min(100, Math.max(0, number))
}

const rows = computed<Row[]>(() =>
	(props.samples ?? [])
		.map((sample) => {
			const memoryPercent =
				sample?.memory_percent ??
				(sample?.memory_used_mib != null && sample?.memory_total_mib
					? (Number(sample.memory_used_mib) / Number(sample.memory_total_mib)) * 100
					: null)
			return {
				time: sampleTime(sample),
				cpu: percent(sample?.cpu_percent),
				memory: percent(memoryPercent),
			}
		})
		.filter((row) => row.cpu !== null || row.memory !== null)
		.sort((a, b) => (a.time ?? 0) - (b.time ?? 0)),
)

// Plot geometry: y axis labels sit left of x=44, time labels under y=188.
const LEFT = 44
const RIGHT = 628
const TOP = 12
const BOTTOM = 188
const Y_TICKS = [0, 25, 50, 75, 100]

const timeSpan = computed(() => {
	const times = rows.value
		.map((row) => row.time)
		.filter((time): time is number => time !== null)
	if (times.length < 2) return null
	const start = Math.min(...times)
	const end = Math.max(...times)
	return end > start ? { start, end } : null
})

function xFor(row: Row, index: number): number {
	if (timeSpan.value && row.time !== null) {
		const { start, end } = timeSpan.value
		return LEFT + ((row.time - start) / (end - start)) * (RIGHT - LEFT)
	}
	const last = Math.max(1, rows.value.length - 1)
	return LEFT + (index / last) * (RIGHT - LEFT)
}

function yFor(value: number): number {
	return BOTTOM - (value / 100) * (BOTTOM - TOP)
}

function seriesPoints(key: 'cpu' | 'memory'): string {
	const points = rows.value
		.map((row, index) => ({ row, index }))
		.filter(({ row }) => row[key] !== null)
	if (points.length < 2) return ''
	return points
		.map(({ row, index }) => `${xFor(row, index).toFixed(1)},${yFor(row[key] as number).toFixed(1)}`)
		.join(' ')
}

const cpuPoints = computed(() => seriesPoints('cpu'))
const memoryPoints = computed(() => seriesPoints('memory'))
const hasChart = computed(
	() => rows.value.length >= 2 && (!!cpuPoints.value || !!memoryPoints.value),
)

function currentValue(key: 'cpu' | 'memory'): string {
	for (let index = rows.value.length - 1; index >= 0; index--) {
		const value = rows.value[index][key]
		if (value !== null) return `${Math.round(value)}%`
	}
	return '—'
}

const currentCpu = computed(() => currentValue('cpu'))
const currentMemory = computed(() => currentValue('memory'))

const lastSampleLabel = computed(() => {
	const times = rows.value
		.map((row) => row.time)
		.filter((time): time is number => time !== null)
	if (!times.length) return ''
	return new Date(Math.max(...times)).toLocaleString([], {
		day: 'numeric',
		month: 'short',
		hour: '2-digit',
		minute: '2-digit',
	})
})

const xTicks = computed(() => {
	if (!timeSpan.value) return []
	const { start, end } = timeSpan.value
	const multiDay = end - start > 36 * 60 * 60 * 1000
	return [0, 0.25, 0.5, 0.75, 1].map((fraction) => {
		const time = start + fraction * (end - start)
		const date = new Date(time)
		const label = multiDay
			? date.toLocaleString([], {
					day: 'numeric',
					month: 'short',
					hour: '2-digit',
					minute: '2-digit',
				})
			: date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
		return {
			x: LEFT + fraction * (RIGHT - LEFT),
			label,
			anchor: fraction === 0 ? 'start' : fraction === 1 ? 'end' : 'middle',
		}
	})
})
</script>

<template>
	<div>
		<div class="flex flex-wrap items-center gap-x-3 gap-y-2">
			<p class="mr-auto text-base-medium text-ink-gray-8">{{ title }}</p>
			<span
				class="inline-flex items-center gap-1.5 rounded-full border border-outline-gray-2 px-2.5 py-1 text-p-xs text-ink-gray-7"
			>
				<span class="size-2 rounded-full" style="background: #2563eb" aria-hidden="true" />
				CPU
				<b class="tabular-nums text-ink-gray-9">{{ currentCpu }}</b>
			</span>
			<span
				class="inline-flex items-center gap-1.5 rounded-full border border-outline-gray-2 px-2.5 py-1 text-p-xs text-ink-gray-7"
			>
				<span class="size-2 rounded-full" style="background: #16a34a" aria-hidden="true" />
				RAM
				<b class="tabular-nums text-ink-gray-9">{{ currentMemory }}</b>
			</span>
		</div>

		<svg
			v-if="hasChart"
			viewBox="0 0 640 216"
			class="mt-2 w-full text-ink-gray-5"
			role="img"
			:aria-label="`${title}. Current CPU ${currentCpu}, current RAM ${currentMemory}.`"
		>
			<g v-for="tick in Y_TICKS" :key="tick">
				<line
					:x1="LEFT"
					:y1="yFor(tick)"
					:x2="RIGHT"
					:y2="yFor(tick)"
					stroke="currentColor"
					:opacity="tick === 0 ? 0.35 : 0.15"
				/>
				<text
					:x="LEFT - 6"
					:y="yFor(tick) + 3"
					text-anchor="end"
					font-size="10"
					fill="currentColor"
				>
					{{ tick }}%
				</text>
			</g>
			<polyline
				v-if="cpuPoints"
				:points="cpuPoints"
				fill="none"
				stroke="#2563eb"
				stroke-width="2"
				stroke-linejoin="round"
			/>
			<polyline
				v-if="memoryPoints"
				:points="memoryPoints"
				fill="none"
				stroke="#16a34a"
				stroke-width="2"
				stroke-linejoin="round"
			/>
			<text
				v-for="tick in xTicks"
				:key="tick.label + tick.x"
				:x="tick.x"
				y="206"
				:text-anchor="tick.anchor"
				font-size="10"
				fill="currentColor"
			>
				{{ tick.label }}
			</text>
		</svg>
		<div v-else class="mt-2 rounded-6 border border-outline-gray-1 px-4 py-6 text-center">
			<p class="text-p-sm text-ink-gray-7">Not enough metric samples to draw a chart.</p>
			<p class="mt-1 text-p-xs text-ink-gray-5">
				{{ emptyText }} {{ rows.length }} usable
				{{ rows.length === 1 ? 'sample' : 'samples' }} so far; two or more draw the lines.
			</p>
		</div>

		<p class="mt-1 text-p-xs text-ink-gray-5">
			{{ rows.length }} samples
			<span v-if="lastSampleLabel">· last sample {{ lastSampleLabel }}</span>
		</p>
	</div>
</template>
