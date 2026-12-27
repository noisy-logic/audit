/**
 * Access taken away, told to the other instances: live connections are per process, so a
 * revocation, a deactivation, a role change or a provider switch committed on one instance must
 * close the sockets on every other one too. Ids only; the receiving tracker decides what to close.
 */
import type { DomainEvent } from "@audit/domain/events"
import type { UserId } from "@audit/domain/ids"
import { Effect } from "effect"
import { InstanceSignals } from "../shared/signals.ts"

export const ACCESS_SIGNAL = "access.revoked"

/** Whose connections to close: some people, or everyone. */
export type AccessNotice =
  | { readonly everyone: true }
  | { readonly everyone: false; readonly userIds: ReadonlyArray<UserId> }

/** NOTIFY carries under 8 KB: past this many ids, everyone reconnects instead. */
const MAX_IDS = 150

export const accessNotice = (events: ReadonlyArray<DomainEvent>): AccessNotice | null => {
  const userIds = new Set<UserId>()
  for (const event of events) {
    if (event._tag === "MembersChanged") userIds.add(event.userId)
    else if (event._tag === "RolesChanged") for (const id of event.userIds) userIds.add(id)
    else if (event._tag === "SessionsEnded") {
      if (event.userIds === null) return { everyone: true }
      for (const id of event.userIds) userIds.add(id)
    }
  }
  if (userIds.size === 0) return null
  return userIds.size > MAX_IDS ? { everyone: true } : { everyone: false, userIds: [...userIds] }
}

/** Sends the access notice for `events`, if any, where instance signals exist (not in unit tests). */
export const relayAccess = (events: ReadonlyArray<DomainEvent>) =>
  Effect.gen(function* () {
    const notice = accessNotice(events)
    if (notice === null) return
    const signals = yield* Effect.serviceOption(InstanceSignals)
    if (signals._tag === "Some") yield* signals.value.publish(ACCESS_SIGNAL, notice)
  })
