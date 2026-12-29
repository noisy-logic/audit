// Named parts, not the `Dialog` and `AlertDialog` namespaces: Kobalte builds `AlertDialog` by assigning
// its parts onto the dialog's own root function, so after alert-dialog loads `Dialog.Content` is the
// alert one. The modules' named exports stay distinct.
import { Content as AlertContent } from "@kobalte/core/alert-dialog"
import * as Base from "@kobalte/core/dialog"
import X from "lucide-solid/icons/x"
import { createSignal, createUniqueId, onCleanup, Show, type JSX } from "solid-js"
import { Dynamic } from "solid-js/web"
import { Button, IconButton } from "./button.tsx"
import { Input } from "./field.tsx"
import { cx } from "./recipes.ts"
import { passEscapeWhenClosed } from "./escape.ts"
import { createReturnFocus, inPlace, type Place, placeOf } from "./return-focus.ts"
import { createSheetDrag } from "./sheet-drag.ts"
import { keepKeysPressedOutside } from "./pressed-keys.ts"
import { useStrings } from "./strings.tsx"

export type DialogSize = "sm" | "md" | "lg" | "xl"

const widths: Record<DialogSize, string> = {
  sm: "md:max-w-dialog-sm",
  md: "md:max-w-dialog-md",
  lg: "md:max-w-dialog-lg",
  xl: "md:max-w-dialog-xl",
}

type FrameProps = {
  /** An alert dialog (confirmations): read at once by screen readers. */
  alert?: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  title: JSX.Element
  description?: JSX.Element
  size?: DialogSize
  children?: JSX.Element
  footer?: JSX.Element
  /** Hides the header's close button (confirmations close through their own buttons). */
  closeButton?: boolean
  /**
   * What is typed stays when the dialog closes (it opens again as it was left). Without it,
   * Escape, the close button or a click outside ask before throwing typed text away.
   */
  keepsDraft?: boolean
  /**
   * Opening starts on the title: for a dialog read before it is acted on, whose first control
   * would change something at once (removing a sign-in).
   */
  startOnTitle?: boolean
}

/**
 * The text in a dialog's fields, to tell whether something was typed since it opened. Empty
 * fields count for nothing: a form shown inside the dialog later (a "Link a sign-in" that opens
 * its fields) is not an edit until something is typed in it.
 */
const typedIn = (element: HTMLElement | undefined): string =>
  element === undefined
    ? ""
    : [
        ...element.querySelectorAll<HTMLElement>(
          "input:not([type=hidden]):not([type=checkbox]):not([type=radio]), textarea, [contenteditable=true]",
        ),
      ]
        .map((field) =>
          field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
            ? field.value
            : (field.textContent ?? ""),
        )
        .filter((text) => text !== "")
        .join("\u0000")

/**
 * Whether an Escape belongs to an open list (a select's, a picker's) inside the dialog: it closes
 * that list, never the dialog with it. Read as the key goes down, before the list closes.
 */
const inOpenList = (): boolean => {
  const active = document.activeElement
  if (!(active instanceof HTMLElement)) return false
  return (
    active.getAttribute("aria-expanded") === "true" ||
    active.closest("[role=listbox], [role=menu], [data-kb-top-layer]") !== null
  )
}

/**
 * The dialog build: an `elevated` 12 px tray with a 6 px frame around a white panel (header,
 * body, footer). Centred at 768 px and wider; below, a bottom sheet with a handle that can be
 * swiped down. Kobalte keeps it mounted while it animates out, so callers drive it with `open`.
 */
