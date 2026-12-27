import { useLingui } from "@lingui/react/macro"
import { useEffect, useRef } from "react"
import { useSuggestionListbox } from "../mentions/suggestion-listbox.ts"
import type { SlashState } from "@audit/web-core/editor/slash"
import { usePopupPlacement } from "../editor/editor-hooks.ts"

/** The `/` command list, anchored under the caret. Keyboard handling lives in the suggestion plugin. */
export const SlashMenu = ({ state }: { readonly state: SlashState }) => {
  const { t } = useLingui()
  const rect = state.rect
  const { ref, placement } = usePopupPlacement(rect, state.items.length)
  const current = useRef<HTMLDivElement | null>(null)
  const highlightedKey = state.items[state.index]?.key
  const shown = rect !== null && !(state.loading && state.items.length === 0)
  const { listId, optionId } = useSuggestionListbox(
    shown,
    highlightedKey === undefined ? null : state.index,
  )
  // The list scrolls: keep the highlighted command in view as the arrow keys move it.
  useEffect(() => {
    if (highlightedKey !== undefined) current.current?.scrollIntoView({ block: "nearest" })
  }, [highlightedKey])
  // The first list of a new menu is still being computed: show nothing rather than "No matches".
  if (!shown) return null
  return (
    <div
      ref={ref}
      className="bg-surface text-fg fixed z-50 max-h-72 w-64 overflow-auto rounded-md border p-1 shadow-md"
      style={
        placement === null
          ? { top: rect.bottom + 6, left: rect.left }
          : { top: placement.top, left: placement.left, maxHeight: placement.maxHeight }
      }
    >
      <div
        id={listId}
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- focus stays in the editor, which a <select> cannot allow
        role="listbox"
        aria-label={t`Insert block`}
      >
        {state.items.map((item, index) => (
          <div
            key={item.key}
            ref={index === state.index ? current : undefined}
            id={optionId(index)}
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- focus stays in the editor, which a <select> cannot allow
            role="option"
            tabIndex={-1}
            aria-selected={index === state.index}
            className={`block w-full cursor-pointer rounded-sm px-2 py-1.5 text-left text-sm ${
              index === state.index ? "bg-tint text-fg" : ""
            }`}
            onMouseDown={(event) => {
              event.preventDefault()
              state.select(item)
            }}
          >
            {item.title}
          </div>
        ))}
      </div>
      {state.items.length === 0 && (
        <output className="text-fg-muted p-2 text-sm">{t`No matches`}</output>
      )}
    </div>
  )
}
