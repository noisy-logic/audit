import type { UserId } from "@audit/domain/ids"
import { Context, type Effect } from "effect"

/** What presence shows of the people in a scope. */
export interface RealtimeReadsShape {
  readonly findDisplayName: (userId: UserId) => Effect.Effect<string | undefined>
}

export class RealtimeReads extends Context.Service<RealtimeReads, RealtimeReadsShape>()(
  "@audit/application/RealtimeReads",
) {}
