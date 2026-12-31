/**
 * The graph's texts in English, Spanish (`i18n-es.ts`) and Brazilian Portuguese (`i18n-pt.ts`), in
 * the reader's language (English otherwise). `{name}` marks a value.
 */
const en = {
  graph: "Graph",
  workspaceGraph: "Workspace graph",
  graphOf: "Graph of {name}",
  // One node's type
  doc: "Doc",
  task: "Task",
  event: "Event",
  user: "Person",
  channel: "Channel",
  file: "File",
  folder: "Folder",
  tag: "Tag",
  item: "Item",
  // A type in the legend and the filters
  docs: "Docs",
  tasks: "Tasks",
  events: "Events",
  users: "People",
  channels: "Channels",
  files: "Files",
  folders: "Folders",
  tags: "Tags",
  items: "Items",
  link: "{count} link",
  links: "{count} links",
  nodeCount: "{count} item",
  nodesCount: "{count} items",
  legend: "Legend",
  hideUnlinked: "Hide unlinked items",
  // States
  nothing: "Nothing to show.",
  nothingFiltered: "Nothing matches these filters.",
  nothingLinked: "None of these items are linked.",
  nothingLocal: "Nothing links here yet.",
  noTypes: "Choose a type in the legend to draw it.",
  loadFailed: "The graph could not load.",
  retry: "Try again",
  arranging: "Arranging…",
  shown: "{shown} of {total} shown",
  shownMore: "{shown} of more than {total} shown",
  showMore: "Show up to {count}",
  noWebGL: "This browser cannot draw the graph, so it is listed.",
  noLayout: "The graph could not be arranged, so it is listed.",
  keys: "Arrow keys walk along links, Enter opens, Home goes back, plus and minus zoom.",
  // Toolbar
  search: "Search the graph",
  searchPlaceholder: "Find in graph",
  matchCount: "{count} match",
  matchesCount: "{count} matches",
  matchOf: "{index} of {count}",
  noMatches: "No matches",
  view: "View",
  viewGraph: "Graph",
  viewGraphOff: "Graph (this browser cannot draw it)",
  viewList: "List",
  reach: "Reach",
  depth1: "Its links",
  depth2: "Links of links",
  openGraph: "Open graph",
  changed: "Changed",
  lastDays: "Last {count} days",
  lastYear: "Last year",
  since: "Since {day}",
  // Saved layouts
  layout: "Layout",
  layouts: "Layouts",
  automatic: "Arranged automatically",
  saveNew: "Save as new layout…",
  overwrite: "Save places to “{name}”",
  rename: "Rename…",
  delete: "Delete…",
  name: "Name",
  newLayout: "New layout",
  renameLayout: "Rename layout",
  save: "Save",
  cancel: "Cancel",
  saved: "Layout saved",
  deleted: "Layout deleted",
  deleteTitle: "Delete the layout “{name}”?",
  deleteDescription: "Its filters and places are deleted. Nothing in the workspace changes.",
  pinnedHint: "Dragged nodes stay where you put them.",
  // Node menu
  nodeMenu: "Actions for {title}",
  open: "Open",
  openNewTab: "Open in new tab",
  copyLink: "Copy link",
  linkCopied: "Link copied",
  copyFailed: "Could not copy the link.",
  // List
  list: "Nodes",
  linkedTo: "Linked to {names}",
  andMore: "{names} and {count} more",
  notLinked: "Not linked",
  refused: "Something went wrong",
} satisfies Readonly<Record<string, string>>

export type TextKey = keyof typeof en

export type Table = { readonly [K in TextKey]: string }

export type Translate = (key: TextKey, values?: Readonly<Record<string, string | number>>) => string

/** Spanish and Portuguese load on first use, so a reader downloads one language only. */
const LOADERS: Readonly<Record<"es" | "pt", () => Promise<{ readonly table: Table }>>> = {
  es: () => import("./i18n-es.ts"),
  pt: () => import("./i18n-pt.ts"),
}

const loading = new Map<string, Promise<Table>>()

const languageOf = (locale: string): "en" | "es" | "pt" => {
  const language = locale.toLowerCase().split("-")[0]
  return language === "es" || language === "pt" ? language : "en"
}

/** The table for a locale: `es-*` and `pt-*` have their own, anything else reads English. */
export const loadTable = (locale: string): Promise<Table> => {
  const language = languageOf(locale)
  if (language === "en") return Promise.resolve(en)
  let table = loading.get(language)
  if (table === undefined) {
    table = LOADERS[language]().then((module) => module.table)
    loading.set(language, table)
  }
  return table
}

/** English, at hand at once. */
export const english: Table = en

export const translator =
  (table: Table): Translate =>
  (key, values = {}) =>
    table[key].replace(/\{(\w+)\}/g, (match, name: string) =>
      name in values ? String(values[name]) : match,
    )

const SINGULAR: Readonly<Record<string, TextKey>> = {
  doc: "doc",
  task: "task",
  event: "event",
  user: "user",
  channel: "channel",
  file: "file",
  folder: "folder",
  tag: "tag",
}

const PLURAL: Readonly<Record<string, TextKey>> = {
  doc: "docs",
  task: "tasks",
  event: "events",
  user: "users",
  channel: "channels",
  file: "files",
  folder: "folders",
  tag: "tags",
}

/** A node type's name: core's types by name, any other (a component's) as an item. */
export const typeName = (t: Translate, type: string): string => t(SINGULAR[type] ?? "item")

/** A node type's name in the legend and the filters. */
export const typePlural = (t: Translate, type: string): string => t(PLURAL[type] ?? "items")

/** "Doc: Plan, 3 links": what the live region and a list row say about a node. */
export const describeNode = (
  t: Translate,
  node: { readonly type: string; readonly title: string },
  links: number,
  format: (count: number) => string,
): string =>
  `${typeName(t, node.type)}: ${node.title}, ${t(links === 1 ? "link" : "links", { count: format(links) })}`
