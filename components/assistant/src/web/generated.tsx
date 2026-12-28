/**
 * Generated blocks drawn in Solid on the kit, from `@audit/genui`'s framework-free core: OpenUI
 * offers no Solid renderer, so the program is checked (`inspectProgram`), evaluated within its
 * bounds (`programTree`) and each component of the library drawn here. The rules people were
 * promised hold in this file:
 * - no images: the library has no image, and Markdown inside a block shows an image as text;
 * - a button does one of three things: sends its message as the person's own (shown before,
 *   sent only on click), opens a checked link (other sites in a new tab, their address shown), or
 *   copies text; anything else refuses the whole program;
 * - links to items go through the app's reader, which checks them with the reader's rights;
 * - the limits of `limits.ts` cut tables, charts and lists; a program past them, or that fails
 *   the check, is shown as its text version.
 */
import { useComponent } from "@audit/component-sdk/web/solid"
import { RichText } from "@audit/component-sdk/web/solid"
import {
  MAX_CHART_POINTS,
  MAX_CHART_SERIES,
  MAX_ITEMS,
  MAX_MESSAGE_CHARS,
  MAX_SHARE_SLICES,
  MAX_TABLE_COLUMNS,
  MAX_TABLE_ROWS,
} from "@audit/genui/limits"
import { linkHost, safeLink } from "@audit/genui/links"
import { inspectProgram } from "@audit/genui/program"
import {
  type Action,
  type Element,
  programToMarkdown,
  programTree,
  referenceMarkdown,
  type Value,
} from "@audit/genui/text"
import { Badge } from "@audit/kit/badge"
import { Banner } from "@audit/kit/banner"
import { Button } from "@audit/kit/button"
import { Checkbox } from "@audit/kit/choice"
import { Field, Input, Textarea } from "@audit/kit/field"
import { Select } from "@audit/kit/select"
import { Tabs } from "@audit/kit/tabs"
import { createMemo, createSignal, For, type JSX, Match, Show, Switch } from "solid-js"
import { copyText } from "./api.ts"
import { useAssistant } from "./app.tsx"
import { Chart, ShareChart } from "./chart.tsx"

const str = (value: Value | undefined): string =>
  typeof value === "string" ? value : typeof value === "number" ? String(value) : ""
const num = (value: Value | undefined): number => (typeof value === "number" ? value : Number.NaN)
const list = (value: Value | undefined): ReadonlyArray<Value> => (Array.isArray(value) ? value : [])
const isElement = (value: Value | undefined): value is Element =>
  typeof value === "object" && value !== null && "kind" in value && value.kind === "element"
const isAction = (value: Value | undefined): value is Action =>
  typeof value === "object" && value !== null && "kind" in value && value.kind === "action"
const elements = (value: Value | undefined, max = MAX_ITEMS) =>
  list(value).filter(isElement).slice(0, max)

/** Markdown of a block's text, with any image written as text: blocks never show images. */
export const blockMarkdown = (markdown: string) => markdown.replaceAll("![", "\\![")

const Markdown = (props: { readonly text: string }) => (
  <div class="ai-md">
    <RichText markdown={blockMarkdown(props.text)} />
  </div>
)

