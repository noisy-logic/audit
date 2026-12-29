/**
 * Text a component offers for an editor (`TextField.offer`), shown in the text under the block
 * its selection ends in (under the whole text when nothing was selected): waiting, the result or
 * what went wrong, with Replace, Insert below, Copy, Try again and Discard. Nothing in the text
 * changes before the person picks one, and each change is one step of the editor's undo.
 *
 * The selection stays marked while the offer is open and follows edits around it. When its text
 * changed (by this person or anyone in the doc), it is looked for again; found nowhere, Replace
 * is withdrawn, so text someone changed meanwhile is never written over. One offer per editor: a
 * new one discards the last. Escape discards it and puts the selection back.
 */
import type { TextOffer } from "@audit/component-sdk/web"
import { Button } from "@audit/kit/button"
import { Select } from "@audit/kit/select"
import { Spinner } from "@audit/kit/spinner"
import { markdownToJson } from "@audit/editor/markdown"
import { toast } from "@audit/web-core/toast"
import { t } from "@lingui/core/macro"
import type { Editor } from "@tiptap/core"
import type { Node as PMNode } from "@tiptap/pm/model"
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"
import Clipboard from "lucide-solid/icons/clipboard"
import ListEnd from "lucide-solid/icons/list-end"
import Replace from "lucide-solid/icons/replace"
import RefreshCcw from "lucide-solid/icons/refresh-ccw"
import { createRoot, createSignal, Match, onMount, Show, Switch } from "solid-js"
import { insert } from "solid-js/web"
import { editorOwners } from "./binding.ts"
import { RichTextView } from "./rich-text-view.tsx"
import { type Span, writeMarkdown } from "./text-span.ts"

interface Marked {
  readonly at: Span
  /** The selection's text when offered; the whole text when `whole`. */
  readonly original: string
  readonly whole: boolean
  /** Its text is no longer anywhere in the doc: Replace is withdrawn. */
  readonly changed: boolean
  readonly element: HTMLElement
}

const key = new PluginKey<Marked | null>("textOffer")

const textOf = (doc: PMNode, at: Span) => doc.textBetween(at.from, at.to, "\n", " ")

/** Where `wanted` is, when it is in the doc exactly once. */
const locate = (doc: PMNode, wanted: string): Span | null => {
  if (wanted === "") return null
  let flat = ""
  const positions: Array<number> = []
  doc.descendants((node, pos) => {
    if (node.isText) {
      const text = node.text ?? ""
      for (let index = 0; index < text.length; index += 1) positions.push(pos + index)
      flat += text
    } else if (node.isBlock && flat !== "" && !flat.endsWith("\n")) {
      flat += "\n"
      positions.push(pos)
    }
  })
  const first = flat.indexOf(wanted)
  if (first === -1 || flat.indexOf(wanted, first + 1) !== -1) return null
  const from = positions[first]
  const last = positions[first + wanted.length - 1]
  if (from === undefined || last === undefined) return null
  const found = { from, to: last + 1 }
  return textOf(doc, found) === wanted ? found : null
}

/** After the top-level block `pos` is in: under the text it is about. */
const blockEnd = (doc: PMNode, pos: number) => {
  const resolved = doc.resolve(Math.min(pos, doc.content.size))
  return resolved.depth === 0 ? pos : resolved.after(1)
}

const plugin = new Plugin<Marked | null>({
  key,
  state: {
    init: () => null,
    apply: (tr, marked, _before, state) => {
      const meta: { readonly marked: Marked | null } | undefined = tr.getMeta(key)
      if (meta !== undefined) return meta.marked
      if (marked === null || !tr.docChanged) return marked
      if (marked.whole) {
        const at = { from: 0, to: state.doc.content.size }
        return { ...marked, at, changed: textOf(state.doc, at) !== marked.original }
      }
      // Text typed at either edge is not the selection's.
      const at = { from: tr.mapping.map(marked.at.from, 1), to: tr.mapping.map(marked.at.to, -1) }
      if (at.from <= at.to && textOf(state.doc, at) === marked.original)
        return { ...marked, at, changed: false }
      // A collaborator's change can arrive as the whole doc replaced: the text is looked for.
      const found = locate(state.doc, marked.original)
      return found === null
        ? { ...marked, at: { from: Math.min(at.from, at.to), to: at.to }, changed: true }
        : { ...marked, at: found, changed: false }
    },
  },
  props: {
    decorations: (state) => {
      const marked = key.getState(state)
      if (marked === null || marked === undefined) return null
      const { doc } = state
      const decorations = [
        Decoration.widget(
          marked.whole ? doc.content.size : blockEnd(doc, marked.at.to),
          () => marked.element,
          { side: 1, key: "text-offer", stopEvent: () => true, ignoreSelection: true },
        ),
      ]
      if (!marked.whole && !marked.changed && marked.at.from < marked.at.to)
        decorations.push(
          Decoration.inline(marked.at.from, marked.at.to, { class: "text-offer-range" }),
        )
      return DecorationSet.create(doc, decorations)
    },
  },
})

