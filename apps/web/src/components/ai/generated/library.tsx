/**
 * The generated-answer library with its React renderers, built from the shared definition
 * (`@audit/genui/library`), so what the model is told and what renders cannot drift apart. Every
 * component is drawn with the kit and the theme tokens; Markdown strings go through the app's own
 * renderer, so wikilinks, mentions and citations are the same live chips with the same access
 * checks as anywhere else.
 *
 * Props are model output: every renderer reads them defensively and caps what it draws.
 */
import { createContext, useContext, useId, type ReactNode } from "react"
import { useLingui } from "@lingui/react/macro"
import { useRouter } from "@tanstack/react-router"
import { ChevronRight, Copy, ExternalLink } from "lucide-react"
import { toast } from "sonner"
import {
  type ComponentRenderer,
  type ComponentRenderProps,
  useFormName,
  useIsStreaming,
  useStateField,
  useTriggerAction,
  FormNameContext,
} from "@openuidev/react-lang"
import { type ComponentName, makeLibrary } from "@audit/genui/library"
import {
  MAX_CHART_POINTS,
  MAX_CHART_SERIES,
  MAX_ITEMS,
  MAX_SHARE_SLICES,
  MAX_TABLE_COLUMNS,
  MAX_TABLE_ROWS,
} from "@audit/genui/limits"
import { linkHost, safeLink } from "@audit/genui/links"
import { referenceMarkdown } from "@audit/genui/text"
import { Badge } from "@audit/ui/badge.tsx"
import { Button } from "@audit/ui/button.tsx"
import { Checkbox } from "@audit/ui/checkbox.tsx"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@audit/ui/collapsible.tsx"
import { Input } from "@audit/ui/input.tsx"
import { Label } from "@audit/ui/label.tsx"
import { Progress } from "@audit/ui/progress.tsx"
import { Select } from "@audit/ui/select.tsx"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@audit/ui/table.tsx"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@audit/ui/tabs.tsx"
import { Textarea } from "@audit/ui/textarea.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "@audit/ui/tooltip.tsx"
import { followLink, linkTarget } from "../../../lib/links.ts"
import { MarkdownText } from "../../rich-text/rich-text.tsx"
import { useGeneratedActions } from "./actions.ts"
import { BarChartView, type ChartSeries, LineChartView, ShareChartView } from "./charts.tsx"

type Props = Readonly<Record<string, unknown>>
type Renderer = ComponentRenderer<Props>

interface ElementValue {
  readonly type: "element"
  readonly typeName: string
  readonly props: Props
}

const isElement = (value: unknown): value is ElementValue =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  value.type === "element" &&
  "props" in value &&
  typeof value.props === "object" &&
  value.props !== null

const str = (value: unknown): string =>
  typeof value === "string"
    ? value
    : typeof value === "number" && Number.isFinite(value)
      ? String(value)
      : ""

const list = (value: unknown, max: number): ReadonlyArray<unknown> =>
  Array.isArray(value) ? value.slice(0, max) : []

const numbers = (value: unknown, max: number): ReadonlyArray<number> =>
  list(value, max).map((entry) =>
    typeof entry === "number" && Number.isFinite(entry) ? entry : Number.NaN,
  )

const elements = (value: unknown, max: number): ReadonlyArray<ElementValue> =>
  list(value, max).filter(isElement)

/** The labels of each form's fields, so a question sent from a form names its answers. */
export type FormFields = Map<
  string,
  ReadonlyArray<{ readonly name: string; readonly label: string; readonly kind: string }>
>

export const FormFieldsContext = createContext<FormFields>(new Map())

/** The one step a button runs: the first one it may run. Anything else is ignored. */
type Step =
  | { readonly kind: "ask"; readonly message: string }
  | { readonly kind: "open"; readonly href: string }
  | { readonly kind: "copy"; readonly text: string }
  | { readonly kind: "refused" }

