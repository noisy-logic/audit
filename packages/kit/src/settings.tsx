import { For, Show, type JSX } from "solid-js"
import { cx, layer } from "./recipes.ts"

export type SettingsSectionProps = {
  /** The topic, above the rows (never in a column beside them). */
  title: JSX.Element
  /** One line under the title: what these settings change. */
  description?: JSX.Element
  children: JSX.Element
  /** Under the rows: a Save button for text fields that save together. */
  footer?: JSX.Element
  action?: JSX.Element
  class?: string
}

/** One topic of settings: title and its explanation above, a panel of rows below. */
export const SettingsSection = (props: SettingsSectionProps) => (
  <section class={cx(layer.tray, "flex min-w-0 flex-col", props.class)}>
    <header class="flex flex-wrap items-start gap-x-3 gap-y-2 px-4 py-2.5">
      <div class="min-w-0 flex-1 basis-60">
        <h2 class="text-base font-medium text-fg">{props.title}</h2>
        <Show when={props.description}>
          <p class="text-sm text-fg-subtle">{props.description}</p>
        </Show>
      </div>
      <Show when={props.action}>
        <div class="flex items-center gap-2">{props.action}</div>
      </Show>
    </header>
    <div class={cx(layer.panel, "flex min-w-0 flex-col divide-y divide-hairline")}>
      {props.children}
    </div>
    <Show when={props.footer}>
      <footer class="flex min-h-10 flex-wrap items-center justify-end gap-2 px-4 py-2 text-xs text-fg-subtle">
        {props.footer}
      </footer>
    </Show>
  </section>
)

export type SettingsRowProps = {
  label: JSX.Element
  description?: JSX.Element
  /** The id of the control, so the label names it. */
  for?: string
  /** Id given to the label, for controls named with aria-labelledby. */
  labelId?: string
  /** The control, on the right; it goes under the text where both do not fit beside each other. */
  children: JSX.Element
  /** Stacks the control under the text at every width (wide text fields). */
  stacked?: boolean
}

/**
 * Label and help on the left, the control on the right. The text keeps at least 192 px: in a
 * narrower card (a tablet with the sidebar open) the control goes under it instead of over it.
 */
export const SettingsRow = (props: SettingsRowProps) => (
  <div
    class={cx(
      "flex flex-col gap-3 px-4 py-3",
      !props.stacked && "sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-x-6",
    )}
  >
    <div class={cx("min-w-0 flex-1", !props.stacked && "sm:basis-48")}>
      <label for={props.for} id={props.labelId} class="block text-base font-medium text-fg">
        {props.label}
      </label>
      <Show when={props.description}>
        <p class="mt-0.5 text-sm text-fg-subtle">{props.description}</p>
      </Show>
    </div>
    <div
      class={cx("flex min-w-0 items-center gap-2", !props.stacked && "sm:justify-end sm:shrink-0")}
    >
      {props.children}
    </div>
  </div>
)

export type DefinitionItem = { term: JSX.Element; value: JSX.Element }

/** Facts about an object: terms in muted text, values beside them (above them on phones). */
export const DefinitionList = (props: { items: ReadonlyArray<DefinitionItem>; class?: string }) => (
  <dl class={cx("grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-(--dl-cols)", props.class)}>
    <For each={props.items}>
      {(entry) => (
        <div class="contents">
          <dt class="pt-2 text-base text-fg-subtle sm:py-1.5">{entry.term}</dt>
          <dd class="min-w-0 pb-2 text-base text-fg break-words sm:py-1.5">{entry.value}</dd>
        </div>
      )}
    </For>
  </dl>
)
