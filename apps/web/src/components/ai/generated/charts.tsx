/**
 * Charts a generated block draws itself, in SVG: bars, lines and shares. Each is a figure named by
 * its title, with an image description a screen reader reads in one go and the numbers as a table
 * behind a disclosure, so nothing is only visual. The viewBox is fixed, so a chart keeps its size
 * while its data streams in, and colours come from the theme tokens, so dark mode just works. Its
 * text is sized for the width the chart is drawn at, so it stays readable in the narrow panel.
 */
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { useLingui } from "@lingui/react/macro"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@audit/ui/table.tsx"
import { MarkdownText } from "../../rich-text/rich-text.tsx"

export interface ChartSeries {
  readonly name: string
  readonly values: ReadonlyArray<number>
}

const WIDTH = 480
const HEIGHT = 200
const PAD = { top: 8, right: 8, bottom: 28, left: 40 }

/** Axis text in CSS pixels, at any drawn width. */
const TEXT_PX = 12

/** ViewBox units per CSS pixel of the drawn chart: 1 at `WIDTH` pixels, more when narrower. */
const UnitsPerPixel = createContext(1)

/** Series colours, distinct in both themes (see `generated.css`). */
const colour = (index: number) => `var(--chart-${(index % 6) + 1})`

const format = (value: number, locale: string) =>
  new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value)

/** Round axis bounds and four ticks covering `values`, always including zero. */
const scale = (values: ReadonlyArray<number>) => {
  const finite = values.filter(Number.isFinite)
  const max = Math.max(0, ...finite)
  const min = Math.min(0, ...finite)
  const span = max - min || 1
  const step = 10 ** Math.floor(Math.log10(span / 4))
  const nice =
    [1, 2, 2.5, 5, 10].map((factor) => factor * step).find((size) => span / size <= 4) ?? step * 10
  const low = Math.floor(min / nice) * nice
  const high = Math.ceil(max / nice) * nice || nice
  const ticks: Array<number> = []
  for (let tick = low; tick <= high + nice / 2; tick += nice) ticks.push(Number(tick.toFixed(10)))
  return { low, high, ticks }
}