const stepOf = (action: unknown, label: string): Step => {
  if (
    typeof action !== "object" ||
    action === null ||
    !("steps" in action) ||
    !Array.isArray(action.steps)
  ) {
    return { kind: "ask", message: label }
  }
  for (const step of action.steps as ReadonlyArray<unknown>) {
    if (typeof step !== "object" || step === null || !("type" in step)) continue
    if (step.type === "continue_conversation" && "message" in step)
      return { kind: "ask", message: str(step.message) }
    if (step.type === "open_url" && "url" in step) {
      const href = safeLink(str(step.url))
      return href === null ? { kind: "refused" } : { kind: "open", href }
    }
    if (
      step.type === "custom_action" &&
      "name" in step &&
      step.name === "Copy" &&
      "params" in step
    ) {
      const params = step.params
      return {
        kind: "copy",
        text:
          typeof params === "object" && params !== null && "text" in params ? str(params.text) : "",
      }
    }
  }
  return { kind: "refused" }
}

function ButtonView({ props }: ComponentRenderProps<Props>) {
  const { t } = useLingui()
  const router = useRouter()
  const streaming = useIsStreaming()
  const trigger = useTriggerAction()
  const formName = useFormName()
  const { canAsk } = useGeneratedActions()
  const label = str(props["label"]) || t`Ask`
  const variant = props["variant"] === "primary" ? "default" : "outline"
  const step = stepOf(props["action"], label)
  switch (step.kind) {
    case "refused":
      return (
        <Button
          size="sm"
          variant={variant}
          disabled
          title={t`This button's action is not allowed.`}
        >
          {label}
        </Button>
      )
    case "open": {
      const target = linkTarget(step.href)
      if (target === null) return null
      const host = linkHost(step.href)
      // A real link, so its destination shows before the click; other sites open in a new tab
      // without access to this one, and their host is part of the label.
      return (
        <Button
          size="sm"
          variant={variant}
          render={
            <a
              href={target.kind === "app" ? target.path : step.href}
              {...(target.kind === "external"
                ? { target: "_blank", rel: "noopener noreferrer" }
                : {})}
              onClick={(event) => {
                if (
                  target.kind !== "app" ||
                  event.button !== 0 ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey
                )
                  return
                event.preventDefault()
                followLink(target, (path) => void router.navigate({ href: path }))
              }}
            />
          }
        >
          {label}
          {host === null ? null : (
            <>
              <span className="font-normal text-fg-muted">{host}</span>
              <ExternalLink aria-hidden="true" />
              <span className="sr-only">{t`(opens in a new tab)`}</span>
            </>
          )}
        </Button>
      )
    }
    case "copy":
      return (
        <Button
          size="sm"
          variant={variant}
          disabled={streaming}
          onClick={() => {
            navigator.clipboard.writeText(step.text).then(
              () => toast.success(t`Copied.`),
              () => toast.error(t`Copy failed. Select the text and copy it manually.`),
            )
          }}
        >
          <Copy aria-hidden="true" />
          {label}
        </Button>
      )
    case "ask": {
      const message = step.message.trim() || label
      const button = (
        <Button
          size="sm"
          variant={variant}
          disabled={streaming || !canAsk}
          onClick={() =>
            void trigger(label, formName, { steps: [{ type: "continue_conversation", message }] })
          }
        >
          {label}
        </Button>
      )
      // What the click sends is shown before it is sent, so a label cannot hide its message.
      return message === label ? (
        button
      ) : (
        <Tooltip>
          <TooltipTrigger render={button} />
          <TooltipContent>{t`Sends: “${message}”`}</TooltipContent>
        </Tooltip>
      )
    }
  }
}

function FieldFrame({
  id,
  label,
  children,
}: {
  readonly id: string
  readonly label: string
  readonly children: ReactNode
}) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  )
}

function TextFieldView({ props }: ComponentRenderProps<Props>) {
  const id = useId()
  const streaming = useIsStreaming()
  const field = useStateField<string>(str(props["name"]) || "text")
  const value = typeof field.value === "string" ? field.value : ""
  const common = {
    id,
    value,
    disabled: streaming,
    placeholder: str(props["placeholder"]),
    maxLength: 2000,
  }
  return (
    <FieldFrame id={id} label={str(props["label"])}>
      {props["multiline"] === true ? (
        <Textarea {...common} rows={3} onChange={(event) => field.setValue(event.target.value)} />
      ) : (
        <Input {...common} onChange={(event) => field.setValue(event.target.value)} />
      )}
    </FieldFrame>
  )
}

