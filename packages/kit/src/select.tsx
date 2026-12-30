import { Combobox as ComboBase } from "@kobalte/core/combobox"
import { Select as SelectBase } from "@kobalte/core/select"
import Check from "lucide-solid/icons/check"
import ChevronsUpDown from "lucide-solid/icons/chevrons-up-down"
import X from "lucide-solid/icons/x"
import { createSignal, For, Show, type JSX } from "solid-js"
import { Avatar } from "./avatar.tsx"
import { passEscapeWhenClosed } from "./escape.ts"
import { createTriggerFocus } from "./return-focus.ts"
import type { Icon } from "./button.tsx"
import {
  badge,
  button,
  cx,
  errorText,
  field,
  fieldInput,
  help,
  iconButton,
  item,
  label,
  popup,
  row,
} from "./recipes.ts"
import { useStrings } from "./strings.tsx"

export type Option = {
  value: string
  label: string
  /** Second line, muted. */
  description?: string
  icon?: Icon
  /** A person: their avatar leads the option and its pill, as on cards. */
  person?: { name: string; src?: string }
  disabled?: boolean
  /** The language the label is in, when not the page's ("Español"): read out in its own. */
  lang?: string
}

type Common = {
  label: JSX.Element
  /** Hides the label visually; it stays the field's accessible name. */
  hideLabel?: boolean
  options: ReadonlyArray<Option>
  placeholder?: string
  help?: JSX.Element
  error?: JSX.Element
  disabled?: boolean
  /** `row`: a property row, label beside a quiet value (see `row` in recipes). */
  size?: "sm" | "base" | "row"
  /** Shown and focusable, but not changeable. */
  readOnly?: boolean
  class?: string
}

const listbox = "peer min-h-0 shrink overflow-y-auto outline-none"
// The popup, padding included, fits the room below (or above) its field; its list scrolls inside.
const popupWidth = "flex flex-col popup-max-h w-(--kb-popper-anchor-width) min-w-menu"

/** Chips a multiple select shows before "+N more", as a board card shows a few tags. */
const SHOWN_CHIPS = 8

const OptionRow = (props: { option: Option }) => (
  <>
    <Show when={props.option.person}>
      {(person) => <Avatar name={person().name} src={person().src} size="xs" decorative />}
    </Show>
    {props.option.icon && (
      <props.option.icon size={16} aria-hidden="true" class="shrink-0 text-fg-subtle" />
    )}
    <span class="flex min-w-0 flex-1 flex-col">
      <span class="truncate">{props.option.label}</span>
      <Show when={props.option.description}>
        <span class="truncate text-sm text-fg-subtle">{props.option.description}</span>
      </Show>
    </span>
  </>
)

export type SelectProps = Common & {
  value?: string
  onChange?: (value: string) => void
  name?: string
}

