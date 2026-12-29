/**
 * What every action list needs from the interface, and how an action runs its request: the
 * request, then the caches it touched refreshed, then its own follow-up; a refused request says
 * why in a notice.
 */
import { t } from "@lingui/core/macro"
import { MutationObserver, type MutationOptions, type QueryClient } from "@tanstack/query-core"
import { openHref } from "../entity-links.ts"
import { errorKind, serverMessage } from "../errors.ts"
import { ReauthCancelled } from "../reauth.ts"
import { toast } from "../toast.ts"

export interface ActionContext {
  readonly queryClient: QueryClient
  /** Client-side navigation to an app href. */
  readonly navigate: (href: string) => void
}

/** Opens an app href: files in a new tab, everything else through the router. */
export const go = (context: ActionContext, href: string): void => openHref(href, context.navigate)

export const done = (title: string): void => toast({ title, tone: "success" })

/** The sentence for a refused action: the server's own when it gave one. */
export const refusal = (error: unknown): string =>
  errorKind(error) === "forbidden"
    ? t`You don't have permission to do that.`
    : errorKind(error) === "conflict"
      ? t`This changed elsewhere. Reload and try again.`
      : errorKind(error) === "network"
        ? t`Cannot reach the server. Check your connection.`
        : (serverMessage(error) ?? t`Something went wrong`)

export interface RunOptions {
  /** Refreshes what the request changed; awaited before `after`. */
  readonly invalidate: () => Promise<unknown>
  /** Runs once the request succeeded and the caches were refreshed. */
  readonly after?: () => unknown
}

/** Runs one action's request; a refusal becomes an error notice. */
export const runAction = (request: () => Promise<unknown>, options: RunOptions): void => {
  void request().then(
    async () => {
      await options.invalidate()
      await options.after?.()
    },
    (error: unknown) => {
      // Cancelled at the confirmation dialog: the person chose not to, nothing to report.
      if (error instanceof ReauthCancelled) return
      toast({ title: refusal(error), tone: "error" })
    },
  )
}

/**
 * Runs a mutation outside any interface hook (board writes, with their optimistic updates and
 * their own failure notices).
 */
export const mutate = <Data, Failure, Variables, Context>(
  queryClient: QueryClient,
  options: MutationOptions<Data, Failure, Variables, Context>,
  variables: Variables,
): void => {
  new MutationObserver(queryClient, options).mutate(variables).catch(() => undefined)
}

/** Writes text to the clipboard and confirms with `confirmation`. */
export const copyText = (text: string, confirmation: string): void => {
  navigator.clipboard.writeText(text).then(
    () => done(confirmation),
    () => toast({ title: t`Could not copy`, tone: "error" }),
  )
}

/** Absolute URL for a relative app href, used by "Copy link". */
export const absoluteHref = (href: string): string =>
  new URL(href, window.location.origin).toString()

/** Cache keys shared by every task surface (board, list, my tasks, panel). */
export const invalidateTasks = (queryClient: QueryClient): Promise<unknown> =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: ["tasks"] }),
    queryClient.invalidateQueries({ queryKey: ["board"] }),
    queryClient.invalidateQueries({ queryKey: ["task"] }),
    queryClient.invalidateQueries({ queryKey: ["mine"] }),
    queryClient.invalidateQueries({ queryKey: ["task-list"] }),
  ])
