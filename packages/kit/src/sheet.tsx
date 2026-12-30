// Named parts, not the `Dialog` namespace: Kobalte builds `AlertDialog` by assigning its parts onto
// the same root function, so once alert-dialog loads, `Dialog.Content` is the alert one.
import * as Base from "@kobalte/core/dialog"
import X from "lucide-solid/icons/x"
import { createRenderEffect, createSignal, createUniqueId, on, Show, type JSX } from "solid-js"
import { IconButton } from "./button.tsx"
import { createMedia, PHONE } from "./media.ts"
import { cx } from "./recipes.ts"
import { ResizeHandle } from "./resizable.tsx"
import { passEscapeWhenClosed } from "./escape.ts"
import { createReturnFocus } from "./return-focus.ts"
import { createSheetDrag } from "./sheet-drag.ts"
import { keepKeysPressedOutside } from "./pressed-keys.ts"
import { useStrings } from "./strings.tsx"

export type SidePanelProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: JSX.Element
  /** Actions in the header, before the close button. */
  actions?: JSX.Element
  children: JSX.Element
  footer?: JSX.Element
  /** Width in px, 320 to 480, resizable from its left edge. */
  width?: number
  /** Called while it is resized, so the page can keep room for it and remember the width. */
  onWidthChange?: (width: number) => void
  /** Whether opening it focuses its first control; `false` when the page focuses a part of it. */
  focusOnOpen?: boolean
  /**
   * What takes the focus as it closes, when that is not what had it as it opened: the row of what it
   * went on to show. `undefined` for the opener, `null` for a row not drawn yet.
   */
  returnFocus?: () => HTMLElement | null | undefined
  /** The children fill its body edge to edge and scroll their own parts (a log over a composer). */
  flush?: boolean
}

/**
 * Details beside the page (a task, a thread): a right panel at 768 px and wider that leaves the
 * page usable; below, a modal sheet over a backdrop that holds focus until it closes. Escape, or
 * a tap on the backdrop on phones, closes it.
 */
export const SidePanel = (props: SidePanelProps) => {
  const strings = useStrings()
  const phone = createMedia(PHONE)
  const [width, setWidth] = createSignal(props.width ?? 400)
  const id = createUniqueId()
  const closed = passEscapeWhenClosed()
  const drag = createSheetDrag("y", () => props.onOpenChange(false))
  let heading: HTMLElement | undefined
  let content: HTMLElement | undefined
  const returnFocus = createReturnFocus(() => props.open, {
    overlay: () => content,
    instead: () => props.returnFocus?.(),
  })
  // Opened again while it slides out: its content is still there, so nothing says it opened.
  createRenderEffect(
    on(
      () => props.open,
      (isOpen, wasOpen) => {
        if (!isOpen || wasOpen !== false || heading?.isConnected !== true) return
        queueMicrotask(() => {
          if (props.open && props.focusOnOpen !== false) heading?.focus({ preventScroll: true })
        })
      },
    ),
  )
  return (
    <Base.Root
      open={props.open}
      onOpenChange={props.onOpenChange}
      modal={phone()}
      preventScroll={phone()}
    >
      <Base.Portal>
        <Show when={phone()}>
          <Base.Overlay class="fixed inset-0 z-40 bg-backdrop backdrop-motion" />
        </Show>
        <Base.Content
          id={id}
          tabIndex={-1}
          ref={(element) => {
            content = element
            drag.surface(element)
            closed.ref(element)
            keepKeysPressedOutside(element)
          }}
          onEscapeKeyDown={closed.onEscapeKeyDown}
          // Its heading takes focus, so its name is read and its first control (the resize handle)
          // does not light up. Inside the trap, not on its edge: Shift+Tab from there wraps within
          // the sheet instead of leaving for the page under it. A page that focuses a part opts out.
          // Kobalte also says so as it closes, when its focus trap goes: only what is open takes it.
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            if (props.open && props.focusOnOpen !== false) heading?.focus({ preventScroll: true })
          }}
          onCloseAutoFocus={returnFocus}
          aria-modal={phone() || undefined}
          // Beside the page, a click on the page leaves it open; on phones the backdrop closes it.
          onInteractOutside={(event) => {
            if (!phone()) event.preventDefault()
          }}
          class={cx(
            "fixed z-40 flex flex-col bg-surface outline-none short:overflow-y-auto",
            "max-md:inset-x-0 max-md:bottom-0 max-md:h-(--sheet-max) max-md:rounded-t-xl max-md:ring-1 max-md:ring-line max-md:shadow-lg max-md:sheet-motion max-md:pb-(--safe-bottom)",
            "md:inset-y-0 md:right-0 md:w-(--panel-width) md:border-s md:border-line md:panel-motion",
          )}
          style={{ "--panel-width": `${width()}px` }}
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
          <div class="absolute inset-y-0 left-0 flex max-md:hidden">
            <ResizeHandle
              size={width()}
              min={320}
              max={480}
              onResize={(next) => {
                setWidth(next)
                props.onWidthChange?.(next)
              }}
              edge="start"
              label={strings.resizePanel}
              name={strings.resizePanel}
              controls={id}
            />
          </div>
          <div class="flex min-h-14.5 shrink-0 items-center gap-2 border-b border-line px-4 max-md:min-h-12">
            <Base.Title
              ref={(element: HTMLElement) => (heading = element)}
              tabIndex={-1}
              class="min-w-0 flex-1 truncate text-lg font-semibold text-fg-strong outline-none"
            >
              {props.title}
            </Base.Title>
            {props.actions}
            <Base.CloseButton
              as={(close: object) => (
                <IconButton {...close} label={strings.close} icon={X} size="sm" tooltip={false} />
              )}
            />
          </div>
          <div
            class={cx(
              "min-h-0 flex-1 short:flex-none short:overflow-visible",
              props.flush ? "flex flex-col overflow-hidden" : "overflow-y-auto p-4",
            )}
          >
            {props.children}
          </div>
          <Show when={props.footer}>
            <footer class="flex shrink-0 justify-end gap-2 border-t border-hairline p-4">
              {props.footer}
            </footer>
          </Show>
        </Base.Content>
      </Base.Portal>
    </Base.Root>
  )
}