/** Pick one value from a short list. Type-ahead jumps to an option; the list opens below. */
export const Select = (props: SelectProps) => {
  const selected = () => props.options.find((option) => option.value === props.value) ?? null
  // Held here because the Escape handler below replaces Kobalte's own, which is what closed it.
  const [open, setOpen] = createSignal(false)
  const back = createTriggerFocus()
  return (
    <SelectBase<Option>
      open={open()}
      onOpenChange={setOpen}
      class={cx(props.size === "row" ? row.root : "flex min-w-0 flex-col gap-1.5", props.class)}
      options={[...props.options]}
      optionValue="value"
      optionTextValue="label"
      optionDisabled="disabled"
      value={selected()}
      onChange={(option) => option && props.onChange?.(option.value)}
      // Kobalte takes the empty value for no choice at all: its option ("None") still says its name.
      placeholder={props.placeholder ?? props.options.find((option) => option.value === "")?.label}
      disabled={props.disabled}
      readOnly={props.readOnly}
      name={props.name}
      validationState={props.error ? "invalid" : "valid"}
      gutter={4}
      sameWidth={false}
      itemComponent={(itemProps) => (
        <SelectBase.Item
          item={itemProps.item}
          class={item}
          aria-label={itemProps.item.rawValue.label}
          lang={itemProps.item.rawValue.lang}
        >
          <SelectBase.ItemLabel class="flex min-w-0 flex-1 items-center gap-[inherit]">
            <OptionRow option={itemProps.item.rawValue} />
          </SelectBase.ItemLabel>
          <SelectBase.ItemIndicator class="ms-auto">
            <Check size={16} aria-hidden="true" />
          </SelectBase.ItemIndicator>
        </SelectBase.Item>
      )}
    >
      <SelectBase.Label
        class={cx(props.size === "row" ? row.label : label, props.hideLabel && "sr-only")}
      >
        {props.label}
      </SelectBase.Label>
      {/* The native select only matters inside forms; elsewhere it is a focusable element hidden from screen readers. */}
      <Show when={props.name}>
        <SelectBase.HiddenSelect />
      </Show>
      <SelectBase.Trigger
        ref={back.ref}
        data-slot="field"
        aria-invalid={props.error ? true : undefined}
        class={cx(field(props.size), "cursor-default justify-between text-start")}
      >
        <SelectBase.Value<Option> class="min-w-0 flex-1 truncate data-placeholder-shown:text-fg-placeholder">
          {(state) => (
            <span class="flex min-w-0 items-center gap-2">
              {state.selectedOption().icon &&
                (() => {
                  const Glyph = state.selectedOption().icon as Icon
                  return <Glyph size={16} aria-hidden="true" class="shrink-0 text-fg-subtle" />
                })()}
              <span class="truncate" lang={state.selectedOption().lang}>
                {state.selectedOption().label}
              </span>
            </span>
          )}
        </SelectBase.Value>
        <SelectBase.Icon class="shrink-0 text-fg-subtle">
          <ChevronsUpDown size={14} aria-hidden="true" />
        </SelectBase.Icon>
      </SelectBase.Trigger>
      <Show
        when={props.error}
        fallback={
          <Show when={props.help}>
            <SelectBase.Description class={help}>{props.help}</SelectBase.Description>
          </Show>
        }
      >
        <SelectBase.ErrorMessage class={errorText}>{props.error}</SelectBase.ErrorMessage>
      </Show>
      <SelectBase.Portal>
        {/* A top layer for the screen reader too: inside a dialog, which hides what is outside it,
            the options would be there for the eye only. */}
        <SelectBase.Content
          {...passEscapeWhenClosed(() => setOpen(false))}
          onInteractOutside={back.onInteractOutside}
          onCloseAutoFocus={back.onCloseAutoFocus}
          data-kb-top-layer=""
          class={cx(popup, popupWidth)}
        >
          <SelectBase.Listbox class={listbox} />
        </SelectBase.Content>
      </SelectBase.Portal>
    </SelectBase>
  )
}

export type ComboboxProps = Common & {
  value?: string
  onChange?: (value: string | undefined) => void
  /** The typed text, for options a server searches; they are still filtered by label here. */
  onInputChange?: (text: string) => void
}

/**
 * A combobox's list opens on a press in its field, on typing and on the arrows, not when focus
 * merely arrives (Tab, a dialog that opens on the field): Escape then closes the dialog at once,
 * instead of a list nobody asked for.
 */
const createPressOpen = () => {
  const [open, setOpen] = createSignal(false)
  /** The field took focus from a press, or holds it since one. */
  let pressed = false
  return {
    open,
    setOpen,
    onOpenChange: (next: boolean, mode?: string) => {
      if (next && mode === "focus" && !pressed) return
      setOpen(next)
    },
    input: {
      onPointerDown: () => (pressed = true),
      onBlur: () => (pressed = false),
    },
  }
}

