/**
 * The charts of generated blocks, drawn as SVG in the page with the app's chart colours (light and
 * dark come from the tokens), each with a text description read out as the image's name and a
 * **Show the data** table. Series are told apart by colour and by mark (a line's points have their
 * own shape), so colour is never the only difference.
 */
import { createMemo, createSignal, For, type JSX, onCleanup, Show } from "solid-js"
import { useAssistant } from "./app.tsx"

const COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
  "var(--chart-up)",
]
const MARKS = ["circle", "square", "diamond", "triangle", "circle", "square"] as const

/** The drawing's width before it is measured, and the least it takes. */
const WIDTH = 560
const MIN_WIDTH = 240
const HEIGHT = 220
const PAD = { top: 12, right: 12, bottom: 28, left: 44 }

/** A round step for the axis: 1, 2 or 5 times a power of ten. */
const niceMax = (value: number) => {
  if (!(value > 0)) return 1
  const power = 10 ** Math.floor(Math.log10(value))
  const step = [1, 2, 5, 10].find((candidate) => candidate * power >= value) ?? 10
  return step * power
}

export interface Series {
  readonly name: string
  readonly values: ReadonlyArray<number>
}

const DataTable = (props: {
  readonly title: string
  readonly labels: ReadonlyArray<string>
  readonly series: ReadonlyArray<Series>
  readonly unit: string
}) => {
  const { t, number } = useAssistant()
  return (
    <details class="ai-chart-data">
      <summary>{t("showData")}</summary>
      <div class="ai-table-wrap">
        <table class="ai-table">
          <caption class="ai-sr">{props.title}</caption>
          <thead>
            <tr>
              <th scope="col">{t("label")}</th>
              <For each={props.series}>
                {(series) => (
                  <th scope="col">
                    {props.unit === "" ? series.name : `${series.name} (${props.unit})`}
                  </th>
                )}
              </For>
            </tr>
          </thead>
          <tbody>
            <For each={props.labels}>
              {(label, index) => (
                <tr>
                  <th scope="row">{label}</th>
                  <For each={props.series}>
                    {(series) => {
                      const value = series.values[index()]
                      return (
                        <td class="ai-num">
                          {value === undefined || Number.isNaN(value) ? "" : number(value)}
                        </td>
                      )
                    }}
                  </For>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </div>
    </details>
  )
}

const Mark = (props: {
  readonly kind: (typeof MARKS)[number]
  readonly x: number
  readonly y: number
  readonly color: string
}) => {
  switch (props.kind) {
    case "square":
      return <rect x={props.x - 3.5} y={props.y - 3.5} width="7" height="7" fill={props.color} />
    case "diamond":
      return <path d={`M${props.x} ${props.y - 4.5}l4.5 4.5-4.5 4.5-4.5-4.5z`} fill={props.color} />
    case "triangle":
      return <path d={`M${props.x} ${props.y - 4.5}l4.5 8h-9z`} fill={props.color} />
    default:
      return <circle cx={props.x} cy={props.y} r="3.5" fill={props.color} />
  }
}

/** A bar or line chart of one or more series over `labels`. */
export const Chart = (props: {
  readonly kind: "bar" | "line"
  readonly title: string
  readonly unit: string
  readonly caption: string
  readonly labels: ReadonlyArray<string>
  readonly series: ReadonlyArray<Series>
  readonly renderCaption: (text: string) => JSX.Element
}) => {
  const { t, number } = useAssistant()
  const finite = createMemo(() =>
    props.series.flatMap((series) => series.values.filter((value) => Number.isFinite(value))),
  )
  const top = createMemo(() => niceMax(Math.max(0, ...finite())))
  const bottom = createMemo(() => Math.min(0, ...finite()))
  // Drawn at the width it is shown, so its labels keep their size in a narrow panel.
  const [width, setWidth] = createSignal(WIDTH)
  const observer = new ResizeObserver(([entry]) => {
    if (entry !== undefined) setWidth(Math.max(MIN_WIDTH, Math.round(entry.contentRect.width)))
  })
  onCleanup(() => observer.disconnect())
  const plotWidth = () => width() - PAD.left - PAD.right
  const plotHeight = HEIGHT - PAD.top - PAD.bottom
  const y = (value: number) =>
    PAD.top + plotHeight * (1 - (value - bottom()) / (top() - bottom() || 1))
  const band = () => plotWidth() / Math.max(1, props.labels.length)
  const x = (index: number) => PAD.left + band() * index + band() / 2
  const description = createMemo(() => {
    const parts = props.series.map((series) => {
      const values = series.values.filter((value) => Number.isFinite(value))
      if (values.length === 0) return series.name
      const highest = Math.max(...values)
      const at = props.labels[series.values.indexOf(highest)] ?? ""
      return t("chartSeries", {
        name: series.name,
        low: number(Math.min(...values)),
        high: number(highest),
        at,
      })
    })
    return `${props.title}. ${t(props.kind === "bar" ? "barChartOf" : "lineChartOf", { count: props.labels.length })} ${parts.join("; ")}${props.unit === "" ? "" : ` (${props.unit})`}.`
  })
  const ticks = () => [bottom(), (bottom() + top()) / 2, top()]
  return (
    <figure class="ai-chart" ref={(element) => observer.observe(element)}>
      <figcaption class="ai-chart-title">{props.title}</figcaption>
      <svg
        viewBox={`0 0 ${width()} ${HEIGHT}`}
        role="img"
        aria-label={description()}
        class="ai-chart-svg"
      >
        <For each={ticks()}>
          {(tick) => (
            <g class="ai-chart-grid">
              <line x1={PAD.left} x2={width() - PAD.right} y1={y(tick)} y2={y(tick)} />
              <text x={PAD.left - 6} y={y(tick)} text-anchor="end" dominant-baseline="middle">
                {number(tick)}
              </text>
            </g>
          )}
        </For>
        <For each={props.labels}>
          {(label, index) => (
            <text class="ai-chart-label" x={x(index())} y={HEIGHT - 8} text-anchor="middle">
              {label.length > 12 ? `${label.slice(0, 11)}…` : label}
            </text>
          )}
        </For>
        <Show
          when={props.kind === "bar"}
          fallback={
            <For each={props.series}>
              {(series, which) => {
                const color = COLORS[which() % COLORS.length] ?? COLORS[0]!
                const points = () =>
                  series.values.flatMap((value, index) =>
                    Number.isFinite(value) ? [{ x: x(index), y: y(value) }] : [],
                  )
                return (
                  <g>
                    <polyline
                      points={points()
                        .map((point) => `${point.x},${point.y}`)
                        .join(" ")}
                      fill="none"
                      stroke={color}
                      stroke-width="2"
                      stroke-dasharray={which() % 2 === 1 ? "6 3" : undefined}
                    />
                    <For each={points()}>
                      {(point) => (
                        <Mark
                          kind={MARKS[which() % MARKS.length] ?? "circle"}
                          x={point.x}
                          y={point.y}
                          color={color}
                        />
                      )}
                    </For>
                  </g>
                )
              }}
            </For>
          }
        >
          <For each={props.series}>
            {(series, which) => {
              const width = () => (band() * 0.7) / Math.max(1, props.series.length)
              return (
                <For each={series.values}>
                  {(value, index) => (
                    <Show when={Number.isFinite(value)}>
                      <rect
                        x={x(index()) - band() * 0.35 + width() * which()}
                        y={Math.min(y(value), y(0))}
                        width={Math.max(1, width() - 2)}
                        height={Math.abs(y(0) - y(value))}
                        rx="2"
                        fill={COLORS[which() % COLORS.length]}
                      />
                    </Show>
                  )}
                </For>
              )
            }}
          </For>
        </Show>
      </svg>
      <Show when={props.series.length > 1}>
        <ul class="ai-legend">
          <For each={props.series}>
            {(series, which) => (
              <li>
                <svg viewBox="-5 -5 10 10" width="10" height="10" aria-hidden="true">
                  <Mark
                    kind={
                      props.kind === "bar" ? "square" : (MARKS[which() % MARKS.length] ?? "circle")
                    }
                    x={0}
                    y={0}
                    color={COLORS[which() % COLORS.length] ?? ""}
                  />
                </svg>
                {series.name}
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={props.caption !== ""}>{props.renderCaption(props.caption)}</Show>
      <DataTable
        title={props.title}
        labels={props.labels}
        series={props.series}
        unit={props.unit}
      />
    </figure>
  )
}

/** Parts of a whole: one bar cut in shares, each share's label and percentage beside it. */
export const ShareChart = (props: {
  readonly title: string
  readonly unit: string
  readonly caption: string
  readonly labels: ReadonlyArray<string>
  readonly values: ReadonlyArray<number>
  readonly renderCaption: (text: string) => JSX.Element
}) => {
  const { t, number } = useAssistant()
  const parts = createMemo(() =>
    props.labels.map((label, index) => ({
      label,
      value: Math.max(0, props.values[index] ?? 0) || 0,
    })),
  )
  const total = () => parts().reduce((sum, part) => sum + part.value, 0) || 1
  const percent = (value: number) => Math.round((value / total()) * 100)
  const description = () =>
    `${props.title}. ${t("shareChartOf")} ${parts()
      .map((part) => `${part.label} ${percent(part.value)}%`)
      .join(", ")}.`
  let offset = 0
  return (
    <figure class="ai-chart">
      <figcaption class="ai-chart-title">{props.title}</figcaption>
      <svg
        viewBox="0 0 100 8"
        preserveAspectRatio="none"
        role="img"
        aria-label={description()}
        class="ai-share-svg"
      >
        {(() => {
          offset = 0
          return parts().map((part, index) => {
            const width = (part.value / total()) * 100
            const start = offset
            offset += width
            return (
              <rect
                x={start}
                y="0"
                width={Math.max(0, width - 0.3)}
                height="8"
                fill={COLORS[index % COLORS.length]}
              />
            )
          })
        })()}
      </svg>
      <ul class="ai-legend">
        <For each={parts()}>
          {(part, index) => (
            <li>
              <svg viewBox="-5 -5 10 10" width="10" height="10" aria-hidden="true">
                <Mark
                  kind={MARKS[index() % MARKS.length] ?? "circle"}
                  x={0}
                  y={0}
                  color={COLORS[index() % COLORS.length] ?? ""}
                />
              </svg>
              {`${part.label} · ${percent(part.value)}% (${number(part.value)}${props.unit === "" ? "" : ` ${props.unit}`})`}
            </li>
          )}
        </For>
      </ul>
      <Show when={props.caption !== ""}>{props.renderCaption(props.caption)}</Show>
      <DataTable
        title={props.title}
        labels={props.labels}
        series={[{ name: props.title, values: props.values }]}
        unit={props.unit}
      />
    </figure>
  )
}
