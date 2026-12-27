/**
 * The compact composer for chat: Enter sends, Shift+Enter breaks the line (a new item in a list,
 * a new line in code), the draft is kept per `draftKey` as typing pauses, and `onTyping` is called
 * at most every two seconds while someone types. The chat screen draws the box around it.
 */
import type { RichDoc } from "@audit/domain/tasks/schema"
import { IconButton } from "@audit/kit/button"
import {
  createDraftSaver,
  insertUploadedFile,
  isBlankDoc,
  TYPING_REFRESH_MS,
} from "@audit/web-core/chat/composer"
import { readDraft } from "@audit/web-core/chat/drafts"
import { toast } from "@audit/web-core/toast"
import { t } from "@lingui/core/macro"
import type { Editor } from "@tiptap/core"
import Paperclip from "lucide-solid/icons/paperclip"
import SendHorizontal from "lucide-solid/icons/send-horizontal"
import { createSignal, onCleanup, Show, untrack, type JSX } from "solid-js"
import { EditorSurface, type EditorContext } from "./editor-surface.tsx"

export interface ComposerProps extends EditorContext {
  readonly label: string
  readonly placeholder?: string
  /** Sends the message; the box empties when it resolves and keeps the text when it rejects. */
  readonly onSend: (doc: RichDoc) => Promise<unknown> | void
  /** Where the unsent text is kept (`channel:<id>`, `thread:<id>`). */
  readonly draftKey?: string
  /** Someone is typing; called at most every two seconds. */
  readonly onTyping?: () => void
  /** Escape in an empty box (closing a thread, say). */
  readonly onEscape?: () => void
  readonly disabled?: boolean
  readonly autofocus?: boolean
  /** More buttons beside Attach and Send. */
  readonly actions?: JSX.Element
  /** The editor once it exists, for the screen's own commands (edit the last message…). */
  readonly onReady?: (editor: Editor) => void
}

export const Composer = (props: ComposerProps) => {
  const draftKey = untrack(() => props.draftKey)
  const saver = createDraftSaver(draftKey)
  const [blank, setBlank] = createSignal(true)
  const [sending, setSending] = createSignal(false)
  let editor: Editor | undefined
  let picker: HTMLInputElement | undefined
  let typedAt = 0
  onCleanup(() => saver.close())

  const send = async () => {
    if (editor === undefined || sending() || props.disabled === true) return
    const doc = editor.getJSON() as RichDoc
    if (isBlankDoc(doc)) return
    setSending(true)
    try {
      await props.onSend(doc)
      saver.sent()
      editor.commands.clearContent(true)
    } catch {
      toast({ tone: "error", title: t`Your message was not sent.` })
    } finally {
      setSending(false)
    }
  }

  return (
    <div class="flex items-end gap-1">
      <div class="min-w-0 flex-1">
        <EditorSurface
          {...props}
          variant="compact"
          content={draftKey === undefined ? null : (readDraft(draftKey) ?? null)}
          editable={props.disabled !== true}
          class="max-h-60 min-h-9 overflow-y-auto px-3 py-2"
          autofocus={props.autofocus === true ? "end" : false}
          keys={{
            Enter: () => {
              void send()
              return true
            },
            "Mod-Enter": () => {
              void send()
              return true
            },
            Escape: () => {
              if (props.onEscape === undefined || !blank()) return false
              props.onEscape()
              return true
            },
          }}
          onReady={(created) => {
            editor = created
            setBlank(created.isEmpty)
            props.onReady?.(created)
          }}
          onChange={(changed) => {
            setBlank(changed.isEmpty)
            saver.save(changed.getJSON() as RichDoc)
            const now = Date.now()
            if (props.onTyping !== undefined && now - typedAt > TYPING_REFRESH_MS) {
              typedAt = now
              props.onTyping()
            }
          }}
        />
      </div>
      <Show when={props.upload}>
        {(upload) => (
          <>
            <input
              ref={(element) => (picker = element)}
              type="file"
              multiple
              class="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(event) => {
                const files = [...(event.currentTarget.files ?? [])]
                event.currentTarget.value = ""
                for (const file of files) {
                  upload()(file).then(
                    (ref) => {
                      if (editor !== undefined && !editor.isDestroyed)
                        insertUploadedFile(editor, ref)
                    },
                    () =>
                      toast({
                        tone: "error",
                        title: t`The file could not be uploaded.`,
                        description: file.name,
                      }),
                  )
                }
              }}
            />
            <IconButton
              icon={Paperclip}
              label={t`Attach a file`}
              disabled={props.disabled}
              onClick={() => picker?.click()}
            />
          </>
        )}
      </Show>
      {props.actions}
      <IconButton
        icon={SendHorizontal}
        label={t`Send`}
        shortcut="Enter"
        variant="primary"
        disabled={blank() || props.disabled === true}
        aria-busy={sending() ? "true" : undefined}
        onClick={() => void send()}
      />
    </div>
  )
}
