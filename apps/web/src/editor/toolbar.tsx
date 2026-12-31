/**
 * The bubble toolbar over selected text, and the find-and-replace bar. The toolbar is reached from
 * the text with Alt+F10 (the arrows move along it, Escape goes back to the text), and shows by
 * itself when text is selected with the pointer. Components' actions on a selection close it, in
 * one menu (`component-actions.tsx`). Over a selected image it holds the image's alt text,
 * Replace and Delete instead of the text's marks.
 */
import { isSafeHref } from "@audit/editor/href"
import { Button, IconButton, type Icon } from "@audit/kit/button"
import { Menu } from "@audit/kit/menu"
import { cx, fieldInput, field, popup } from "@audit/kit/recipes.ts"
import { findKey } from "@audit/web-core/editor/find-replace"
import { selectionDoc } from "@audit/web-core/editor/markdown-clipboard"
import { copyMarkdown } from "@audit/web-core/editor/restricted-clipboard"
import { plural, t } from "@lingui/core/macro"
import { useQueryClient } from "@tanstack/solid-query"
import { posToDOMRect, type Editor } from "@tiptap/core"
import { NodeSelection } from "@tiptap/pm/state"
import ArrowDown from "lucide-solid/icons/arrow-down"
import ArrowUp from "lucide-solid/icons/arrow-up"
import Bold from "lucide-solid/icons/letter-b"
import CaseSensitive from "lucide-solid/icons/case-sensitive"
import ClipboardCopy from "lucide-solid/icons/clipboard-copy"
import Code from "lucide-solid/icons/code"
import Highlighter from "lucide-solid/icons/highlighter"
import ImageUp from "lucide-solid/icons/image-up"
import Italic from "lucide-solid/icons/italic"
import Link from "lucide-solid/icons/link"
import Strikethrough from "lucide-solid/icons/strikethrough"
import Trash from "lucide-solid/icons/trash"
import Unlink from "lucide-solid/icons/link-broken"
import X from "lucide-solid/icons/x"
import { createEffect, createSignal, For, on, Show, untrack } from "solid-js"
import { Portal } from "solid-js/web"
import {
  actionEntries,
  type TargetSource,
  useComponentActions,
} from "../components/component-actions.tsx"
import { navIcon } from "../shell/nav.ts"
import { sameFlags, useEditorState } from "./binding.ts"

interface Format {
  readonly key: string
  readonly name: () => string
  readonly icon: Icon
  readonly keys: string
  readonly run: (editor: Editor) => boolean
}

const FORMATS: ReadonlyArray<Format> = [
  {
    key: "bold",
    name: () => t`Bold`,
    icon: Bold,
    keys: "Mod+B",
    run: (e) => e.chain().focus().toggleBold().run(),
  },
  {
    key: "italic",
    name: () => t`Italic`,
    icon: Italic,
    keys: "Mod+I",
    run: (e) => e.chain().focus().toggleItalic().run(),
  },
  {
    key: "strike",
    name: () => t`Strikethrough`,
    icon: Strikethrough,
    keys: "Mod+Shift+S",
    run: (e) => e.chain().focus().toggleStrike().run(),
  },
  {
    key: "code",
    name: () => t`Inline code`,
    icon: Code,
    keys: "Mod+E",
    run: (e) => e.chain().focus().toggleCode().run(),
  },
  {
    key: "highlight",
    name: () => t`Highlight`,
    icon: Highlighter,
    keys: "Mod+Shift+H",
    run: (e) => e.chain().focus().toggleHighlight().run(),
  },
]

interface Shown {
  readonly open: boolean
  readonly from: number
  readonly to: number
  /** An image is selected: its alt text, else `null`. */
  readonly alt: string | null
  readonly bold: boolean
  readonly italic: boolean
  readonly strike: boolean
  readonly code: boolean
  readonly highlight: boolean
  readonly link: boolean
}

/**
 * The toolbar's state while no text is selected: one value, so typing (which moves the caret on
 * every key) changes nothing the toolbar draws.
 */
const CLOSED: Shown = {
  open: false,
  from: 0,
  to: 0,
  alt: null,
  bold: false,
  italic: false,
  strike: false,
  code: false,
  highlight: false,
  link: false,
}

/**
 * Formatting for the selected text, over it. `focusRequest` is bumped by Alt+F10 in the text,
 * which moves focus to the first button.
 */
