/**
 * Rich text with a saved value: a task's description, a comment. Ctrl/⌘+Enter or Save saves;
 * Escape or Cancel closes, asking first when there are changes. With `draftKey`, what is typed is
 * kept in this browser as it pauses (`web-core/chat/drafts`), so a closed tab or a reload brings it
 * back; saving or discarding forgets it.
 *
 * The save carries what the editing started from (`version`); when someone else changed the text
 * meanwhile (`TextConflict`), both versions are shown and the person chooses what to keep.
 */
import type { RichDoc } from "@audit/domain/tasks/schema"
import { Button } from "@audit/kit/button"
import { ConfirmDialog } from "@audit/kit/dialog"
import { Kbd } from "@audit/kit/kbd"
import { createDraftSaver, isBlankDoc } from "@audit/web-core/chat/composer"
import { readDraft, readDraftBase, writeDraftBase } from "@audit/web-core/chat/drafts"
import { errorKind } from "@audit/web-core/errors"
import { modKey } from "@audit/web-core/platform"
import { joinDocs, TextConflict, type TextBase } from "@audit/web-core/text-conflict"
import { t } from "@lingui/core/macro"
import type { Editor } from "@tiptap/core"
import { openContext } from "@audit/web-core/extensions/open-context"
import { createSignal, onCleanup, Show, untrack } from "solid-js"
import { type ConflictChoice, TextConflictDialog } from "../lib/text-conflict-dialog.tsx"
import { ComponentActionsMenu, editorTarget } from "../components/component-actions.tsx"
import { EditorSurface, type EditorContext } from "./editor-surface.tsx"
import { RichTextView } from "./rich-text-view.tsx"

export interface RichTextEditorProps extends EditorContext {
  /** The saved value the editor starts from. */
  readonly value: RichDoc | null
  /** The accessible name of the text ("Description", "New comment"). */
  readonly label: string
  /** The version of the saved value the editor starts from, sent with the save. */
  readonly version?: number
  /**
   * Saves the text over `base`, what the editing started from; a rejection keeps the editor open
   * with the reason, a `TextConflict` offers both versions.
   */
  readonly onSave: (doc: RichDoc, base: TextBase<RichDoc | null>) => Promise<unknown> | void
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
  /** What this text is, for components' actions on it: a task's description or a comment. */
  readonly field?: "task" | "comment"
  readonly autofocus?: boolean | "end"
}

/** A saved value edited in place. */
export const RichTextEditor = (props: RichTextEditorProps) => {
  const draftKey = untrack(() => props.draftKey)
  const restored = draftKey === undefined ? undefined : readDraft(draftKey)
  const saver = createDraftSaver(draftKey)
  // A restored draft is saved against what it was written over, not against today's text.
  const kept =
    draftKey === undefined || restored === undefined ? undefined : readDraftBase(draftKey)
  let base: TextBase<RichDoc | null> = kept ?? {
    value: untrack(() => props.value),
    version: untrack(() => props.version),
  }
  const keepBase = (next: TextBase<RichDoc | null>) => {
    base = next
    if (draftKey !== undefined) writeDraftBase(draftKey, next)
  }
  const [conflict, setConflict] = createSignal<{
    readonly theirs: RichDoc | null
    readonly version: number
    readonly mine: RichDoc
  }>()
  const [dirty, setDirty] = createSignal(restored !== undefined)
  const [blank, setBlank] = createSignal(isBlankDoc(restored ?? props.value ?? { type: "doc" }))
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  const [asking, setAsking] = createSignal(false)
  let editor: Editor | undefined
  /** The text as the editor opened with it. */
  let startedAs = ""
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
  // So does the page going (a reload, the tab closed or hidden), with the words since the pause.
  const leaving = () => {
    if (pending !== 0) keepDraft()
    saver.close()
  }
  const hidden = () => {
    if (document.visibilityState === "hidden") leaving()
  }
  window.addEventListener("pagehide", leaving)
  document.addEventListener("visibilitychange", hidden)
  onCleanup(() => {
    window.removeEventListener("pagehide", leaving)
    document.removeEventListener("visibilitychange", hidden)
  })

  const forget = () => {
    window.clearTimeout(pending)
    pending = 0
    saver.sent()
    if (draftKey !== undefined) writeDraftBase(draftKey, null)
  }
  const save = async (chosen?: RichDoc) => {
    if (editor === undefined || busy()) return
    const doc = chosen ?? (editor.getJSON() as RichDoc)
    if (props.allowEmpty !== true && isBlankDoc(doc)) return
    setBusy(true)
    setError(null)
    try {
      await props.onSave(doc, base)
      forget()
    } catch (reason) {
      if (reason instanceof TextConflict) {
        // The draft is kept meanwhile: a closed tab finds the text again.
        keepDraft()
        setConflict({ theirs: reason.theirs as RichDoc | null, version: reason.version, mine: doc })
        return
      }
      setError(
        errorKind(reason) === "network"
          ? t`You are offline. Your text is kept here; save again once you are back.`
          : t`Could not save. Your text is kept here; try again.`,
      )
    } finally {
      setBusy(false)
    }
  }
  // Typed and undone back to where it started (an assistant's Replace undone) is no change.
  const changed = () =>
    dirty() &&
    (restored !== undefined ||
      editor === undefined ||
      JSON.stringify(editor.getJSON()) !== startedAs)
  const cancel = () => {
    if (changed()) setAsking(true)
    else discard()
  }
  const discard = () => {
    forget()
    props.onCancel()
  }
  const choose = (choice: ConflictChoice) => {
    const found = conflict()
    if (found === undefined) return
    setConflict(undefined)
    if (choice === "theirs") return discard()
    // Mine or both, saved over their version now that it was seen.
    keepBase({ value: found.theirs, version: found.version })
    const doc = choice === "both" ? joinDocs(found.theirs, found.mine) : found.mine
    if (choice === "both") editor?.commands.setContent(doc)
    void save(doc)
  }

  return (
    <div class="flex flex-col gap-2">
      <div class="rounded-lg bg-surface ring-1 ring-control has-focus-visible:ring-2 has-focus-visible:ring-focus">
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
            startedAs = JSON.stringify(created.getJSON())
            // Closed while typing: the last words go to the draft before the editor is gone.
            created.on("destroy", () => {
              if (pending !== 0) keepDraft()
            })
          }}
          onChange={(changed) => {
            if (!dirty() && draftKey !== undefined) writeDraftBase(draftKey, base)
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
        <ComponentActionsMenu
          place="text"
          label={t`More for ${props.label}`}
          target={() =>
            editor === undefined
              ? { item: null, project: null, field: null }
              : editorTarget(
                  editor,
                  () => props.field ?? "text",
                  () => openContext.get().item,
                  "whole",
                )()
          }
        />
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
      <TextConflictDialog
        open={conflict() !== undefined}
        theirs={
          <Show when={conflict()?.theirs} fallback={<p class="text-fg-subtle">{t`(empty)`}</p>}>
            {(doc) => <RichTextView doc={doc()} />}
          </Show>
        }
        mine={<Show when={conflict()?.mine}>{(doc) => <RichTextView doc={doc()} />}</Show>}
        onChoose={choose}
        onClose={() => {
          setConflict(undefined)
          if (editor?.isDestroyed === false) editor.commands.focus()
        }}
      />
      <ConfirmDialog
        open={asking()}
        onOpenChange={(open) => {
          setAsking(open)
          // Discarded, the editor is gone with the form.
          if (!open && editor?.isDestroyed === false) editor.commands.focus()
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