function SelectFieldView({ props }: ComponentRenderProps<Props>) {
  const id = useId()
  const streaming = useIsStreaming()
  const field = useStateField<string>(str(props["name"]) || "choice")
  const options = list(props["options"], MAX_ITEMS)
    .map(str)
    .filter((option) => option !== "")
  return (
    <FieldFrame id={id} label={str(props["label"])}>
      <Select
        id={id}
        disabled={streaming}
        options={options.map((option) => ({ value: option, label: option }))}
        value={typeof field.value === "string" ? field.value : null}
        onValueChange={(value) => field.setValue(value)}
      />
    </FieldFrame>
  )
}

function CheckboxView({ props }: ComponentRenderProps<Props>) {
  const id = useId()
  const streaming = useIsStreaming()
  const field = useStateField<boolean>(str(props["name"]) || "check")
  return (
    <div className="flex items-center gap-2">
      <Checkbox
        id={id}
        disabled={streaming}
        checked={field.value === true}
        onCheckedChange={(checked) => field.setValue(checked)}
      />
      <Label htmlFor={id}>{str(props["label"])}</Label>
    </div>
  )
}

function FormView({ props, renderNode }: ComponentRenderProps<Props>) {
  const { t } = useLingui()
  const registry = useContext(FormFieldsContext)
  const name = str(props["name"]) || "form"
  const fields = elements(props["fields"], MAX_ITEMS)
  registry.set(
    name,
    fields.map((field) => ({
      name: str(field.props["name"]),
      label: str(field.props["label"]),
      kind: field.typeName,
    })),
  )
  return (
    <FormNameContext.Provider value={name}>
      <form
        aria-label={t`Questions`}
        className="grid gap-3 rounded-lg border border-hairline bg-surface p-3"
        onSubmit={(event) => event.preventDefault()}
      >
        {renderNode(fields)}
        <div className="flex flex-wrap gap-2">
          {renderNode(elements(props["buttons"], MAX_ITEMS))}
        </div>
      </form>
    </FormNameContext.Provider>
  )
}

const TONE_CLASS: Readonly<Record<string, string>> = {
  positive: "text-success",
  negative: "text-danger",
  warning: "text-warning",
}

function FiguresView({ props }: ComponentRenderProps<Props>) {
  const figures = elements(props["items"], MAX_ITEMS)
  return (
    <dl className="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-2">
      {figures.map((figure, index) => {
        const note = str(figure.props["note"])
        return (
          <div
            key={index}
            className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-hairline bg-surface px-3 py-(--row-py)"
          >
            <dt className="truncate text-xs text-fg-muted">{str(figure.props["label"])}</dt>
            <dd className="text-lg font-semibold text-fg-strong tabular-nums">
              {str(figure.props["value"])}
            </dd>
            {note === "" ? null : (
              <dd
                className={[
                  "text-xs",
                  TONE_CLASS[str(figure.props["tone"])] ?? "text-fg-muted",
                ].join(" ")}
              >
                {note}
              </dd>
            )}
          </div>
        )
      })}
    </dl>
  )
}

const BADGE_VARIANT: Readonly<Record<string, "secondary" | "destructive" | "outline" | "default">> =
  {
    positive: "outline",
    negative: "destructive",
    warning: "outline",
    neutral: "secondary",
  }

function BadgesView({ props }: ComponentRenderProps<Props>) {
  return (
    <ul className="flex flex-wrap gap-1.5">
      {elements(props["items"], MAX_ITEMS).map((badge, index) => {
        const tone = str(badge.props["tone"])
        return (
          <li key={index}>
            <Badge variant={BADGE_VARIANT[tone] ?? "secondary"} className={TONE_CLASS[tone] ?? ""}>
              {str(badge.props["text"])}
            </Badge>
          </li>
        )
      })}
    </ul>
  )
}