export const BubbleToolbar = (props: {
  readonly editor: Editor
  readonly focusRequest: number
  /** What components' actions on the selection run on. */
  readonly target: TargetSource
  /** Puts another picture in place of the selected image; without it there is no Replace. */
  readonly onReplaceImage?: () => void
}) => {
  let element: HTMLDivElement | undefined
  const queryClient = useQueryClient()
  const actions = useComponentActions("selection")
  const [inside, setInside] = createSignal(false)
  const [linking, setLinking] = createSignal(false)
  const state = useEditorState<Shown>(
    props.editor,
    (editor) => {
      const { from, to, empty } = editor.state.selection
      if (empty || !editor.isEditable) return CLOSED
      const image = selectedImage(editor)
      return {
        open: editor.isFocused,
        from,
        to,
        alt: image === null ? null : altOf(image),
        bold: editor.isActive("bold"),
        italic: editor.isActive("italic"),
        strike: editor.isActive("strike"),
        code: editor.isActive("code"),
        highlight: editor.isActive("highlight"),
        link: editor.isActive("link"),
      }
    },
    sameFlags,
  )
  const shown = () => state().open || inside()
  createEffect(() => {
    if (!shown() || element === undefined) return
    const { from, to } = state()
    const rect = posToDOMRect(props.editor.view, from, to)
    const height = element.offsetHeight
    const above = rect.top - height - 6
    element.style.top = `${above < 8 ? rect.bottom + 6 : above}px`
    element.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - element.offsetWidth - 8))}px`
  })
  // Only a new Alt+F10 moves focus here: followed, the selection's changes (focus going back to
  // the text with Escape) brought it straight back to the first button.
  createEffect(
    on(
      () => props.focusRequest,
      (request) => {
        if (request === 0 || !untrack(state).open) return
        queueMicrotask(() => {
          const first = element?.querySelector<HTMLElement>("button, input")
          if (first === null || first === undefined) return
          // Shown before the move: the text's blur closes the toolbar before its focusin comes,
          // and focus then fell to the page.
          setInside(true)
          first.focus()
          if (!element?.contains(document.activeElement)) setInside(false)
        })
      },
    ),
  )
  // Closed, the toolbar opens next time on its buttons, not on a forgotten address.
  createEffect(() => {
    if (!shown()) setLinking(false)
  })
  const back = () => {
    setLinking(false)
    setInside(false)
    props.editor.commands.focus()
  }
  /** Stores the selected image's alt text; an empty one is none. */
  const setAlt = (value: string) => {
    const image = selectedImage(props.editor)
    const alt = value.trim()
    if (image === null || alt === altOf(image)) return
    props.editor.view.dispatch(
      props.editor.state.tr.setNodeAttribute(image.from, "alt", alt === "" ? null : alt),
    )
  }
  const onKeyDown = (event: KeyboardEvent) => {
    // The toolbar is one stop beside the text: Tab and Escape both go back to it, rather than
    // to the page's start (the toolbar sits at the end of the page, outside the text's order).
    if (
      event.key === "Escape" ||
      (event.key === "Tab" && !(event.target instanceof HTMLInputElement))
    ) {
      event.preventDefault()
      event.stopPropagation()
      back()
      return
    }
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return
    if (event.target instanceof HTMLInputElement || element === undefined) return
    const buttons = [...element.querySelectorAll<HTMLElement>("button")]
    const at = buttons.indexOf(document.activeElement as HTMLElement)
    const step =
      (event.key === "ArrowRight") === (getComputedStyle(element).direction !== "rtl") ? 1 : -1
    buttons[(at + step + buttons.length) % buttons.length]?.focus()
    event.preventDefault()
  }
  return (
    <Portal>
      <div
        ref={(node) => (element = node)}
        role="toolbar"
        tabIndex={-1}
        aria-label={state().alt === null ? t`Formatting` : t`Image`}
        hidden={!shown()}
        class={cx(popup, "fixed flex min-w-0 items-center gap-0.5 p-1")}
        onFocusIn={() => setInside(true)}
        onFocusOut={(event) => {
          // The Link button losing focus while the address field replaces it is no leaving:
          // Chrome reports the removal as focus going nowhere.
          if (linking() && !(event.target instanceof HTMLInputElement)) return
          if (
            !(
              event.relatedTarget instanceof Node && element?.contains(event.relatedTarget) === true
            )
          )
            setInside(false)
        }}
        onMouseDown={(event) => {
          // Shown before a field takes focus: the text's blur closed the toolbar first.
          if (event.target instanceof HTMLInputElement) setInside(true)
          else event.preventDefault()
        }}
        onKeyDown={onKeyDown}
      >
        <Show
          when={linking()}
          fallback={
            <Show
              when={state().alt === null}
              fallback={
                <>
                  <label class="flex min-w-0 items-center gap-1.5 ps-1.5 text-sm whitespace-nowrap text-fg-subtle">
                    {t`Alt text`}
                    <span class={cx(field("sm"), "w-48")}>
                      <input
                        class={fieldInput}
                        placeholder={t`Describe the image`}
                        value={state().alt ?? ""}
                        onChange={(event) => setAlt(event.currentTarget.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && !event.isComposing) {
                            event.preventDefault()
                            setAlt(event.currentTarget.value)
                            back()
                          } else if (event.key === "Escape") {
                            // Left as it was: the blur going back to the text changes nothing.
                            event.currentTarget.value = state().alt ?? ""
                          }
                        }}
                      />
                    </span>
                  </label>
                  <Show when={props.onReplaceImage}>
                    {(replace) => (
                      <IconButton
                        size="sm"
                        icon={ImageUp}
                        label={t`Replace image`}
                        tabIndex={0}
                        onClick={() => replace()()}
                      />
                    )}
                  </Show>
                  <IconButton
                    size="sm"
                    icon={Trash}
                    label={t`Delete image`}
                    tabIndex={props.onReplaceImage === undefined ? 0 : -1}
                    onClick={() => {
                      setInside(false)
                      props.editor.chain().focus().deleteSelection().run()
                    }}
                  />
                </>
              }
            >
              <For each={FORMATS}>
                {(format) => (
                  <IconButton
                    size="sm"
                    icon={format.icon}
                    label={format.name()}
                    shortcut={format.keys.replace(
                      "Mod",
                      navigator.platform.startsWith("Mac") ? "⌘" : "Ctrl",
                    )}
                    aria-pressed={state()[format.key as keyof Shown] === true}
                    tabIndex={format.key === "bold" ? 0 : -1}
                    onClick={() => format.run(props.editor)}
                  />
                )}
              </For>
              <IconButton
                size="sm"
                icon={state().link ? Unlink : Link}
                label={state().link ? t`Remove link` : t`Link`}
                aria-pressed={state().link}
                tabIndex={-1}
                onClick={() => {
                  if (state().link)
                    props.editor.chain().focus().extendMarkRange("link").unsetLink().run()
                  else {
                    // Shown before the field takes focus: the text's blur closed the toolbar first.
                    setInside(true)
                    setLinking(true)
                  }
                }}
              />
              <IconButton
                size="sm"
                icon={ClipboardCopy}
                label={t`Copy as Markdown`}
                tabIndex={-1}
                // Links to what the reader may not see copy as "Restricted item".
                onClick={() => void copyMarkdown(queryClient, selectionDoc(props.editor.state))}
              />
              <Show when={actions().length > 0}>
                <Menu
                  // The button's icon already says whose they are: none repeated on each item.
                  entries={actionEntries(actions, "selection", props.target).map((entry) => ({
                    ...entry,
                    icon: undefined,
                  }))}
                  trigger={(trigger) => (
                    <IconButton
                      {...trigger}
                      size="sm"
                      icon={navIcon(actions()[0]?.icon ?? "puzzle")}
                      label={
                        actions().every((action) => action.id.startsWith("assistant:"))
                          ? t`Assistant actions`
                          : t`More actions`
                      }
                      tabIndex={-1}
                    />
                  )}
                />
              </Show>
            </Show>
          }
        >
          <LinkField
            onDone={(href) => {
              if (href !== null)
                props.editor.chain().focus().extendMarkRange("link").setLink({ href }).run()
              back()
            }}
          />
        </Show>
      </div>
    </Portal>
  )
}

/** The selection, when it is an image. */
export const selectedImage = (editor: Editor): NodeSelection | null => {
  const { selection } = editor.state
  return selection instanceof NodeSelection && selection.node.type.name === "image"
    ? selection
    : null
}

const altOf = (image: NodeSelection): string => {
  const value: unknown = image.node.attrs["alt"]
  return typeof value === "string" ? value : ""
}

/** The address of a new link; Enter applies it, Escape goes back to the text. */
const LinkField = (props: { readonly onDone: (href: string | null) => void }) => {
  const [value, setValue] = createSignal("")
  /** "example.com" means the site: without its scheme the link would lead to a page beside this one. */
  const address = () => {
    const typed = value().trim()
    return /^[\w-]+(\.[\w-]+)+([/?#:]|$)/.test(typed) ? `https://${typed}` : typed
  }
  const valid = () => isSafeHref(address())
  return (
    <div class={cx(field("sm"), "w-64")}>
      <input
        ref={(element) => queueMicrotask(() => element.focus())}
        class={fieldInput}
        aria-label={t`Link address`}
        aria-invalid={value() !== "" && !valid() ? "true" : undefined}
        placeholder="https://"
        value={value()}
        onInput={(event) => setValue(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault()
            if (valid()) props.onDone(address())
          } else if (event.key === "Escape") {
            event.preventDefault()
            event.stopPropagation()
            props.onDone(null)
          }
        }}
      />
    </div>
  )
}

