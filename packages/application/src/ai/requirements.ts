/**
 * Services a tool may need: core's, the assistant's own, and those of the features its tools act
 * on (calendar, the graph). Provided by the assistant turn and the job runner.
 */
import type { CurrentActor } from "@audit/domain/actor"
import type { CalendarItems, CalendarReads, CalendarStore } from "../calendar/ports.ts"
import type { GraphReads } from "../graph/ports.ts"
import type { ContributionServices } from "../contributions.ts"
import type { AssistantServices } from "./feature.ts"

export type ToolRequirements =
  | ContributionServices
  | CurrentActor
  | AssistantServices
  | CalendarStore
  | CalendarReads
  | CalendarItems
  | GraphReads
