/**
 * What the editor's caret pickers (`@` mentions, `[[` and `![[` links, `#` tags) list and how keys
 * move through them. The interface asks the queries these name and draws the rows.
 */
import { taskRef } from "@audit/domain/projects/refs"
import { isTagPath } from "@audit/editor/sanitize"
import type { DocAnchor, DocSwitchHit } from "@audit/domain/docs/schema"
import type { SearchHit, SearchQuery } from "@audit/domain/search/schema"
import type { WikilinkTarget } from "@audit/editor/extensions"
import type { EditorView } from "@tiptap/pm/view"
import type { WikilinkQuery } from "../docs/wikilink-query.ts"
import {
  createPickerExtension,
  type MentionItem,
  type MentionType,
  type PickerExtension,
  type WikilinkItem,
} from "./mention-picker.ts"

/** What a picker does with a key: move the highlight, choose the highlighted row, or nothing. */
export type PickerKey = { readonly move: number } | { readonly choose: number } | null

/**
 * The arrows move the highlight round the `count` rows; Enter or Tab chooses the highlighted one.
 * `null` leaves the key to the editor.
 */
export const pickerKey = (key: string, active: number, count: number): PickerKey => {
  if (count === 0) return null
  if (key === "ArrowDown") return { move: (active + 1) % count }
  if (key === "ArrowUp") return { move: (active - 1 + count) % count }
  if (key === "Enter" || key === "Tab") return { choose: active }
  return null
}

/** The highlighted row, kept inside the rows there are. */
export const activeRow = (index: number, count: number): number =>
  Math.min(index, Math.max(count - 1, 0))

// --- `@` mentions -----------------------------------------------------------

export type MentionTab = "all" | "people" | "teams" | "tasks" | "docs" | "threads" | "events"

export const MENTION_TABS: ReadonlyArray<MentionTab> = [
  "all",
  "people",
  "teams",
  "tasks",
  "docs",
  "threads",
  "events",
]

/** Entity types the search index returns that the mention node can carry. */
const MENTIONABLE: Record<MentionType, true> = {
  user: true,
  team: true,
  task: true,
  doc: true,
  message: true,
  channel: true,
  event: true,
}

const isMentionType = (type: string): type is MentionType => Object.hasOwn(MENTIONABLE, type)

const TAB_TYPES: Record<Exclude<MentionTab, "all">, MentionType> = {
  people: "user",
  teams: "team",
  tasks: "task",
  docs: "doc",
  threads: "message",
  events: "event",
}

/** The one type a tab searches; `null` for "All", which lists recent items and quick finds. */
export const mentionTabType = (tab: MentionTab): MentionType | null =>
  tab === "all" ? null : TAB_TYPES[tab]

/** Alt with Left or Right steps through the tabs, which the caret never leaves for. */
export const mentionTabStep = (
  event: Pick<KeyboardEvent, "altKey" | "key">,
  tab: MentionTab,
): MentionTab | null => {
  if (!event.altKey || (event.key !== "ArrowRight" && event.key !== "ArrowLeft")) return null
  const step = event.key === "ArrowRight" ? 1 : -1
  const index = MENTION_TABS.indexOf(tab)
  return MENTION_TABS[(index + step + MENTION_TABS.length) % MENTION_TABS.length] ?? tab
}

/** Search filter for one picker query; no `types` for the "All" tab. */
export const mentionFilter = (q: string, type: MentionType | null): SearchQuery =>
  type === null ? { q, limit: 10 } : { q, types: type, limit: 10 }

/** A row of the picker: the item it inserts, and a task's key to tell same-named tasks apart. */
export interface MentionRow extends MentionItem {
  readonly detail?: string
}

/** `engineering#12` from a task hit's `/p/engineering/t/12` address. */
const taskRefOf = (url: string): string | undefined => {
  const match = /^\/p\/([^/]+)\/t\/(\d+)$/.exec(url)
  return match === null ? undefined : taskRef(decodeURIComponent(match[1]!), Number(match[2]))
}

