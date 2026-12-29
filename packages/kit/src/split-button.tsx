import ChevronDown from "lucide-solid/icons/chevron-down"
import type { JSX } from "solid-js"
import { Button, type Icon } from "./button.tsx"
import { Menu, type MenuEntry } from "./menu.tsx"
import { cx, iconButton, iconSize, type Size } from "./recipes.ts"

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