const Frame = (props: FrameProps) => {
  const strings = useStrings()
  // Typed text is not thrown away by a stray Escape or click outside: those ask first.
  let typedAtOpen = ""
  const [asking, setAsking] = createSignal(false)
  let escapeInList = false
  const noteEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape") escapeInList = inOpenList()
  }
  window.addEventListener("keydown", noteEscape, true)
  onCleanup(() => window.removeEventListener("keydown", noteEscape, true))
  const requestChange = (open: boolean) => {
    if (open || props.alert || props.keepsDraft) return props.onOpenChange(open)
    if (typedIn(body) !== typedAtOpen) return setAsking(true)
    props.onOpenChange(false)
  }
  const closed = passEscapeWhenClosed()
  const drag = createSheetDrag("y", () => props.onOpenChange(false))
  const returnFocus = createReturnFocus(() => props.open)
  let body: HTMLDivElement | undefined
  let footer: HTMLElement | undefined
  const titleId = createUniqueId()
  // The focused control taken away while the dialog is open (a button replaced by the form it
  // opens, a row removed) would leave focus on the page behind it: it stays in the dialog, on the
  // same control of the item now in its place, else its section's heading, else the title. A part
  // that has somewhere better to put it does so once drawn.
  const keepFocusIn = (content: HTMLElement) => {
    // The control of this dialog that last held the focus: only its leaving is answered here, not
    // a dialog over this one closing, which gives the focus back on its own.
    let held: Element | undefined
    let place: Place | null = null
    content.addEventListener("focusin", (event) => {
      const target = event.target instanceof Element ? event.target : null
      held = target?.closest("[role=dialog], [role=alertdialog]") === content ? target : undefined
      place = held instanceof HTMLElement ? placeOf(held) : null
    })
    const observer = new MutationObserver(() => {
      if (!props.open || held === undefined || held.isConnected) return
      held = undefined
      const active = document.activeElement
      if (active !== null && active !== document.body && active.isConnected) return
      const near = place === null ? null : inPlace(place)
      if (near !== null && content.contains(near)) return near.focus({ preventScroll: true })
      const title = document.getElementById(titleId)
      if (title === null || !content.contains(title)) return content.focus({ preventScroll: true })
      if (!title.hasAttribute("tabindex")) title.tabIndex = -1
      title.focus({ preventScroll: true })
    })
    observer.observe(content, { childList: true, subtree: true })
    onCleanup(() => observer.disconnect())
  }
  // A body taller than the dialog takes focus as a region, so it scrolls from the keyboard too.
  const [scrolls, setScrolls] = createSignal(false)
  const watchBody = (element: HTMLDivElement) => {
    body = element
    const measure = () => setScrolls(element.scrollHeight > element.clientHeight + 1)
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    onCleanup(() => observer.disconnect())
    // A submit that leaves an error shows it: the first one is scrolled into view and its field
    // (or the message itself) takes focus, wherever it is in a tall body. Every form, one rule.
    // The error may come with the server's answer: it is looked for until it shows, a while, and
    // never once the person has moved on (a key, a click): focus is theirs then.
    const ERRORS = "[aria-invalid=true], [role=alert]"
    let watching: MutationObserver | undefined
    let giveUp = 0
    const reveal = (): boolean => {
      const first = element.querySelector<HTMLElement>(ERRORS)
      if (first === null) return false
      const active = document.activeElement
      // The person already went back to a field that says what is wrong.
      if (active instanceof HTMLElement && active.getAttribute("aria-invalid") === "true")
        return true
      const field =
        first.getAttribute("aria-invalid") === "true"
          ? first
          : (first.parentElement?.querySelector<HTMLElement>("[aria-invalid=true]") ?? first)
      if (field === first && !first.hasAttribute("tabindex")) first.tabIndex = -1
      field.scrollIntoView({ block: "nearest" })
      field.focus({ preventScroll: true })
      return true
    }
    let waiting = 0
    const stop = () => {
      watching?.disconnect()
      watching = undefined
      cancelAnimationFrame(waiting)
      window.clearTimeout(giveUp)
      window.removeEventListener("keydown", stop, true)
      window.removeEventListener("pointerdown", stop, true)
    }
    element.addEventListener("submit", () => {
      stop()
      // Added after the key or click that submitted, which is still on its way.
      queueMicrotask(() => {
        window.addEventListener("keydown", stop, true)
        window.addEventListener("pointerdown", stop, true)
      })
      waiting = requestAnimationFrame(() => {
        if (reveal()) return stop()
        watching = new MutationObserver(() => {
          if (reveal()) stop()
        })
        watching.observe(element, { subtree: true, childList: true, attributes: true })
        giveUp = window.setTimeout(stop, 10_000)
      })
    })
    onCleanup(stop)
  }
  // Opening starts on the title when asked, else on the field marked `data-autofocus` (the one to
  // fill when a choice comes before it), else the first field of the body, else on the footer's
  // first button (Cancel in a confirmation), never on the header's close button.
  const focusFirst = (event: Event) => {
    const target = props.startOnTitle
      ? document.getElementById(titleId)
      : (body?.querySelector<HTMLElement>("[data-autofocus]:not(:disabled)") ??
        body?.querySelector<HTMLElement>(
          "input:not([type=hidden]):not(:disabled), textarea:not(:disabled), select:not(:disabled), [contenteditable=true], button:not(:disabled), [tabindex='0']",
        ) ??
        footer?.querySelector<HTMLElement>("button:not(:disabled)"))
    typedAtOpen = typedIn(body)
    if (target === null || target === undefined) return
    event.preventDefault()
    // After this update: a dialog open below still traps focus until its trap pauses for this
    // one, and would take focus back to what last had it there.
    queueMicrotask(() => target.focus({ preventScroll: true }))
  }
  return (
    <Base.Root open={props.open} onOpenChange={requestChange}>
      <Base.Portal>
        <Base.Overlay class="fixed inset-0 z-50 bg-backdrop backdrop-motion" />
        <div class="fixed inset-0 z-50 flex items-end justify-center md:items-start md:p-6 md:pt-(--dialog-top)">
          <Dynamic
            component={props.alert ? AlertContent : Base.Content}
            ref={(element: HTMLElement) => {
              drag.surface(element)
              closed.ref(element)
              keepKeysPressedOutside(element)
              keepFocusIn(element)
            }}
            onEscapeKeyDown={(event: KeyboardEvent) => {
              closed.onEscapeKeyDown(event)
              if (escapeInList) event.preventDefault()
            }}
            onOpenAutoFocus={focusFirst}
            onCloseAutoFocus={returnFocus}
            class={cx(
              "relative flex max-h-(--sheet-max) w-full flex-col bg-elevated p-1.5 shadow-dialog ring-1 ring-line outline-none short:overflow-y-auto",
              "rounded-t-xl pb-(--safe-bottom) max-md:sheet-motion md:max-h-(--dialog-max) md:rounded-xl md:pb-1.5 md:dialog-motion",
              widths[props.size ?? "sm"],
            )}
          >
            <div
              class="flex h-5 shrink-0 cursor-grab touch-none items-center justify-center md:hidden"
              onPointerDown={drag.onPointerDown}
              onPointerMove={drag.onPointerMove}
              onPointerUp={drag.onPointerUp}
              onPointerCancel={drag.onPointerCancel}
              aria-hidden="true"
            >
              <span class="h-1 w-10 rounded-full bg-fill" />
            </div>
            <div class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg bg-surface ring-1 ring-fill short:flex-none short:overflow-visible">
              <header class="flex shrink-0 items-start gap-3 px-4.5 pt-4 pb-2">
                <div class="min-w-0 flex-1">
                  <Base.Title
                    id={titleId}
                    tabIndex={props.startOnTitle ? -1 : undefined}
                    class="text-xl font-semibold text-fg-strong outline-none"
                  >
                    {props.title}
                  </Base.Title>
                  <Show when={props.description}>
                    <Base.Description class="mt-1 text-base text-fg-subtle">
                      {props.description}
                    </Base.Description>
                  </Show>
                </div>
                <Show when={props.closeButton !== false}>
                  <Base.CloseButton
                    as={(close: object) => (
                      <IconButton
                        {...close}
                        label={strings.close}
                        icon={X}
                        size="sm"
                        tooltip={false}
                        class="-me-1.5"
                      />
                    )}
                  />
                </Show>
              </header>
              <Show when={props.children}>
                <div
                  ref={watchBody}
                  tabIndex={scrolls() ? 0 : undefined}
                  role={scrolls() ? "region" : undefined}
                  aria-labelledby={scrolls() ? titleId : undefined}
                  class={cx(
                    "min-h-0 flex-1 overflow-y-auto px-4.5 pt-2 pb-4.5 short:flex-none short:overflow-visible",
                    // A list that goes on below the edge fades out there instead of being cut.
                    scrolls() && "fade-b",
                  )}
                >
                  {props.children}
                </div>
              </Show>
              <Show when={props.footer}>
                <footer
                  ref={(element) => (footer = element)}
                  class="flex shrink-0 flex-col-reverse gap-2 border-t border-hairline px-4.5 py-4 sm:flex-row sm:justify-end"
                >
                  {props.footer}
                </footer>
              </Show>
            </div>
          </Dynamic>
        </div>
      </Base.Portal>
      <Show when={!props.alert && !props.keepsDraft}>
        <Frame
          alert
          open={asking()}
          onOpenChange={setAsking}
          title={strings.discardTitle}
          description={strings.discardText}
          closeButton={false}
          footer={
            <>
              <Button onClick={() => setAsking(false)}>{strings.keepEditing}</Button>
              <Button
                variant="destructive"
                onClick={() => {
                  setAsking(false)
                  props.onOpenChange(false)
                }}
              >
                {strings.discard}
              </Button>
            </>
          }
        />
      </Show>
    </Base.Root>
  )
}