function ChartFrame({
  title,
  description,
  caption,
  table,
  series,
  children,
}: {
  readonly title: string
  readonly description: string
  readonly caption: string
  readonly table: ReactNode
  readonly series: ReadonlyArray<ChartSeries>
  readonly children: ReactNode
}) {
  const { t } = useLingui()
  const titleId = useId()
  const svg = useRef<SVGSVGElement>(null)
  const [unitsPerPixel, setUnitsPerPixel] = useState(1)
  useEffect(() => {
    const element = svg.current
    if (element === null) return
    const observer = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width ?? 0
      if (width > 0) setUnitsPerPixel(WIDTH / width)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return (
    <figure aria-labelledby={titleId} className="generated-chart space-y-2">
      <figcaption id={titleId} className="text-sm font-medium text-fg-strong">
        {title}
      </figcaption>
      <Legend series={series} />
      <svg
        ref={svg}
        role="img"
        aria-label={description}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        className="h-auto w-full overflow-visible text-fg-muted"
      >
        <UnitsPerPixel.Provider value={unitsPerPixel}>{children}</UnitsPerPixel.Provider>
      </svg>
      {caption === "" ? null : (
        <MarkdownText markdown={caption} className="text-xs text-fg-muted" />
      )}
      <details className="text-sm">
        <summary className="cursor-pointer text-xs text-fg-muted hover:text-fg">{t`Show the data`}</summary>
        <div className="mt-2">{table}</div>
      </details>
    </figure>
  )
}

function Legend({ series }: { readonly series: ReadonlyArray<ChartSeries> }) {
  if (series.length < 2) return null
  return (
    <ul aria-hidden="true" className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-fg-muted">
      {series.map((entry, index) => (
        <li key={index} className="inline-flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm" style={{ background: colour(index) }} />
          {entry.name}
        </li>
      ))}
    </ul>
  )
}

function DataTable({
  labels,
  series,
  unit,
}: {
  readonly labels: ReadonlyArray<string>
  readonly series: ReadonlyArray<ChartSeries>
  readonly unit: string
}) {
  const { i18n } = useLingui()
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead />
          {series.map((entry, index) => (
            <TableHead key={index} scope="col" className="text-end">
              {unit === "" ? entry.name : `${entry.name} (${unit})`}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {labels.map((label, row) => (
          <TableRow key={row}>
            <TableHead scope="row" className="text-fg">
              {label}
            </TableHead>
            {series.map((entry, index) => {
              const value = entry.values[row]
              return (
                <TableCell key={index} className="text-end tabular-nums">
                  {value === undefined ? "" : format(value, i18n.locale)}
                </TableCell>
              )
            })}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

/** "Title: label value, label value; …" for each series, read as the image's name. */
const describe = (
  title: string,
  labels: ReadonlyArray<string>,
  series: ReadonlyArray<ChartSeries>,
  unit: string,
  locale: string,
) =>
  [
    title,
    ...series.map(
      (entry) =>
        `${series.length > 1 ? `${entry.name}: ` : ""}${labels
          .map((label, index) => {
            const value = entry.values[index]
            return value === undefined
              ? null
              : `${label} ${format(value, locale)}${unit === "" ? "" : ` ${unit}`}`
          })
          .filter((part) => part !== null)
          .join(", ")}`,
    ),
  ].join(". ")

function Axis({
  ticks,
  y,
}: {
  readonly ticks: ReadonlyArray<number>
  readonly y: (value: number) => number
}) {
  const { i18n } = useLingui()
  const fontSize = TEXT_PX * useContext(UnitsPerPixel)
  return (
    <g aria-hidden="true">
      {ticks.map((tick) => (
        <g key={tick}>
          <line
            x1={PAD.left}
            x2={WIDTH - PAD.right}
            y1={y(tick)}
            y2={y(tick)}
            stroke="var(--color-hairline)"
            strokeWidth={tick === 0 ? 1.5 : 1}
          />
          <text
            x={PAD.left - 6}
            y={y(tick)}
            dy="0.32em"
            textAnchor="end"
            fontSize={fontSize}
            fill="currentColor"
          >
            {format(tick, i18n.locale)}
          </text>
        </g>
      ))}
    </g>
  )
}

function XLabels({
  labels,
  x,
}: {
  readonly labels: ReadonlyArray<string>
  readonly x: (index: number) => number
}) {
  const units = useContext(UnitsPerPixel)
  // Long label lists show every nth label, and long labels are cut, so they never overlap; fewer
  // and shorter when the chart is drawn narrow.
  const every = Math.max(1, Math.ceil(labels.length / Math.max(2, Math.floor(8 / units))))
  const longest = Math.max(6, Math.floor(14 / units))
  return (
    <g aria-hidden="true">
      {labels.map((label, index) =>
        index % every === 0 ? (
          <text
            key={index}
            x={x(index)}
            y={HEIGHT - 8}
            textAnchor="middle"
            fontSize={TEXT_PX * units}
            fill="currentColor"
          >
            {label.length > longest ? `${label.slice(0, longest - 1)}…` : label}
          </text>
        ) : null,
      )}
    </g>
  )
}

export function BarChartView({
  title,
  labels,
  series,
  unit,
  caption,
}: {
  readonly title: string
  readonly labels: ReadonlyArray<string>
  readonly series: ReadonlyArray<ChartSeries>
  readonly unit: string
  readonly caption: string
}) {
  const { i18n } = useLingui()
  const { low, high, ticks } = scale(series.flatMap((entry) => entry.values))
  const plotHeight = HEIGHT - PAD.top - PAD.bottom
  const y = (value: number) => PAD.top + ((high - value) / (high - low)) * plotHeight
  const band = (WIDTH - PAD.left - PAD.right) / Math.max(labels.length, 1)
  const barWidth = Math.max(2, (band * 0.7) / Math.max(series.length, 1))
  const x = (index: number) => PAD.left + band * index + band / 2
  return (
    <ChartFrame
      title={title}
      description={describe(title, labels, series, unit, i18n.locale)}
      caption={caption}
      table={<DataTable labels={labels} series={series} unit={unit} />}
      series={series}
    >
      <Axis ticks={ticks} y={y} />
      {series.map((entry, seriesIndex) =>
        labels.map((_, index) => {
          const value = entry.values[index]
          if (value === undefined || !Number.isFinite(value)) return null
          const top = y(Math.max(value, 0))
          return (
            <rect
              key={`${seriesIndex}.${index}`}
              x={x(index) - (barWidth * series.length) / 2 + barWidth * seriesIndex}
              y={top}
              width={barWidth - 1}
              height={Math.max(0, y(Math.min(value, 0)) - top)}
              rx={2}
              fill={colour(seriesIndex)}
            />
          )
        }),
      )}
      <XLabels labels={labels} x={x} />
    </ChartFrame>
  )
}

export function LineChartView({
  title,
  labels,
  series,
  unit,
  caption,
}: {
  readonly title: string
  readonly labels: ReadonlyArray<string>
  readonly series: ReadonlyArray<ChartSeries>
  readonly unit: string
  readonly caption: string
}) {
  const { i18n } = useLingui()
  const { low, high, ticks } = scale(series.flatMap((entry) => entry.values))
  const plotHeight = HEIGHT - PAD.top - PAD.bottom
  const y = (value: number) => PAD.top + ((high - value) / (high - low)) * plotHeight
  const step = (WIDTH - PAD.left - PAD.right - 16) / Math.max(labels.length - 1, 1)
  const x = (index: number) => PAD.left + 8 + step * index
  return (
    <ChartFrame
      title={title}
      description={describe(title, labels, series, unit, i18n.locale)}
      caption={caption}
      table={<DataTable labels={labels} series={series} unit={unit} />}
      series={series}
    >
      <Axis ticks={ticks} y={y} />
      {series.map((entry, seriesIndex) => {
        const points = labels.flatMap((_, index) => {
          const value = entry.values[index]
          return value === undefined || !Number.isFinite(value) ? [] : [`${x(index)},${y(value)}`]
        })
        return (
          <g key={seriesIndex}>
            <polyline
              points={points.join(" ")}
              fill="none"
              stroke={colour(seriesIndex)}
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
            {points.map((point, index) => {
              const [cx, cy] = point.split(",")
              return <circle key={index} cx={cx} cy={cy} r={2.5} fill={colour(seriesIndex)} />
            })}
          </g>
        )
      })}
      <XLabels labels={labels} x={x} />
    </ChartFrame>
  )
}

export function ShareChartView({
  title,
  labels,
  values,
  unit,
  caption,
}: {
  readonly title: string
  readonly labels: ReadonlyArray<string>
  readonly values: ReadonlyArray<number>
  readonly unit: string
  readonly caption: string
}) {
  const { i18n } = useLingui()
  const positive = values.map((value) => (Number.isFinite(value) && value > 0 ? value : 0))
  const total = positive.reduce((sum, value) => sum + value, 0)
  const share = (value: number) => (total === 0 ? 0 : value / total)
  const percent = (value: number) =>
    new Intl.NumberFormat(i18n.locale, { style: "percent", maximumFractionDigits: 0 }).format(
      share(value),
    )
  const description = [
    title,
    labels.map((label, index) => `${label} ${percent(positive[index] ?? 0)}`).join(", "),
  ].join(". ")
  // Where each slice starts: the shares of the slices before it.
  const starts = positive.map((_, index) =>
    positive.slice(0, index).reduce((sum, value) => sum + share(value) * 480, 0),
  )
  return (
    <figure aria-label={title} className="generated-chart space-y-2">
      <figcaption className="text-sm font-medium text-fg-strong">{title}</figcaption>
      <svg role="img" aria-label={description} viewBox="0 0 480 24" className="h-6 w-full">
        {positive.map((value, index) => {
          const width = share(value) * 480
          return (
            <rect
              key={index}
              x={starts[index]}
              y={0}
              width={Math.max(0, width - 1)}
              height={24}
              fill={colour(index)}
            />
          )
        })}
      </svg>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-x-4 gap-y-1 text-sm">
        {labels.map((label, index) => (
          <li key={index} className="flex min-w-0 items-center gap-2">
            <span
              aria-hidden="true"
              className="size-2.5 shrink-0 rounded-sm"
              style={{ background: colour(index) }}
            />
            <span className="truncate">{label}</span>
            <span className="ms-auto text-fg-muted tabular-nums">
              {percent(positive[index] ?? 0)}
              <span className="sr-only">
                {` (${format(values[index] ?? 0, i18n.locale)}${unit === "" ? "" : ` ${unit}`})`}
              </span>
            </span>
          </li>
        ))}
      </ul>
      {caption === "" ? null : (
        <MarkdownText markdown={caption} className="text-xs text-fg-muted" />
      )}
    </figure>
  )
}
