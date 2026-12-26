import { useLingui } from "@lingui/react/macro"
import { Badge } from "@audit/ui/badge.tsx"
import { Button } from "@audit/ui/button.tsx"
import { Skeleton } from "@audit/ui/skeleton.tsx"
import {
  Ban,
  Check,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleDot,
  Clock,
  type LucideIcon,
} from "lucide-react"
import { useState, type ReactNode } from "react"

export type StatusTone = "success" | "warning" | "danger" | "neutral" | "info"

const TONE_CLASS: Record<StatusTone, string> = {
  success: "border-success/30 bg-success/10 text-fg",
  warning: "border-warning/40 bg-warning/10 text-fg",
  danger: "border-danger/30 bg-danger/10 text-danger",
  neutral: "border-line bg-transparent text-fg-muted",
  info: "border-line bg-recessed text-fg",
}

const TONE_ICON: Record<StatusTone, LucideIcon> = {
  success: CircleCheck,
  warning: Clock,
  danger: Ban,
  neutral: CircleDashed,
  info: CircleDot,
}

const ICON_CLASS: Record<StatusTone, string> = {
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
  neutral: "text-fg-muted",
  info: "text-fg-muted",
}

/**
 * A status label that differs by icon and word, not only by colour: each tone has its own icon
 * shape, and the text always says the state.
 */
export function StatusBadge({
  tone,
  icon,
  children,
}: {
  readonly tone: StatusTone
  /** Replaces the tone's icon when the state has a clearer one (a shield for two-factor). */
  readonly icon?: LucideIcon
  readonly children: ReactNode
}) {
  const Icon = icon ?? TONE_ICON[tone]
  return (
    <Badge variant="outline" className={TONE_CLASS[tone]}>
      <Icon aria-hidden="true" className={ICON_CLASS[tone]} />
      {children}
    </Badge>
  )
}

/** Placeholder rows for a table that is loading, at the height the loaded rows will have. */
export function TableSkeleton({
  rows = 5,
  label,
}: {
  readonly rows?: number
  /** Names what is loading, e.g. "Loading members". */
  readonly label: string
}) {
  return (
    <output aria-label={label} className="block divide-y divide-hairline">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-center gap-4 px-3 py-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <Skeleton className="h-4 w-40 max-w-full" />
            <Skeleton className="h-3 w-56 max-w-full" />
          </div>
          <Skeleton className="hidden h-5 w-16 sm:block" />
          <Skeleton className="hidden h-5 w-20 md:block" />
          <Skeleton className="size-8" />
        </div>
      ))}
    </output>
  )
}

/** Footer of a settings card: what state the form is in, at the start of the footer. */
export function SaveStatus({
  dirty,
  saved,
  failed,
}: {
  readonly dirty: boolean
  /** The last save succeeded (and nothing changed since). */
  readonly saved: boolean
  readonly failed: boolean
}) {
  const { t } = useLingui()
  if (failed) {
    return (
      <span className="inline-flex items-center gap-1.5 text-danger">
        <CircleAlert aria-hidden="true" className="size-4" />
        {t`Not saved. Check the message above.`}
      </span>
    )
  }
  if (dirty) return <span>{t`You have unsaved changes.`}</span>
  if (saved) {
    return (
      <span className="inline-flex items-center gap-1.5">
        <Check aria-hidden="true" className="size-4 text-success" />
        {t`Saved`}
      </span>
    )
  }
  return undefined
}

/**
 * The buttons of a settings card footer: "Discard" while something changed, and the submit button,
 * enabled only when there is something to save.
 */
export function SaveActions({
  dirty,
  pending,
  onDiscard,
  label,
}: {
  readonly dirty: boolean
  readonly pending: boolean
  readonly onDiscard?: () => void
  /** The submit button's text; "Save" when omitted. */
  readonly label?: string
}) {
  const { t } = useLingui()
  return (
    <>
      {dirty && onDiscard !== undefined && (
        <Button type="button" variant="ghost" disabled={pending} onClick={onDiscard}>
          {t`Discard`}
        </Button>
      )}
      <Button type="submit" disabled={!dirty || pending}>
        {pending ? t`Saving…` : (label ?? t`Save`)}
      </Button>
    </>
  )
}

/** A label and its value in a summary list, e.g. "Session length · 30 days". */
export function SummaryRow({
  label,
  children,
}: {
  readonly label: string
  readonly children: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2">
      <dt className="text-fg-muted">{label}</dt>
      <dd className="min-w-0 text-end font-medium text-fg">{children}</dd>
    </div>
  )
}

/** A change to a page's URL filters: `undefined` removes a key. */
export type SearchPatch<S> = { readonly [K in keyof S]?: S[K] | undefined }

/** The URL filters after `patch`, without the keys it removed. */
export const applySearchPatch = <S extends object>(previous: S, patch: SearchPatch<S>): S =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- drops only undefined values of S's own keys
  Object.fromEntries(
    Object.entries({ ...previous, ...patch }).filter(([, value]) => value !== undefined),
  ) as S

export interface Draft<T> {
  readonly value: T
  readonly set: (patch: Partial<T>) => void
  /** Back to the last saved values. */
  readonly reset: () => void
  /** Makes the values just sent the saved ones; call it when the save succeeds. */
  readonly saved: (sent: T) => void
  readonly dirty: boolean
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/**
 * Local edits of a settings card over the server's values. When the server's values change (after
 * a save, or someone else's) and nothing is being edited, the draft follows them.
 */
export function useDraft<T>(server: T): Draft<T> {
  const [seen, setSeen] = useState(server)
  const [base, setBase] = useState(server)
  const [value, setValue] = useState(server)
  if (!same(seen, server)) {
    setSeen(server)
    if (same(value, base) || same(value, server)) {
      setBase(server)
      setValue(server)
    }
  }
  return {
    value,
    set: (patch) => setValue((current) => ({ ...current, ...patch })),
    reset: () => setValue(base),
    saved: (sent) => setBase(sent),
    dirty: !same(value, base),
  }
}
