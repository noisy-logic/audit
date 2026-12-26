import { Toast, toaster } from "@kobalte/core/toast"
import CircleAlert from "lucide-solid/icons/circle-exclamation-point"
import CircleCheck from "lucide-solid/icons/circle-check"
import X from "lucide-solid/icons/x"
import { Show, type JSX } from "solid-js"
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
}

const ToastView = (props: ToastOptions & { toastId: number }) => {
  const strings = useStrings()
  return (
    <Toast
      toastId={props.toastId}
      persistent={props.persistent}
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
        <Toast.Title class="font-medium text-fg-strong">{props.title}</Toast.Title>
        <Show when={props.description}>
          <Toast.Description class="mt-0.5 text-sm text-fg-subtle">
            {props.description}
          </Toast.Description>
        </Show>
        <Show when={props.action}>
          {(action) => (
            <button
              type="button"
              class="mt-1.5 rounded-sm text-sm font-medium text-link hover:underline"
              onClick={() => {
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

/** The region toasts appear in; render it once, near the root. */
export const Toaster = (props: { label?: string; children?: JSX.Element }) => {
  const strings = useStrings()
  return (
    <Portal>
      <Toast.Region
        aria-label={props.label ?? strings.notifications}
        duration={5000}
        limit={4}
        swipeDirection="right"
      >
        <Toast.List class="fixed inset-x-4 bottom-4 z-50 flex flex-col gap-2 outline-none sm:inset-x-auto sm:right-8 sm:bottom-8 sm:w-toast" />
      </Toast.Region>
    </Portal>
  )
}
