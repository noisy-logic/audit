import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { useRender } from "@base-ui/react/use-render"

/** Shared by every control that looks like a button (menu triggers, dialog closes, links). */
export const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-transparent font-medium whitespace-nowrap outline-none select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 aria-invalid:border-danger [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-accent text-accent-fg hover:bg-accent/90",
        secondary: "bg-recessed text-fg hover:bg-tint data-popup-open:bg-tint",
        outline:
          "border-line bg-surface text-fg shadow-xs hover:bg-tint data-popup-open:bg-tint aria-pressed:bg-tint",
        ghost: "text-fg hover:bg-tint data-popup-open:bg-tint aria-pressed:bg-tint",
        destructive: "bg-danger/10 text-danger hover:bg-danger/15",
        "destructive-solid": "bg-danger text-danger-fg hover:bg-danger/90",
        link: "h-auto! px-0! text-link underline-offset-4 hover:underline",
      },
      size: {
        // The 20 px sizes reach the 24 px minimum target through an invisible 2 px hit margin.
        xs: "relative h-(--control-xs) gap-1 rounded-md after:absolute after:-inset-y-0.5 after:inset-x-0 px-1.5 text-xs max-md:min-h-11 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-(--control-sm) gap-1 rounded-md px-2 text-sm max-md:min-h-11 [&_svg:not([class*='size-'])]:size-3.5",
        default: "h-(--control-md) px-3 text-base max-md:min-h-11",
        lg: "h-(--control-lg) px-4 text-base max-md:min-h-11",
        "icon-xs":
          "relative size-(--control-xs) rounded-md after:absolute after:-inset-0.5 max-md:size-11 [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-(--control-sm) rounded-md max-md:size-11",
        icon: "size-(--control-md) max-md:size-11",
        "icon-lg": "size-(--control-lg) max-md:size-11",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
)

export type ButtonProps = useRender.ComponentProps<"button"> & VariantProps<typeof buttonVariants>

/**
 * A button. `render` swaps the element while keeping the styles, e.g. `render={<Link to="/" />}`.
 * Below 768 px every size keeps a 44 px touch target.
 */
export function Button({ className, variant, size, render, ref, ...props }: ButtonProps) {
  return useRender({
    render,
    ref,
    defaultTagName: "button",
    props: {
      ...props,
      "data-variant": variant ?? "default",
      className: cn(buttonVariants({ variant, size }), className),
    },
  })
}
