/**
 * The composer as screens use it. The editor comes in its own chunk and gets its view a frame
 * after the page (`editor-surface.tsx`); until then a plain text field of the same shape holds
 * its place, says what the field is ("Message #design") and takes what is typed, clicked, picked
 * and sent. The editor then takes over in the same place, with that text, the caret where it was
 * and the send that was asked for. A composer that takes focus at once has no stand-in: it opens
 * on a person's press, after the page.
 */
import type { RichDoc } from "@audit/domain/tasks/schema"
import { IconButton } from "@audit/kit/button"
import { readDraft } from "@audit/web-core/chat/drafts"
import { t } from "@lingui/core/macro"
import type { Editor } from "@tiptap/core"
import Paperclip from "lucide-solid/icons/paperclip"
import SendHorizontal from "lucide-solid/icons/send-horizontal"
import { createSignal, Show, Suspense, untrack } from "solid-js"
import { lazy } from "../lib/lazy.ts"
import type { ComposerControls, ComposerProps } from "./composer.tsx"

const Loaded = lazy(() => import("./editors.ts").then((module) => ({ default: module.Composer })))

/** The text of a node of a document, at any depth. */
const textOf = (node: unknown): string => {
  if (typeof node !== "object" || node === null) return ""
  if ("text" in node && typeof node.text === "string") return node.text
  return "content" in node && Array.isArray(node.content) ? node.content.map(textOf).join("") : ""
}

/** A draft as the stand-in shows it: one line for each top-level block. */
const draftText = (doc: RichDoc | undefined): string => {
  const blocks = doc?.content
  return Array.isArray(blocks) ? blocks.map(textOf).join("\n") : ""
}

export const Composer = (props: ComposerProps) => (
  <Suspense>
    <Show when={!untrack(() => props.autofocus)} fallback={<Loaded {...props} />}>
      <StandInComposer {...props} />
    </Show>
  </Suspense>
)

const StandInComposer = (props: ComposerProps) => {
  const draftKey = untrack(() => props.draftKey)
  const draft = draftKey === undefined ? undefined : readDraft(draftKey)
  const initial = draftText(draft ?? untrack(() => props.initial) ?? undefined)
  const [ready, setReady] = createSignal(false)
  const [blank, setBlank] = createSignal(initial.trim() === "")
  let field: HTMLTextAreaElement | undefined
  let filePicker: HTMLInputElement | undefined
  let sendAsked = false
  const picked: File[] = []

  const handOver = (editor: Editor, controls: ComposerControls) => {
    const text = field?.value ?? initial
    const focused = field !== undefined && document.activeElement === field
    const caret = field?.selectionStart ?? text.length
    if (text !== initial) {
      editor.commands.setContent({
        type: "doc",
        content: text
          .split("\n")
          .map((line) =>
            line === ""
              ? { type: "paragraph" }
              : { type: "paragraph", content: [{ type: "text", text: line }] },
          ),
      })
    }
    setReady(true)
    if (focused) {
      // Each line is a paragraph: a line break in the field is two positions in the document.
      const lines = text.slice(0, caret).split("\n").length - 1
      const to = text === initial && draft !== undefined ? "end" : caret + 1 + lines
      // Once `ready` is on the page (a hidden editor takes no focus), still before the next key.
      queueMicrotask(() => {
        if (!editor.isDestroyed) controls.focus(to)
      })
    }
    if (picked.length > 0) controls.attach(picked.splice(0))
    if (sendAsked) controls.send()
  }

  return (
    <div class="grid">
      <div class={ready() ? "col-start-1 row-start-1" : "invisible col-start-1 row-start-1"}>
        <Suspense>
          <Loaded
            {...props}
            onReady={(editor, controls) => {
              handOver(editor, controls)
              props.onReady?.(editor, controls)
            }}
          />
        </Suspense>
      </div>
      <Show when={!ready()}>
        <div class="col-start-1 row-start-1 flex items-end gap-1">
          <div class="min-w-0 flex-1">
            <textarea
              ref={(element) => (field = element)}
              aria-label={props.label}
              placeholder={props.placeholder}
              dir="auto"
              rows={1}
              value={initial}
              disabled={props.disabled}
              class="rich-text rich-text-compact block max-h-60 min-h-9 w-full resize-none overflow-y-auto bg-transparent px-3 py-2 outline-none field-sizing-content placeholder:text-fg-placeholder"
              onInput={(event) => setBlank(event.currentTarget.value.trim() === "")}
              onKeyDown={(event) => {
                // Enter sends, as in the editor: the send waits for it.
                if (event.key !== "Enter" || event.shiftKey || event.isComposing) return
                event.preventDefault()
                if (!blank()) sendAsked = true
              }}
            />
          </div>
          <Show when={props.upload !== undefined}>
            <IconButton
              icon={Paperclip}
              label={t`Attach file`}
              disabled={props.disabled}
              onClick={() => filePicker?.click()}
            />
            <input
              ref={(element) => (filePicker = element)}
              type="file"
              multiple
              class="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(event) => {
                picked.push(...(event.currentTarget.files ?? []))
                event.currentTarget.value = ""
              }}
            />
          </Show>
          {props.actions}
          <IconButton
            icon={SendHorizontal}
            label={t`Send`}
            shortcut="Enter"
            variant="primary"
            disabled={blank() || props.disabled === true}
            onClick={() => (sendAsked = true)}
          />
        </div>
      </Show>
    </div>
  )
}
