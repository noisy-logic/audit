import { Tabs as Base } from "@kobalte/core/tabs"
import { For, Show, type JSX } from "solid-js"
import type { Icon } from "./button.tsx"
import { cx, segmented, underline } from "./recipes.ts"
import { Tooltip } from "./tooltip.tsx"

export type TabItem = {
  value: string
  label: string
  icon?: Icon
  /** A count after the label. */
  count?: number
  disabled?: boolean
  content?: JSX.Element
}

export type TabsProps = {
  /** `underline` for sections inside a page, `segmented` for the views of an object page. */
  variant?: "underline" | "segmented"
  label: string
  items: ReadonlyArray<TabItem>
  value?: string
  onChange?: (value: string) => void
  /**
   * For a narrow pane: a tab with an icon shows only the icon, its label becomes its name and a
   * tooltip, so every tab keeps its place in the row.
   */
  iconsOnly?: boolean
  /** Content at the end of the tab row (the page's actions). */
  end?: JSX.Element
  class?: string
}

/** Tabs: arrow keys move between tabs and show them, Home and End jump to the ends. */
export const Tabs = (props: TabsProps) => {
  const isSegmented = () => props.variant === "segmented"
  return (
    <Base
      value={props.value}
      onChange={(value) => props.onChange?.(value)}
      class={cx("flex min-w-0 flex-col", props.class)}
    >
      <div
        class={cx("flex min-w-0 items-center gap-3", !isSegmented() && "border-b border-hairline")}
      >
        <Base.List
          aria-label={props.label}
          class={cx(
            isSegmented() ? segmented.track : cx(underline.list, "-mb-px border-b-0"),
            "min-w-0 overflow-x-auto",
          )}
        >
          <For each={props.items}>
            {(tab) => {
              const iconOnly = () => props.iconsOnly === true && tab.icon !== undefined
              const trigger = (extra: object = {}) => (
                <Base.Trigger
                  {...extra}
                  value={tab.value}
                  disabled={tab.disabled}
                  aria-label={iconOnly() ? tab.label : undefined}
                  class={cx(
                    isSegmented() ? cx(segmented.item, "flex-none") : underline.item,
                    iconOnly() && "min-w-7",
                  )}
                >
                  {tab.icon && <tab.icon size={16} aria-hidden="true" class="shrink-0" />}
                  <Show when={!iconOnly()}>{tab.label}</Show>
                  <Show when={tab.count !== undefined}>
                    <span class="rounded-full bg-tint px-1.5 text-xs font-medium text-fg-subtle tabular-nums">
                      {tab.count}
                    </span>
                  </Show>
                </Base.Trigger>
              )
              return (
                <Show when={iconOnly()} fallback={trigger()}>
                  <Tooltip content={tab.label} placement="bottom" trigger={trigger} />
                </Show>
              )
            }}
          </For>
          <Show when={!isSegmented()}>
            <Base.Indicator class={underline.indicator} />
          </Show>
        </Base.List>
        <Show when={props.end}>
          <div class="ms-auto flex shrink-0 items-center gap-2">{props.end}</div>
        </Show>
      </div>
      <For each={props.items}>
        {(tab) => (
          <Show when={tab.content}>
            <Base.Content
              value={tab.value}
              class="min-w-0 outline-none focus-visible:outline-2 focus-visible:outline-focus"
            >
              {tab.content}
            </Base.Content>
          </Show>
        )}
      </For>
    </Base>
  )
}
