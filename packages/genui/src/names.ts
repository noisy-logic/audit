/**
 * The library's names, without its schemas: what readers of programs need, kept apart from
 * `library.ts` so they load without zod.
 */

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
