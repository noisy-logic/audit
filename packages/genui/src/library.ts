/**
 * The generated-UI component library: every component's name, props and description, defined once.
 * The server builds its instructions and checks programs with it, and the web app renders it, so
 * the two cannot drift apart. Renderers are a parameter: the server passes none, the web passes
 * its React components (`apps/web/src/components/ai/generated`).
 *
 * The grammar keeps nesting shallow on purpose: the root `Stack` holds blocks, `Tabs` and `Section`
 * hold leaf blocks only, and leaf blocks hold their own items. Actions are limited to asking the
 * assistant, opening a link and copying text; there are no queries, mutations or variables.
 */
import {
  createLibrary,
  defineAction,
  defineComponent,
  type DefinedComponent,
  type Library,
  steps,
} from "@openuidev/lang-core"
import { z } from "zod"

/** Copies `text` to the clipboard when the person clicks. */
export const CopyAction = defineAction({
  name: "Copy",
  description: "Copy text to the clipboard, e.g. a command or a snippet.",
  params: z.object({ text: z.string() }),
})

const ActionProp = z.union([steps.ToAssistant.ref, steps.OpenUrl.ref, CopyAction.ref])

const Tone = z.enum(["neutral", "positive", "negative", "warning"])

/** Kinds of workspace item a `Reference` points at. */
export const REFERENCE_KINDS = ["task", "doc", "project", "person", "event"] as const

export const COMPONENT_NAMES = [
  "Stack",
  "Text",
  "Heading",
  "List",
  "Table",
  "Figures",
  "Figure",
  "BarChart",
  "LineChart",
  "Series",
  "ShareChart",
  "Tabs",
  "Tab",
  "Section",
  "Callout",
  "Badges",
  "Badge",
  "Progress",
  "Buttons",
  "Button",
  "Form",
  "TextField",
  "SelectField",
  "Checkbox",
  "Reference",
] as const

export type ComponentName = (typeof COMPONENT_NAMES)[number]

/** The root component every program's `root` statement calls. */
export const ROOT_COMPONENT = "Stack" satisfies ComponentName

const markdown = (what: string) =>
  z.string().describe(`${what}, Markdown: wikilinks, citations and math work as in prose`)

