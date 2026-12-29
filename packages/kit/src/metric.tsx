import ArrowDownRight from "lucide-solid/icons/arrow-down-right"
import ArrowUpRight from "lucide-solid/icons/arrow-up-right"
import { createMemo, createUniqueId, Show, type JSX } from "solid-js"
import { cx } from "./recipes.ts"

export type MetricTileProps = {
  label: string
  value: string
  unit?: string
  /** Change against the previous period, as shown ("12%"). */
  delta?: { text: string; direction: "up" | "down"; good: boolean }
  /** Points of a sparkline under the value. */
  series?: ReadonlyArray<number>
  /** Words for the trend, read instead of the chart. */
  seriesLabel?: string
  class?: string
}

/** A number with its label, change and trend. Tiles sit in one layered card, divided by rules. */
export const MetricTile = (props: MetricTileProps) => (
  <div class={cx("flex min-w-0 flex-col gap-1 p-4", props.class)}>
    <p class="truncate text-xs text-fg-subtle">{props.label}</p>
    {/* A value keeps its unit on its line ("65.1 kB"); short of room, the unit wraps under it. */}
    <p class="flex flex-wrap items-baseline gap-x-1">
      <span class="text-2xl font-semibold whitespace-nowrap text-fg-strong tabular-nums">
        {props.value}
      </span>
      <Show when={props.unit}>
        <span class="text-base text-fg-subtle">{props.unit}</span>
      </Show>
    </p>
    <Show when={props.delta}>
      {(delta) => (
        <p
          class={cx(
            "flex items-center gap-0.5 text-xs font-medium",
            delta().good ? "text-success" : "text-danger",
          )}
        >
          {delta().direction === "up" ? (
            <ArrowUpRight size={12} aria-hidden="true" />
          ) : (
            <ArrowDownRight size={12} aria-hidden="true" />
          )}
          {delta().text}
        </p>
      )}
    </Show>
    <Show when={props.series}>
      {(series) => (
        <Sparkline
          points={series()}
          label={props.seriesLabel ?? props.label}
          class="mt-2 h-8 w-full"
        />
      )}
    </Show>
  </div>
)

/**
 * Metric tiles divided by 1 px rules: four in a row, two by two below 1024 px. Three share the row,
 * and an odd last tile takes the whole row under two, so no empty grey cell is left.
 */
export const MetricGroup = (props: { children: JSX.Element; class?: string }) => (
  <div
    class={cx(
      "grid grid-cols-2 gap-px overflow-hidden rounded-lg bg-hairline *:bg-surface lg:grid-cols-4",
      "*:last:odd:col-span-2 lg:*:last:odd:col-span-1 lg:has-[>:last-child:nth-child(3)]:grid-cols-3",
      props.class,
    )}
  >
    {props.children}
  </div>
)

export type SparklineProps = {
  points: ReadonlyArray<number>
  /** What the line shows, for screen readers. */
  label: string
  /** One of the five series colours. */
  series?: 1 | 2 | 3 | 4 | 5
  class?: string
}

const strokes = ["text-chart-1", "text-chart-2", "text-chart-3", "text-chart-4", "text-chart-5"]

/** An area sparkline with a light fill, scaled to its box. */
export const Sparkline = (props: SparklineProps) => {
  const id = createUniqueId()
  const path = createMemo(() => {
    const points = props.points
    if (points.length < 2) return { line: "", area: "" }
    const min = Math.min(...points)
    const span = Math.max(...points) - min || 1
    const coords = points.map((point, index) => [
      (index / (points.length - 1)) * 100,
      30 - ((point - min) / span) * 28 - 1,
    ])
    const line = coords
      .map(([x, y], index) => `${index === 0 ? "M" : "L"}${x?.toFixed(2)} ${y?.toFixed(2)}`)
      .join(" ")
    return { line, area: `${line} L100 32 L0 32 Z` }
  })
  return (
    <svg
      viewBox="0 0 100 32"
      preserveAspectRatio="none"
      role="img"
      aria-label={props.label}
      class={cx(strokes[(props.series ?? 1) - 1], props.class)}
    >
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stop-color="currentColor" stop-opacity="0.18" />
          <stop offset="1" stop-color="currentColor" stop-opacity="0" />
        </linearGradient>
      </defs>
      <path d={path().area} fill={`url(#${id})`} />
      <path
        d={path().line}
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        vector-effect="non-scaling-stroke"
      />
    </svg>
  )
}