/** Pick one value from a long list by typing to filter it. */
export const Combobox = (props: ComboboxProps) => {
  const strings = useStrings()
  const selected = () => props.options.find((option) => option.value === props.value) ?? null
  const list = createPressOpen()
  return (
    <ComboBase<Option>
      class={cx(props.size === "row" ? row.root : "flex min-w-0 flex-col gap-1.5", props.class)}
      open={list.open()}
      onOpenChange={list.onOpenChange}
      options={[...props.options]}
      optionValue="value"
      optionTextValue="label"
      optionLabel="label"
      optionDisabled="disabled"
      value={selected()}
      onChange={(option) => props.onChange?.(option?.value)}
      onInputChange={(text) => props.onInputChange?.(text)}
      placeholder={props.placeholder}
      disabled={props.disabled}
      readOnly={props.readOnly}
      validationState={props.error ? "invalid" : "valid"}
      gutter={4}
      triggerMode="focus"
      // The chosen option's own text in the input shows every option; typing filters.
      defaultFilter={(option, input) =>
        input === selected()?.label || option.label.toLowerCase().includes(input.toLowerCase())
      }
      itemComponent={(itemProps) => (
        <ComboBase.Item
          item={itemProps.item}
          class={item}
          aria-label={itemProps.item.rawValue.label}
          lang={itemProps.item.rawValue.lang}
        >
          <ComboBase.ItemLabel class="flex min-w-0 flex-1 items-center gap-[inherit]">
            <OptionRow option={itemProps.item.rawValue} />
          </ComboBase.ItemLabel>
          <ComboBase.ItemIndicator class="ms-auto">
            <Check size={16} aria-hidden="true" />
          </ComboBase.ItemIndicator>
        </ComboBase.Item>
      )}
    >
      <ComboBase.Label
        class={cx(props.size === "row" ? row.label : label, props.hideLabel && "sr-only")}
      >
        {props.label}
      </ComboBase.Label>
      <ComboBase.Control
        data-slot="field"
        class={cx(field(props.size), "pe-1")}
        data-invalid={props.error ? "" : undefined}
      >
        <ComboBase.Input
          class={fieldInput}
          lang={selected()?.lang}
          onKeyDown={enterTakesFirst}
          {...list.input}
        />
        <ComboBase.Trigger class={iconButton("ghost", "sm")} aria-label={strings.showOptions}>
          <ComboBase.Icon>
            <ChevronsUpDown size={14} aria-hidden="true" />
          </ComboBase.Icon>
        </ComboBase.Trigger>
      </ComboBase.Control>
      <Show
        when={props.error}
        fallback={
          <Show when={props.help}>
            <ComboBase.Description class={help}>{props.help}</ComboBase.Description>
          </Show>
        }
      >
        <ComboBase.ErrorMessage class={errorText}>{props.error}</ComboBase.ErrorMessage>
      </Show>
      <ComboBase.Portal>
        {/* A top layer for the screen reader too: inside a dialog, which hides what is outside it,
            the options would be there for the eye only. */}
        <ComboBase.Content
          {...passEscapeWhenClosed()}
          data-kb-top-layer=""
          class={cx(popup, popupWidth)}
        >
          <ComboBase.Listbox class={listbox} />
          <ComboEmpty />
        </ComboBase.Content>
      </ComboBase.Portal>
    </ComboBase>
  )
}

/**
 * Enter after typing takes the first match when the person has not moved through the list: Kobalte
 * highlights nothing while filtering, so its own Enter would do nothing. An ArrowDown first
 * highlights the first option, and Kobalte's Enter then picks it.
 */
const enterTakesFirst = (event: KeyboardEvent) => {
  const input = event.currentTarget
  if (
    event.key !== "Enter" ||
    !(input instanceof HTMLInputElement) ||
    input.value.trim() === "" ||
    input.getAttribute("aria-expanded") !== "true" ||
    input.hasAttribute("aria-activedescendant")
  )
    return
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }))
}

// Kobalte renders an empty listbox when nothing matches; this line says so (`peer-empty`).
const ComboEmpty = () => {
  const strings = useStrings()
  return (
    <p class="hidden px-2 py-1.5 text-base text-fg-subtle peer-empty:block">{strings.noResults}</p>
  )
}

export type MultiSelectProps = Common & {
  value: ReadonlyArray<string>
  onChange: (value: Array<string>) => void
}

/**
 * Pick several values by typing; each chosen value is a removable pill. Backspace removes the last.
 * A pick closes the list, so it covers nothing below (a form's Save); the input keeps the focus,
 * and typing or ArrowDown opens it again.
 */
