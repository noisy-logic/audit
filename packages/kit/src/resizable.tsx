import { createSignal, createUniqueId, type JSX } from "solid-js"
import { cx } from "./recipes.ts"
import { useStrings } from "./strings.tsx"

export type ResizeHandleProps = {
  /** Current size of the pane the handle resizes, in px. */
  size: number
  min: number
  max: number
  onResize: (size: number) => void
  /** Which edge of the pane the handle sits on: dragging away from the pane grows it. */
  edge: "end" | "start"
  /** Names the pane ("Sidebar", "Details"). */
  label: string
  /** The whole accessible name, when "Resize: <label>" does not read well. */
  name?: string
  /** The element the handle resizes, for `aria-controls`. */
  controls?: string
  class?: string
}

const STEP = 16

/**
 * A vertical splitter (WAI-ARIA window splitter): drag it, or focus it and use ←/→ (16 px steps),
 * Home and End for the limits. The 2×20 px grip shows on hover and focus; the hit area is 8 px
 * wide (24 px under a coarse pointer).
 */
export const ResizeHandle = (props: ResizeHandleProps) => {
  const strings = useStrings()
  const clamp = (value: number) => Math.min(props.max, Math.max(props.min, Math.round(value)))
  let origin = 0
  let startSize = 0
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={props.name ?? `${strings.resize}: ${props.label}`}
      aria-controls={props.controls}
      aria-valuenow={props.size}
      aria-valuemin={props.min}
      aria-valuemax={props.max}
      class={cx(
        // Focused, the whole handle is outlined in the focus colour (2 px, 3:1 on any surface).
        "group relative z-10 flex w-2 shrink-0 cursor-col-resize touch-none items-center justify-center rounded-full outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-focus pointer-coarse:w-6",
        "-mx-1 pointer-coarse:-mx-3",
        props.class,
      )}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        origin = event.clientX
        startSize = props.size
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
        const moved = event.clientX - origin
        props.onResize(clamp(startSize + (props.edge === "end" ? moved : -moved)))
      }}
      onKeyDown={(event) => {
        const grow = props.edge === "end" ? "ArrowRight" : "ArrowLeft"
        const shrink = props.edge === "end" ? "ArrowLeft" : "ArrowRight"
        const next =
          event.key === grow
            ? props.size + STEP
            : event.key === shrink
              ? props.size - STEP
              : event.key === "Home"
                ? props.min
                : event.key === "End"
                  ? props.max
                  : undefined
        if (next === undefined) return
        event.preventDefault()
        props.onResize(clamp(next))
      }}
    >
      <span class="h-5 w-0.5 rounded-full bg-hairline group-hover:bg-control group-focus-visible:bg-focus group-focus-visible:w-1" />
    </div>
  )
}

export type ResizablePanesProps = {
  /** The pane with a size of its own (a list, a tree). */
  start: JSX.Element
  /** The pane that takes the rest. */
  children: JSX.Element
  label: string
  initial?: number
  min?: number
  max?: number
  class?: string
}

/** Two panes side by side with a splitter between; stacked on phones. */
export const ResizablePanes = (props: ResizablePanesProps) => {
  const [size, setSize] = createSignal(props.initial ?? 280)
  const id = createUniqueId()
  return (
    <div class={cx("flex min-h-0 flex-col md:flex-row", props.class)}>
      <div
        id={id}
        class="min-w-0 shrink-0 max-md:w-full! border-hairline max-md:border-b md:border-e"
        style={{ width: `${size()}px` }}
      >
        {props.start}
      </div>
      <ResizeHandle
        size={size()}
        min={props.min ?? 200}
        max={props.max ?? 480}
        onResize={setSize}
        edge="end"
        label={props.label}
        controls={id}
        class="max-md:hidden"
      />
      <div class="min-w-0 flex-1">{props.children}</div>
    </div>
  )
}