export type BottomSheetProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: JSX.Element
  children: JSX.Element
}

/**
 * A modal sheet from the bottom edge at every width (phone actions, pickers): at most 85 % of the
 * viewport, a 40×4 px handle to swipe it down, safe-area padding under it.
 */
export const BottomSheet = (props: BottomSheetProps) => {
  const closed = passEscapeWhenClosed()
  const drag = createSheetDrag("y", () => props.onOpenChange(false))
  const returnFocus = createReturnFocus(() => props.open)
  return (
    <Base.Root open={props.open} onOpenChange={props.onOpenChange}>
      <Base.Portal>
        <Base.Overlay class="fixed inset-0 z-50 bg-backdrop backdrop-motion" />
        <Base.Content
          ref={(element: HTMLElement) => {
            drag.surface(element)
            closed.ref(element)
            keepKeysPressedOutside(element)
          }}
          onEscapeKeyDown={closed.onEscapeKeyDown}
          onCloseAutoFocus={returnFocus}
          class="fixed inset-x-0 bottom-0 z-50 mx-auto flex max-h-(--sheet-max) w-full max-w-dialog-md flex-col rounded-t-xl bg-surface pb-(--safe-bottom) ring-1 ring-line shadow-lg outline-none sheet-motion short:overflow-y-auto"
        >
          <div
            class="flex h-6 shrink-0 cursor-grab touch-none items-center justify-center"
            onPointerDown={drag.onPointerDown}
            onPointerMove={drag.onPointerMove}
            onPointerUp={drag.onPointerUp}
            onPointerCancel={drag.onPointerCancel}
            aria-hidden="true"
          >
            <span class="h-1 w-10 rounded-full bg-fill" />
          </div>
          <Base.Title class="px-4 pb-2 text-lg font-semibold text-fg-strong">
            {props.title}
          </Base.Title>
          <div class="min-h-0 flex-1 overflow-y-auto px-4 pb-4 short:flex-none short:overflow-visible">
            {props.children}
          </div>
        </Base.Content>
      </Base.Portal>
    </Base.Root>
  )
}
