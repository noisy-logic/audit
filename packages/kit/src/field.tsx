import { NumberField as NumberBase } from "@kobalte/core/number-field"
import Minus from "lucide-solid/icons/minus"
import Plus from "lucide-solid/icons/plus"
import Search from "lucide-solid/icons/search"
import X from "lucide-solid/icons/x"
import { createContext, createUniqueId, Show, splitProps, useContext, type JSX } from "solid-js"
import type { Icon } from "./button.tsx"
import { cx, errorText, field, fieldInput, help, iconButton, kbd, label } from "./recipes.ts"
import { useStrings } from "./strings.tsx"

type FieldContext = {
  id: string
  describedBy: () => string | undefined
  invalid: () => boolean
  required: () => boolean
}

const FieldContext = createContext<FieldContext>()

/** The ids and state a control inside a `Field` takes, or its own props outside one. */
export const useField = () => useContext(FieldContext)

export type FieldProps = {
  label: JSX.Element
  /** Shown under the control, 13 px muted. */
  help?: JSX.Element
  /** Replaces the help text and marks the control invalid. */
  error?: JSX.Element
  required?: boolean
  /** "optional" or similar, after the label. */
  hint?: JSX.Element
  class?: string
  children: JSX.Element
}

/** A label above its control, with help or an error below. */
export const Field = (props: FieldProps) => {
  const id = createUniqueId()
  const describedBy = () => (props.error ? `${id}-error` : props.help ? `${id}-help` : undefined)
  return (
    <FieldContext.Provider
      value={{
        id,
        describedBy,
        invalid: () => Boolean(props.error),
        required: () => props.required === true,
      }}
    >
      <div class={cx("flex min-w-0 flex-col gap-1.5", props.class)}>
        <FieldLabel for={id} required={props.required} hint={props.hint}>
          {props.label}
        </FieldLabel>
        {props.children}
        <Show
          when={props.error}
          fallback={
            <Show when={props.help}>
              <FieldHelp id={`${id}-help`}>{props.help}</FieldHelp>
            </Show>
          }
        >
          <FieldError id={`${id}-error`}>{props.error}</FieldError>
        </Show>
      </div>
    </FieldContext.Provider>
  )
}

export const FieldLabel = (props: {
  for?: string
  required?: boolean
  hint?: JSX.Element
  children: JSX.Element
  id?: string
}) => (
  <label for={props.for} id={props.id} class={cx(label, "flex items-baseline gap-1.5")}>
    <span>{props.children}</span>
    <Show when={props.required}>
      <span class="text-danger" aria-hidden="true">
        *
      </span>
    </Show>
    <Show when={props.hint}>
      <span class="text-sm font-normal text-fg-subtle">{props.hint}</span>
    </Show>
  </label>
)

export const FieldHelp = (props: { id?: string; children: JSX.Element }) => (
  <p id={props.id} class={help}>
    {props.children}
  </p>
)

/**
 * Every field error and every refusal of a form: an alert, said when it appears. A refusal said
 * again in the same words must appear again, so whatever refuses clears its message when a new
 * attempt starts (a submit, an Enter) and sets it once the answer is in: a new alert each time,
 * never the old one left in place.
 */
export const FieldError = (props: { id?: string; children: JSX.Element }) => (
  <p id={props.id} class={errorText} role="alert">
    {props.children}
  </p>
)

export type InputProps = JSX.InputHTMLAttributes<HTMLInputElement> & {
  size?: "sm" | "base" | "row"
  /** Glyph at the start of the field. */
  icon?: Icon
  /** Text or a control at the end (a unit, a clear button). */
  end?: JSX.Element
  invalid?: boolean
}

/** Text input: 36 px, the 3:1 ring, accent ring on focus, red ring when invalid. */
export const Input = (props: InputProps) => {
  const context = useField()
  const [local, rest] = splitProps(props, ["size", "icon", "end", "class", "invalid", "id"])
  const invalid = () => local.invalid ?? context?.invalid() ?? false
  return (
    <div
      data-slot="field"
      class={cx(field(local.size), local.class)}
      data-invalid={invalid() || undefined}
    >
      {local.icon && <local.icon size={16} class="shrink-0 text-fg-subtle" aria-hidden="true" />}
      <input
        {...rest}
        id={local.id ?? context?.id}
        class={fieldInput}
        aria-invalid={invalid() || undefined}
        aria-describedby={rest["aria-describedby"] ?? context?.describedBy()}
        required={rest.required ?? context?.required()}
      />
      {local.end}
    </div>
  )
}

export type TextareaProps = JSX.TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean }

