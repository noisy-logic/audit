// Named parts, not the `Dialog` namespace: Kobalte builds `AlertDialog` by assigning its parts onto
// the same root function, so once alert-dialog loads, `Dialog.Content` is the alert one.
import * as Base from "@kobalte/core/dialog"
import X from "lucide-solid/icons/x"
import { createSignal, createUniqueId, Show, type JSX } from "solid-js"
import { IconButton } from "./button.tsx"
import { cx } from "./recipes.ts"
import { ResizeHandle } from "./resizable.tsx"
import { createReturnFocus } from "./return-focus.ts"
import { createSheetDrag } from "./sheet-drag.ts"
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
}

/**
 * Details beside the page (a task, a thread): a right panel at 768 px and wider that leaves the
 * page usable, a full-height sheet with a backdrop on phones. Escape closes it.
 */
export const SidePanel = (props: SidePanelProps) => {
  const strings = useStrings()
  const [width, setWidth] = createSignal(props.width ?? 400)
  const id = createUniqueId()
  const drag = createSheetDrag("y", () => props.onOpenChange(false))
  let panel: HTMLElement | undefined
  const returnFocus = createReturnFocus(() => props.open)
  return (
    <Base.Root
      open={props.open}
      onOpenChange={props.onOpenChange}
      modal={false}
      preventScroll={false}
    >
      <Base.Portal>
        <Base.Content
          id={id}
          tabIndex={-1}
          ref={(element) => {
            drag.surface(element)
            panel = element
          }}
          // The panel itself takes focus, so its name is read and its first control (the resize
          // handle) does not light up; a page that focuses a part of it opts out.
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            if (props.focusOnOpen !== false) panel?.focus({ preventScroll: true })
          }}
          onCloseAutoFocus={returnFocus}
          onInteractOutside={(event) => event.preventDefault()}
          class={cx(
            "fixed z-40 flex flex-col bg-surface outline-none",
            "max-md:inset-x-0 max-md:bottom-0 max-md:max-h-(--sheet-max) max-md:rounded-t-xl max-md:ring-1 max-md:ring-line max-md:shadow-lg max-md:sheet-motion max-md:pb-(--safe-bottom)",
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
              label={strings.resize}
              controls={id}
            />
          </div>
          <header class="flex min-h-14.5 shrink-0 items-center gap-2 border-b border-line px-4 max-md:min-h-12">
            <Base.Title class="min-w-0 flex-1 truncate text-lg font-semibold text-fg-strong">
              {props.title}
            </Base.Title>
            {props.actions}
            <Base.CloseButton
              as={(close: object) => (
                <IconButton {...close} label={strings.close} icon={X} size="sm" tooltip={false} />
              )}
            />
          </header>
          <div class="min-h-0 flex-1 overflow-y-auto p-4">{props.children}</div>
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
  const drag = createSheetDrag("y", () => props.onOpenChange(false))
  const returnFocus = createReturnFocus(() => props.open)
  return (
    <Base.Root open={props.open} onOpenChange={props.onOpenChange}>
      <Base.Portal>
        <Base.Overlay class="fixed inset-0 z-50 bg-backdrop backdrop-motion" />
        <Base.Content
          ref={drag.surface}
          onCloseAutoFocus={returnFocus}
          class="fixed inset-x-0 bottom-0 z-50 mx-auto flex max-h-(--sheet-max) w-full max-w-dialog-md flex-col rounded-t-xl bg-surface pb-(--safe-bottom) ring-1 ring-line shadow-lg outline-none sheet-motion"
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
          <div class="min-h-0 flex-1 overflow-y-auto px-4 pb-4">{props.children}</div>
        </Base.Content>
      </Base.Portal>
    </Base.Root>
  )
}