/** A cell with Markdown in it goes through the reader; plain text and numbers stay text. */
const MARKUP = /[[*_`<>~#]|\]\(/
const Cell = (props: { readonly value: Value | undefined }) => (
  <Show
    when={typeof props.value === "string" && MARKUP.test(props.value)}
    fallback={str(props.value)}
  >
    <Markdown text={str(props.value)} />
  </Show>
)

const TONES = {
  neutral: "neutral",
  positive: "success",
  negative: "danger",
  warning: "warning",
} as const
const toneOf = (value: Value | undefined) =>
  TONES[(str(value) as keyof typeof TONES) || "neutral"] ?? "neutral"

/** What a block's buttons do, given by the answer around it. */
export interface BlockActions {
  /** Sends `message` as the person's next message. */
  readonly ask: (message: string) => void
}

/** The step of a button, when it is one of the three it may do. */
const stepOf = (value: Value | undefined) => {
  if (!isAction(value)) return null
  const first = str(value.args[0])
  switch (value.name) {
    case "ToAssistant":
      return first.trim() === ""
        ? null
        : ({ kind: "ask", message: first.slice(0, MAX_MESSAGE_CHARS) } as const)
    case "OpenUrl": {
      const href = safeLink(first)
      return href === null ? null : ({ kind: "open", href, host: linkHost(href) } as const)
    }
    case "Copy":
      return { kind: "copy", text: first } as const
    default:
      return null
  }
}

const ActionButton = (props: {
  readonly button: Element
  readonly actions: BlockActions
  /** A form's answers, added to the message it sends. */
  readonly answers?: () => string
}) => {
  const { context, t } = useAssistant()
  const label = () => str(props.button.props.label)
  const step = () => stepOf(props.button.props.action)
  const variant = () => (str(props.button.props.variant) === "primary" ? "primary" : "secondary")
  const message = () => {
    const found = step()
    if (found?.kind !== "ask") return ""
    const answers = props.answers?.() ?? ""
    return (answers === "" ? found.message : `${found.message}\n\n${answers}`).slice(
      0,
      MAX_MESSAGE_CHARS,
    )
  }
  return (
    <Switch
      fallback={
        <Button variant={variant()} size="sm" disabled>
          {label()}
        </Button>
      }
    >
      <Match when={step()?.kind === "ask"}>
        <Button
          variant={variant()}
          size="sm"
          title={t("sendsAsYou", { message: message() })}
          aria-description={t("sendsAsYou", { message: message() })}
          onClick={() => props.actions.ask(message())}
        >
          {label()}
        </Button>
      </Match>
      <Match when={step()?.kind === "open" && step()} keyed>
        {(open) =>
          open.kind === "open" && open.host !== null ? (
            <a class="ai-link-button" href={open.href} target="_blank" rel="noopener noreferrer">
              {label()} <span class="ai-host">({open.host})</span>
            </a>
          ) : open.kind === "open" ? (
            <a
              class="ai-link-button"
              href={open.href}
              onClick={(event) => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return
                event.preventDefault()
                context.open(open.href)
              }}
            >
              {label()}
            </a>
          ) : null
        }
      </Match>
      <Match when={step()?.kind === "copy" && step()} keyed>
        {(copy) => (
          <Button
            variant={variant()}
            size="sm"
            onClick={async () => {
              const done = copy.kind === "copy" && (await copyText(copy.text))
              context.toast({
                title: done ? t("copied") : t("copyFailed"),
                tone: done ? "success" : "error",
              })
            }}
          >
            {label()}
          </Button>
        )}
      </Match>
    </Switch>
  )
}

const Form = (props: { readonly form: Element; readonly actions: BlockActions }) => {
  const [values, setValues] = createAnswers()
  const fields = () => elements(props.form.props.fields)
  const answers = () =>
    fields()
      .map((field) => {
        const name = str(field.props.name)
        const value = values()[name]
        if (value === undefined || value === "") return ""
        return `- ${str(field.props.label)}: ${typeof value === "boolean" ? (value ? "✓" : "✗") : value}`
      })
      .filter((line) => line !== "")
      .join("\n")
  return (
    <form
      class="ai-form"
      aria-label={str(props.form.props.name)}
      onSubmit={(event) => event.preventDefault()}
    >
      <For each={fields()}>
        {(field) => {
          const name = str(field.props.name)
          const set = (value: string | boolean) => setValues((all) => ({ ...all, [name]: value }))
          return (
            <Switch>
              <Match when={field.name === "TextField"}>
                <Field label={str(field.props.label)}>
                  <Show
                    when={field.props.multiline === true}
                    fallback={
                      <Input
                        placeholder={str(field.props.placeholder)}
                        onInput={(event) => set(event.currentTarget.value)}
                      />
                    }
                  >
                    <Textarea
                      placeholder={str(field.props.placeholder)}
                      onInput={(event) => set(event.currentTarget.value)}
                    />
                  </Show>
                </Field>
              </Match>
              <Match when={field.name === "SelectField"}>
                <Select
                  label={str(field.props.label)}
                  options={list(field.props.options)
                    .slice(0, MAX_ITEMS)
                    .map((option) => ({ value: str(option), label: str(option) }))}
                  value={String(values()[name] ?? "")}
                  onChange={set}
                />
              </Match>
              <Match when={field.name === "Checkbox"}>
                <Checkbox
                  label={str(field.props.label)}
                  checked={values()[name] === true}
                  onChange={set}
                />
              </Match>
            </Switch>
          )
        }}
      </For>
      <div class="ai-buttons">
        <For each={elements(props.form.props.buttons)}>
          {(button) => <ActionButton button={button} actions={props.actions} answers={answers} />}
        </For>
      </div>
    </form>
  )
}

/** A form's answers by field name. */
const createAnswers = () => createSignal<Readonly<Record<string, string | boolean>>>({})

const HEADINGS = { "2": "h3", "3": "h4", "4": "h5" } as const

/** One part of a block. Tabs and sections hold leaf parts; the walk below them stops there. */
const Part = (props: { readonly node: Element; readonly actions: BlockActions }): JSX.Element => {
  const { context } = useAssistant()
  const p = () => props.node.props
  return (
    <Switch>
      <Match when={props.node.name === "Text"}>
        <Markdown text={str(p().markdown)} />
      </Match>
      <Match when={props.node.name === "Heading"}>
        {(() => {
          const tag = HEADINGS[str(p().level) as keyof typeof HEADINGS] ?? "h3"
          return tag === "h3" ? (
            <h3 class="ai-heading">{str(p().text)}</h3>
          ) : tag === "h4" ? (
            <h4 class="ai-heading">{str(p().text)}</h4>
          ) : (
            <h5 class="ai-heading">{str(p().text)}</h5>
          )
        })()}
      </Match>
      <Match when={props.node.name === "List"}>
        <Markdown
          text={list(p().items)
            .slice(0, MAX_ITEMS)
            .map(
              (item, index) =>
                `${p().ordered === true ? `${index + 1}.` : "-"} ${str(item).replaceAll("\n", "\n  ")}`,
            )
            .join("\n")}
        />
      </Match>
      <Match when={props.node.name === "Table"}>
        {(() => {
          const columns = list(p().columns).slice(0, MAX_TABLE_COLUMNS).map(str)
          const rows = list(p().rows).slice(0, MAX_TABLE_ROWS).map(list)
          return (
            <div class="ai-table-wrap">
              <table class="ai-table">
                <Show when={str(p().caption) !== ""}>
                  <caption>
                    <Markdown text={str(p().caption)} />
                  </caption>
                </Show>
                <thead>
                  <tr>
                    <For each={columns}>{(column) => <th scope="col">{column}</th>}</For>
                  </tr>
                </thead>
                <tbody>
                  <For each={rows}>
                    {(row) => (
                      <tr>
                        <For each={columns}>
                          {(_, index) => (
                            <td class={typeof row[index()] === "number" ? "ai-num" : undefined}>
                              <Cell value={row[index()]} />
                            </td>
                          )}
                        </For>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </div>
          )
        })()}
      </Match>
      <Match when={props.node.name === "Figures"}>
        <dl class="ai-figures">
          <For each={elements(p().items)}>
            {(figure) => (
              <div class="ai-figure" data-tone={toneOf(figure.props.tone)}>
                <dt>{str(figure.props.label)}</dt>
                <dd>
                  <span class="ai-figure-value">{str(figure.props.value)}</span>
                  <Show when={str(figure.props.note) !== ""}>
                    <span class="ai-figure-note">{str(figure.props.note)}</span>
                  </Show>
                </dd>
              </div>
            )}
          </For>
        </dl>
      </Match>
      <Match when={props.node.name === "BarChart" || props.node.name === "LineChart"}>
        <Chart
          kind={props.node.name === "BarChart" ? "bar" : "line"}
          title={str(p().title)}
          unit={str(p().unit)}
          caption={str(p().caption)}
          labels={list(p().labels).slice(0, MAX_CHART_POINTS).map(str)}
          series={elements(p().series, MAX_CHART_SERIES).map((series) => ({
            name: str(series.props.name),
            values: list(series.props.values).slice(0, MAX_CHART_POINTS).map(num),
          }))}
          renderCaption={(text) => <Markdown text={text} />}
        />
      </Match>
      <Match when={props.node.name === "ShareChart"}>
        <ShareChart
          title={str(p().title)}
          unit={str(p().unit)}
          caption={str(p().caption)}
          labels={list(p().labels).slice(0, MAX_SHARE_SLICES).map(str)}
          values={list(p().values).slice(0, MAX_SHARE_SLICES).map(num)}
          renderCaption={(text) => <Markdown text={text} />}
        />
      </Match>
      <Match when={props.node.name === "Callout"}>
        {(() => {
          const kind = str(p().kind)
          const tone =
            kind === "warning"
              ? "warning"
              : kind === "danger"
                ? "danger"
                : kind === "tip"
                  ? "success"
                  : "info"
          return (
            <Banner tone={tone} title={str(p().title) || undefined}>
              <Markdown text={str(p().text)} />
            </Banner>
          )
        })()}
      </Match>
      <Match when={props.node.name === "Badges"}>
        <div class="ai-badges">
          <For each={elements(p().items)}>
            {(badge) => <Badge tone={toneOf(badge.props.tone)}>{str(badge.props.text)}</Badge>}
          </For>
        </div>
      </Match>
      <Match when={props.node.name === "Progress"}>
        {(() => {
          const max = Number.isFinite(num(p().max)) && num(p().max) > 0 ? num(p().max) : 100
          const value = Math.min(Math.max(num(p().value) || 0, 0), max)
          return (
            <div class="ai-progress">
              <div class="ai-progress-label">
                <span>{str(p().label)}</span>
                <span>{`${new Intl.NumberFormat(context.locale).format(value)} / ${new Intl.NumberFormat(context.locale).format(max)}`}</span>
              </div>
              <progress
                class="ai-progress-track"
                aria-label={str(p().label)}
                max={max}
                value={value}
              />
            </div>
          )
        })()}
      </Match>
      <Match when={props.node.name === "Buttons"}>
        <div class="ai-buttons">
          <For each={elements(p().items)}>
            {(button) => <ActionButton button={button} actions={props.actions} />}
          </For>
        </div>
      </Match>
      <Match when={props.node.name === "Form"}>
        <Form form={props.node} actions={props.actions} />
      </Match>
      <Match when={props.node.name === "Reference"}>
        <Markdown text={referenceMarkdown(str(p().kind), str(p().id), str(p().label))} />
      </Match>
      <Match when={props.node.name === "Tabs"}>
        {(() => {
          const tabs = elements(p().tabs)
          const [current, setCurrent] = createSignal("0")
          return (
            <Tabs
              label={tabs.map((tab) => str(tab.props.label)).join(", ")}
              value={current()}
              onChange={setCurrent}
              items={tabs.map((tab, index) => ({
                value: String(index),
                label: str(tab.props.label),
                content: (
                  <div class="ai-stack">
                    <For each={elements(tab.props.children)}>
                      {(child) => <Leaf node={child} actions={props.actions} />}
                    </For>
                  </div>
                ),
              }))}
            />
          )
        })()}
      </Match>
      <Match when={props.node.name === "Section"}>
        <details class="ai-section" open={p().open === true}>
          <summary>{str(p().title)}</summary>
          <div class="ai-stack">
            <For each={elements(p().children)}>
              {(child) => <Leaf node={child} actions={props.actions} />}
            </For>
          </div>
        </details>
      </Match>
    </Switch>
  )
}

/** A part inside a tab or a section: never another tab or section. */
const Leaf = (props: { readonly node: Element; readonly actions: BlockActions }) => (
  <Show when={props.node.name !== "Tabs" && props.node.name !== "Section"}>
    <Part node={props.node} actions={props.actions} />
  </Show>
)

/** Whether a button anywhere in `value` opens a link that is not allowed (`javascript:`, `//x`…). */
const refusedLink = (value: Value | undefined, depth = 0): boolean => {
  if (depth > 16 || value === null || value === undefined || typeof value !== "object") return false
  if (Array.isArray(value)) return value.some((item) => refusedLink(item, depth + 1))
  if (isAction(value)) return value.name === "OpenUrl" && safeLink(str(value.args[0])) === null
  if (isElement(value))
    return Object.values(value.props).some((prop) => refusedLink(prop, depth + 1))
  if (!("kind" in value) || value.kind !== "object") return false
  return value.entries.some(([, entry]) => refusedLink(entry, depth + 1))
}

/**
 * One generated block. `asText` draws its text version instead: generated answers are off, it is
 * past the answer's number of blocks, or its program does not pass the check (a refused link
 * included).
 */
export const GeneratedBlock = (props: {
  readonly program: string
  readonly asText?: boolean
  readonly actions: BlockActions
}) => {
  const { t } = useAssistant()
  useComponent()
  const checked = createMemo(() => {
    if (props.asText === true || inspectProgram(props.program).length > 0) return null
    const root = programTree(props.program)
    return root === null || refusedLink(root) ? null : root
  })
  return (
    <Show when={checked()} fallback={<Markdown text={programToMarkdown(props.program)} />} keyed>
      {(root) => (
        <section class="ai-block" aria-label={t("generatedContent")}>
          <div class="ai-stack">
            <For each={elements(root.props.children, 400)}>
              {(child) => <Part node={child} actions={props.actions} />}
            </For>
          </div>
        </section>
      )}
    </Show>
  )
}

export default GeneratedBlock
