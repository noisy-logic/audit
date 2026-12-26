import { useLingui } from "@lingui/react/macro"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import type { Editor } from "@tiptap/core"
import { useEffect, useEffectEvent, useRef, useState } from "react"
import { toast } from "sonner"
import type { DocId } from "@audit/domain/ids"
import { extractAnchors } from "@audit/editor/links"
import { docSwitchQuery, quickFindQuery, searchResultsQuery } from "@audit/web-core/search"
import { anchorsQuery } from "@audit/web-core/docs/queries"
import {
  WikilinkPicker,
  type PickerExtension,
  type PickerTrigger,
  type WikilinkItem,
} from "@audit/web-core/editor/mention-picker"
import { useSuggestionListbox } from "./suggestion-listbox.ts"
import { parseWikilinkQuery } from "@audit/web-core/docs/wikilink-query"
import { usePopupPlacement } from "../editor/editor-hooks.ts"
import {
  activeRow,
  anchorTargetOf,
  closeLinkAsTyped,
  pickerKey,
  type WikilinkRow,
  type WikilinkRowKind,
  wikilinkRows,
  wikilinkSearch,
} from "@audit/web-core/editor/picker-rows"

export interface WikilinkPickerOptions {
  /** The doc being edited: `[[#^` and `[[<its title>#` list its headings and blocks live. */
  readonly docId: DocId
  readonly docTitle: string
  /** The live editor, read for the current doc's anchors (unsaved ones included). */
  readonly editor: () => Editor | null
  /** Creates a doc titled `title` for the "Create doc" row; resolves to its id and title. */
  readonly onCreateDoc: (title: string) => Promise<{ readonly id: string; readonly title: string }>
  /** The trigger extension the hook drives; default `WikilinkPicker` (`![[` passes its own). */
  readonly picker?: PickerExtension<WikilinkItem>
  /** Lists stored files the caller can see too (the `![[` picker). Default false. */
  readonly files?: boolean
}

export interface WikilinkPickerState {
  readonly extension: PickerExtension<WikilinkItem>
  readonly trigger: PickerTrigger<WikilinkItem> | null
  readonly rows: ReadonlyArray<WikilinkRow>
  readonly active: number
  readonly loading: boolean
  readonly select: (row: WikilinkRow) => void
}

/**
 * Owns one editor's `[[` picker. `[[text` lists docs, tasks, people, channels and events the
 * caller can see (search is permission-filtered), plus "Create doc"; `[[@text` lists people and
 * `[[~text` channels; `[[Doc#text` lists the doc's headings and `[[Doc#^text` its blocks (from
 * `doc_anchors`, read with the caller's access); `[[#text` and `[[#^text` list the current doc's
 * headings and blocks from the live editor. `|alias` sets the alias.
 */
