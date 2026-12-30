import { Checkbox as CheckboxBase } from "@kobalte/core/checkbox"
import { RadioGroup as RadioBase } from "@kobalte/core/radio-group"
import { SegmentedControl as SegmentedBase } from "@kobalte/core/segmented-control"
import { Switch as SwitchBase } from "@kobalte/core/switch"
import Check from "lucide-solid/icons/check"
import Minus from "lucide-solid/icons/minus"
import { For, Show, type JSX } from "solid-js"
import type { Icon } from "./button.tsx"
import { cx, errorText, help, label, segmented } from "./recipes.ts"

// The keyboard ring of a control whose real input is visually hidden.
const ringOnFocus =
  "peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-solid peer-focus-visible:outline-focus"
// A row with a 16 px control: 44 px tall under a coarse pointer, the whole row is the target.
// `relative` keeps the visually hidden input inside the row (it would otherwise stretch the page).
const choiceRow =
  "group relative flex items-start gap-2 pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:items-center data-disabled:opacity-50"

export type CheckboxProps = {
  label: JSX.Element
  description?: JSX.Element
  checked?: boolean
  indeterminate?: boolean
  onChange?: (checked: boolean) => void
  disabled?: boolean
  /** Shown and focusable, but not changeable. */
  readOnly?: boolean
  name?: string
  class?: string
  /** For a checkbox whose label is given elsewhere (table rows). */
  hideLabel?: boolean
}

/** 16 px box with 4 px corners; checked boxes take the contrast colour, not the accent. */
export const Checkbox = (props: CheckboxProps) => (
  <CheckboxBase
    class={cx(choiceRow, props.hideLabel && "justify-center", props.class)}
    checked={props.checked}
    indeterminate={props.indeterminate}
    onChange={(checked) => props.onChange?.(checked)}
    disabled={props.disabled}
    readOnly={props.readOnly}
    name={props.name}
  >
    <CheckboxBase.Input class="peer" />
    <CheckboxBase.Control
      class={cx(
        "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-sm bg-surface text-checked-fg ring-1 ring-inset ring-control",
        "data-checked:bg-checked data-checked:ring-checked data-indeterminate:bg-checked data-indeterminate:ring-checked pointer-coarse:mt-0",
        ringOnFocus,
      )}
    >
      <CheckboxBase.Indicator>
        <Show
          when={props.indeterminate}
          fallback={<Check size={12} stroke-width={3} aria-hidden="true" />}
        >
          <Minus size={12} stroke-width={3} aria-hidden="true" />
        </Show>
      </CheckboxBase.Indicator>
    </CheckboxBase.Control>
    <div class={cx("min-w-0", props.hideLabel && "sr-only")}>
      <CheckboxBase.Label class="text-base text-fg">{props.label}</CheckboxBase.Label>
      <Show when={props.description}>
        <CheckboxBase.Description class={help}>{props.description}</CheckboxBase.Description>
      </Show>
    </div>
  </CheckboxBase>
)

export type RadioOption = {
  value: string
  label: JSX.Element
  description?: JSX.Element
  disabled?: boolean
}

export type RadioGroupProps = {
  label: JSX.Element
  options: ReadonlyArray<RadioOption>
  value?: string
  onChange?: (value: string) => void
  orientation?: "vertical" | "horizontal"
  help?: JSX.Element
  error?: JSX.Element
  name?: string
  disabled?: boolean
  /** Shown and focusable, but not changeable. */
  readOnly?: boolean
  class?: string
}

/** One choice from a few; arrow keys move and choose. */
export const RadioGroup = (props: RadioGroupProps) => (
  <RadioBase
    class={cx("flex flex-col gap-2", props.class)}
    value={props.value}
    onChange={(value) => props.onChange?.(value)}
    orientation={props.orientation}
    name={props.name}
    disabled={props.disabled}
    readOnly={props.readOnly}
    validationState={props.error ? "invalid" : "valid"}
  >
    <RadioBase.Label class={label}>{props.label}</RadioBase.Label>
    <div
      class={cx(
        "flex gap-2",
        props.orientation === "horizontal" ? "flex-row flex-wrap gap-x-5" : "flex-col",
      )}
    >
      <For each={props.options}>
        {(option) => (
          <RadioBase.Item value={option.value} disabled={option.disabled} class={choiceRow}>
            <RadioBase.ItemInput class="peer" />
            <RadioBase.ItemControl
              class={cx(
                "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full bg-surface ring-1 ring-inset ring-control data-checked:ring-checked pointer-coarse:mt-0",
                ringOnFocus,
              )}
            >
              <RadioBase.ItemIndicator class="size-2 rounded-full bg-checked" />
            </RadioBase.ItemControl>
            <div class="min-w-0">
              <RadioBase.ItemLabel class="text-base text-fg">{option.label}</RadioBase.ItemLabel>
              <Show when={option.description}>
                <RadioBase.ItemDescription class={help}>
                  {option.description}
                </RadioBase.ItemDescription>
              </Show>
            </div>
          </RadioBase.Item>
        )}
      </For>
    </div>
    <Show
      when={props.error}
      fallback={
        <Show when={props.help}>
          <RadioBase.Description class={help}>{props.help}</RadioBase.Description>
        </Show>
      }
    >
      <RadioBase.ErrorMessage class={errorText}>{props.error}</RadioBase.ErrorMessage>
    </Show>
  </RadioBase>
)