function TableView({ props }: ComponentRenderProps<Props>) {
  const { t } = useLingui()
  const columns = list(props["columns"], MAX_TABLE_COLUMNS).map(str)
  const all = list(props["rows"], Number.MAX_SAFE_INTEGER)
  const rows = all.slice(0, MAX_TABLE_ROWS).map((row) => list(row, MAX_TABLE_COLUMNS))
  const caption = str(props["caption"])
  const hidden = all.length - rows.length
  // A column of numbers is right-aligned, its header included.
  const numeric = columns.map(
    (_, index) => rows.length > 0 && rows.every((row) => typeof row[index] === "number"),
  )
  return (
    <div className="space-y-1.5">
      <Table className="[&_p]:m-0">
        <TableHeader>
          <TableRow>
            {columns.map((column, index) => (
              <TableHead
                key={index}
                scope="col"
                className={numeric[index] ? "text-end" : undefined}
              >
                {column}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row, rowIndex) => (
            <TableRow key={rowIndex}>
              {columns.map((_, index) => {
                const cell = row[index]
                return (
                  <TableCell
                    key={index}
                    className={
                      typeof cell === "number" ? "text-end tabular-nums" : "whitespace-normal"
                    }
                  >
                    {typeof cell === "number" ? str(cell) : <MarkdownText markdown={str(cell)} />}
                  </TableCell>
                )
              })}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {hidden > 0 ? (
        <p className="text-xs text-fg-muted">{t`${hidden} more rows not shown.`}</p>
      ) : null}
      {caption === "" ? null : (
        <MarkdownText markdown={caption} className="text-xs text-fg-muted" />
      )}
    </div>
  )
}

const chartSeries = (value: unknown): ReadonlyArray<ChartSeries> =>
  elements(value, MAX_CHART_SERIES).map((series) => ({
    name: str(series.props["name"]),
    values: numbers(series.props["values"], MAX_CHART_POINTS),
  }))

const chartProps = (props: Props) => ({
  title: str(props["title"]),
  labels: list(props["labels"], MAX_CHART_POINTS).map(str),
  series: chartSeries(props["series"]),
  unit: str(props["unit"]),
  caption: str(props["caption"]),
})

function TabsView({ props, renderNode }: ComponentRenderProps<Props>) {
  const tabs = elements(props["tabs"], MAX_ITEMS)
  if (tabs.length === 0) return null
  return (
    <Tabs defaultValue={0}>
      <TabsList variant="segmented" className="max-w-full overflow-x-auto">
        {tabs.map((tab, index) => (
          <TabsTrigger key={index} value={index}>
            {str(tab.props["label"])}
          </TabsTrigger>
        ))}
      </TabsList>
      {tabs.map((tab, index) => (
        <TabsContent key={index} value={index} className="space-y-3">
          {renderNode(list(tab.props["children"], MAX_ITEMS))}
        </TabsContent>
      ))}
    </Tabs>
  )
}

function SectionView({ props, renderNode }: ComponentRenderProps<Props>) {
  return (
    <Collapsible defaultOpen={props["open"] === true} className="rounded-lg border border-hairline">
      <CollapsibleTrigger className="group/section flex w-full cursor-pointer items-center gap-1.5 rounded-lg px-3 py-(--row-py) text-start text-sm font-medium outline-none hover:bg-tint focus-visible:outline-2 focus-visible:outline-focus">
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 text-fg-muted transition-transform group-data-panel-open/section:rotate-90 motion-reduce:transition-none"
        />
        {str(props["title"])}
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-3 px-3 pb-3">
        {renderNode(list(props["children"], MAX_ITEMS))}
      </CollapsibleContent>
    </Collapsible>
  )
}

function ProgressView({ props }: ComponentRenderProps<Props>) {
  const { i18n } = useLingui()
  const value =
    typeof props["value"] === "number" && Number.isFinite(props["value"]) ? props["value"] : 0
  const max = typeof props["max"] === "number" && props["max"] > 0 ? props["max"] : 100
  const percent = Math.round((Math.min(Math.max(value, 0), max) / max) * 100)
  const label = str(props["label"])
  const format = new Intl.NumberFormat(i18n.locale)
  return (
    <div className="grid gap-1.5">
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span>{label}</span>
        <span className="text-fg-muted tabular-nums">
          {format.format(value)} / {format.format(max)}
        </span>
      </div>
      <Progress aria-label={label} value={percent} />
    </div>
  )
}

const CALLOUT_KINDS = new Set(["note", "tip", "warning", "danger"])

const HEADING_TAGS = { "2": "h3", "3": "h4", "4": "h5" } as const

const RENDERERS: Readonly<Record<ComponentName, Renderer>> = {
  Stack: ({ props, renderNode }) => (
    <div className="space-y-3">{renderNode(list(props["children"], Number.MAX_SAFE_INTEGER))}</div>
  ),
  Text: ({ props }) => <MarkdownText markdown={str(props["markdown"])} />,
  Heading: ({ props }) => {
    const level = str(props["level"])
    const Tag = level === "2" || level === "3" || level === "4" ? HEADING_TAGS[level] : "h4"
    return <Tag className="text-base font-semibold text-fg-strong">{str(props["text"])}</Tag>
  },
  List: ({ props }) => {
    const items = list(props["items"], MAX_ITEMS).map(str)
    const Tag = props["ordered"] === true ? "ol" : "ul"
    return (
      <Tag
        className={["space-y-1 ps-5 [&_p]:m-0", Tag === "ol" ? "list-decimal" : "list-disc"].join(
          " ",
        )}
      >
        {items.map((item, index) => (
          <li key={index}>
            <MarkdownText markdown={item} />
          </li>
        ))}
      </Tag>
    )
  },
  Table: TableView,
  Figures: FiguresView,
  Figure: ({ props }) => (
    <FiguresView
      props={{ items: [{ type: "element", typeName: "Figure", props }] }}
      renderNode={() => null}
    />
  ),
  BarChart: ({ props }) => <BarChartView {...chartProps(props)} />,
  LineChart: ({ props }) => <LineChartView {...chartProps(props)} />,
  Series: () => null,
  ShareChart: ({ props }) => (
    <ShareChartView
      title={str(props["title"])}
      labels={list(props["labels"], MAX_SHARE_SLICES).map(str)}
      values={numbers(props["values"], MAX_SHARE_SLICES)}
      unit={str(props["unit"])}
      caption={str(props["caption"])}
    />
  ),
  Tabs: TabsView,
  Tab: ({ props, renderNode }) => (
    <div className="space-y-3">{renderNode(list(props["children"], MAX_ITEMS))}</div>
  ),
  Section: SectionView,
  Callout: ({ props }) => {
    const kind = CALLOUT_KINDS.has(str(props["kind"])) ? str(props["kind"]) : "note"
    const title = str(props["title"]).replaceAll(/\s+/g, " ")
    // The doc dialect's own callout, so it looks and reads like one in a doc.
    const body = str(props["text"])
      .split("\n")
      .map((line) => `> ${line}`)
    return (
      <MarkdownText
        markdown={[`> [!${kind}]${title === "" ? "" : ` ${title}`}`, ...body].join("\n")}
      />
    )
  },
  Badges: BadgesView,
  Badge: ({ props }) => (
    <BadgesView
      props={{ items: [{ type: "element", typeName: "Badge", props }] }}
      renderNode={() => null}
    />
  ),
  Progress: ProgressView,
  Buttons: ({ props, renderNode }) => (
    <div className="flex flex-wrap gap-2">{renderNode(elements(props["items"], MAX_ITEMS))}</div>
  ),
  Button: ButtonView,
  Form: FormView,
  TextField: TextFieldView,
  SelectField: SelectFieldView,
  Checkbox: CheckboxView,
  Reference: ({ props }) => (
    // The same lossless wikilink the assistant writes: it loads with the reader's own access and
    // shows as restricted when they have none.
    <MarkdownText
      markdown={referenceMarkdown(str(props["kind"]), str(props["id"]), str(props["label"]))}
    />
  ),
}

/** The shared library with these renderers. Built once: the renderer caches parsers per library. */
export const answerLibrary = makeLibrary<Renderer>((name) => RENDERERS[name])