export type DialogProps = Omit<FrameProps, "alert">

/** A short, single-step task: create with five fields or fewer, rename, confirm. */
export const Dialog = (props: DialogProps) => <Frame {...props} />

export type ConfirmDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: JSX.Element
  description: JSX.Element
  confirmLabel: string
  onConfirm: () => void | Promise<void>
  /** Red confirm button, for actions that destroy something. */
  danger?: boolean
  /** Extra content between the text and the buttons. */
  children?: JSX.Element
  /** Keeps the confirm button disabled (the typed-name check). */
  blocked?: boolean
}

/** Asks before an action; an alert dialog, so screen readers read it at once. */
export const ConfirmDialog = (props: ConfirmDialogProps) => {
  const strings = useStrings()
  const [busy, setBusy] = createSignal(false)
  const confirm = async () => {
    setBusy(true)
    try {
      await props.onConfirm()
      props.onOpenChange(false)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Frame
      alert
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={props.title}
      description={props.description}
      closeButton={false}
      footer={
        <>
          <Button onClick={() => props.onOpenChange(false)}>{strings.cancel}</Button>
          <Button
            variant={props.danger ? "destructive" : "primary"}
            loading={busy()}
            disabled={props.blocked}
            onClick={() => void confirm()}
          >
            {props.confirmLabel}
          </Button>
        </>
      }
    >
      {props.children}
    </Frame>
  )
}

export type TypedConfirmDialogProps = Omit<
  ConfirmDialogProps,
  "children" | "blocked" | "danger"
> & {
  /** The object's name, which the person types to confirm. */
  name: string
}

/** Deleting something that cannot come back: confirm by typing its name. */
export const TypedConfirmDialog = (props: TypedConfirmDialogProps) => {
  const strings = useStrings()
  const [typed, setTyped] = createSignal("")
  const id = createUniqueId()
  return (
    <ConfirmDialog
      {...props}
      danger
      blocked={typed() !== props.name}
      onOpenChange={(open) => {
        if (!open) setTyped("")
        props.onOpenChange(open)
      }}
    >
      <label for={id} class="mb-1.5 block text-base text-fg">
        {strings.typeToConfirm(props.name)}
      </label>
      <Input
        id={id}
        value={typed()}
        onInput={(event) => setTyped(event.currentTarget.value)}
        autocomplete="off"
        spellcheck={false}
      />
    </ConfirmDialog>
  )
}