export type SwitchProps = {
  label: JSX.Element
  checked?: boolean
  onChange?: (checked: boolean) => void
  disabled?: boolean
  /** Shown and focusable, but not changeable. */
  readOnly?: boolean
  /** For a switch labelled by a settings row: the label is read, not shown. */
  hideLabel?: boolean
  class?: string
}

/** An on/off setting that applies at once. The track is the accent when on. */
export const Switch = (props: SwitchProps) => (
  <SwitchBase
    class={cx(
      "group relative inline-flex items-center gap-2 pointer-coarse:min-h-11 pointer-coarse:min-w-11 data-disabled:opacity-50",
      props.class,
    )}
    checked={props.checked}
    onChange={(checked) => props.onChange?.(checked)}
    disabled={props.disabled}
    readOnly={props.readOnly}
    data-switch=""
  >
    <SwitchBase.Input class="peer" />
    <SwitchBase.Control
      data-switch-track=""
      class={cx(
        "inline-flex h-5 w-8 shrink-0 items-center rounded-full bg-control p-0.5 data-checked:bg-accent",
        // Off and unavailable is a hollow track, so it does not pass for a switch that is only off.
        "data-disabled:not-data-checked:bg-transparent data-disabled:not-data-checked:ring-1 data-disabled:not-data-checked:ring-control data-disabled:not-data-checked:ring-inset",
        ringOnFocus,
      )}
    >
      <SwitchBase.Thumb
        data-switch-thumb=""
        class="size-4 rounded-full bg-surface shadow-xs transition-transform duration-150 data-checked:translate-x-3 data-disabled:not-data-checked:bg-control data-disabled:not-data-checked:shadow-none data-disabled:not-data-checked:scale-75"
      />
    </SwitchBase.Control>
    <SwitchBase.Label class={cx("text-base text-fg", props.hideLabel && "sr-only")}>
      {props.label}
    </SwitchBase.Label>
  </SwitchBase>
)

export type SegmentOption = { value: string; label: string; icon?: Icon; disabled?: boolean }

export type SegmentedControlProps = {
  /** Read by screen readers; segmented controls rarely show one. */
  label: string
  options: ReadonlyArray<SegmentOption>
  value: string
  onChange: (value: string) => void
  /** Icons only; the labels become their accessible names. */
  iconOnly?: boolean
  /** Stretches to its container, options sharing the width. */
  fill?: boolean
  /** `sm` for a side pane: as tall as a small button. */
  size?: "sm" | "base"
  class?: string
}

/** Switches between views of the same thing (board and list, saved views). */
export const SegmentedControl = (props: SegmentedControlProps) => (
  <SegmentedBase
    class={cx(
      props.size === "sm" ? segmented.trackSm : segmented.track,
      props.fill ? "w-full" : "w-fit",
      props.class,
    )}
    value={props.value}
    onChange={(value) => props.onChange(value)}
    aria-label={props.label}
  >
    <For each={props.options}>
      {(option) => (
        <SegmentedBase.Item
          value={option.value}
          disabled={option.disabled}
          class={cx(
            "relative flex min-w-0 data-disabled:opacity-50",
            props.fill ? "flex-1" : "shrink-0",
          )}
        >
          <SegmentedBase.ItemInput
            class="peer"
            aria-label={props.iconOnly ? option.label : undefined}
          />
          <SegmentedBase.ItemLabel
            class={cx(
              props.size === "sm" ? segmented.optionSm : segmented.option,
              props.iconOnly && "px-2",
            )}
          >
            {option.icon && (
              <option.icon
                size={props.size === "sm" ? 14 : 16}
                aria-hidden="true"
                class="shrink-0"
              />
            )}
            <span class={props.iconOnly ? "sr-only" : "truncate"}>{option.label}</span>
          </SegmentedBase.ItemLabel>
        </SegmentedBase.Item>
      )}
    </For>
  </SegmentedBase>
)
