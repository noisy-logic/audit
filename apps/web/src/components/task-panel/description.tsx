import { useLingui } from "@lingui/react/macro"
import { FileText } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import type { RichDoc, TaskDetail, UpdateTaskInput } from "@audit/domain/tasks/schema"
import { Button } from "@audit/ui/button.tsx"
import { EmptyState } from "../feedback.tsx"
import { RichEditor } from "./rich-editor.tsx"
import { RichText } from "../rich-text/rich-text.tsx"

interface DescriptionProps {
  readonly task: TaskDetail
  readonly canEdit: boolean
  readonly disabled: boolean
  readonly onSave: (patch: UpdateTaskInput) => void
}

/** True when the rich document has no text and no embedded content. */
const isBlank = (node: unknown): boolean => {
  if (typeof node !== "object" || node === null) return true
  const record = node as { type?: unknown; text?: unknown; content?: unknown }
  if (record.type === "image" || record.type === "fileAttachment" || record.type === "tag") {
    return false
  }
  if (typeof record.text === "string" && record.text.trim() !== "") return false
  return !Array.isArray(record.content) || record.content.every(isBlank)
}

export function Description({ task, canEdit, disabled, onSave }: DescriptionProps) {
  const { t } = useLingui()
  const [draft, setDraft] = useState<RichDoc | null>(null)
  const [editing, setEditing] = useState(false)
  // Bumping the epoch remounts the editor so it picks up the starting content.
  const [epoch, setEpoch] = useState(0)
  const blank = isBlank(task.description)
  // Closing the editor removes the focused element; focus goes back to the button that opens it,
  // once the saved description decides which button that is ("Add…" or "Edit…").
  const opener = useRef<HTMLButtonElement>(null)
  const refocusWhenBlank = useRef<boolean | null>(null)
  useEffect(() => {
    if (editing || refocusWhenBlank.current !== blank) return
    refocusWhenBlank.current = null
    opener.current?.focus()
  })

  const startEditing = () => {
    refocusWhenBlank.current = null
    setDraft(task.description)
    setEpoch((value) => value + 1)
    setEditing(true)
  }

  const stopEditing = (savedBlank: boolean) => {
    setDraft(null)
    setEditing(false)
    refocusWhenBlank.current = savedBlank
  }

  const save = () => {
    if (draft === null) return stopEditing(blank)
    onSave({ description: draft })
    stopEditing(isBlank(draft))
  }

  return (
    <section aria-labelledby="task-description-heading" className="space-y-3">
      <div className="flex items-center justify-end gap-2 empty:hidden">
        <h2 id="task-description-heading" className="sr-only">
          {t`Description`}
        </h2>
        {canEdit && !editing && !blank && (
          <Button ref={opener} type="button" variant="outline" size="sm" onClick={startEditing}>
            {t`Edit description`}
          </Button>
        )}
        {editing && (
          <div className="flex gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => stopEditing(blank)}>
              {t`Cancel`}
            </Button>
            <Button type="button" size="sm" disabled={disabled} onClick={save}>
              {t`Save description`}
            </Button>
          </div>
        )}
      </div>
      {editing ? (
        <RichEditor
          key={epoch}
          value={task.description}
          label={t`Description`}
          onChange={setDraft}
          tags
          focusOnMount
        />
      ) : blank ? (
        <div className="flex flex-wrap items-center gap-3">
          <EmptyState size="sm" icon={FileText} title={t`No description yet.`} />
          {canEdit && (
            <Button ref={opener} type="button" variant="outline" size="sm" onClick={startEditing}>
              {t`Add a description…`}
            </Button>
          )}
        </div>
      ) : (
        <RichText key={task.version} doc={task.description} className="text-base" />
      )}
    </section>
  )
}
