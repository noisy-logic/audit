import { useLingui } from "@lingui/react/macro"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { useEffect, useEffectEvent, useRef, useState } from "react"
import { quickFindQuery, searchResultsQuery } from "@audit/web-core/search"
import {
  MentionPicker,
  type MentionItem,
  type MentionPickerExtension,
  type MentionTrigger,
  type MentionType,
} from "@audit/web-core/editor/mention-picker"
import { useSuggestionListbox } from "./suggestion-listbox.ts"
import { usePopupPlacement } from "../editor/editor-hooks.ts"
import {
  activeRow,
  MENTION_TABS,
  mentionFilter,
  type MentionRow,
  mentionRows,
  type MentionTab,
  mentionTabStep,
  mentionTabType,
  pickerKey,
} from "@audit/web-core/editor/picker-rows"

export interface MentionPickerState {
  readonly extension: MentionPickerExtension
  readonly trigger: MentionTrigger | null
  readonly tab: MentionTab
  readonly tabs: ReadonlyArray<MentionTab>
  readonly rows: ReadonlyArray<MentionRow>
  readonly active: number
  readonly loading: boolean
  readonly selectTab: (tab: MentionTab) => void
  readonly select: (item: MentionItem) => void
}

/** Owns one editor's `@` picker: the extension, the open trigger, and the menu data. */
export function useMentionPicker(): MentionPickerState {
  const [trigger, setTrigger] = useState<MentionTrigger | null>(null)
  const [tab, setTab] = useState<MentionTab>("all")
  const [index, setIndex] = useState(0)
  const keyHandler = useRef<(event: KeyboardEvent) => boolean>(() => false)
  const onTrigger = useEffectEvent((next: MentionTrigger | null) => setTrigger(next))
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => keyHandler.current(event))
  const extension = MentionPicker.configure({ onTrigger, onKeyDown })

  const open = trigger !== null
  const query = trigger?.query.trim() ?? ""
  const tabType = mentionTabType(tab)
  const recent = useQuery({
    ...quickFindQuery(query),
    enabled: open && tabType === null,
    placeholderData: keepPreviousData,
  })
  const typed = useQuery({
    ...searchResultsQuery(mentionFilter(query, tabType)),
    enabled: open && tabType !== null,
    placeholderData: keepPreviousData,
  })
  const hits = tabType === null ? (recent.data ?? []) : (typed.data?.hits ?? [])
  const rows = mentionRows(hits)
  const active = activeRow(index, rows.length)
  const loading = tabType === null ? recent.isPending : typed.isPending

  const selectTab = (next: MentionTab) => {
    setTab(next)
    setIndex(0)
  }

  const select = (item: MentionItem) =>
    trigger?.insert({ id: item.id, type: item.type, label: item.label })

  const handleKey = (event: KeyboardEvent): boolean => {
    if (trigger === null) return false
    const nextTab = mentionTabStep(event, tab)
    if (nextTab !== null) {
      selectTab(nextTab)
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

  return { extension, trigger, tab, tabs: MENTION_TABS, rows, active, loading, selectTab, select }
}

/**
 * Picker menu with type tabs. "All" lists recent items when the query is empty; a type tab asks the
 * search index for that type, so people, teams, tasks, docs, threads, and events are all reachable.
 */
export function MentionPickerMenu({ picker }: { readonly picker: MentionPickerState }) {
  const { t } = useLingui()
  const { trigger, tab, tabs, rows, active, loading, selectTab, select } = picker
  const { ref, placement } = usePopupPlacement(trigger?.rect ?? null, rows.length)
  const { listId, optionId } = useSuggestionListbox(
    trigger !== null,
    rows.length === 0 ? null : active,
  )

  if (trigger === null) return null

  const labels: Record<MentionTab, string> = {
    all: t`All`,
    people: t`People`,
    teams: t`Teams`,
    tasks: t`Tasks`,
    docs: t`Docs`,
    threads: t`Threads`,
    events: t`Events`,
  }
  const tabLabel = labels[tab]
  const typeLabel: Record<MentionType, string> = {
    user: t`Person`,
    team: t`Team`,
    task: t`Task`,
    doc: t`Doc`,
    message: t`Thread`,
    channel: t`Channel`,
    event: t`Event`,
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
        role="tablist"
        aria-label={t`Mention type`}
        aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
        title={t`Alt+← and Alt+→ change the type`}
        className="flex flex-wrap gap-1 border-b p-1"
      >
        {tabs.map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={`rounded px-2 py-0.5 text-xs focus-visible:ring-2 focus-visible:ring-focus ${tab === id ? "bg-tint font-medium" : "text-fg-muted"}`}
            onMouseDown={(event) => {
              event.preventDefault()
              selectTab(id)
            }}
          >
            {labels[id]}
          </button>
        ))}
      </div>
      <div
        id={listId}
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- focus stays in the editor, which a <select> cannot allow
        role="listbox"
        aria-label={t`Mention: ${tabLabel}`}
        className="min-h-0 max-h-64 flex-1 overflow-y-auto p-1"
      >
        {rows.map((row, position) => {
          const current = position === active
          return (
            <div
              key={`${row.type}:${row.id}`}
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
              <span className="truncate">{row.label}</span>
              <span className="shrink-0 text-xs text-fg-muted">
                {row.detail === undefined ? (
                  typeLabel[row.type]
                ) : (
                  <span className="font-mono tabular-nums">{row.detail}</span>
                )}
              </span>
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
