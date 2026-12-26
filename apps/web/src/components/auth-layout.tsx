import { useQuery } from "@tanstack/react-query"
import type { ReactNode } from "react"
import { setupStatusQuery } from "@audit/web-core/queries"

/**
 * Centred card for pre-session screens (setup, sign-in, invites, password reset), with the
 * workspace's mark and name above it. On phones the card sits near the top instead of the middle,
 * so the on-screen keyboard opening does not move it.
 */
export function AuthLayout({
  title,
  description,
  workspaceName,
  footer,
  children,
}: {
  readonly title: string
  readonly description?: string
  /** Shown in the brand row; else the workspace's, else the app's name (before setup). */
  readonly workspaceName?: string
  /** Links under the card, e.g. "Back to sign in". */
  readonly footer?: ReactNode
  readonly children?: ReactNode
}) {
  const setup = useQuery({ ...setupStatusQuery, enabled: workspaceName === undefined })
  // Nothing until the name is known, rather than the app's name flashing first.
  const brand = workspaceName ?? (setup.isPending ? "" : (setup.data?.workspaceName ?? "audit"))
  return (
    <div className="flex min-h-svh flex-col items-center bg-canvas px-4 pt-10 pb-8 sm:justify-center sm:pt-8">
      <div className="mb-6 flex max-w-full items-center gap-2.5">
        <span
          aria-hidden="true"
          className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent text-sm font-semibold text-accent-fg"
        >
          {brand.charAt(0).toUpperCase()}
        </span>
        <span className="min-w-0 truncate text-lg font-semibold text-fg-strong" title={brand}>
          {brand}
        </span>
      </div>
      <main
        id="main"
        className="w-full max-w-[400px] space-y-6 rounded-xl bg-surface p-6 shadow-xs ring-1 ring-line sm:p-8"
      >
        <header className="space-y-1">
          <h1 className="text-xl/7 font-semibold text-fg-strong">{title}</h1>
          {description !== undefined && <p className="text-base text-fg-muted">{description}</p>}
        </header>
        {children}
      </main>
      {footer !== undefined && (
        <div className="mt-6 flex w-full max-w-[400px] flex-wrap items-center justify-center gap-x-4 gap-y-2 text-base text-fg-muted">
          {footer}
        </div>
      )}
    </div>
  )
}

/** A link under the auth card, with a 44 px touch target on phones. */
export const authLinkClass =
  "inline-flex min-h-11 items-center text-link underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-focus md:min-h-0"