/** The search hits a mention can point at, as rows. */
export const mentionRows = (hits: ReadonlyArray<SearchHit>): ReadonlyArray<MentionRow> =>
  hits.flatMap((hit) => {
    if (!isMentionType(hit.type)) return []
    const detail = hit.type === "task" ? taskRefOf(hit.url) : undefined
    const item = { id: hit.entityId, type: hit.type, label: hit.title }
    return [detail === undefined ? item : { ...item, detail }]
  })

// --- `[[` links ---------------------------------------------------------------

/** What a row links to: an entity type, or a heading or block of a doc. */
export type WikilinkRowKind = WikilinkTarget | "heading" | "block"

/** One row of the menu: a link target, or the offer to create a doc named after the query. */
export type WikilinkRow =
  | {
      readonly kind: "target"
      readonly item: WikilinkItem
      readonly label: string
      readonly type: WikilinkRowKind
    }
  | { readonly kind: "create"; readonly title: string }

/** Search result types a wikilink can point at. */
const LINKABLE: ReadonlyArray<string> = ["doc", "task", "user", "channel", "event"]
/** Files are linkable only where the picker lists them (`![[` embeds stored files). */
const isLinkable = (type: string, files: boolean): type is WikilinkTarget =>
  LINKABLE.includes(type) || (files && type === "file")

const ANCHOR_ROWS = 20
const ALIAS_ROWS = 5

const matches = (text: string, needle: string) => text.toLowerCase().includes(needle.toLowerCase())

/**
 * What a `[[` query asks for: `[[text` searches every linkable type (and aliases), `[[@text`
 * people and `[[~text` channels, `[[Doc#text` the named doc's headings (`#^` its blocks), and
 * `[[#text` the current doc's, read from the live editor.
 */
export const wikilinkSearch = (parsed: WikilinkQuery, docTitle: string) => {
  const searchText = parsed.kind === "search" ? parsed.text : ""
  const anchorDoc = parsed.kind === "anchor" ? parsed.doc : ""
  return {
    searchText,
    anchorDoc,
    /** `[[@` or `[[~`: one type, searched by `typedFilter`. */
    typed: parsed.kind === "people" || parsed.kind === "channel",
    typedFilter: {
      q: parsed.kind === "people" || parsed.kind === "channel" ? parsed.text : "",
      types: parsed.kind === "channel" ? "channel" : "user",
      limit: 10,
    } satisfies SearchQuery,
    /** The doc named before `#`, looked up by title. */
    anchorDocFilter: { q: anchorDoc, types: "doc", limit: 10 } satisfies SearchQuery,
    inCurrentDoc:
      parsed.kind === "anchor" &&
      (anchorDoc === "" || anchorDoc.toLowerCase() === docTitle.toLowerCase()),
  }
}

/** The doc named before `#`: an exact title match, else the best hit. */
export const anchorTargetOf = (
  hits: ReadonlyArray<SearchHit> | undefined,
  anchorDoc: string,
): SearchHit | undefined =>
  hits?.find((hit) => hit.title.toLowerCase() === anchorDoc.toLowerCase()) ?? hits?.[0]

/**
 * The menu's rows: link targets, docs known by an alias, a doc's headings or blocks, then
 * "Create doc" when no doc has the typed title or alias.
 */
