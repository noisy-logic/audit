import type { EntityRef } from "@audit/domain/docs/schema"
import { itemRouteOf } from "../entity-links.ts"

/**
 * Ref-counted set of scopes. Views register the scopes they display; a change of the set is made
 * on the realtime connection (resuming from the last sequence). A scope a second view adds, or one
 * view of two releases, changes nothing and tells nobody.
 */
export class ScopeRegistry {
  private readonly counts = new Map<string, number>()
  private readonly listeners = new Set<() => void>()

  add(scope: string): () => void {
    const count = this.counts.get(scope) ?? 0
    this.counts.set(scope, count + 1)
    if (count === 0) this.emit()
    return () => {
      const next = (this.counts.get(scope) ?? 1) - 1
      if (next > 0) {
        this.counts.set(scope, next)
        return
      }
      this.counts.delete(scope)
      this.emit()
    }
  }

  list(): string[] {
    return [...this.counts.keys()]
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit() {
    for (const listener of this.listeners) listener()
  }
}

/** The event scopes the connection subscribes to, besides the workspace. */
export const subscriptions = new ScopeRegistry()

/** The scopes whose live viewers the connection follows. */
export const presenceScopes = new ScopeRegistry()

/** Subscribes the connection to `scopes` (nulls skipped) until the returned function is called. */
export const subscribeScopes = (scopes: ReadonlyArray<string | null>): (() => void) => {
  const release = scopes.flatMap((scope) => (scope === null ? [] : [subscriptions.add(scope)]))
  return () => {
    for (const done of release) done()
  }
}

/**
 * The scope that keeps a chip or embed card in a note current while it shows a live entity: task
 * and channel renames and event changes and deletions reach it without a reload (doc and person
 * changes reach the whole workspace anyway). `ref` is the resolved reference, `undefined` while it
 * loads; a restricted or deleted one is not followed, since the server refuses a scope it cannot
 * read.
 */
export const linkedEntityScope = (
  ref: EntityRef | null | undefined,
  inNote: boolean,
): string | null =>
  !inNote || ref === null || ref === undefined || ref.restricted || ref.deleted
    ? null
    : ref.type === "channel"
      ? `channel:${ref.id}`
      : ref.type === "task" || itemRouteOf(ref.type)?.live === true
        ? `entity:${ref.id}`
        : null
