import { Select as SelectPrimitive } from "@base-ui/react/select"
import { cn } from "cn"
import { CheckIcon, ChevronsUpDownIcon } from "lucide-react"
import type * as React from "react"
import { fieldClass } from "./input.tsx"
import { itemClass, popupClass } from "./popup.ts"
import { usePortalAttributes } from "./portal-scope.tsx"

export interface SelectOption {
  readonly value: string
  readonly label: React.ReactNode
  readonly disabled?: boolean
}

export interface SelectProps {
  readonly options: ReadonlyArray<SelectOption>
  /** Controlled value; `null` shows the placeholder. */
  readonly value?: string | null
  readonly defaultValue?: string | null
  readonly onValueChange?: (value: string) => void
  readonly placeholder?: React.ReactNode
  /** Submits the value with the enclosing form under this name. */
  readonly name?: string
  readonly required?: boolean
  readonly disabled?: boolean
  /** Lets a `<label htmlFor>` name the trigger. */
  readonly id?: string
  readonly "aria-label"?: string
  readonly "aria-labelledby"?: string
  readonly size?: "sm" | "default"
  /** Classes of the trigger, e.g. its width. */
  readonly className?: string
}

/**
 * Picks one value from a list. The trigger shows the label of the chosen option, and the popup
 * lines the chosen option up with it. Inside a form, the value is submitted under `name`.
 */
export function Select({
  options,
  value,
  defaultValue,
  onValueChange,
  placeholder,
  name,
  required,
  disabled,
  id,
  size = "default",
  className,
  ...aria
}: SelectProps) {
  return (
    <SelectPrimitive.Root
      items={options as SelectOption[]}
      {...(value !== undefined && { value })}
      {...(defaultValue !== undefined && { defaultValue })}
      onValueChange={(next) => {
        if (next !== null) onValueChange?.(next)
      }}
      name={name}
      required={required}
      disabled={disabled}
    >
      <SelectPrimitive.Trigger
        id={id}
        {...aria}
        data-size={size}
        className={cn(
          fieldClass,
          "flex h-(--control-md) w-fit cursor-pointer items-center justify-between gap-2 pe-2 text-start whitespace-nowrap select-none data-[size=sm]:h-(--control-sm) data-[size=sm]:text-sm data-popup-open:border-focus max-md:h-11 max-md:data-[size=sm]:h-11",
          className,
        )}
      >
        <SelectPrimitive.Value
          placeholder={placeholder}
          className="min-w-0 truncate data-placeholder:text-fg-muted"
        />
        <SelectPrimitive.Icon className="flex shrink-0 text-fg-muted">
          <ChevronsUpDownIcon aria-hidden="true" className="size-4" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal {...usePortalAttributes()}>
        <SelectPrimitive.Positioner className="z-50 outline-none" sideOffset={4} align="start">
          <SelectPrimitive.Popup
            className={cn(
              popupClass,
              "max-h-(--available-height) min-w-(--anchor-width) overflow-y-auto p-1 data-[side=none]:min-w-[calc(var(--anchor-width)+1.5rem)]",
            )}
          >
            <SelectPrimitive.List>
              {options.map((option) => (
                <SelectPrimitive.Item
                  key={option.value}
                  value={option.value}
                  disabled={option.disabled}
                  className={cn(itemClass, "pe-8")}
                >
                  <SelectPrimitive.ItemText className="min-w-0 truncate">
                    {option.label}
                  </SelectPrimitive.ItemText>
                  <SelectPrimitive.ItemIndicator className="absolute end-2 flex size-4 items-center justify-center">
                    <CheckIcon aria-hidden="true" />
                  </SelectPrimitive.ItemIndicator>
                </SelectPrimitive.Item>
              ))}
            </SelectPrimitive.List>
          </SelectPrimitive.Popup>
        </SelectPrimitive.Positioner>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  )
}
