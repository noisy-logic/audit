import { useLingui } from "@lingui/react/macro"
import { Button } from "@audit/ui/button.tsx"
import { Skeleton } from "@audit/ui/skeleton.tsx"
import { useId, type FormEvent, type ReactNode } from "react"
import { CircleAlert, Lock, RotateCw, type LucideIcon } from "lucide-react"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@audit/ui/empty.tsx"
import { errorKind } from "../lib/errors.ts"

export interface ErrorMessageProps {
  readonly error: unknown
  /**
   * Shows a "Try again" button that calls this, and turns a permission error into a "no access"
   * panel without the button (trying again cannot help). Without it, the message is one line of
   * red text, as before.
   */
  readonly onRetry?: () => void
}

/**
 * Maps a failed API or auth call to a translated, user-facing message. With `onRetry` it becomes a
 * panel for a region that failed to load: the message, and either a retry button or, when the
 * person lacks permission, a "no access" explanation.
 */
export function ErrorMessage({ error, onRetry }: ErrorMessageProps) {
  const { t } = useLingui()
  const kind = errorKind(error)
  const message = (() => {
    switch (kind) {
      case "unauthorized":
        return t`Your session has ended. Sign in again.`
      case "forbidden":
        return t`You do not have permission to do that.`
      case "notFound":
        return t`That item no longer exists.`
      case "conflict":
        return t`That conflicts with the current data. Refresh and try again.`
      case "validation":
        return t`Check the highlighted fields and try again.`
      case "rateLimited":
        return t`Too many attempts. Wait a moment and try again.`
      case "network":
        return t`Cannot reach the server. Check your connection.`
      case "unknown":
        return t`Something went wrong. Try again.`
    }
  })()
  if (onRetry === undefined) {
    return (
      <p role="alert" className="text-sm text-danger">
        {message}
      </p>
    )
  }
  const forbidden = kind === "forbidden"
  const Icon = forbidden ? Lock : CircleAlert
  return (
    <Empty role="alert" className="border border-solid border-hairline bg-surface">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Icon aria-hidden="true" className={forbidden ? undefined : "text-danger"} />
        </EmptyMedia>
        <EmptyTitle>{forbidden ? t`No access` : t`This did not load`}</EmptyTitle>
        <EmptyDescription>
          {forbidden ? t`Ask a workspace owner or admin if you need to see this.` : message}
        </EmptyDescription>
      </EmptyHeader>
      {!forbidden && (
        <EmptyContent>
          <Button variant="outline" onClick={onRetry}>
            <RotateCw aria-hidden="true" />
            {t`Try again`}
          </Button>
        </EmptyContent>
      )}
    </Empty>
  )
}

export interface PageHeaderProps {
  /** The page's `h1`: 20 px on phones, 24 px from 768 px, semibold. */
  readonly title: ReactNode
  /** One line under the title saying what the page is for. */
  readonly description?: ReactNode
  /** Small status next to the title, e.g. a key or an "Archived" badge. */
  readonly badges?: ReactNode
  /** Buttons on the right; they wrap under the title on narrow screens. */
  readonly actions?: ReactNode
  /** A tab row below the title that sits on the header's hairline. */
  readonly tabs?: ReactNode
  readonly className?: string
}

/** The top of every page: title, description, actions on the right, optional tabs, hairline. */
export function PageHeader({
  title,
  description,
  badges,
  actions,
  tabs,
  className,
}: PageHeaderProps) {
  return (
    <header className={`mb-6 border-b border-hairline ${className ?? ""}`}>
      <div
        className={`flex flex-wrap items-start justify-between gap-x-4 gap-y-3 ${tabs === undefined ? "pb-4" : "pb-3"}`}
      >
        <div className="min-w-0 space-y-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <h1
              className="min-w-0 truncate text-xl/7 font-semibold text-fg-strong md:text-2xl/8"
              title={typeof title === "string" ? title : undefined}
            >
              {title}
            </h1>
            {badges}
          </div>
          {description !== undefined && <p className="text-base text-fg-muted">{description}</p>}
        </div>
        {actions !== undefined && (
          <div className="ms-auto flex flex-wrap items-center gap-2">{actions}</div>
        )}
      </div>
      {tabs !== undefined && <div className="-mb-px">{tabs}</div>}
    </header>
  )
}

