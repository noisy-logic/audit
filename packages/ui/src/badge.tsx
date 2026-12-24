import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { useRender } from "@base-ui/react/use-render"

const badgeVariants = cva(
  "inline-flex h-5 w-fit shrink-0 items-center gap-1 overflow-hidden rounded-md border border-transparent px-1.5 text-xs font-medium whitespace-nowrap [&>svg]:pointer-events-none [&>svg]:size-3",
  {
    variants: {
      variant: {
        default: "bg-accent text-accent-fg",
        secondary: "bg-recessed text-fg",
        outline: "border-line text-fg",
        destructive: "bg-danger/10 text-danger",
      },
    },
    defaultVariants: { variant: "default" },
  },
)

export type BadgeProps = useRender.ComponentProps<"span"> & VariantProps<typeof badgeVariants>

/** A short status label. `render` swaps the element, e.g. for a link. */
export function Badge({ className, variant, render, ref, ...props }: BadgeProps) {
  return useRender({
    render,
    ref,
    defaultTagName: "span",
    props: { ...props, className: cn(badgeVariants({ variant }), className) },
  })
}