/**
 * Find and replace within the text (Ctrl/⌘+F, Ctrl/⌘+H): every match highlighted, the current one
 * stronger. Enter goes to the next match, Shift+Enter the previous; Escape closes and puts the
 * caret back where it was.
 */
export const FindBar = (props: {
  readonly editor: Editor
  readonly replace: boolean
  readonly onClose: () => void
}) => {
  const [query, setQuery] = createSignal("")
  const [replacement, setReplacement] = createSignal("")
  const [caseSensitive, setCaseSensitive] = createSignal(false)
  const found = useEditorState(
    props.editor,
    (editor) => {
      const find = findKey.getState(editor.state)
      return { count: find?.matches.length ?? 0, current: find?.current ?? -1 }
    },
    sameFlags,
  )
  createEffect(() => props.editor.commands.setFindQuery(query(), caseSensitive()))
  const close = () => {
    props.editor.commands.setFindQuery("")
    props.onClose()
    props.editor.commands.focus()
  }
  const keys = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      close()
    }
  }
  const status = () =>
    query() === ""
      ? ""
      : found().count === 0
        ? t`No matches`
        : t`${found().current + 1} of ${plural(found().count, { one: "# match", other: "# matches" })}`
  return (
    // Escape closes from any field or button inside; each control keeps its own keys.
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      role="search"
      aria-label={t`Find and replace`}
      class="flex flex-wrap items-center gap-1.5 border-b border-hairline px-2 py-1.5"
      onKeyDown={keys}
    >
      <div class={cx(field("sm"), "w-48 grow")}>
        <input
          ref={(element) => queueMicrotask(() => element.focus())}
          type="search"
          // The bar's own × closes it; the field's clearing × beside it was a second one.
          class={cx(fieldInput, "[&::-webkit-search-cancel-button]:hidden")}
          aria-label={t`Find`}
          placeholder={t`Find`}
          value={query()}
          onInput={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.isComposing) return
            event.preventDefault()
            props.editor.commands.findStep(event.shiftKey ? -1 : 1)
          }}
        />
      </div>
      <output aria-live="polite" class="min-w-16 text-sm text-fg-subtle">
        {status()}
      </output>
      <IconButton
        size="sm"
        icon={CaseSensitive}
        label={t`Match case`}
        aria-pressed={caseSensitive()}
        onClick={() => setCaseSensitive((on) => !on)}
      />
      <IconButton
        size="sm"
        icon={ArrowUp}
        label={t`Previous match`}
        onClick={() => props.editor.commands.findStep(-1)}
      />
      <IconButton
        size="sm"
        icon={ArrowDown}
        label={t`Next match`}
        onClick={() => props.editor.commands.findStep(1)}
      />
      <IconButton size="sm" icon={X} label={t`Close find`} onClick={close} />
      <Show when={props.replace && props.editor.isEditable}>
        <div class="flex w-full flex-wrap items-center gap-1.5">
          <div class={cx(field("sm"), "w-48 grow")}>
            <input
              class={fieldInput}
              aria-label={t`Replace with`}
              placeholder={t`Replace with`}
              value={replacement()}
              onInput={(event) => setReplacement(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.isComposing) return
                event.preventDefault()
                props.editor.commands.replaceMatch(replacement())
              }}
            />
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => props.editor.commands.replaceMatch(replacement())}
          >
            {t`Replace`}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => props.editor.commands.replaceAllMatches(replacement())}
          >
            {t`Replace all`}
          </Button>
        </div>
      </Show>
    </div>
  )
}