export const MultiSelect = (props: MultiSelectProps) => {
  const strings = useStrings()
  const selected = () => props.options.filter((option) => props.value.includes(option.value))
  const list = createPressOpen()
  // Fifty labels would make a wall of chips: the first few show, the rest on request.
  const [allShown, setAllShown] = createSignal(false)
  const hidden = (count: number) => (allShown() ? 0 : Math.max(0, count - SHOWN_CHIPS))
  return (
    <ComboBase<Option>
      class={cx(
        // A row's caption stays beside the first line of chips, however many lines they take.
        props.size === "row" ? cx(row.root, "items-start") : "flex min-w-0 flex-col gap-1.5",
        props.class,
      )}
      multiple
      open={list.open()}
      onOpenChange={list.onOpenChange}
      options={[...props.options]}
      optionValue="value"
      optionTextValue="label"
      optionLabel="label"
      optionDisabled="disabled"
      value={selected()}
      onChange={(options) => {
        list.setOpen(false)
        props.onChange(options.map((option) => option.value))
      }}
      placeholder={props.value.length === 0 ? props.placeholder : undefined}
      disabled={props.disabled}
      readOnly={props.readOnly}
      validationState={props.error ? "invalid" : "valid"}
      gutter={4}
      triggerMode="focus"
      removeOnBackspace
      itemComponent={(itemProps) => (
        <ComboBase.Item
          item={itemProps.item}
          class={item}
          aria-label={itemProps.item.rawValue.label}
          lang={itemProps.item.rawValue.lang}
        >
          <ComboBase.ItemLabel class="flex min-w-0 flex-1 items-center gap-[inherit]">
            <OptionRow option={itemProps.item.rawValue} />
          </ComboBase.ItemLabel>
          <ComboBase.ItemIndicator class="ms-auto">
            <Check size={16} aria-hidden="true" />
          </ComboBase.ItemIndicator>
        </ComboBase.Item>
      )}
    >
      <ComboBase.Label
        class={cx(
          props.size === "row" ? cx(row.label, "flex min-h-8.5 items-center") : label,
          props.hideLabel && "sr-only",
        )}
      >
        {props.label}
      </ComboBase.Label>
      <ComboBase.Control<Option>
        data-slot="field"
        class={cx(
          field(props.size),
          "h-auto items-start gap-1 py-1 pe-1",
          props.size === "row" ? "min-h-8.5" : "min-h-9",
        )}
        data-invalid={props.error ? "" : undefined}
      >
        {(state) => (
          <>
            <div class="flex min-w-0 flex-1 flex-wrap items-center gap-1">
              <For
                each={state
                  .selectedOptions()
                  .slice(
                    0,
                    state.selectedOptions().length - hidden(state.selectedOptions().length),
                  )}
              >
                {(option) => (
                  // A long name is cut with an ellipsis (whole in its tooltip); its × stays in view.
                  <span class={cx(badge("neutral"), "my-0.5 pe-0.5", option.person && "ps-0")}>
                    <Show when={option.person}>
                      {(person) => (
                        <Avatar name={person().name} src={person().src} size="xs" decorative />
                      )}
                    </Show>
                    <span class="min-w-0 truncate" title={option.label} lang={option.lang}>
                      {option.label}
                    </span>
                    <button
                      type="button"
                      class="inline-flex size-4 shrink-0 items-center justify-center rounded-full hover:bg-fill touch-hit"
                      aria-label={strings.remove(option.label)}
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={() => state.remove(option)}
                    >
                      <X size={10} aria-hidden="true" />
                    </button>
                  </span>
                )}
              </For>
              <Show when={hidden(state.selectedOptions().length)}>
                {(count) => (
                  <button
                    type="button"
                    class={cx(button("ghost", "xs"), "my-0.5 text-fg-subtle")}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      const chips = event.currentTarget.parentElement
                      setAllShown(true)
                      // The button goes: focus moves on to the first chip it showed.
                      chips?.children[SHOWN_CHIPS]?.querySelector("button")?.focus()
                    }}
                  >
                    +{strings.more(count())}
                  </button>
                )}
              </Show>
              <ComboBase.Input
                class={cx(
                  fieldInput,
                  // Beside chips the input takes what the line has left and grows only while typing, so
                  // it never puts an empty line under them.
                  "h-6 min-w-4 basis-4 focus:min-w-20 focus:basis-20",
                )}
                onKeyDown={enterTakesFirst}
                {...list.input}
              />
            </div>
            <ComboBase.Trigger class={iconButton("ghost", "sm")} aria-label={strings.showOptions}>
              <ComboBase.Icon>
                <ChevronsUpDown size={14} aria-hidden="true" />
              </ComboBase.Icon>
            </ComboBase.Trigger>
          </>
        )}
      </ComboBase.Control>
      <Show
        when={props.error}
        fallback={
          <Show when={props.help}>
            <ComboBase.Description class={help}>{props.help}</ComboBase.Description>
          </Show>
        }
      >
        <ComboBase.ErrorMessage class={errorText}>{props.error}</ComboBase.ErrorMessage>
      </Show>
      <ComboBase.Portal>
        {/* A top layer for the screen reader too: inside a dialog, which hides what is outside it,
            the options would be there for the eye only. */}
        <ComboBase.Content
          {...passEscapeWhenClosed()}
          data-kb-top-layer=""
          class={cx(popup, popupWidth)}
        >
          <ComboBase.Listbox class={listbox} />
          <ComboEmpty />
        </ComboBase.Content>
      </ComboBase.Portal>
    </ComboBase>
  )
}