/** The component schemas, built for one renderer type. */
const buildComponents = <C>(render: (name: ComponentName) => C) => {
  const define = <T extends z.ZodObject>(name: ComponentName, description: string, props: T) =>
    defineComponent({ name, description, props, component: render(name) })

  const Text = define(
    "Text",
    "A paragraph or more of Markdown.",
    z.object({ markdown: markdown("Text") }),
  )
  const Heading = define(
    "Heading",
    "A section heading inside the block.",
    z.object({ text: z.string(), level: z.enum(["2", "3", "4"]).optional() }),
  )
  const List = define(
    "List",
    "A bulleted or numbered list.",
    z.object({ items: z.array(markdown("Item")), ordered: z.boolean().optional() }),
  )
  const Table = define(
    "Table",
    "A table. Each row has one cell per column; cells are Markdown or numbers.",
    z.object({
      columns: z.array(z.string()),
      rows: z.array(z.array(z.union([z.string(), z.number()]))),
      caption: markdown("Caption").optional(),
    }),
  )
  const Figure = define(
    "Figure",
    "One key figure: a label, its value and an optional note such as a change.",
    z.object({
      label: z.string(),
      value: z.union([z.string(), z.number()]),
      note: z.string().optional(),
      tone: Tone.optional(),
    }),
  )
  const Figures = define(
    "Figures",
    "A row of key figures.",
    z.object({ items: z.array(Figure.ref) }),
  )
  const Series = define(
    "Series",
    "One named series of numbers, one per chart label.",
    z.object({ name: z.string(), values: z.array(z.number()) }),
  )
  // One schema object per chart: defining a component tags its schema with the component's name.
  const chartProps = () =>
    z.object({
      title: z.string(),
      labels: z.array(z.string()),
      series: z.array(Series.ref),
      unit: z.string().optional(),
      caption: markdown("Caption").optional(),
    })
  const BarChart = define("BarChart", "Bars comparing values across labels.", chartProps())
  const LineChart = define(
    "LineChart",
    "Lines showing values over ordered labels such as dates.",
    chartProps(),
  )
  const ShareChart = define(
    "ShareChart",
    "Parts of a whole, one value per label.",
    z.object({
      title: z.string(),
      labels: z.array(z.string()),
      values: z.array(z.number()),
      unit: z.string().optional(),
      caption: markdown("Caption").optional(),
    }),
  )
  const Callout = define(
    "Callout",
    "A highlighted note, tip, warning or danger.",
    z.object({
      text: markdown("Body"),
      kind: z.enum(["note", "tip", "warning", "danger"]).optional(),
      title: z.string().optional(),
    }),
  )
  const Badge = define(
    "Badge",
    "A short status label.",
    z.object({ text: z.string(), tone: Tone.optional() }),
  )
  const Badges = define(
    "Badges",
    "A row of status labels.",
    z.object({ items: z.array(Badge.ref) }),
  )
  const Progress = define(
    "Progress",
    "Progress towards a total.",
    z.object({ label: z.string(), value: z.number(), max: z.number().optional() }),
  )
  const Button = define(
    "Button",
    "A button. @ToAssistant sends its message as the person's next message, @OpenUrl opens an https or workspace link, @Copy copies text.",
    z.object({
      label: z.string(),
      action: ActionProp.optional(),
      variant: z.enum(["primary", "secondary"]).optional(),
    }),
  )
  const Buttons = define("Buttons", "A row of buttons.", z.object({ items: z.array(Button.ref) }))
  const TextField = define(
    "TextField",
    "A text input.",
    z.object({
      name: z.string(),
      label: z.string(),
      placeholder: z.string().optional(),
      multiline: z.boolean().optional(),
    }),
  )
  const SelectField = define(
    "SelectField",
    "A choice of one option.",
    z.object({ name: z.string(), label: z.string(), options: z.array(z.string()) }),
  )
  const Checkbox = define(
    "Checkbox",
    "A yes or no choice.",
    z.object({ name: z.string(), label: z.string() }),
  )
  const Form = define(
    "Form",
    "Questions for the person. Its buttons' @ToAssistant messages are sent with the answers.",
    z.object({
      name: z.string(),
      fields: z.array(z.union([TextField.ref, SelectField.ref, Checkbox.ref])),
      buttons: z.array(Button.ref),
    }),
  )
  const Reference = define(
    "Reference",
    "A live link to a workspace item by the id a tool returned. Readers without access see it as restricted.",
    z.object({ kind: z.enum(REFERENCE_KINDS), id: z.string(), label: z.string() }),
  )
  const leaves = [
    Text,
    Heading,
    List,
    Table,
    Figures,
    BarChart,
    LineChart,
    ShareChart,
    Callout,
    Badges,
    Progress,
    Buttons,
    Form,
    Reference,
  ] as const
  const Leaf = z.union(leaves.map((leaf) => leaf.ref) as unknown as [z.ZodType, z.ZodType])
  const Tab = define(
    "Tab",
    "One tab: a label and its blocks.",
    z.object({ label: z.string(), children: z.array(Leaf) }),
  )
  const Tabs = define(
    "Tabs",
    "Alternative views, one tab each.",
    z.object({ tabs: z.array(Tab.ref) }),
  )
  const Section = define(
    "Section",
    "A collapsible section, closed unless `open`.",
    z.object({ title: z.string(), children: z.array(Leaf), open: z.boolean().optional() }),
  )
  const Block = z.union(
    [...leaves, Tabs, Section].map((block) => block.ref) as unknown as [z.ZodType, z.ZodType],
  )
  const Stack = define(
    "Stack",
    "The block itself: its parts, top to bottom.",
    z.object({ children: z.array(Block) }),
  )
  const all: ReadonlyArray<DefinedComponent<z.ZodObject, C>> = [
    Stack,
    ...leaves,
    Figure,
    Series,
    Badge,
    Button,
    TextField,
    SelectField,
    Checkbox,
    Tabs,
    Tab,
    Section,
  ]
  return all
}

/** The library with a renderer per component (`render` is called once per component). */
export const makeLibrary = <C>(render: (name: ComponentName) => C): Library<C> =>
  createLibrary<C, typeof CopyAction>({
    id: "audit-answers@1",
    root: ROOT_COMPONENT,
    components: [...buildComponents(render)],
    actions: [CopyAction],
    componentGroups: [
      { name: "Layout", components: ["Stack", "Tabs", "Tab", "Section"] },
      { name: "Content", components: ["Text", "Heading", "List", "Table", "Callout", "Reference"] },
      {
        name: "Figures and charts",
        components: [
          "Figures",
          "Figure",
          "BarChart",
          "LineChart",
          "Series",
          "ShareChart",
          "Progress",
          "Badges",
          "Badge",
        ],
      },
      {
        name: "Actions",
        components: ["Buttons", "Button", "Form", "TextField", "SelectField", "Checkbox"],
      },
    ],
  }) as unknown as Library<C>

/** The library without renderers: what the server prompts with and checks programs against. */
export const library: Library<null> = makeLibrary(() => null)

/** Each component's prop names in positional order, as programs pass them. */
export const propOrder = (name: string): ReadonlyArray<string> | undefined => {
  const component = library.components[name]
  return component === undefined ? undefined : Object.keys(component.props.shape)
}
