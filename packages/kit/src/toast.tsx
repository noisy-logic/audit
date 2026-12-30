import { Toast, toaster } from "@kobalte/core/toast"
import CircleAlert from "lucide-solid/icons/circle-exclamation-point"
import CircleCheck from "lucide-solid/icons/circle-check"
import X from "lucide-solid/icons/x"
import { onCleanup, onMount, Show, type JSX } from "solid-js"
import { Portal } from "solid-js/web"
import { cx, iconButton, link } from "./recipes.ts"
import { useStrings } from "./strings.tsx"

export type ToastOptions = {
  title: string
  description?: string
  tone?: "neutral" | "success" | "danger"
  /** One action ("Undo"); it dismisses the toast after running. */
  action?: { label: string; onClick: () => void }
  /** Stays until closed (errors the person must read). */
  persistent?: boolean
  /**
   * How long it stays, in milliseconds (5 s by default, at least 10 s with an action). The time
   * stops while the toast is hovered or focused and while the page is in the background, and runs
   * again after.
   */
  duration?: number
  /**
   * Called once when the toast goes away without its action being used: its time ran out, or it
   * was closed or swiped away. What the action would undo happens here, so Undo is offered exactly
   * as long as it can work.
   */
  onExpire?: () => void
}

/** A toast with an action (Undo) stays at least this long, so it can be reached with F8 in time. */
export const ACTION_TOAST_MS = 10_000

/** The key that moves focus to the toasts (Kobalte's region hotkey). */
export const TOAST_KEY = "F8"

/** The toasts' list, while a `Toaster` is shown. */
let list: HTMLElement | undefined
/** What had focus when F8 was pressed: focus goes back there once the toasts are done with. */
let returnTo: HTMLElement | undefined

/** Focus for the keyboard in the toasts: the first action (Undo), else the first close button. */
const firstControl = (within: HTMLElement) =>
  within.querySelector<HTMLElement>("[data-toast-action]") ?? within.querySelector("button")

const ToastView = (props: ToastOptions & { toastId: number }) => {
  const strings = useStrings()
  let acted = false
  let root: HTMLElement | undefined
  /** Whether focus is in the toast; it may already have left the page with it. */
  let focused = false
  onCleanup(() => {
    if (!acted) props.onExpire?.()
    // The toast that had focus goes (used, closed, Escape): focus moves to the next toast, else
    // back to where F8 was pressed, never to the page's top.
    const lost = document.activeElement === null || document.activeElement === document.body
    if (!focused || !(lost || root?.contains(document.activeElement))) return
    const other = [...(list?.children ?? [])].find((toast) => toast !== root)
    const next = other instanceof HTMLElement ? firstControl(other) : null
    if (next !== null) {
      next.focus({ preventScroll: true })
      return
    }
    if (returnTo?.isConnected) returnTo.focus({ preventScroll: true })
    returnTo = undefined
  })
  return (
    <Toast
      ref={(element) => (root = element)}
      onFocusIn={() => (focused = true)}
      onFocusOut={(event: FocusEvent) => {
        if (!(event.relatedTarget instanceof Node && root?.contains(event.relatedTarget)))
          focused = false
      }}
      toastId={props.toastId}
      // Not a list item with a role (an `li` may not be a status), and not a Tab stop of its own:
      // its buttons are.
      as="div"
      tabIndex={-1}
      persistent={props.persistent}
      duration={
        props.action === undefined
          ? props.duration
          : Math.max(props.duration ?? ACTION_TOAST_MS, ACTION_TOAST_MS)
      }
      priority={props.tone === "danger" ? "high" : "low"}
      class="flex w-full items-start gap-3 rounded-xl bg-surface px-4 py-3 text-base text-fg ring-1 ring-line shadow-lg toast-motion"
    >
      <Show when={props.tone === "success"}>
        <CircleCheck size={16} aria-hidden="true" class="mt-0.5 shrink-0 text-success" />
      </Show>
      <Show when={props.tone === "danger"}>
        <CircleAlert size={16} aria-hidden="true" class="mt-0.5 shrink-0 text-danger" />
      </Show>
      <div class="min-w-0 flex-1">
        <Toast.Title class="font-medium wrap-anywhere text-fg-strong">{props.title}</Toast.Title>
        <Show when={props.description}>
          {/* A long word (an address in a title) wraps; a long text stops after two lines. */}
          <Toast.Description class="mt-0.5 line-clamp-2 text-sm wrap-anywhere text-fg-subtle">
            {props.description}
          </Toast.Description>
        </Show>
        <Show when={props.action}>
          {(action) => (
            <button
              type="button"
              data-toast-action=""
              // A 24 px target that still lines up with the text above it.
              class={cx(link, "-mx-1 mt-0.5 inline-flex min-h-6 items-center px-1 text-sm")}
              onClick={() => {
                acted = true
                action().onClick()
                toaster.dismiss(props.toastId)
              }}
            >
              {action().label}
            </button>
          )}
        </Show>
      </div>
      <Toast.CloseButton
        class={cx(iconButton("ghost", "sm"), "-me-2 -mt-1 shrink-0")}
        aria-label={strings.close}
      >
        <X size={12} aria-hidden="true" />
      </Toast.CloseButton>
    </Toast>
  )
}

/** Shows a toast at the bottom right (full width on phones); returns its id. */
export const toast = (options: ToastOptions) =>
  toaster.show((props) => <ToastView {...options} toastId={props.toastId} />)

export const dismissToast = (id: number) => toaster.dismiss(id)

/**
 * The region toasts appear in; render it once, near the root. F8 reaches the toasts only while
 * one is shown, on the newest one's action (Undo) or close button; once a toast that has focus goes
 * (closed with Escape, its action used), focus goes back to where F8 was pressed.
 */
export const Toaster = (props: { label?: string; children?: JSX.Element }) => {
  const strings = useStrings()
  // Before Kobalte's own listener on the document, which focuses the list itself: one more stop
  // before the action, and none at all with no toast shown.
  const onKey = (event: KeyboardEvent) => {
    if (event.code !== TOAST_KEY || list === undefined) return
    event.stopPropagation()
    // The newest one, the last in the list: its Undo is for what was just done.
    const newest = list.lastElementChild
    const target = newest instanceof HTMLElement ? firstControl(newest) : null
    if (target === null) return
    event.preventDefault()
    const from = document.activeElement
    if (from instanceof HTMLElement && !list.contains(from)) returnTo = from
    target.focus()
  }
  onMount(() => window.addEventListener("keydown", onKey, true))
  onCleanup(() => {
    window.removeEventListener("keydown", onKey, true)
    list = undefined
  })
  return (
    <Portal>
      <Toast.Region
        aria-label={`${props.label ?? strings.notifications} (${TOAST_KEY})`}
        hotkey={[TOAST_KEY]}
        duration={5000}
        limit={4}
        swipeDirection="right"
      >
        <Toast.List
          ref={(element) => (list = element)}
          as="div"
          class="fixed inset-x-4 bottom-(--toast-bottom) z-50 flex flex-col gap-2 sm:inset-x-auto sm:right-8 sm:w-toast"
        />
      </Toast.Region>
    </Portal>
  )
}
