/**
 * The open panel's frame. From 1024 px it is a region beside the page (`aside`, named by the
 * panel's title) that the page narrows for, with a handle for its width; below, the kit's side
 * panel over the page, a sheet on phones. Escape or Close closes it, and focus goes back to where
 * it was when it opened (its toggle, when that place is gone). The component's slot draws the
 * rest and gets what is open as its props.
 */
import type { PanelProps } from "@audit/component-sdk/web"
import { IconButton } from "@audit/kit/button"
import { ResizeHandle } from "@audit/kit/resizable"
import { SidePanel } from "@audit/kit/sheet"
import { openContext } from "@audit/web-core/extensions/open-context"
import {
  featurePanels,
  hidePanel,
  openPanel,
  PANEL_MAX_WIDTH,
  PANEL_MIN_WIDTH,
  panelWidth,
  setPanelWidth,
} from "@audit/web-core/extensions/panels"
import { t } from "@lingui/core/macro"
import X from "lucide-solid/icons/x"
import { createMemo, createSignal, onMount, Show } from "solid-js"
import { fromStore } from "../lib/reactive.ts"
import { useSidebarRail } from "../shell/sidebar-rail.ts"
import { ComponentSlot } from "./component-slot.tsx"
import { toggleId } from "./panels.tsx"

const PanelFrame = (props: { readonly id: string; readonly docked: boolean }) => {
  const panels = fromStore(featurePanels)
  const open = fromStore(openPanel)
  const context = fromStore(openContext)
  const separator = props.id.indexOf(":")
  const componentId = props.id.slice(0, separator)
  const panelId = props.id.slice(separator + 1)
  const label = () =>
    panels()
      .find((panel) => panel.id === props.id)
      ?.label() ?? ""
  const [width, setWidth] = createSignal(panelWidth(props.id))
  const regionId = `panel-${toggleId(props.id)}`
  const restored = open()?.restored === true
  // Where focus was when it opened by the person's act; a panel opened again on load takes none,
  // and gives it back to its toggle.
  const before =
    !restored && document.activeElement instanceof HTMLElement ? document.activeElement : null
  let heading: HTMLHeadingElement | undefined
  // Beside the page below 1280 px, the sidebar keeps to its rail so the page keeps its room.
  useSidebarRail(() => props.docked)

  const close = () => {
    hidePanel(props.id)
    const back =
      before !== null && before.isConnected && before !== document.body
        ? before
        : document.getElementById(toggleId(props.id))
    back?.focus()
  }
  const slotProps = createMemo((): PanelProps => ({
    open: context(),
    request: open()?.request ?? null,
    layout: props.docked ? "side" : "over",
    close,
  }))
  const slot = (
    <ComponentSlot
      componentId={componentId}
      size="sm"
      pick={(state) => state.web.panels?.[panelId]}
      props={slotProps()}
      class="flex min-h-0 flex-1 flex-col"
    />
  )
  onMount(() => {
    if (props.docked && !restored) heading?.focus({ preventScroll: true })
  })
  return (
    <Show
      when={props.docked}
      fallback={
        <SidePanel
          open
          flush
          onOpenChange={(next) => {
            if (!next) close()
          }}
          title={label()}
          width={Math.min(width(), 480)}
          onWidthChange={(next) => {
            setWidth(next)
            setPanelWidth(props.id, next)
          }}
        >
          {/* The panel draws its own edges and scrolls its own parts, as it does beside the page. */}
          {slot}
        </SidePanel>
      }
    >
      {/* Escape from anywhere inside the region closes it. */}
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <aside
        id={regionId}
        aria-label={label()}
        class="relative flex h-dvh shrink-0 flex-col border-s border-line bg-surface"
        style={{ width: `${width()}px` }}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.defaultPrevented) return
          event.preventDefault()
          close()
        }}
      >
        <div class="absolute inset-y-0 start-0 z-10 flex">
          <ResizeHandle
            size={width()}
            min={PANEL_MIN_WIDTH}
            max={PANEL_MAX_WIDTH}
            onResize={(next) => {
              setWidth(next)
              setPanelWidth(props.id, next)
            }}
            edge="start"
            label={label()}
            controls={regionId}
          />
        </div>
        <div class="flex h-14.5 shrink-0 items-center gap-2 border-b border-line ps-4 pe-3 short:h-11">
          <h2
            ref={(element) => (heading = element)}
            tabIndex={-1}
            class="min-w-0 flex-1 truncate text-lg font-semibold text-fg-strong outline-none"
          >
            {label()}
          </h2>
          <IconButton variant="ghost" icon={X} label={t`Close ${label()}`} onClick={close} />
        </div>
        {slot}
      </aside>
    </Show>
  )
}

export default PanelFrame
