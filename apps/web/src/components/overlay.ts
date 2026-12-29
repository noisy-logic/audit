/**
 * What a component draws over the page (`context.overlay`): its slot in an element of its own at
 * the end of the document, under the signed-in frame's owner for the query cache and the kit's
 * words, removed once it calls `close`. A slot that fails to load says so in a toast.
 */
import type { OverlayProps, SlotSource, WebContext } from "@audit/component-sdk/web"
import { mountSlot } from "@audit/web-core/extensions/slots"
import { toast } from "@audit/web-core/toast"
import { t } from "@lingui/core/macro"
import type { Owner } from "solid-js"
import { createSlotOwner } from "./component-slot.tsx"

export const showOverlay = (
  source: SlotSource<OverlayProps>,
  context: WebContext,
  owner: Owner | null,
): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<void>()
  const element = document.createElement("div")
  element.style.display = "contents"
  document.body.append(element)
  let gone = false
  const remove = () => {
    if (gone) return
    gone = true
    // After the dialog's own close has run.
    queueMicrotask(() => {
      handle.unmount()
      element.remove()
      resolve()
    })
  }
  const handle = mountSlot(
    source,
    element,
    { close: remove },
    context,
    (status) => {
      if (status.status !== "failed") return
      toast({ title: t`This could not open.`, description: status.error, tone: "error" })
      remove()
    },
    createSlotOwner(owner),
  )
  return promise
}
