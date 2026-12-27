/**
 * The app's confirm dialog for components (`context.confirm`): drawn on demand in a root of its
 * own with the kit's words, removed once answered. Focus goes back where it was, as the kit's
 * dialog does for the app's own.
 */
import type { ConfirmOptions } from "@audit/component-sdk/web"
import { ConfirmDialog } from "@audit/kit/dialog"
import { KitProvider } from "@audit/kit/strings"
import { createSignal } from "solid-js"
import { render } from "solid-js/web"
import { kitStrings } from "../kit-strings.ts"

export const confirmDialog = (options: ConfirmOptions): Promise<boolean> => {
  const { promise, resolve } = Promise.withResolvers<boolean>()
  const host = document.createElement("div")
  document.body.append(host)
  const [open, setOpen] = createSignal(true)
  let answer = false
  const dispose = render(
    () => (
      <KitProvider strings={kitStrings()}>
        <ConfirmDialog
          open={open()}
          onOpenChange={(next) => {
            setOpen(next)
            if (next) return
            resolve(answer)
            // After the dialog's own close has run.
            queueMicrotask(() => {
              dispose()
              host.remove()
            })
          }}
          title={options.title}
          description={options.description}
          confirmLabel={options.confirmLabel}
          danger={options.danger === true}
          onConfirm={() => {
            answer = true
          }}
        />
      </KitProvider>
    ),
    host,
  )
  return promise
}