const withPlugin = new WeakSet<Editor>()
const open = new WeakMap<Editor, () => void>()

/** Shows `offer` under `at` (the whole text when `at` is empty); `false` when it cannot. */
export const showOffer = (editor: Editor, at: Span, offer: TextOffer): boolean => {
  const owner = editorOwners.get(editor)
  if (owner === undefined || editor.isDestroyed) return false
  open.get(editor)?.()
  if (!withPlugin.has(editor)) {
    editor.registerPlugin(plugin)
    withPlugin.add(editor)
    editor.on("destroy", () => open.get(editor)?.())
  }
  const whole = at.from === at.to
  const span = whole ? { from: 0, to: editor.state.doc.content.size } : at
  const element = document.createElement("div")
  element.contentEditable = "false"
  element.className = "text-offer"
  const original = textOf(editor.state.doc, span)
  const marked = (): Marked | null => key.getState(editor.state) ?? null
  const setMarked = (next: Marked | null) =>
    editor.view.dispatch(
      editor.state.tr.setMeta(key, { marked: next }).setMeta("addToHistory", false),
    )
  let dispose = () => {}
  const close = (refocus: boolean) => {
    if (open.get(editor) !== closeThis) return
    open.delete(editor)
    const last = marked()
    dispose()
    if (editor.isDestroyed) return
    setMarked(null)
    if (refocus && last !== null)
      editor
        .chain()
        .focus()
        .command(({ tr }) => {
          if (!last.whole && !last.changed)
            tr.setSelection(TextSelection.create(tr.doc, last.at.from, last.at.to))
          return true
        })
        .run()
  }
  const closeThis = () => close(false)
  open.set(editor, closeThis)
  dispose = createRoot((disposeRoot) => {
    insert(element, () => (
      <OfferCard
        editor={editor}
        offer={offer}
        marked={marked}
        whole={whole}
        onClose={(refocus) => close(refocus)}
      />
    ))
    return disposeRoot
  }, owner)
  setMarked({ at: span, original, whole, changed: false, element })
  return true
}

