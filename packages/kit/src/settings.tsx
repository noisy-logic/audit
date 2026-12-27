import { For, Show, type JSX } from "solid-js"
import { cx } from "./recipes.ts"
import { LayerCard } from "./card.tsx"

export type SettingsSectionProps = {
  /** The topic, in the card's header strip above the rows (never in a column beside them). */
  title: JSX.Element
  children: JSX.Element
  /** Under the rows: a Save button for text fields that save together. */
  footer?: JSX.Element
  action?: JSX.Element
  class?: string
}

/** One topic of settings: a layered card whose panel is a list of rows. */
export const SettingsSection = (props: SettingsSectionProps) => (
  <LayerCard
    title={props.title}
    action={props.action}
    flush
    class={props.class}
    footer={props.footer}
  >
    <div class="flex flex-col divide-y divide-hairline">{props.children}</div>
  </LayerCard>
)

export type SettingsRowProps = {
  label: JSX.Element
  description?: JSX.Element
  /** The id of the control, so the label names it. */
  for?: string
  /** Id given to the label, for controls named with aria-labelledby. */
  labelId?: string
  /** The control, on the right; it wraps under the text on narrow screens. */
  children: JSX.Element
  /** Stacks the control under the text at every width (wide text fields). */
  stacked?: boolean
}

/** Label and help on the left, the control on the right. */
export const SettingsRow = (props: SettingsRowProps) => (
  <div
    class={cx(
      "flex flex-col gap-3 px-4 py-3",
      !props.stacked && "sm:flex-row sm:items-center sm:justify-between sm:gap-6",
    )}
  >
    <div class="min-w-0 flex-1">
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