export const Textarea = (props: TextareaProps) => {
  const context = useField()
  const [local, rest] = splitProps(props, ["class", "invalid", "id"])
  const invalid = () => local.invalid ?? context?.invalid() ?? false
  return (
    <div
      data-slot="field"
      class={cx("flex rounded-lg bg-surface field-ring", local.class)}
      data-invalid={invalid() || undefined}
    >
      <textarea
        rows={3}
        {...rest}
        id={local.id ?? context?.id}
        class="min-h-20 w-full resize-y bg-transparent px-3 py-2 text-base text-fg outline-none placeholder:text-fg-placeholder"
        aria-invalid={invalid() || undefined}
        aria-describedby={rest["aria-describedby"] ?? context?.describedBy()}
        required={rest.required ?? context?.required()}
      />
    </div>
  )
}

export type NumberFieldProps = {
  label: JSX.Element
  value?: number
  onChange?: (value: number) => void
  min?: number
  max?: number
  step?: number
  help?: JSX.Element
  error?: JSX.Element
  /** Unit after the number ("GB", "days"). */
  unit?: string
  format?: Intl.NumberFormatOptions
  disabled?: boolean
  /** Shown and focusable, but not changeable. */
  readOnly?: boolean
  class?: string
}

/** A number with steppers; arrow keys step, Page Up/Down step by ten, Home/End jump to the limits. */
export const NumberField = (props: NumberFieldProps) => {
  const strings = useStrings()
  const stepper = cx(iconButton("ghost", "xs"), "pointer-coarse:min-h-11 pointer-coarse:min-w-11")
  return (
    <NumberBase
      class={cx("flex min-w-0 flex-col gap-1.5", props.class)}
      rawValue={props.value}
      onRawValueChange={(value) => props.onChange?.(value)}
      minValue={props.min}
      maxValue={props.max}
      step={props.step}
      formatOptions={props.format}
      disabled={props.disabled}
      readOnly={props.readOnly}
      validationState={props.error ? "invalid" : "valid"}
    >
      <NumberBase.Label class={label}>{props.label}</NumberBase.Label>
      {/* A number is short: its box keeps to it, its help has the whole width. */}
      <div
        data-slot="field"
        class={cx(field(), "max-w-60")}
        data-invalid={props.error ? "" : undefined}
      >
        <NumberBase.Input class={cx(fieldInput, "tabular-nums")} />
        <Show when={props.unit}>
          <span class="text-base text-fg-subtle">{props.unit}</span>
        </Show>
        <div class="-me-1.5 flex items-center">
          <NumberBase.DecrementTrigger aria-label={strings.decrement} class={stepper}>
            <Minus size={12} aria-hidden="true" />
          </NumberBase.DecrementTrigger>
          <NumberBase.IncrementTrigger aria-label={strings.increment} class={stepper}>
            <Plus size={12} aria-hidden="true" />
          </NumberBase.IncrementTrigger>
        </div>
      </div>
      <Show
        when={props.error}
        fallback={
          <Show when={props.help}>
            <NumberBase.Description class={help}>{props.help}</NumberBase.Description>
          </Show>
        }
      >
        <NumberBase.ErrorMessage class={errorText}>{props.error}</NumberBase.ErrorMessage>
      </Show>
    </NumberBase>
  )
}

export type SearchFieldProps = Omit<InputProps, "type" | "icon" | "end" | "onInput" | "value"> & {
  value: string
  onValueChange: (value: string) => void
  /** Keyboard hint shown while empty ("⌘K", "/"). */
  shortcut?: string
}

/** Search: a magnifier, a clear button once there is text, Escape clears. */
export const SearchField = (props: SearchFieldProps) => {
  const strings = useStrings()
  const [local, rest] = splitProps(props, ["value", "onValueChange", "shortcut", "onKeyDown"])
  return (
    <Input
      type="search"
      aria-label={rest["aria-label"] ?? (rest.placeholder as string | undefined) ?? strings.search}
      {...rest}
      icon={Search}
      value={local.value}
      onInput={(event) => local.onValueChange(event.currentTarget.value)}
      onKeyDown={(event) => {
        // The page's own keys first (a list it drives); what it takes, the field leaves alone.
        if (typeof local.onKeyDown === "function") local.onKeyDown(event)
        if (event.defaultPrevented) return
        if (event.key === "Escape" && local.value !== "") {
          event.preventDefault()
          event.stopPropagation()
          local.onValueChange("")
        }
      }}
      class={cx("field-soft [&_input::-webkit-search-cancel-button]:hidden", rest.class)}
      end={
        <Show
          when={local.value !== ""}
          fallback={
            <Show when={local.shortcut}>
              <kbd class={cx(kbd, "pointer-coarse:hidden")}>{local.shortcut}</kbd>
            </Show>
          }
        >
          <button
            type="button"
            class={cx(iconButton("ghost", "xs"), "-me-1.5")}
            aria-label={strings.clear}
            onClick={(event) => {
              // Focus stays in the field, where the person goes on typing; found first, since the
              // button leaves once the field is empty.
              const input = event.currentTarget.closest("[data-slot=field]")?.querySelector("input")
              local.onValueChange("")
              input?.focus()
            }}
          >
            <X size={12} aria-hidden="true" />
          </button>
        </Show>
      }
    />
  )
}