const OfferCard = (props: {
  readonly editor: Editor
  readonly offer: TextOffer
  readonly marked: () => Marked | null
  readonly whole: boolean
  readonly onClose: (refocus: boolean) => void
}) => {
  const [state, setState] = createSignal<
    | { readonly kind: "waiting" }
    | { readonly kind: "done"; readonly text: string }
    | { readonly kind: "failed"; readonly message: string }
  >({ kind: "waiting" })
  const [choice, setChoice] = createSignal(props.offer.choice?.value ?? null)
  // Follows the text after each transaction: whether Replace is still offered.
  const [tick, setTick] = createSignal(0)
  const follow = () => setTick((tick) => tick + 1)
  props.editor.on("transaction", follow)
  let controller: AbortController | undefined
  let region: HTMLDivElement | undefined
  const run = () => {
    controller?.abort()
    const current = new AbortController()
    controller = current
    setState({ kind: "waiting" })
    props.offer.result(current.signal, choice()).then(
      (text) => {
        if (!current.signal.aborted) setState({ kind: "done", text })
      },
      (error: unknown) => {
        if (current.signal.aborted) return
        setState({
          kind: "failed",
          message:
            error instanceof Error && error.message !== ""
              ? error.message
              : t`Something went wrong. Try again.`,
        })
      },
    )
  }
  onMount(() => {
    run()
    queueMicrotask(() => region?.focus({ preventScroll: true }))
    region?.scrollIntoView({ block: "nearest" })
  })
  const finish = (refocus: boolean) => {
    controller?.abort()
    props.editor.off("transaction", follow)
    props.onClose(refocus)
  }
  const editable = () => {
    tick()
    return !props.editor.isDestroyed && props.editor.isEditable
  }
  const changed = () => {
    tick()
    return props.marked()?.changed === true
  }
  const result = () => {
    const now = state()
    return now.kind === "done" ? now.text : null
  }
  const failure = () => {
    const now = state()
    return now.kind === "failed" ? now.message : null
  }
  const replace = () => {
    const text = result()
    const marked = props.marked()
    if (text === null || marked === null || marked.changed) return
    finish(false)
    writeMarkdown(props.editor, marked.at, text, { said: t`Text replaced` })
  }
  const insertBelow = () => {
    const text = result()
    const marked = props.marked()
    if (text === null || marked === null) return
    const { doc } = props.editor.state
    const at = marked.whole ? doc.content.size : blockEnd(doc, marked.at.to)
    finish(false)
    writeMarkdown(props.editor, { from: at, to: at }, text, { said: t`Text inserted`, block: true })
  }
  const copy = () => {
    const text = result()
    if (text === null) return
    navigator.clipboard.writeText(text).then(
      () => toast({ title: t`Copied` }),
      () => toast({ tone: "error", title: t`Could not copy` }),
    )
  }
  // A failure is said by its alert alone: once, not twice.
  const said = () => {
    const now = state()
    return now.kind === "waiting"
      ? t`Writing…`
      : now.kind === "done"
        ? t`${props.offer.title} is ready.`
        : ""
  }
  const heading = () =>
    failure() === null ? props.offer.title : t`${props.offer.title}: no result`
  // Try again hides itself while the text is made: focus stays in the offer, where Escape still
  // discards it and the new result arrives.
  const again = () => {
    run()
    region?.focus({ preventScroll: true })
  }
  return (
    // Escape from anywhere inside the offer discards it.
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      ref={(element) => (region = element)}
      role="region"
      aria-label={heading()}
      aria-busy={state().kind === "waiting" ? "true" : undefined}
      tabIndex={-1}
      class="my-2 flex flex-col gap-2 rounded-lg bg-surface p-3 text-base shadow-xs ring-1 ring-line outline-none select-text focus-visible:ring-2 focus-visible:ring-focus"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return
        event.preventDefault()
        event.stopPropagation()
        finish(true)
      }}
    >
      <div class="flex min-w-0 flex-wrap items-center gap-2">
        <p class="me-auto text-sm font-medium text-fg-strong">{heading()}</p>
        <Show when={props.offer.choice}>
          {(pick) => (
            <Select
              size="sm"
              class="w-44"
              label={pick().label}
              hideLabel
              options={pick().options}
              value={choice() ?? undefined}
              onChange={(value) => {
                setChoice(value)
                run()
              }}
            />
          )}
        </Show>
      </div>
      <p class="sr-only" aria-live="polite">
        {said()}
      </p>
      <Switch>
        <Match when={state().kind === "waiting"}>
          <p class="flex items-center gap-2 text-sm text-fg-subtle" aria-hidden="true">
            <Spinner size={14} />
            {t`Writing…`}
          </p>
        </Match>
        <Match when={failure()}>
          {(message) => (
            <p class="text-sm text-danger" role="alert">
              {message()}
            </p>
          )}
        </Match>
        <Match when={result()}>
          {(text) => (
            <div class="max-h-80 overflow-y-auto rounded-md bg-recessed px-3 py-2">
              <RichTextView doc={markdownToJson(text())} variant="compact" />
            </div>
          )}
        </Match>
      </Switch>
      <Show when={result() !== null && changed() && props.offer.replaces !== false}>
        <p class="text-sm text-fg-subtle">
          {props.whole
            ? t`The text changed since this was asked for, so it is not replaced. Insert it below or copy it.`
            : t`The selected text changed since this was asked for, so it is not replaced. Insert it below or copy it.`}
        </p>
      </Show>
      <div class="flex flex-wrap items-center gap-1">
        <Show when={result() !== null}>
          <Show when={editable() && props.offer.replaces !== false && !changed()}>
            <Button size="sm" variant="primary" icon={Replace} onClick={replace}>
              {t`Replace`}
            </Button>
          </Show>
          <Show when={editable()}>
            <Button
              size="sm"
              variant={props.offer.replaces === false || changed() ? "primary" : "secondary"}
              icon={ListEnd}
              onClick={insertBelow}
            >
              {t`Insert below`}
            </Button>
          </Show>
          <Button size="sm" variant="secondary" icon={Clipboard} onClick={copy}>
            {t`Copy`}
          </Button>
        </Show>
        <Show when={state().kind !== "waiting"}>
          <Button size="sm" variant="ghost" icon={RefreshCcw} onClick={again}>
            {t`Try again`}
          </Button>
        </Show>
        <Button size="sm" variant="ghost" class="ms-auto" onClick={() => finish(true)}>
          {t`Discard`}
        </Button>
      </div>
    </div>
  )
}
