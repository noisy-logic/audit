/** Small parts the pages share. */
import { useHost } from "@audit/component-sdk/web"
import { Button, buttonVariants } from "@audit/ui/button.tsx"
import { Kbd } from "@audit/ui/kbd.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "@audit/ui/tooltip.tsx"
import type { LucideIcon } from "lucide-react"
import type { ReactNode } from "react"

/** An icon button named by `label`, shown as a tooltip with its shortcut. */
export function IconButton({
  label,
  icon: Icon,
  onClick,
  shortcut,
  pressed,
  disabled,
  size = "icon-sm",
  className,
}: {
  readonly label: string
  readonly icon: LucideIcon
  readonly onClick?: () => void
  readonly shortcut?: string
  readonly pressed?: boolean
  readonly disabled?: boolean
  readonly size?: "icon-sm" | "icon"
  readonly className?: string
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size={size}
            aria-label={label}
            {...(pressed === undefined ? {} : { "aria-pressed": pressed })}
            {...(shortcut === undefined ? {} : { "aria-keyshortcuts": shortcut })}
            disabled={disabled}
            onClick={onClick}
            className={className}
          />
        }
      >
        <Icon aria-hidden="true" />
      </TooltipTrigger>
      <TooltipContent>
        {label}
        {shortcut !== undefined && <Kbd className="ms-2">{shortcut}</Kbd>}
      </TooltipContent>
    </Tooltip>
  )
}

/** A notice in a pane: `danger` for errors, `warning` for things to check. */
export function Notice({
  tone = "info",
  icon: Icon,
  title,
  children,
  actions,
  announce,
}: {
  readonly tone?: "info" | "warning" | "danger"
  readonly icon?: LucideIcon
  readonly title?: ReactNode
  readonly children?: ReactNode
  readonly actions?: ReactNode
  /** Read out when it appears: `alert` interrupts, `status` waits. */
  readonly announce?: "alert" | "status"
}) {
  const toneClass =
    tone === "danger"
      ? "x:border-danger/40 x:bg-danger/5"
      : tone === "warning"
        ? "x:border-warning/50 x:bg-warning/10"
        : "x:border-line x:bg-recessed"
  const iconClass =
    tone === "danger" ? "x:text-danger" : tone === "warning" ? "x:text-warning" : "x:text-fg-muted"
  return (
    <div
      role={announce}
      className={`x:flex x:flex-wrap x:items-start x:gap-x-3 x:gap-y-2 x:rounded-lg x:border x:px-3 x:py-2.5 x:text-sm ${toneClass}`}
    >
      {Icon !== undefined && (
        <Icon aria-hidden="true" className={`x:mt-0.5 x:size-4 x:shrink-0 ${iconClass}`} />
      )}
      <div className="x:min-w-0 x:flex-1 x:basis-48">
        {title !== undefined && <p className="x:m-0 x:font-medium x:text-fg-strong">{title}</p>}
        {children !== undefined && <div className="x:text-fg">{children}</div>}
      </div>
      {actions !== undefined && (
        <div className="x:flex x:flex-wrap x:items-center x:gap-2">{actions}</div>
      )}
    </div>
  )
}

/** A link to one of Mail's pages that looks like a button. */
export function PageLink({
  path,
  variant = "outline",
  size = "default",
  label,
  className,
  children,
}: {
  readonly path: string
  readonly variant?: "outline" | "ghost"
  readonly size?: "default" | "icon-sm"
  /** For an icon-only link. */
  readonly label?: string
  readonly className?: string
  readonly children: ReactNode
}) {
  const host = useHost()
  return (
    <a
      href={host.href(path)}
      aria-label={label}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return
        event.preventDefault()
        host.navigate(path)
      }}
      className={`${buttonVariants({ variant, size })} ${className ?? ""}`}
    >
      {children}
    </a>
  )
}
