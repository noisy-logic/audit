/**
 * Time limits on calls into components, and the timer every call goes through. A component that
 * hangs is cut off here and reported; it never holds the server.
 */
import { BEFORE_HOOK_MS } from "@audit/domain/components/hooks"
import { Data } from "effect"

/** How long each kind of call into a component may take. */
export interface ComponentLimits {
  readonly activateMs: number
  readonly stopMs: number
  readonly routeMs: number
  readonly eventMs: number
  /** A job's time limit unless its handler sets its own. */
  readonly jobMs: number
  /** The most a handler may set: under pg-boss's 15-minute expiry, so a hung job fails here. */
  readonly jobMaxMs: number
  readonly searchMs: number
  /** One `host.db` statement, and a transaction left idle. */
  readonly statementMs: number
  /**
   * `host.db` statements and transactions of all components at once. Each holds one of the
   * server's database connections (10) while it runs, so components together never hold them all.
   */
  readonly transactions: number
  /** One `host.transaction` or `host.db.transaction`, start to end: it holds a connection. */
  readonly transactionMs: number
  /**
   * How long a job run that passed its limit keeps its component's job slot while it winds down.
   * With `jobMaxMs` it stays under pg-boss's 15-minute expiry.
   */
  readonly jobOverrunMs: number
  /** One call into another component's service. */
  readonly serviceMs: number
  /** One before-hook handler. */
  readonly hookMs: number
  /** One item resolver or ranker call. */
  readonly resolveMs: number
  /** One call into a sign-in provider (a sign-in may ask the provider twice). */
  readonly authMs: number
}

export const defaultComponentLimits: ComponentLimits = {
  activateMs: 30_000,
  stopMs: 10_000,
  routeMs: 30_000,
  eventMs: 30_000,
  jobMs: 2 * 60_000,
  jobMaxMs: 10 * 60_000,
  searchMs: 2_000,
  statementMs: 30_000,
  transactions: 4,
  transactionMs: 60_000,
  jobOverrunMs: 4 * 60_000,
  serviceMs: 10_000,
  hookMs: BEFORE_HOOK_MS,
  resolveMs: 2_000,
  authMs: 20_000,
}

/** A call into a component that passed its time limit. */
export class TimedOut extends Error {}

export const withTimeout = <A>(work: () => Promise<A>, ms: number, what: string): Promise<A> => {
  const late = Promise.withResolvers<never>()
  const timer = setTimeout(() => late.reject(new TimedOut(`${what} took longer than ${ms} ms`)), ms)
  return Promise.race([Promise.resolve().then(work), late.promise]).finally(() =>
    clearTimeout(timer),
  )
}

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

/** An error thrown by a component's own code; `cause` is what it threw, handed back to it. */
export class ComponentCodeFailed extends Data.TaggedError("ComponentCodeFailed")<{
  readonly message: string
  readonly cause?: unknown
}> {}

export const codeFailed = (cause: unknown) =>
  new ComponentCodeFailed({ message: messageOf(cause), cause })
