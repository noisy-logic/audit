import { Toast, toaster } from "@kobalte/core/toast"
import CircleAlert from "lucide-solid/icons/circle-exclamation-point"
import CircleCheck from "lucide-solid/icons/circle-check"
import X from "lucide-solid/icons/x"
import { onCleanup, onMount, Show, type JSX } from "solid-js"
import { Portal } from "solid-js/web"
import { cx, iconButton } from "./recipes.ts"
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

const ToastView = (props: ToastOptions & { toastId: number }) => {
  const strings = useStrings()
  let acted = false
  onCleanup(() => {
    if (!acted) props.onExpire?.()
  })
  return (
    <Toast
      toastId={props.toastId}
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
              class="mt-1.5 rounded-sm text-sm font-medium text-link hover:underline"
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
        class={cx(iconButton("ghost", "xs"), "-me-1.5 shrink-0")}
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
 * one is shown; Escape there (closing the toast) gives focus back to where F8 was pressed.
 */
export const Toaster = (props: { label?: string; children?: JSX.Element }) => {
  const strings = useStrings()
  let list: HTMLOListElement | undefined
  /** What had focus when F8 was pressed. */
  let returnTo: HTMLElement | undefined
  // Before Kobalte's own listener on the document: with no toast shown the key goes no further,
  // so focus never lands on the empty, unseen list.
  const onKey = (event: KeyboardEvent) => {
    if (event.code !== TOAST_KEY || list === undefined) return
    if (list.childElementCount === 0) {
      event.stopPropagation()
      return
    }
    const from = document.activeElement
    if (from instanceof HTMLElement && !list.contains(from)) returnTo = from
  }
  onMount(() => window.addEventListener("keydown", onKey, true))
  onCleanup(() => window.removeEventListener("keydown", onKey, true))
  const giveBack = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || returnTo === undefined) return
    const target = returnTo
    returnTo = undefined
    // After the toast's own Escape closed it.
    queueMicrotask(() => {
      if (target.isConnected) target.focus({ preventScroll: true })
    })
  }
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
          onKeyDown={giveBack}
          class="fixed inset-x-4 bottom-(--toast-bottom) z-50 flex flex-col gap-2 outline-none sm:inset-x-auto sm:right-8 sm:w-toast"
        />
      </Toast.Region>
    </Portal>
  )
}