export const wikilinkRows = (input: {
  readonly parsed: WikilinkQuery
  readonly docId: string
  readonly docTitle: string
  readonly files: boolean
  /** Quick find for `[[text`, or the typed search for `[[@` and `[[~`. */
  readonly hits: ReadonlyArray<SearchHit>
  /** Docs matching by alias (the quick switcher's). */
  readonly aliased: ReadonlyArray<DocSwitchHit>
  readonly anchorTarget: SearchHit | undefined
  /** The anchors of the doc named (or of the current doc, from the live editor). */
  readonly anchors: ReadonlyArray<DocAnchor>
}): ReadonlyArray<WikilinkRow> => {
  const { parsed, hits, aliased } = input
  const alias = parsed.alias
  const { searchText, inCurrentDoc } = wikilinkSearch(parsed, input.docTitle)
  const anchorRows = (): ReadonlyArray<WikilinkRow> => {
    if (parsed.kind !== "anchor") return []
    const target = inCurrentDoc
      ? { id: input.docId, title: input.docTitle }
      : input.anchorTarget === undefined
        ? undefined
        : { id: input.anchorTarget.entityId as string, title: input.anchorTarget.title }
    if (target === undefined) return []
    const kind = parsed.block ? "block" : "heading"
    return input.anchors
      .filter((anchor) => anchor.kind === kind && matches(anchor.text, parsed.text))
      .slice(0, ANCHOR_ROWS)
      .map((anchor) => ({
        kind: "target",
        type: kind,
        label: anchor.text === "" ? `^${anchor.anchorId}` : anchor.text,
        item: {
          targetType: "doc",
          targetId: target.id,
          title: target.title,
          anchor: parsed.block ? `^${anchor.anchorId}` : anchor.anchorId,
          alias,
        },
      }))
  }
  const targetRows: ReadonlyArray<WikilinkRow> = hits.flatMap((hit) =>
    isLinkable(hit.type, input.files)
      ? [
          {
            kind: "target" as const,
            type: hit.type,
            label: hit.title,
            item: {
              targetType: hit.type,
              targetId: hit.entityId,
              title: hit.title,
              anchor: null,
              alias,
            },
          },
        ]
      : [],
  )
  const aliasRows: ReadonlyArray<WikilinkRow> =
    parsed.kind === "search" && searchText !== ""
      ? aliased
          // One row per doc, and none for a doc already listed by its title.
          .filter(
            (hit, at, all) =>
              hit.match === "alias" &&
              !hits.some((listed) => listed.entityId === hit.docId) &&
              all.findIndex((other) => other.match === "alias" && other.docId === hit.docId) === at,
          )
          .slice(0, ALIAS_ROWS)
          .map((hit) => ({
            kind: "target" as const,
            type: "doc" as const,
            label: `${hit.text} (${hit.title})`,
            // Linked by its real title; the alias typed is what the link shows.
            item: {
              targetType: "doc" as const,
              targetId: hit.docId,
              title: hit.title,
              anchor: null,
              alias: alias ?? hit.text,
            },
          }))
      : []
  const wanted = searchText.toLowerCase()
  const exists =
    hits.some((hit) => hit.type === "doc" && hit.title.toLowerCase() === wanted) ||
    aliased.some((hit) => hit.match === "alias" && hit.text.toLowerCase() === wanted)
  return [
    ...targetRows,
    ...aliasRows,
    ...anchorRows(),
    ...(parsed.kind === "search" && searchText !== "" && !exists
      ? [{ kind: "create" as const, title: searchText }]
      : []),
  ]
}

/**
 * As in Obsidian, Shift+Enter links what was typed, without picking a suggestion: closing the
 * brackets turns `[[Title#Heading|alias` into that (unresolved) link. Not for `[[@` and `[[~`.
 */
export const closeLinkAsTyped = (view: EditorView): void => {
  const { from, to } = view.state.selection
  const closed = view.someProp("handleTextInput", (handle) =>
    handle(view, from, to, "]]", () => view.state.tr.insertText("]]", from, to)),
  )
  if (closed !== true) view.dispatch(view.state.tr.insertText("]]", from, to))
}

// --- `#` tags -----------------------------------------------------------------

/** Characters a typed tag may hold, after its `#`. */
const TYPED_TAG = /^#[\p{L}\p{N}_/-]+$/u

/**
 * Opens once `#` and a first tag character are typed after a space or at the start of a line (so
 * `#` alone, `# ` headings and `##` stay text), and closes on any other character. A choice
 * becomes a `tag` node.
 */
export const TagPicker: PickerExtension<string> = createPickerExtension<string>({
  name: "tagPicker",
  char: "#",
  allowSpaces: false,
  allow: (text) => TYPED_TAG.test(text),
  node: (path) => ({ type: "tag", attrs: { path } }),
})

/** Existing tags matching what was typed, then the typed tag itself when it is new. */
export const tagRows = (
  typed: string,
  existing: ReadonlyArray<string>,
): ReadonlyArray<{ readonly path: string; readonly isNew: boolean }> => [
  ...existing.map((path) => ({ path, isNew: false })),
  ...(isTagPath(typed) && !existing.includes(typed) ? [{ path: typed, isNew: true }] : []),
]