export function useWikilinkPicker(options: WikilinkPickerOptions): WikilinkPickerState {
  const { t } = useLingui()
  const { docId, docTitle, editor, onCreateDoc, picker = WikilinkPicker, files = false } = options
  const [trigger, setTrigger] = useState<PickerTrigger<WikilinkItem> | null>(null)
  const [index, setIndex] = useState(0)
  const keyHandler = useRef<(event: KeyboardEvent) => boolean>(() => false)
  // The newest trigger, read after an async create: the user may have kept typing meanwhile.
  const latest = useRef<PickerTrigger<WikilinkItem> | null>(null)
  const onTrigger = useEffectEvent((next: PickerTrigger<WikilinkItem> | null) => {
    latest.current = next
    setTrigger(next)
    setIndex(0)
  })
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => keyHandler.current(event))
  const extension = picker.configure({ onTrigger, onKeyDown })

  const open = trigger !== null
  const parsed = parseWikilinkQuery(trigger?.query ?? "")
  const alias = parsed.alias
  const { searchText, anchorDoc, inCurrentDoc, typed, typedFilter, anchorDocFilter } =
    wikilinkSearch(parsed, docTitle)

  const found = useQuery({
    ...quickFindQuery(searchText),
    enabled: open && parsed.kind === "search",
    placeholderData: keepPreviousData,
  })
  // Docs known by another name: the switcher's alias matches (permission-filtered).
  const aliased = useQuery({
    ...docSwitchQuery(searchText),
    enabled: open && parsed.kind === "search" && searchText !== "",
    placeholderData: keepPreviousData,
  })
  // `[[@` and `[[~` search one type: people or channels.
  const people = useQuery({
    ...searchResultsQuery(typedFilter),
    enabled: open && typed,
    placeholderData: keepPreviousData,
  })
  const docs = useQuery({
    ...searchResultsQuery(anchorDocFilter),
    enabled: open && parsed.kind === "anchor" && !inCurrentDoc,
  })
  const anchorTarget = anchorTargetOf(docs.data?.hits, anchorDoc)
  const stored = useQuery({
    ...anchorsQuery((anchorTarget?.entityId ?? docId) as DocId),
    enabled: open && parsed.kind === "anchor" && !inCurrentDoc && anchorTarget !== undefined,
  })

  const hits =
    parsed.kind === "search" ? (found.data ?? []) : typed ? (people.data?.hits ?? []) : []
  const live = editor()
  const rows = wikilinkRows({
    parsed,
    docId,
    docTitle,
    files,
    hits,
    aliased: aliased.data ?? [],
    anchorTarget,
    anchors: inCurrentDoc
      ? live === null
        ? []
        : extractAnchors(live.getJSON())
      : (stored.data ?? []),
  })
  const active = activeRow(index, rows.length)
  const loading =
    parsed.kind === "search"
      ? found.isPending
      : typed
        ? people.isPending
        : parsed.kind === "anchor" && !inCurrentDoc
          ? docs.isPending || (anchorTarget !== undefined && stored.isPending)
          : false

  const select = (row: WikilinkRow) => {
    if (row.kind === "target") {
      latest.current?.insert(row.item)
      return
    }
    void onCreateDoc(row.title).then(
      (doc) =>
        latest.current?.insert({
          targetType: "doc",
          targetId: doc.id,
          title: doc.title,
          anchor: null,
          alias,
        }),
      () => toast.error(t`Could not create the doc`),
    )
  }

  const handleKey = (event: KeyboardEvent): boolean => {
    if (trigger === null) return false
    if (
      event.key === "Enter" &&
      event.shiftKey &&
      parsed.kind !== "people" &&
      parsed.kind !== "channel"
    ) {
      const view = editor()?.view
      if (view === undefined) return false
      closeLinkAsTyped(view)
      return true
    }
    const action = pickerKey(event.key, active, rows.length)
    if (action === null) return false
    if ("move" in action) setIndex(action.move)
    else {
      const row = rows[action.choose]
      if (row !== undefined) select(row)
    }
    return true
  }

  useEffect(() => {
    keyHandler.current = handleKey
  })

  return { extension, trigger, rows, active, loading, select }
}

/** The `[[` menu: link targets with their type, or a doc's headings and blocks. */
export function WikilinkPickerMenu({ picker }: { readonly picker: WikilinkPickerState }) {
  const { t } = useLingui()
  const { trigger, rows, active, loading, select } = picker
  const { ref, placement } = usePopupPlacement(trigger?.rect ?? null, rows.length)
  const { listId, optionId } = useSuggestionListbox(
    trigger !== null,
    rows.length === 0 ? null : active,
  )

  if (trigger === null) return null

  const typeLabel: Record<WikilinkRowKind, string> = {
    doc: t`Doc`,
    task: t`Task`,
    user: t`Person`,
    channel: t`Channel`,
    event: t`Event`,
    file: t`File`,
    heading: t`Heading`,
    block: t`Block`,
  }

  return (
    <div
      ref={ref}
      className="fixed z-50 flex w-80 flex-col overflow-hidden rounded-md border bg-surface text-sm shadow-md"
      style={
        placement === null
          ? undefined
          : { top: placement.top, left: placement.left, maxHeight: placement.maxHeight }
      }
    >
      <div
        id={listId}
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- focus stays in the editor, which a <select> cannot allow
        role="listbox"
        aria-label={t`Link`}
        className="min-h-0 max-h-64 flex-1 overflow-y-auto p-1"
      >
        {rows.map((row, position) => {
          const key =
            row.kind === "target"
              ? `${row.item.targetType}:${row.item.targetId}:${row.item.anchor ?? ""}`
              : "create"
          const current = position === active
          return (
            <div
              key={key}
              id={optionId(position)}
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- focus stays in the editor, which a <select> cannot allow
              role="option"
              tabIndex={-1}
              aria-selected={current}
              className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded px-2 py-1 text-start max-md:min-h-11 ${current ? "bg-tint" : ""}`}
              onMouseDown={(event) => {
                event.preventDefault()
                select(row)
              }}
            >
              {row.kind === "target" ? (
                <>
                  <span className="truncate">{row.label}</span>
                  <span className="shrink-0 text-xs text-fg-muted">{typeLabel[row.type]}</span>
                </>
              ) : (
                <span className="truncate">{t`Create doc “${row.title}”`}</span>
              )}
            </div>
          )
        })}
      </div>
      {rows.length === 0 ? (
        <output className="px-3 pb-2 text-fg-muted">
          {loading ? t`Searching…` : t`No matches`}
        </output>
      ) : null}
    </div>
  )
}
