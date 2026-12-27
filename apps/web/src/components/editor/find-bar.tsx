import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react"
import { useLingui } from "@lingui/react/macro"
import { useEditorState } from "@tiptap/react"
import type { Editor } from "@tiptap/core"
import { ArrowDown, ArrowUp, CaseSensitive, Replace, X } from "lucide-react"
import { Button } from "@audit/ui/button.tsx"
import { Input } from "@audit/ui/input.tsx"
import { findKey } from "@audit/web-core/editor/find-replace"
import { focusEditor } from "@audit/web-core/editor/focus-editor"

export interface FindBarProps {
  readonly editor: Editor
  readonly replace: boolean
  /** The view accepts edits; replacing is offered only then, and while the editor is unlocked. */
  readonly editable: boolean
  readonly onReplaceChange: (replace: boolean) => void
  readonly onClose: () => void
  /** Bumped each time find is asked for again, to select the query for typing over it. */
  readonly request: number
}

/**
 * The find (and replace) bar of a note: Enter and Shift+Enter step through the matches, Escape
 * closes it and returns to the text, keeping the current match selected.
 */
export const FindBar = ({
  editor,
  replace,
  editable,
  onReplaceChange,
  onClose,
  request,
}: FindBarProps) => {
  const { t, i18n } = useLingui()
  const [query, setQuery] = useState(() => {
    const { from, to, empty } = editor.state.selection
    return empty ? "" : editor.state.doc.textBetween(from, to, " ").slice(0, 200)
  })
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [replacement, setReplacement] = useState("")
  const queryRef = useRef<HTMLInputElement>(null)
  // The editor locks itself (read-only access, not yet synced) apart from the view's mode.
  const unlocked = useSyncExternalStore(
    (listener) => {
      editor.on("update", listener)
      editor.on("transaction", listener)
      return () => {
        editor.off("update", listener)
        editor.off("transaction", listener)
      }
    },
    () => editor.isEditable,
  )
  const canReplace = editable && unlocked
  const counts = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      const state = findKey.getState(current.state)
      return { total: state?.matches.length ?? 0, current: state?.current ?? -1 }
    },
  })

  useEffect(() => {
    editor.commands.setFindQuery(query, caseSensitive)
  }, [editor, query, caseSensitive])
  useEffect(() => () => void editor.commands.setFindQuery(""), [editor])
  useEffect(() => {
    queryRef.current?.focus()
    queryRef.current?.select()
  }, [request])

  const close = () => {
    onClose()
    focusEditor(editor)
  }
  /** Escape in either field closes the bar and returns to the text. */
  const escape = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Escape") return false
    event.preventDefault()
    event.stopPropagation()
    close()
    return true
  }
  const number = (value: number) => new Intl.NumberFormat(i18n.locale).format(value)
  const total = counts?.total ?? 0
  const position = (counts?.current ?? -1) + 1

  return (
    <search
      aria-label={replace && canReplace ? t`Find and replace in note` : t`Find in note`}
      className="sticky top-0 z-10 flex flex-wrap items-center gap-1 border-b border-hairline bg-surface/95 px-3 py-1.5 backdrop-blur print:hidden"
    >
      <div className="flex min-w-0 flex-1 items-center gap-1">
        <Input
          ref={queryRef}
          type="search"
          aria-label={t`Find`}
          placeholder={t`Find…`}
          value={query}
          className="h-7 min-w-0 flex-1"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (escape(event)) return
            if (event.key !== "Enter") return
            event.preventDefault()
            editor.commands.findStep(event.shiftKey ? -1 : 1)
          }}
        />
        <span
          className="min-w-16 text-center text-xs text-fg-muted tabular-nums"
          aria-live="polite"
        >
          {query === ""
            ? ""
            : total === 0
              ? t`No results`
              : t`${number(Math.max(position, 1))} of ${number(total)}`}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t`Match case`}
          aria-pressed={caseSensitive}
          className="aria-pressed:bg-tint"
          onClick={() => setCaseSensitive(!caseSensitive)}
        >
          <CaseSensitive aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t`Previous match`}
          disabled={total === 0}
          onClick={() => editor.commands.findStep(-1)}
        >
          <ArrowUp aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t`Next match`}
          disabled={total === 0}
          onClick={() => editor.commands.findStep(1)}
        >
          <ArrowDown aria-hidden="true" />
        </Button>
        {canReplace && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t`Replace`}
            aria-pressed={replace}
            className="aria-pressed:bg-tint"
            onClick={() => onReplaceChange(!replace)}
          >
            <Replace aria-hidden="true" />
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t`Close find`}
          onClick={close}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      {replace && canReplace && (
        <div className="flex w-full items-center gap-1">
          <Input
            aria-label={t`Replace with`}
            placeholder={t`Replace with…`}
            value={replacement}
            className="h-7 min-w-0 flex-1"
            onChange={(event) => setReplacement(event.target.value)}
            onKeyDown={(event) => {
              if (escape(event)) return
              if (event.key !== "Enter") return
              event.preventDefault()
              editor.commands.replaceMatch(replacement)
            }}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={total === 0}
            onClick={() => editor.commands.replaceMatch(replacement)}
          >
            {t`Replace`}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={total === 0}
            onClick={() => editor.commands.replaceAllMatches(replacement)}
          >
            {t`Replace all`}
          </Button>
        </div>
      )}
    </search>
  )
}