export interface PageBodyProps {
  /**
   * `list` (default): up to 1400 px, for lists, tables and dashboards. `form`: up to 800 px, for
   * settings and forms. `fill`: the whole content area as a flex column, for boards, docs, chat
   * and calendars; add `min-h-0` when the page scrolls inside itself instead of in `main`.
   */
  readonly width?: "list" | "form" | "fill"
  readonly className?: string
  readonly children: ReactNode
}

const PAGE_WIDTH: Record<NonNullable<PageBodyProps["width"]>, string> = {
  list: "max-w-[1400px]",
  form: "max-w-[800px]",
  fill: "flex flex-1 flex-col",
}

/** The content container of a page, centred inside the scrolling `main`. */
export function PageBody({ width = "list", className, children }: PageBodyProps) {
  return <div className={`mx-auto w-full ${PAGE_WIDTH[width]} ${className ?? ""}`}>{children}</div>
}

export interface SettingsCardProps {
  /** The topic, as an `h2`; it also names the card. */
  readonly title: string
  readonly description?: ReactNode
  /** The fields, on the right from 1024 px and below the title before that. */
  readonly children: ReactNode
  /** The save action (and any secondary one), right-aligned in the card footer. */
  readonly footer?: ReactNode
  /** Text at the start of the footer, e.g. "Changes apply to everyone". */
  readonly footerNote?: ReactNode
  /** Makes the card a `form`; the footer's submit button submits it. */
  readonly onSubmit?: (event: FormEvent<HTMLFormElement>) => void
  /** Marks a card of irreversible actions with a danger outline. */
  readonly tone?: "default" | "danger"
  readonly className?: string
}

/**
 * One topic of a settings or admin page: title and description on the left and the fields on
 * the right from 1024 px, the save action in the footer. A `form` when `onSubmit` is given,
 * otherwise a `section`.
 */
export function SettingsCard({
  title,
  description,
  children,
  footer,
  footerNote,
  onSubmit,
  tone = "default",
  className,
}: SettingsCardProps) {
  const titleId = useId()
  const body = (
    <>
      <div className="grid gap-4 p-4 md:p-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:gap-8">
        <div className="min-w-0 space-y-1">
          <h2 id={titleId} className="text-lg font-semibold text-fg-strong">
            {title}
          </h2>
          {description !== undefined && <p className="text-base text-fg-muted">{description}</p>}
        </div>
        <div className="min-w-0 space-y-4">{children}</div>
      </div>
      {(footer !== undefined || footerNote !== undefined) && (
        <div className="flex flex-wrap items-center gap-3 rounded-b-lg border-t border-hairline bg-elevated px-4 py-3 md:px-6">
          {footerNote !== undefined && (
            <p className="min-w-0 flex-1 text-sm text-fg-muted">{footerNote}</p>
          )}
          <div className="ms-auto flex flex-wrap items-center gap-2">{footer}</div>
        </div>
      )}
    </>
  )
  const cardClass = `rounded-lg border bg-surface ${tone === "danger" ? "border-danger/40" : "border-hairline"} ${className ?? ""}`
  return onSubmit === undefined ? (
    <section aria-labelledby={titleId} className={cardClass}>
      {body}
    </section>
  ) : (
    <form aria-labelledby={titleId} className={cardClass} onSubmit={onSubmit}>
      {body}
    </form>
  )
}

export function LoadingRows({ rows = 3 }: { readonly rows?: number }) {
  return (
    <div className="space-y-3" aria-busy="true">
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} className="h-10 w-full" />
      ))}
    </div>
  )
}

/**
 * Shared empty state. `default` is a page or section block with icon, title, optional description
 * and primary action. `sm` is a compact inline hint for panels: a muted one-liner with an icon.
 */
export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  size = "default",
}: {
  readonly icon?: LucideIcon
  readonly title: string
  readonly description?: string
  readonly action?: ReactNode
  readonly size?: "default" | "sm"
}) {
  if (size === "sm") {
    return (
      <p className="flex items-center gap-2 py-2 text-sm text-fg-muted">
        {Icon !== undefined && <Icon aria-hidden="true" className="size-4 shrink-0" />}
        <span>{title}</span>
      </p>
    )
  }
  return (
    <Empty className="border">
      <EmptyHeader>
        {Icon !== undefined && (
          <EmptyMedia variant="icon">
            <Icon aria-hidden="true" />
          </EmptyMedia>
        )}
        <EmptyTitle>{title}</EmptyTitle>
        {description !== undefined && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      {action !== undefined && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  )
}
