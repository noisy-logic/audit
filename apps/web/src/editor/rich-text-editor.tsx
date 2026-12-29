/**
 * Rich text with a saved value: a task's description, a comment. Ctrl/⌘+Enter or Save saves;
 * Escape or Cancel closes, asking first when there are changes. With `draftKey`, what is typed is
 * kept in this browser as it pauses (`web-core/chat/drafts`), so a closed tab or a reload brings it
 * back; saving or discarding forgets it.
 */
import type { RichDoc } from "@audit/domain/tasks/schema"
import { Button } from "@audit/kit/button"
import { ConfirmDialog } from "@audit/kit/dialog"
import { Kbd } from "@audit/kit/kbd"
import { createDraftSaver, isBlankDoc } from "@audit/web-core/chat/composer"
import { readDraft } from "@audit/web-core/chat/drafts"
import { errorKind } from "@audit/web-core/errors"
import { modKey } from "@audit/web-core/platform"
import { t } from "@lingui/core/macro"
import type { Editor } from "@tiptap/core"
import { createSignal, onCleanup, Show, untrack } from "solid-js"
import { EditorSurface, type EditorContext } from "./editor-surface.tsx"

export interface RichTextEditorProps extends EditorContext {
  /** The saved value the editor starts from. */
  readonly value: RichDoc | null
  /** The accessible name of the text ("Description", "New comment"). */
  readonly label: string
  /** Saves the text; a rejection keeps the editor open with the reason. */
  readonly onSave: (doc: RichDoc) => Promise<unknown> | void
  /** Closes the editor without saving (after asking, when there were changes). */
  readonly onCancel: () => void
  readonly saveLabel?: string
  readonly placeholder?: string
  /** Where the unsaved text is kept in this browser; none keeps nothing. */
  readonly draftKey?: string
  /** Typing `#tag` makes a tag (descriptions; not comments). */
  readonly tags?: boolean
  /** The tighter rhythm of comments. */
  readonly compact?: boolean
  /** A blank text may be saved (clearing a description); a comment may not. */
  readonly allowEmpty?: boolean
  readonly autofocus?: boolean | "end"
}

/** A saved value edited in place. */
export const RichTextEditor = (props: RichTextEditorProps) => {
  const draftKey = untrack(() => props.draftKey)
  const restored = draftKey === undefined ? undefined : readDraft(draftKey)
  const saver = createDraftSaver(draftKey)
  const [dirty, setDirty] = createSignal(restored !== undefined)
  const [blank, setBlank] = createSignal(isBlankDoc(restored ?? props.value ?? { type: "doc" }))
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  const [asking, setAsking] = createSignal(false)
  let editor: Editor | undefined
  // The text is read for the draft once typing pauses, not on every key: a long text costs
  // milliseconds to serialise.
  let pending = 0
  const keepDraft = () => {
    window.clearTimeout(pending)
    pending = 0
    if (editor !== undefined) saver.save(editor.getJSON() as RichDoc)
  }
  // Leaving without saving or discarding (another page, a closed panel) keeps the draft.
  onCleanup(() => saver.close())

  const save = async () => {
    if (editor === undefined || busy()) return
    const doc = editor.getJSON() as RichDoc
    if (props.allowEmpty !== true && isBlankDoc(doc)) return
    setBusy(true)
    setError(null)
    try {
      await props.onSave(doc)
      window.clearTimeout(pending)
      pending = 0
      saver.sent()
    } catch (reason) {
      setError(
        errorKind(reason) === "network"
          ? t`You are offline. Your text is kept here; save again once you are back.`
          : t`Could not save. Your text is kept here; try again.`,
      )
    } finally {
      setBusy(false)
    }
  }
  const cancel = () => {
    if (dirty()) setAsking(true)
    else props.onCancel()
  }
  const discard = () => {
    window.clearTimeout(pending)
    pending = 0
    saver.sent()
    props.onCancel()
  }

  return (
    <div class="flex flex-col gap-2">
      <div class="rounded-lg bg-surface ring-1 ring-control focus-within:ring-2 focus-within:ring-focus">
        <EditorSurface
          {...props}
          variant="rich"
          content={restored ?? props.value}
          tags={props.tags}
          class={
            props.compact === true ? "rich-text-compact min-h-16 px-3 py-2" : "min-h-24 px-3 py-2"
          }
          autofocus={props.autofocus ?? "end"}
          keys={{
            "Mod-Enter": () => {
              void save()
              return true
            },
            Escape: () => {
              cancel()
              return true
            },
          }}
          onReady={(created) => {
            editor = created
            // Closed while typing: the last words go to the draft before the editor is gone.
            created.on("destroy", () => {
              if (pending !== 0) keepDraft()
            })
          }}
          onChange={(changed) => {
            setDirty(true)
            setBlank(changed.isEmpty)
            if (draftKey === undefined) return
            window.clearTimeout(pending)
            pending = window.setTimeout(keepDraft, 300)
          }}
        />
      </div>
      <Show when={restored !== undefined}>
        <p class="text-sm text-fg-subtle">{t`Your unsaved text from before is back.`}</p>
      </Show>
      <Show when={error()}>
        {(message) => (
          <p role="alert" class="text-sm text-danger">
            {message()}
          </p>
        )}
      </Show>
      <div class="flex flex-wrap items-center justify-end gap-2">
        <span class="me-auto text-xs text-fg-subtle pointer-coarse:hidden">
          <Kbd keys={[modKey(), "Enter"]} /> {t`to save`}
        </span>
        <Button variant="ghost" size="sm" onClick={cancel}>
          {t`Cancel`}
        </Button>
        <Button
          variant="primary"
          size="sm"
          loading={busy()}
          disabled={props.allowEmpty !== true && blank()}
          onClick={() => void save()}
        >
          {props.saveLabel ?? t`Save`}
        </Button>
      </div>
      <ConfirmDialog
        open={asking()}
        onOpenChange={(open) => {
          setAsking(open)
          if (!open) editor?.commands.focus()
        }}
        title={t`Discard your changes?`}
        description={t`What you typed here will be lost.`}
        confirmLabel={t`Discard`}
        danger
        onConfirm={discard}
      />
    </div>
  )
}
