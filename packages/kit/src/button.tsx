import ChevronDown from "lucide-solid/icons/chevron-down"
import ExternalLink from "lucide-solid/icons/external-link"
import { Show, splitProps, type Component, type JSX } from "solid-js"
import { Menu, type MenuEntry } from "./menu.tsx"
import { button, cx, iconButton, iconSize, link, type ButtonVariant, type Size } from "./recipes.ts"
import { Spinner } from "./spinner.tsx"
import { Tooltip } from "./tooltip.tsx"

/** A Lucide icon or any component drawing a 16 px glyph. */
export type Icon = Component<{
  size?: number | string
  class?: string
  "aria-hidden"?: boolean | "true"
}>

type Native = JSX.ButtonHTMLAttributes<HTMLButtonElement>

export type ButtonProps = Native & {
  variant?: ButtonVariant
  size?: Size
  /** Leading icon. */
  icon?: Icon
  /** Trailing icon (a chevron for disclosure buttons). */
  trailing?: Icon
  /** Shows a spinner in place of the icon and blocks clicks, keeping the button's width. */
  loading?: boolean
}

export const Button = (props: ButtonProps) => {
  const [local, rest] = splitProps(props, [
    "variant",
    "size",
    "icon",
    "trailing",
    "loading",
    "class",
    "children",
    "type",
  ])
  const size = () => iconSize[local.size ?? "base"]
  return (
    <button
      type={local.type ?? "button"}
      {...rest}
      class={cx(button(local.variant, local.size), local.class)}
      aria-busy={local.loading || undefined}
      disabled={rest.disabled || local.loading}
    >
      <Show
        when={local.loading}
        fallback={local.icon && <local.icon size={size()} aria-hidden="true" />}
      >
        <Spinner size={size()} />
      </Show>
      <span class="truncate">{local.children}</span>
      {local.trailing && <local.trailing size={size()} class="opacity-60" aria-hidden="true" />}
    </button>
  )
}

export type IconButtonProps = Omit<Native, "children"> & {
  /** The accessible name, also shown as a tooltip. */
  label: string
  icon: Icon
  variant?: ButtonVariant
  size?: Size
  /** Keyboard hint shown in the tooltip. */
  shortcut?: string
  /** Set false where a visible label sits next to the button already. */
  tooltip?: boolean
}

export const IconButton = (props: IconButtonProps) => {
  const [local, rest] = splitProps(props, [
    "label",
    "icon",
    "variant",
    "size",
    "class",
    "shortcut",
    "tooltip",
    "type",
  ])
  const control = (extra: JSX.HTMLAttributes<HTMLButtonElement> = {}) => (
    <button
      type={local.type ?? "button"}
      {...rest}
      {...extra}
      aria-label={local.label}
      class={cx(iconButton(local.variant, local.size), local.class)}
    >
      <local.icon size={iconSize[local.size ?? "base"]} aria-hidden="true" />
    </button>
  )
  return (
    <Show when={local.tooltip !== false} fallback={control()}>
      <Tooltip
        content={local.label}
        shortcut={local.shortcut}
        trigger={(trigger) => control(trigger)}
      />
    </Show>
  )
}

export type SplitButtonProps = {
  children: JSX.Element
  onClick: () => void
  /** The other actions, in the menu behind the chevron. */
  entries: ReadonlyArray<MenuEntry>
  /** Accessible name of the chevron. */
  menuLabel: string
  variant?: "primary" | "secondary"
  size?: Size
  icon?: Icon
  disabled?: boolean
}

/** One main action and a menu of related ones, joined into one control. */
export const SplitButton = (props: SplitButtonProps) => {
  const variant = () => props.variant ?? "secondary"
  return (
    <div role="group" class="inline-flex">
      <Button
        variant={variant()}
        size={props.size}
        icon={props.icon}
        disabled={props.disabled}
        onClick={() => props.onClick()}
        class="rounded-e-none"
      >
        {props.children}
      </Button>
      <Menu
        entries={props.entries}
        placement="bottom-end"
        trigger={(trigger) => (
          <button
            {...trigger}
            type="button"
            disabled={props.disabled}
            aria-label={props.menuLabel}
            class={cx(
              iconButton(variant(), props.size),
              "rounded-s-none",
              variant() === "primary" ? "ms-px" : "-ms-px",
            )}
          >
            <ChevronDown size={iconSize[props.size ?? "base"]} aria-hidden="true" />
          </button>
        )}
      />
    </div>
  )
}

export type LinkProps = JSX.AnchorHTMLAttributes<HTMLAnchorElement> & {
  /** Opens in a new tab with an external-link glyph. */
  external?: boolean
}

/** An inline text link in the accent. */
export const Link = (props: LinkProps) => {
  const [local, rest] = splitProps(props, ["external", "class", "children"])
  return (
    <a
      {...rest}
      class={cx(link, "inline-flex items-center gap-1", local.class)}
      target={local.external ? "_blank" : rest.target}
      rel={local.external ? "noreferrer noopener" : rest.rel}
    >
      {local.children}
      {local.external && <ExternalLink size={12} aria-hidden="true" />}
    </a>
  )
}

export type LinkButtonProps = JSX.AnchorHTMLAttributes<HTMLAnchorElement> & {
  variant?: ButtonVariant
  size?: Size
  icon?: Icon
}

/** A link that looks like a button, for navigation actions ("Open", "View all"). */
export const LinkButton = (props: LinkButtonProps) => {
  const [local, rest] = splitProps(props, ["variant", "size", "icon", "class", "children"])
  return (
    <a {...rest} class={cx(button(local.variant, local.size), local.class)}>
      {local.icon && <local.icon size={iconSize[local.size ?? "base"]} aria-hidden="true" />}
      <span class="truncate">{local.children}</span>
    </a>
  )
}
